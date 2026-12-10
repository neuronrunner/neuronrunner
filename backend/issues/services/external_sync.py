"""Two-way GitHub / GitLab synchronization for environment-scoped Issues."""
from __future__ import annotations

import logging
from datetime import datetime
from typing import Any
from urllib.parse import quote

import requests
from django.db import IntegrityError

from issues.models import Issue, IssueComment
from issues.services import importer
from issues.services import issue_service as svc
from issues.services.issue_service import IssueError

logger = logging.getLogger(__name__)


def _github_headers(user) -> tuple[str | None, dict[str, str]]:
    token = importer._github_token(user)
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return token, headers


def _gitlab_headers(user) -> tuple[str | None, dict[str, str]]:
    token = importer._gitlab_token(user)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return token, headers


def _require_repo_and_provider(sandbox, provider: str | None = None) -> tuple[str, str]:
    resolved = provider or importer.detect_provider(sandbox)
    if resolved not in importer.PROVIDERS:
        raise IssueError(
            "This environment has no GitHub or GitLab repository to sync issues with.",
            code="no_repository",
        )
    _, path = importer._repo_parts(sandbox)
    if not path:
        raise IssueError("This environment has no repository path configured.", code="no_repository")
    return resolved, path


def create_external_issue(
    sandbox,
    user,
    *,
    title: str,
    body: str = "",
    labels: list[dict[str, str]] | None = None,
    status: str = Issue.STATUS_TODO,
    provider: str | None = None,
) -> dict[str, str]:
    """Create an issue on GitHub or GitLab and return its external metadata dict."""
    resolved, path = _require_repo_and_provider(sandbox, provider)
    label_names = [str(l.get("name") or "").strip() for l in (labels or []) if isinstance(l, dict) and l.get("name")]

    if resolved == Issue.SOURCE_GITHUB:
        token, headers = _github_headers(user)
        if not token:
            raise IssueError(
                "Connect your GitHub account to create issues on GitHub.",
                status=401,
                code="github_not_connected",
            )
        payload: dict[str, Any] = {"title": title, "body": body}
        if label_names:
            payload["labels"] = label_names
        try:
            res = requests.post(
                f"{importer.GITHUB_API}/repos/{path}/issues",
                headers=headers,
                json=payload,
                timeout=importer.REQUEST_TIMEOUT,
            )
        except requests.RequestException as exc:
            raise IssueError("GitHub could not be reached. Try again.", status=502, code="provider_unreachable") from exc
        if res.status_code not in (200, 201):
            if res.status_code == 410:
                raise IssueError("Issues are disabled on this GitHub repository.", status=400, code="issues_disabled")
            if res.status_code in (401, 403, 404):
                raise IssueError(
                    "GitHub denied permission to create an issue in this repository.",
                    status=400,
                    code="repository_unavailable",
                )
            raise IssueError("Could not create issue on GitHub.", status=502, code="provider_error")

        item = res.json()
        ext_id = str(item.get("number"))
        if status in Issue.CLOSED_STATUSES and ext_id:
            state_reason = "not_planned" if status == Issue.STATUS_CANCELLED else "completed"
            try:
                requests.patch(
                    f"{importer.GITHUB_API}/repos/{path}/issues/{ext_id}",
                    headers=headers,
                    json={"state": "closed", "state_reason": state_reason},
                    timeout=importer.REQUEST_TIMEOUT,
                )
            except requests.RequestException:
                pass
        return {
            "external_source": Issue.SOURCE_GITHUB,
            "external_id": ext_id,
            "external_url": str(item.get("html_url") or "")[:500],
            "external_author": str(((item.get("user") or {}).get("login")) or "")[:150],
        }

    # GitLab
    token, headers = _gitlab_headers(user)
    if not token:
        raise IssueError(
            "Connect your GitLab account to create issues on GitLab.",
            status=401,
            code="gitlab_not_connected",
        )
    gl_payload: dict[str, Any] = {"title": title, "description": body}
    if label_names:
        gl_payload["labels"] = ",".join(label_names)
    base_url = importer._gitlab_base_url()
    try:
        res = requests.post(
            f"{base_url}/api/v4/projects/{quote(path, safe='')}/issues",
            headers=headers,
            json=gl_payload,
            timeout=importer.REQUEST_TIMEOUT,
        )
    except requests.RequestException as exc:
        raise IssueError("GitLab could not be reached. Try again.", status=502, code="provider_unreachable") from exc
    if res.status_code not in (200, 201):
        raise IssueError("Could not create issue on GitLab.", status=502, code="provider_error")
    item = res.json()
    ext_id = str(item.get("iid"))
    if status in Issue.CLOSED_STATUSES and ext_id:
        try:
            requests.put(
                f"{base_url}/api/v4/projects/{quote(path, safe='')}/issues/{ext_id}",
                headers=headers,
                json={"state_event": "close"},
                timeout=importer.REQUEST_TIMEOUT,
            )
        except requests.RequestException:
            pass
    return {
        "external_source": Issue.SOURCE_GITLAB,
        "external_id": ext_id,
        "external_url": str(item.get("web_url") or "")[:500],
        "external_author": str(((item.get("author") or {}).get("username")) or "")[:150],
    }


