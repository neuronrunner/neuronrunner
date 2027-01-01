"""API views and GitHub webhook receiver for automated PR AI Reviews."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone
from rest_framework import permissions
from rest_framework.response import Response
from rest_framework.views import APIView

from sandbox.models import GitHubPRAutoReviewConfig, WorkspaceMembership
from sandbox.repository_views import _get_accessible_project, _get_github_repo_context
from sandbox.services.github_app import (
    get_bot_status_for_repo,
    get_github_app_webhook_secret,
    invalidate_repo_installation_cache,
)
from sandbox.services.pr_auto_review import (
    LIVING_COMMENT_MARKER,
    run_automated_pr_review,
    sync_github_repo_webhook,
)

logger = logging.getLogger(__name__)

_WEBHOOK_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="pr-auto-review")
_MAX_WEBHOOK_BYTES = 5 * 1024 * 1024  # 5 MB cap to prevent memory DoS
_COMMENT_TRIGGER_RE = re.compile(r"(?mi)^\s*@neuronrunner\s+review\b")
_TRUSTED_AUTHOR_ASSOCIATIONS = {"OWNER", "MEMBER", "COLLABORATOR"}


def _can_manage_workspace(workspace, user) -> bool:
    if not workspace or not user:
        return False
    if workspace.owner_id == user.id:
        return True
    return WorkspaceMembership.objects.filter(
        workspace=workspace,
        user=user,
        role__in=(WorkspaceMembership.ROLE_OWNER, WorkspaceMembership.ROLE_ADMIN),
    ).exists()


def _build_canonical_webhook_url(config_uuid) -> str:
    """Builds the webhook URL ONLY from explicitly configured PUBLIC_API_URL (never untrusted Host headers)."""
    base = (getattr(settings, "PUBLIC_API_URL", "") or "").strip().rstrip("/")
    if not base:
        return ""
    return f"{base}/sandbox/webhooks/github/pr-review/{config_uuid}/"


def _serialize_config(config: GitHubPRAutoReviewConfig, *, use_bot_cache: bool = True) -> dict:
    bot_status = get_bot_status_for_repo(config.repo_full_name, use_cache=use_bot_cache)
    return {
        "uuid": str(config.uuid),
        "repository": config.repo_full_name,
        "enabled": config.enabled,
        "post_to_github": config.post_to_github,
        "review_on_push": config.review_on_push,
        "skip_drafts": config.skip_drafts,
        "allow_comment_commands": config.allow_comment_commands,
        "webhook_registered": bool(config.webhook_id or bot_status["bot_installed"]),
        "webhook_url": _build_canonical_webhook_url(config.uuid),
        "last_reviewed_pr": config.last_reviewed_pr,
        "last_reviewed_at": config.last_reviewed_at.isoformat() if config.last_reviewed_at else None,
        "last_error": config.last_error or "",
        **bot_status,
    }


class RepositoryAutoReviewConfigView(APIView):
    """Get or update automated GitHub PR AI Review settings for a repository."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid):
        repo, _headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)

        project = _get_accessible_project(request.user, sandbox_uuid)
        workspace = getattr(project, "workspace", None)
        if not workspace:
            return Response({"error": "Workspace not found."}, status=404)

        norm_repo = repo.strip().lower()
        config = GitHubPRAutoReviewConfig.objects.filter(
            workspace=workspace,
            repo_full_name=norm_repo,
        ).first()
        if not config:
            bot_status = get_bot_status_for_repo(norm_repo)
            return Response({
                "repository": norm_repo,
                "enabled": False,
                "post_to_github": True,
                "review_on_push": True,
                "skip_drafts": True,
                "allow_comment_commands": True,
                "webhook_registered": bool(bot_status["bot_installed"]),
                "last_reviewed_pr": None,
                "last_reviewed_at": None,
                "last_error": "",
                **bot_status,
            })
        return Response(_serialize_config(config))

    def post(self, request, sandbox_uuid):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)

        project = _get_accessible_project(request.user, sandbox_uuid)
        workspace = getattr(project, "workspace", None)
        if not workspace:
            return Response({"error": "Workspace not found."}, status=404)
        if not _can_manage_workspace(workspace, request.user):
            return Response({"error": "Only workspace owners and admins can configure automated PR reviews."}, status=403)

        data = request.data if isinstance(request.data, dict) else {}
        norm_repo = repo.strip().lower()
        config, _created = GitHubPRAutoReviewConfig.objects.get_or_create(
            workspace=workspace,
            repo_full_name=norm_repo,
            defaults={"created_by": request.user},
        )

        updated_fields = ["updated_at"]
        for field in ("enabled", "post_to_github", "review_on_push", "skip_drafts", "allow_comment_commands"):
            if field in data:
                if not isinstance(data.get(field), bool):
                    return Response({"error": f"Field '{field}' must be a boolean."}, status=400)
                setattr(config, field, data[field])
                updated_fields.append(field)

        # Rotate created_by to the managing admin who enables/updates the config
        if config.enabled or not config.created_by:
            config.created_by = request.user
            updated_fields.append("created_by")
        config.save(update_fields=list(dict.fromkeys(updated_fields)))

        webhook_url = _build_canonical_webhook_url(config.uuid)
        sync_github_repo_webhook(config, headers, webhook_url)

        return Response(_serialize_config(config, use_bot_cache=False))