def publish_issue_to_external(sandbox, issue: Issue, user, *, provider: str | None = None) -> Issue:
    """Publish an existing native issue to GitHub or GitLab and link it."""
    if issue.external_source and issue.external_id:
        return issue
    ext = create_external_issue(
        sandbox,
        user,
        title=issue.title,
        body=issue.body,
        labels=issue.labels or [],
        status=issue.status,
        provider=provider,
    )
    issue.external_source = ext["external_source"]
    issue.external_id = ext["external_id"]
    issue.external_url = ext["external_url"]
    issue.external_author = ext["external_author"]
    issue.save(update_fields=["external_source", "external_id", "external_url", "external_author", "updated_at"])

    # Push existing non-system comments as well
    for comment in issue.comments.exclude(author_type=IssueComment.AUTHOR_SYSTEM).order_by("created_at"):
        if not comment.external_id:
            push_comment_to_external(sandbox, issue, comment, user)
    return issue


def push_issue_update_to_external(sandbox, issue: Issue, user, changed_fields: set[str]) -> bool:
    """Best-effort outbound sync when a linked issue is edited or closed/reopened locally."""
    if not issue.external_source or not issue.external_id:
        return False
    _, path = importer._repo_parts(sandbox)
    if not path:
        return False

    label_names = [str(l.get("name") or "").strip() for l in (issue.labels or []) if isinstance(l, dict) and l.get("name")]

    if issue.external_source == Issue.SOURCE_GITHUB:
        token, headers = _github_headers(user)
        if not token:
            return False
        payload: dict[str, Any] = {}
        if "title" in changed_fields:
            payload["title"] = issue.title
        if "body" in changed_fields:
            payload["body"] = issue.body
        if "labels" in changed_fields:
            payload["labels"] = label_names
        if "status" in changed_fields:
            if issue.status in Issue.CLOSED_STATUSES:
                payload["state"] = "closed"
                payload["state_reason"] = "not_planned" if issue.status == Issue.STATUS_CANCELLED else "completed"
            else:
                payload["state"] = "open"
                payload["state_reason"] = "reopened"
        if not payload:
            return False
        try:
            res = requests.patch(
                f"{importer.GITHUB_API}/repos/{path}/issues/{issue.external_id}",
                headers=headers,
                json=payload,
                timeout=12,
            )
            return res.status_code == 200
        except requests.RequestException:
            logger.warning("Failed to push issue #%s update to GitHub", issue.number, exc_info=True)
            return False

    if issue.external_source == Issue.SOURCE_GITLAB:
        token, headers = _gitlab_headers(user)
        if not token:
            return False
        gl_payload: dict[str, Any] = {}
        if "title" in changed_fields:
            gl_payload["title"] = issue.title
        if "body" in changed_fields:
            gl_payload["description"] = issue.body
        if "labels" in changed_fields:
            gl_payload["labels"] = ",".join(label_names)
        if "status" in changed_fields:
            gl_payload["state_event"] = "close" if issue.status in Issue.CLOSED_STATUSES else "reopen"
        if not gl_payload:
            return False
        try:
            res = requests.put(
                f"{importer._gitlab_base_url()}/api/v4/projects/{quote(path, safe='')}/issues/{issue.external_id}",
                headers=headers,
                json=gl_payload,
                timeout=12,
            )
            return res.status_code == 200
        except requests.RequestException:
            logger.warning("Failed to push issue #%s update to GitLab", issue.number, exc_info=True)
            return False

    return False


def push_comment_to_external(sandbox, issue: Issue, comment: IssueComment, user) -> bool:
    """Best-effort outbound comment sync to GitHub/GitLab."""
    if not issue.external_source or not issue.external_id or comment.external_id:
        return False
    _, path = importer._repo_parts(sandbox)
    if not path:
        return False

    if issue.external_source == Issue.SOURCE_GITHUB:
        token, headers = _github_headers(user)
        if not token:
            return False
        try:
            res = requests.post(
                f"{importer.GITHUB_API}/repos/{path}/issues/{issue.external_id}/comments",
                headers=headers,
                json={"body": comment.body},
                timeout=12,
            )
            if res.status_code in (200, 201):
                ext_cid = str(res.json().get("id") or "")
                if ext_cid:
                    comment.external_id = ext_cid
                    comment.save(update_fields=["external_id"])
                return True
        except (requests.RequestException, ValueError):
            logger.warning("Failed to push comment on issue #%s to GitHub", issue.number, exc_info=True)
        return False

    if issue.external_source == Issue.SOURCE_GITLAB:
        token, headers = _gitlab_headers(user)
        if not token:
            return False
        try:
            res = requests.post(
                f"{importer._gitlab_base_url()}/api/v4/projects/{quote(path, safe='')}/issues/{issue.external_id}/notes",
                headers=headers,
                json={"body": comment.body},
                timeout=12,
            )
            if res.status_code in (200, 201):
                ext_cid = str(res.json().get("id") or "")
                if ext_cid:
                    comment.external_id = ext_cid
                    comment.save(update_fields=["external_id"])
                return True
        except (requests.RequestException, ValueError):
            logger.warning("Failed to push comment on issue #%s to GitLab", issue.number, exc_info=True)
        return False

    return False


def update_external_comment(sandbox, issue: Issue, comment: IssueComment, user) -> bool:
    if not issue.external_source or not issue.external_id or not comment.external_id:
        return False
    _, path = importer._repo_parts(sandbox)
    if not path:
        return False
    if issue.external_source == Issue.SOURCE_GITHUB:
        token, headers = _github_headers(user)
        if not token:
            return False
        try:
            res = requests.patch(
                f"{importer.GITHUB_API}/repos/{path}/issues/comments/{comment.external_id}",
                headers=headers,
                json={"body": comment.body},
                timeout=12,
            )
            return res.status_code == 200
        except requests.RequestException:
            return False
    if issue.external_source == Issue.SOURCE_GITLAB:
        token, headers = _gitlab_headers(user)
        if not token:
            return False
        try:
            res = requests.put(
                f"{importer._gitlab_base_url()}/api/v4/projects/{quote(path, safe='')}/issues/{issue.external_id}/notes/{comment.external_id}",
                headers=headers,
                json={"body": comment.body},
                timeout=12,
            )
            return res.status_code == 200
        except requests.RequestException:
            return False
    return False


def delete_external_comment(sandbox, issue: Issue, comment: IssueComment, user) -> bool:
    if not issue.external_source or not issue.external_id or not comment.external_id:
        return False
    _, path = importer._repo_parts(sandbox)
    if not path:
        return False
    if issue.external_source == Issue.SOURCE_GITHUB:
        token, headers = _github_headers(user)
        if not token:
            return False
        try:
            res = requests.delete(
                f"{importer.GITHUB_API}/repos/{path}/issues/comments/{comment.external_id}",
                headers=headers,
                timeout=12,
            )
            return res.status_code in (200, 204)
        except requests.RequestException:
            return False
    if issue.external_source == Issue.SOURCE_GITLAB:
        token, headers = _gitlab_headers(user)
        if not token:
            return False
        try:
            res = requests.delete(
                f"{importer._gitlab_base_url()}/api/v4/projects/{quote(path, safe='')}/issues/{issue.external_id}/notes/{comment.external_id}",
                headers=headers,
                timeout=12,
            )
            return res.status_code in (200, 204)
        except requests.RequestException:
            return False
    return False


def _merge_remote_status(local_status: str, remote_status: str) -> str:
    """Preserve granular open statuses (in_progress, in_review) when remote is open."""
    if remote_status in Issue.CLOSED_STATUSES:
        return remote_status
    if local_status in Issue.OPEN_STATUSES:
        return local_status
    return Issue.STATUS_TODO