class RepositoryPullRequestRunAutoReviewView(APIView):
    """Manually trigger the automated Bugbot PR review right now on a specific PR using caller's GitHub permissions."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, sandbox_uuid, pull_number):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to run an automated PR review."}, status=401)

        project = _get_accessible_project(request.user, sandbox_uuid)
        workspace = getattr(project, "workspace", None)
        if not workspace:
            return Response({"error": "Workspace not found."}, status=404)

        norm_repo = repo.strip().lower()
        config, _ = GitHubPRAutoReviewConfig.objects.get_or_create(
            workspace=workspace,
            repo_full_name=norm_repo,
            defaults={"created_by": request.user},
        )
        data = request.data if isinstance(request.data, dict) else {}
        force_post = data.get("post_to_github") if isinstance(data.get("post_to_github"), bool) else None
        post_as = str(data.get("post_as") or "auto").strip().lower()
        prefer_bot = post_as != "user"

        try:
            # Uses NeuronRunner Bot if installed and caller has repo access; falls back to caller's GitHub token
            result = run_automated_pr_review(
                config,
                int(pull_number),
                force_post=force_post,
                caller_headers=headers,
                prefer_bot=prefer_bot,
            )
            return Response(result)
        except ValueError as err:
            return Response({"error": str(err)}, status=400)
        except Exception:
            logger.exception("Manual automated PR review failed for %s#%s", norm_repo, pull_number)
            return Response({"error": "Automated PR review failed. Try again."}, status=502)


def _run_webhook_review_background(
    config_uuid,
    pull_number: int,
    head_sha: str,
    lock_key: str,
    installation_id: int | None = None,
) -> None:
    from django.db import close_old_connections

    close_old_connections()
    try:
        config = GitHubPRAutoReviewConfig.objects.select_related("workspace", "created_by").filter(
            uuid=config_uuid
        ).first()
        if not config or not config.enabled:
            return
        run_automated_pr_review(
            config,
            pull_number,
            head_sha=head_sha,
            installation_id=installation_id,
            prefer_bot=True,
        )
    except ValueError as exc:
        logger.warning("Background GitHub PR auto-review failed for config=%s pr=%s: %s", config_uuid, pull_number, exc)
        try:
            GitHubPRAutoReviewConfig.objects.filter(uuid=config_uuid).update(
                last_error=str(exc)[:300],
                updated_at=timezone.now(),
            )
        except Exception:
            pass
    except Exception:
        logger.warning("Background GitHub PR auto-review failed for config=%s pr=%s", config_uuid, pull_number, exc_info=True)
        try:
            GitHubPRAutoReviewConfig.objects.filter(uuid=config_uuid).update(
                last_error="Automated review failed due to an internal or upstream error.",
                updated_at=timezone.now(),
            )
        except Exception:
            pass
    finally:
        cache.delete(lock_key)
        close_old_connections()


def _parse_webhook_payload(request, raw_body: bytes) -> tuple[dict | None, Response | None]:
    payload = None
    content_type = (request.content_type or "").lower()
    if "application/x-www-form-urlencoded" in content_type:
        raw_form_payload = request.POST.get("payload") if hasattr(request, "POST") else None
        if raw_form_payload:
            try:
                payload = json.loads(raw_form_payload)
            except (ValueError, TypeError):
                return None, Response({"error": "Invalid form webhook payload."}, status=400)
    else:
        try:
            payload = json.loads(raw_body.decode("utf-8")) if raw_body else {}
        except (UnicodeDecodeError, ValueError):
            return None, Response({"error": "Invalid JSON webhook payload."}, status=400)

    if not isinstance(payload, dict):
        return None, Response({"error": "Webhook payload must be a JSON object."}, status=400)
    return payload, None


def _dispatch_pr_webhook_event(
    config: GitHubPRAutoReviewConfig,
    event: str,
    payload: dict,
    *,
    installation_id: int | None = None,
) -> dict:
    def _enqueue(pull_num: int, sha: str) -> dict:
        lock_key = f"gh-pr-review-lock:{config.uuid}:{pull_num}"
        if not cache.add(lock_key, 1, timeout=180):
            return {"ok": True, "skipped": "review_in_progress", "pull_number": pull_num, "_status": 200}
        if sha:
            sha_key = f"gh-pr-review-sha:{config.uuid}:{pull_num}:{sha}"
            if not cache.add(sha_key, 1, timeout=3600):
                cache.delete(lock_key)
                return {"ok": True, "skipped": "sha_already_reviewed", "pull_number": pull_num, "_status": 200}
        _WEBHOOK_EXECUTOR.submit(
            _run_webhook_review_background,
            config.uuid,
            pull_num,
            sha,
            lock_key,
            installation_id,
        )
        return {"ok": True, "queued": True, "pull_number": pull_num, "_status": 202}

    if event == "pull_request":
        action = str(payload.get("action") or "").lower()
        pr_obj = payload.get("pull_request")
        if not isinstance(pr_obj, dict):
            return {"ok": True, "skipped": "invalid_pr_payload", "_status": 200}
        try:
            pull_number = int(pr_obj.get("number") or 0)
        except (TypeError, ValueError):
            pull_number = 0
        head_obj = pr_obj.get("head") if isinstance(pr_obj.get("head"), dict) else {}
        head_sha = str(head_obj.get("sha") or "").strip()
        is_draft = bool(pr_obj.get("draft"))

        allowed_actions = {"opened", "reopened", "ready_for_review"}
        if config.review_on_push:
            allowed_actions.add("synchronize")

        if action not in allowed_actions or pull_number <= 0:
            return {"ok": True, "skipped": f"action_{action}", "_status": 200}
        if is_draft and config.skip_drafts:
            return {"ok": True, "skipped": "draft_pr", "_status": 200}

        return _enqueue(pull_number, head_sha)

    if event == "issue_comment" and config.allow_comment_commands:
        action = str(payload.get("action") or "").lower()
        issue_obj = payload.get("issue")
        comment_obj = payload.get("comment")
        sender_obj = payload.get("sender")
        if not isinstance(issue_obj, dict) or not isinstance(comment_obj, dict):
            return {"ok": True, "skipped": "invalid_comment_payload", "_status": 200}

        body = str(comment_obj.get("body") or "")
        if LIVING_COMMENT_MARKER in body:
            return {"ok": True, "skipped": "self_comment", "_status": 200}
        comment_user = comment_obj.get("user") if isinstance(comment_obj.get("user"), dict) else {}
        if str(comment_user.get("type") or "").lower() == "bot":
            return {"ok": True, "skipped": "bot_comment", "_status": 200}
        if isinstance(sender_obj, dict) and str(sender_obj.get("type") or "").lower() == "bot":
            return {"ok": True, "skipped": "bot_sender", "_status": 200}
        if str(issue_obj.get("state") or "").lower() != "open":
            return {"ok": True, "skipped": "closed_pr", "_status": 200}

        author_assoc = str(comment_obj.get("author_association") or "").upper()
        if author_assoc not in _TRUSTED_AUTHOR_ASSOCIATIONS:
            return {"ok": True, "skipped": "untrusted_commenter", "_status": 200}

        try:
            pull_number = int(issue_obj.get("number") or 0)
        except (TypeError, ValueError):
            pull_number = 0
        if (
            action == "created"
            and issue_obj.get("pull_request")
            and pull_number > 0
            and _COMMENT_TRIGGER_RE.search(body)
        ):
            return _enqueue(pull_number, "")

    return {"ok": True, "ignored": event, "_status": 200}


class GitHubPRWebhookView(APIView):
    """Public GitHub webhook receiver verified strictly via per-repo HMAC-SHA256 secret."""

    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def post(self, request, config_uuid):
        try:
            content_len = int(request.META.get("CONTENT_LENGTH") or 0)
        except (TypeError, ValueError):
            content_len = 0
        if content_len > _MAX_WEBHOOK_BYTES:
            return Response({"error": "Webhook payload too large."}, status=413)

        raw_body = request.body or b""
        if len(raw_body) > _MAX_WEBHOOK_BYTES:
            return Response({"error": "Webhook payload too large."}, status=413)

        config = GitHubPRAutoReviewConfig.objects.filter(uuid=config_uuid).first()
        if not config:
            return Response({"error": "Webhook configuration not found."}, status=404)

        secret_plain = config.get_webhook_secret()
        if not secret_plain:
            return Response({"error": "Webhook secret is not configured."}, status=403)

        signature = (request.META.get("HTTP_X_HUB_SIGNATURE_256") or "").strip()
        if not signature.startswith("sha256="):
            return Response({"error": "Missing or invalid webhook signature."}, status=403)

        expected = "sha256=" + hmac.new(
            secret_plain.encode("utf-8"),
            raw_body,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return Response({"error": "Invalid webhook signature."}, status=403)

        event = (request.META.get("HTTP_X_GITHUB_EVENT") or "").strip().lower()
        if event == "ping":
            return Response({"ok": True, "event": "ping"})

        delivery_id = (request.META.get("HTTP_X_GITHUB_DELIVERY") or "").strip()
        if delivery_id:
            if not cache.add(f"gh-pr-webhook-delivery:{config_uuid}:{delivery_id}", 1, timeout=86400):
                return Response({"ok": True, "skipped": "duplicate_delivery"})

        if not config.enabled:
            return Response({"ok": True, "skipped": "auto_review_disabled"})

        payload, parse_err = _parse_webhook_payload(request, raw_body)
        if parse_err:
            return parse_err

        repo_obj = payload.get("repository")
        payload_repo = str(repo_obj.get("full_name") or "").strip().lower() if isinstance(repo_obj, dict) else ""
        if not payload_repo or payload_repo != config.repo_full_name.lower():
            return Response({"error": "Repository mismatch for webhook configuration."}, status=403)

        outcome = _dispatch_pr_webhook_event(config, event, payload)
        status_code = int(outcome.pop("_status", 200))
        return Response(outcome, status=status_code)


class GitHubAppWebhookView(APIView):
    """Global GitHub App webhook receiver for `neuronrunner[bot]`.

    Verified via `GITHUB_APP_WEBHOOK_SECRET` (HMAC-SHA256) and routes pull_request /
    issue_comment events to enabled workspace auto-review configurations for that repo.
    """

    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        try:
            content_len = int(request.META.get("CONTENT_LENGTH") or 0)
        except (TypeError, ValueError):
            content_len = 0
        if content_len > _MAX_WEBHOOK_BYTES:
            return Response({"error": "Webhook payload too large."}, status=413)

        raw_body = request.body or b""
        if len(raw_body) > _MAX_WEBHOOK_BYTES:
            return Response({"error": "Webhook payload too large."}, status=413)

        secret_plain = get_github_app_webhook_secret()
        if not secret_plain:
            return Response({"error": "GitHub App webhook secret is not configured."}, status=503)

        signature = (request.META.get("HTTP_X_HUB_SIGNATURE_256") or "").strip()
        if not signature.startswith("sha256="):
            return Response({"error": "Missing or invalid webhook signature."}, status=403)

        expected = "sha256=" + hmac.new(
            secret_plain.encode("utf-8"),
            raw_body,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return Response({"error": "Invalid webhook signature."}, status=403)

        event = (request.META.get("HTTP_X_GITHUB_EVENT") or "").strip().lower()
        if event == "ping":
            return Response({"ok": True, "event": "ping"})

        delivery_id = (request.META.get("HTTP_X_GITHUB_DELIVERY") or "").strip()
        if delivery_id:
            if not cache.add(f"gh-app-webhook-delivery:{delivery_id}", 1, timeout=86400):
                return Response({"ok": True, "skipped": "duplicate_delivery"})

        payload, parse_err = _parse_webhook_payload(request, raw_body)
        if parse_err:
            return parse_err

        inst_obj = payload.get("installation")
        installation_id: int | None = None
        if isinstance(inst_obj, dict) and inst_obj.get("id"):
            try:
                installation_id = int(inst_obj["id"])
            except (TypeError, ValueError):
                installation_id = None

        if event in ("installation", "installation_repositories"):
            repo_entries = []
            for key in ("repositories", "repositories_added", "repositories_removed"):
                items = payload.get(key)
                if isinstance(items, list):
                    repo_entries.extend(items)
            invalidate_repo_installation_cache(installation_id=installation_id)
            for item in repo_entries:
                if isinstance(item, dict) and item.get("full_name"):
                    invalidate_repo_installation_cache(repo_full_name=str(item["full_name"]))
            return Response({"ok": True, "event": event})

        if event not in ("pull_request", "issue_comment"):
            return Response({"ok": True, "ignored": event})

        repo_obj = payload.get("repository")
        payload_repo = str(repo_obj.get("full_name") or "").strip().lower() if isinstance(repo_obj, dict) else ""
        if not payload_repo:
            return Response({"ok": True, "skipped": "missing_repository"})

        configs = list(
            GitHubPRAutoReviewConfig.objects.filter(repo_full_name=payload_repo, enabled=True)
        )
        if not configs:
            return Response({"ok": True, "skipped": "no_enabled_config"})

        queued_count = 0
        last_outcome: dict = {"ok": True, "skipped": "ignored"}
        for cfg in configs:
            outcome = _dispatch_pr_webhook_event(
                cfg,
                event,
                payload,
                installation_id=installation_id,
            )
            outcome.pop("_status", None)
            last_outcome = outcome
            if outcome.get("queued"):
                queued_count += 1

        if queued_count > 0:
            return Response({"ok": True, "queued": True, "configs_queued": queued_count}, status=202)
        return Response(last_outcome, status=200)