def sync_issue_comments_from_external(sandbox, issue: Issue, user) -> int:
    """Import or update comments from GitHub/GitLab for a linked issue."""
    if not issue.external_source or not issue.external_id:
        return 0
    _, path = importer._repo_parts(sandbox)
    if not path:
        return 0

    existing_by_ext = {
        c.external_id: c for c in issue.comments.exclude(external_id="")
    }
    imported_count = 0

    if issue.external_source == Issue.SOURCE_GITHUB:
        _, headers = _github_headers(user)
        try:
            res = requests.get(
                f"{importer.GITHUB_API}/repos/{path}/issues/{issue.external_id}/comments",
                headers=headers,
                params={"per_page": 100},
                timeout=importer.REQUEST_TIMEOUT,
            )
        except requests.RequestException:
            return 0
        if res.status_code != 200 or not isinstance(res.json(), list):
            return 0
        for raw in res.json():
            if not isinstance(raw, dict) or not raw.get("id"):
                continue
            ext_cid = str(raw["id"])
            body = str(raw.get("body") or "").strip()
            if not body:
                continue
            if ext_cid in existing_by_ext:
                existing_comment = existing_by_ext[ext_cid]
                if existing_comment.body != body[: svc.MAX_COMMENT]:
                    existing_comment.body = body[: svc.MAX_COMMENT]
                    existing_comment.save(update_fields=["body", "updated_at"])
                continue
            author = str(((raw.get("user") or {}).get("login")) or "github")[:150]
            created = svc.add_comment(
                issue,
                body[: svc.MAX_COMMENT],
                author_type=IssueComment.AUTHOR_IMPORT,
                author_name=f"@{author}",
                external_id=ext_cid,
            )
            created_at = importer._parse_time(raw.get("created_at"))
            updated_at = importer._parse_time(raw.get("updated_at"))
            stamps = {}
            if created_at:
                stamps["created_at"] = created_at
            if updated_at:
                stamps["updated_at"] = updated_at
            if stamps:
                IssueComment.objects.filter(pk=created.pk).update(**stamps)
            imported_count += 1
        return imported_count

    if issue.external_source == Issue.SOURCE_GITLAB:
        _, headers = _gitlab_headers(user)
        try:
            res = requests.get(
                f"{importer._gitlab_base_url()}/api/v4/projects/{quote(path, safe='')}/issues/{issue.external_id}/notes",
                headers=headers,
                params={"per_page": 100, "sort": "asc"},
                timeout=importer.REQUEST_TIMEOUT,
            )
        except requests.RequestException:
            return 0
        if res.status_code != 200 or not isinstance(res.json(), list):
            return 0
        for raw in res.json():
            if not isinstance(raw, dict) or raw.get("system") or not raw.get("id"):
                continue
            ext_cid = str(raw["id"])
            body = str(raw.get("body") or "").strip()
            if not body:
                continue
            if ext_cid in existing_by_ext:
                existing_comment = existing_by_ext[ext_cid]
                if existing_comment.body != body[: svc.MAX_COMMENT]:
                    existing_comment.body = body[: svc.MAX_COMMENT]
                    existing_comment.save(update_fields=["body", "updated_at"])
                continue
            author = str(((raw.get("author") or {}).get("username")) or "gitlab")[:150]
            created = svc.add_comment(
                issue,
                body[: svc.MAX_COMMENT],
                author_type=IssueComment.AUTHOR_IMPORT,
                author_name=f"@{author}",
                external_id=ext_cid,
            )
            created_at = importer._parse_time(raw.get("created_at"))
            if created_at:
                IssueComment.objects.filter(pk=created.pk).update(created_at=created_at)
            imported_count += 1
        return imported_count

    return 0


def sync_single_issue_from_external(sandbox, issue: Issue, user) -> dict[str, Any]:
    """Pull latest state, title, body, labels, and comments for a single linked issue."""
    if not issue.external_source or not issue.external_id:
        raise IssueError("This issue is not linked to an external provider yet.", code="not_linked")
    _, path = importer._repo_parts(sandbox)
    if not path:
        raise IssueError("This environment has no repository configured.", code="no_repository")

    if issue.external_source == Issue.SOURCE_GITHUB:
        token, headers = _github_headers(user)
        try:
            res = requests.get(
                f"{importer.GITHUB_API}/repos/{path}/issues/{issue.external_id}",
                headers=headers,
                timeout=importer.REQUEST_TIMEOUT,
            )
        except requests.RequestException as exc:
            raise IssueError("GitHub could not be reached.", status=502, code="provider_unreachable") from exc
        if res.status_code in (401, 403, 404):
            if not token:
                raise IssueError("Connect your GitHub account to sync this issue.", code="github_not_connected")
            raise IssueError("Issue could not be found on GitHub.", status=404, code="external_not_found")
        if res.status_code != 200:
            raise IssueError("Could not load issue from GitHub.", status=502, code="provider_error")
        item = res.json()
        closed = item.get("state") == "closed"
        remote_status = (
            Issue.STATUS_CANCELLED
            if closed and item.get("state_reason") == "not_planned"
            else Issue.STATUS_DONE
            if closed
            else Issue.STATUS_TODO
        )
        labels = [
            {"name": l.get("name", ""), "color": l.get("color", "")}
            for l in (item.get("labels") or [])
            if isinstance(l, dict) and l.get("name")
        ]
        svc.update_issue(
            issue,
            {
                "title": (item.get("title") or issue.title)[: svc.MAX_TITLE],
                "body": (item.get("body") or "")[: svc.MAX_BODY],
                "labels": labels[: svc.MAX_LABELS],
                "status": _merge_remote_status(issue.status, remote_status),
            },
        )
        comments_imported = sync_issue_comments_from_external(sandbox, issue, user)
        return {"synced": True, "comments_imported": comments_imported}

    if issue.external_source == Issue.SOURCE_GITLAB:
        token, headers = _gitlab_headers(user)
        try:
            res = requests.get(
                f"{importer._gitlab_base_url()}/api/v4/projects/{quote(path, safe='')}/issues/{issue.external_id}",
                headers=headers,
                timeout=importer.REQUEST_TIMEOUT,
            )
        except requests.RequestException as exc:
            raise IssueError("GitLab could not be reached.", status=502, code="provider_unreachable") from exc
        if res.status_code != 200:
            if not token and res.status_code in (401, 403):
                raise IssueError("Connect your GitLab account to sync this issue.", code="gitlab_not_connected")
            raise IssueError("Could not load issue from GitLab.", status=502, code="provider_error")
        item = res.json()
        closed = item.get("state") == "closed"
        remote_status = Issue.STATUS_DONE if closed else Issue.STATUS_TODO
        labels = [{"name": str(name), "color": ""} for name in (item.get("labels") or [])]
        svc.update_issue(
            issue,
            {
                "title": (item.get("title") or issue.title)[: svc.MAX_TITLE],
                "body": (item.get("description") or "")[: svc.MAX_BODY],
                "labels": labels[: svc.MAX_LABELS],
                "status": _merge_remote_status(issue.status, remote_status),
            },
        )
        comments_imported = sync_issue_comments_from_external(sandbox, issue, user)
        return {"synced": True, "comments_imported": comments_imported}

    raise IssueError("Unsupported issue provider.", code="invalid_provider")


def sync_environment_issues(
    sandbox,
    user,
    *,
    provider: str | None = None,
    state: str = "all",
) -> dict[str, Any]:
    """Import new issues AND update existing linked issues from GitHub/GitLab."""
    if state not in ("open", "closed", "all"):
        raise IssueError("Invalid issue filter.", code="invalid_state")
    resolved, path = _require_repo_and_provider(sandbox, provider)

    existing_map: dict[str, Issue] = {
        issue.external_id: issue
        for issue in Issue.objects.filter(sandbox=sandbox, external_source=resolved)
    }

    imported = 0
    updated = 0
    skipped = 0
    truncated = False
    fresh: list[dict[str, Any]] = []
    seen = 0

    for item in importer._FETCHERS[resolved](user, path, state):
        if seen >= importer.MAX_IMPORT:
            truncated = True
            break
        seen += 1
        ext_id = item["external_id"]
        if ext_id in existing_map:
            local = existing_map[ext_id]
            next_title = (item["title"].strip() or f"Issue #{ext_id}")[: svc.MAX_TITLE]
            next_body = item["body"][: svc.MAX_BODY]
            next_labels = svc.clean_labels(item["labels"][: svc.MAX_LABELS])
            next_status = _merge_remote_status(local.status, item["status"])
            if (
                local.title != next_title
                or local.body != next_body
                or (local.labels or []) != next_labels
                or local.status != next_status
            ):
                svc.update_issue(
                    local,
                    {
                        "title": next_title,
                        "body": next_body,
                        "labels": next_labels,
                        "status": next_status,
                    },
                )
                updated += 1
            else:
                skipped += 1
        else:
            fresh.append(item)
            existing_map[ext_id] = None  # type: ignore[assignment]

    fresh.sort(key=lambda item: (item["created_at"] is None, item["created_at"] or datetime.min))
    for item in fresh:
        try:
            issue = svc.create_issue(
                sandbox=sandbox,
                title=(item["title"].strip() or f"Issue #{item['external_id']}")[: svc.MAX_TITLE],
                body=item["body"][: svc.MAX_BODY],
                labels=item["labels"][: svc.MAX_LABELS],
                status=item["status"],
                creator_type=Issue.CREATOR_IMPORT,
                external_source=resolved,
                external_id=item["external_id"],
                external_url=item["url"][:500],
                external_author=item["author"][:150],
            )
        except IntegrityError:
            skipped += 1
            continue
        stamps = {
            name: item[name]
            for name in ("created_at", "updated_at", "closed_at")
            if item.get(name) is not None and (name != "closed_at" or issue.status in Issue.CLOSED_STATUSES)
        }
        if stamps:
            Issue.objects.filter(pk=issue.pk).update(**stamps)
        imported += 1

    return {
        "provider": resolved,
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "truncated": truncated,
    }
