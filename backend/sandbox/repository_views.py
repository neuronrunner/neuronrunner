"""Workspace Git operations and GitHub pull request reads."""
from authentication.github_connection import get_github_connection
import logging
import os
import re
import subprocess
from urllib.parse import quote, urlsplit

import requests
from django.conf import settings
from django.core.cache import cache
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import models
from django.utils import timezone
from rest_framework import permissions
from rest_framework.response import Response
from rest_framework.views import APIView
from social_django.models import UserSocialAuth

from .services import conversation_worktree
from .services.repository_browser import read_repository
from .services.repository_reader import RepositoryUnavailable
from .views import _get_accessible_project, _has_live_runtime, _has_running_vm, _no_vm_response

logger = logging.getLogger(__name__)


def _db_environment_repositories(workspace) -> list[dict]:
    """Return repo-backed Environments from DB so Issues/PRs work even while the VM is offline."""
    if not workspace:
        return []
    from .models import Sandbox
    items = (
        Sandbox.objects.filter(workspace=workspace)
        .exclude(filesystem_path="/workspace")
        .exclude(repo_full_name="", repo_url="")
        .order_by("-is_favorite", "display_name")
    )
    repos = []
    for env in items:
        gh = (env.repo_full_name or "").strip() or None
        repos.append({
            "path": env.filesystem_path,
            "name": env.display_name or env.slug,
            "github_repository": gh,
            "remote_url": (env.repo_url or "").strip() or None,
        })
    return repos


def _db_github_repo_for_path(workspace, req_path: str) -> str | None:
    """Resolve owner/repo from DB Environments when the workspace VM is stopped or repo isn't cloned yet."""
    if not workspace:
        return None
    from .models import Sandbox
    cleaned = (req_path or "").rstrip("/")
    qs = Sandbox.objects.filter(workspace=workspace).exclude(repo_full_name="")
    if cleaned and cleaned != "/workspace":
        match = qs.filter(filesystem_path=cleaned).first()
        if match:
            return match.repo_full_name.strip()
    first = qs.order_by("-is_favorite", "-updated_at").first()
    return first.repo_full_name.strip() if first else None


def _db_environment_status(workspace, req_path: str, user) -> dict | None:
    """Return a RepositoryStatus-compatible payload from DB + GitHub branches when the VM is offline."""
    if not workspace:
        return None
    from .models import Sandbox
    cleaned = (req_path or "").rstrip("/")
    qs = Sandbox.objects.filter(workspace=workspace).exclude(filesystem_path="/workspace")
    env = qs.filter(filesystem_path=cleaned).first() if cleaned and cleaned != "/workspace" else None
    if env is None:
        return None
    default_branch = (env.default_branch or "main").strip() or "main"
    gh_repo = (env.repo_full_name or "").strip() or None
    branches: list[dict] = []
    if gh_repo and "/" in gh_repo:
        headers = {"Accept": "application/vnd.github+json"}
        token = _get_user_github_token(user) if user else None
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            resp = requests.get(
                f"https://api.github.com/repos/{gh_repo}/branches",
                headers=headers,
                params={"per_page": 100},
                timeout=6,
                allow_redirects=False,
            )
            if resp.status_code == 200:
                for item in resp.json():
                    name = (item.get("name") or "").strip()
                    if name:
                        branches.append({"name": name, "remote": name != default_branch})
        except (requests.RequestException, ValueError, TypeError):
            pass
    if not any(b["name"] == default_branch for b in branches):
        branches.insert(0, {"name": default_branch, "remote": False})
    return {
        "path": env.filesystem_path,
        "name": env.display_name or env.slug,
        "github_repository": gh_repo,
        "remote_url": (env.repo_url or "").strip() or None,
        "branch": default_branch,
        "branches": branches,
        "head_commit": "",
        "upstream": None,
        "ahead": 0,
        "behind": 0,
        "files": [],
        "history": [],
        "history_has_next": False,
        "history_next_offset": None,
        "total_commits": 0,
    }


class RepositoryReadView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    operation = "list"

    def get(self, request, sandbox_uuid):
        project = _get_accessible_project(request.user, sandbox_uuid)
        req_path = request.query_params.get("path", "/workspace")
        if request.query_params.get("wake") == "1" and getattr(project, "workspace", None):
            from .views import _bind_workspace_runtime_vm, _resolve_and_wake_vm

            try:
                vm = _resolve_and_wake_vm(
                    project.workspace,
                    request.user,
                    vm_uuid=request.query_params.get("vm_uuid"),
                )
                if vm:
                    _bind_workspace_runtime_vm(project, vm)
            except (RuntimeError, TimeoutError) as exc:
                return Response({"error": str(exc)}, status=503)
        if not _has_live_runtime(project):
            if self.operation == "list":
                return Response({"repositories": _db_environment_repositories(getattr(project, "workspace", None))})
            if self.operation == "status":
                fallback = _db_environment_status(getattr(project, "workspace", None), req_path, request.user)
                if fallback is not None:
                    return Response(fallback)
            return _no_vm_response()
        try:
            payload = read_repository(project, self.operation, req_path, request.query_params.get("file", ""), data={"mode": request.query_params.get("mode", "all"), "offset": request.query_params.get("offset", "0"), "head": request.query_params.get("head", "")})
            if self.operation == "list" and isinstance(payload, dict):
                live = list(payload.get("repositories") or [])
                seen = {item.get("path") for item in live if isinstance(item, dict)}
                for env_repo in _db_environment_repositories(getattr(project, "workspace", None)):
                    if env_repo["path"] not in seen:
                        live.append(env_repo)
                        seen.add(env_repo["path"])
                payload = {**payload, "repositories": live}
            return Response(payload)
        except RepositoryUnavailable as error:
            if self.operation == "status":
                fallback = _db_environment_status(getattr(project, "workspace", None), req_path, request.user)
                if fallback is not None:
                    return Response(fallback)
            return Response({"error": str(error), "code": error.code}, status=404)
        except (ValueError, OSError, subprocess.TimeoutExpired):
            return Response({"error": "Git could not read this repository or file. Refresh and try again."}, status=400)
        except Exception:
            logger.exception("Workspace repository read failed")
            return Response({"error": "The workspace is temporarily unavailable."}, status=503)


class RepositoryStatusView(RepositoryReadView):
    operation = "status"


class RepositoryDiffView(RepositoryReadView):
    operation = "diff"


class RepositoryHistoryView(RepositoryReadView):
    operation = "history"


def _requested_account(request):
    data = request.data if isinstance(getattr(request, "data", None), dict) else {}
    return request.query_params.get("account") or data.get("account")


def _get_user_github_token(user, account=None):
    connection = get_github_connection(user, account)
    token = (connection.extra_data or {}).get("access_token") if connection else None
    if not token:
        token = getattr(settings, "GITHUB_TOKEN", None) or os.getenv("GITHUB_TOKEN")
    return token


class SandboxEditorLintView(APIView):
    """Run project-installed linters (ESLint / tsc / Ruff / ShellCheck) for an open editor file."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid):
        import json as _json
        import shlex
        from pathlib import PurePosixPath
        from .services.sandbox_service import SandboxBootstrapService
        from .services.sandbox_session import get_sandbox_manager

        project = _get_accessible_project(request.user, sandbox_uuid)
        if not _has_live_runtime(project):
            return Response({"ok": True, "diagnostics": [], "tools": []})

        raw_file = str(request.query_params.get("file") or "").strip().replace("\\", "/")
        if not raw_file or "\0" in raw_file:
            return Response({"ok": False, "error": "file query parameter is required."}, status=400)
        clean = raw_file.lstrip("/")
        if clean.startswith("workspace/"):
            target_posix = PurePosixPath("/" + clean)
        else:
            target_posix = PurePosixPath("/workspace") / clean
        if ".." in target_posix.parts or ".git" in target_posix.parts:
            return Response({"ok": False, "error": "Invalid file path."}, status=400)

        lint_script = r"""
import json, os, re, shutil, subprocess, sys
from pathlib import Path

target = Path(sys.argv[1]).resolve()
workspace = Path("/workspace").resolve()
if not target.is_relative_to(workspace) or not target.is_file():
    print(json.dumps({"ok": True, "diagnostics": [], "tools": []}))
    sys.exit(0)

extra_paths = [os.path.expanduser("~/.local/bin"), "/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin"]
os.environ["PATH"] = ":".join(extra_paths + [os.environ.get("PATH", "")])

ext = target.suffix.lower()
diagnostics = []
tools = []

def find_up(start, rel):
    cur = start
    for _ in range(10):
        cand = cur / rel
        if cand.exists():
            return cand
        if cur == workspace or cur.parent == cur:
            break
        cur = cur.parent
    return None

def run(cmd, cwd, timeout=12):
    try:
        p = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, timeout=timeout)
        return p.stdout or "", p.stderr or ""
    except Exception:
        return "", ""

if ext in (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"):
    eslint = find_up(target.parent, "node_modules/.bin/eslint")
    if eslint:
        out, _ = run([str(eslint), "--format", "json", "--no-color", str(target)], eslint.parent.parent.parent)
        s = out.find("[")
        e = out.rfind("]")
        if s != -1 and e > s:
            try:
                data = json.loads(out[s:e+1])
                tools.append("eslint")
                for entry in data:
                    for m in entry.get("messages") or []:
                        if not isinstance(m.get("message"), str):
                            continue
                        sl = max(1, int(m.get("line") or 1))
                        sc = max(1, int(m.get("column") or 1))
                        el = max(sl, int(m.get("endLine") or sl))
                        ec = max(sc + 1 if el == sl else 1, int(m.get("endColumn") or sc + 1))
                        diagnostics.append({
                            "startLine": sl, "startColumn": sc, "endLine": el, "endColumn": ec,
                            "severity": "error" if m.get("severity") == 2 else "warning",
                            "message": m["message"], "source": "eslint",
                            "code": m.get("ruleId") or None,
                        })
            except Exception:
                pass
    if ext in (".ts", ".tsx"):
        tsconfig = find_up(target.parent, "tsconfig.json")
        tsc = find_up(tsconfig.parent, "node_modules/.bin/tsc") if tsconfig else None
        if tsconfig and tsc:
            out, err = run([str(tsc), "--noEmit", "--pretty", "false", "-p", str(tsconfig)], tsconfig.parent, timeout=15)
            tools.append("tsc")
            pat = re.compile(r"^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$")
            for line in (out + "\n" + err).splitlines():
                mm = pat.match(line.strip())
                if not mm:
                    continue
                f = (tsconfig.parent / mm.group(1).strip()).resolve()
                if f != target:
                    continue
                ln, col = max(1, int(mm.group(2))), max(1, int(mm.group(3)))
                diagnostics.append({
                    "startLine": ln, "startColumn": col, "endLine": ln, "endColumn": col + 1,
                    "severity": "warning" if mm.group(4) == "warning" else "error",
                    "message": mm.group(6).strip(), "source": "tsc", "code": mm.group(5),
                })
elif ext == ".py":
    ruff = shutil.which("ruff")
    if ruff:
        out, _ = run([ruff, "check", "--output-format", "json", str(target)], target.parent)
        s = out.find("[")
        e = out.rfind("]")
        if s != -1 and e > s:
            try:
                data = json.loads(out[s:e+1])
                tools.append("ruff")
                for item in data:
                    if not isinstance(item.get("message"), str):
                        continue
                    loc = item.get("location") or {}
                    eloc = item.get("end_location") or {}
                    sl = max(1, int(loc.get("row") or 1))
                    sc = max(1, int(loc.get("column") or 1))
                    el = max(sl, int(eloc.get("row") or sl))
                    ec = max(sc + 1 if el == sl else 1, int(eloc.get("column") or sc + 1))
                    code = item.get("code")
                    sev = "error" if (isinstance(code, str) and (code.startswith("E9") or code.startswith("F82") or code == "syntax-error")) else "warning"
                    diagnostics.append({
                        "startLine": sl, "startColumn": sc, "endLine": el, "endColumn": ec,
                        "severity": sev, "message": item["message"], "source": "ruff", "code": code,
                    })
            except Exception:
                pass
elif ext in (".sh", ".bash"):
    sc_bin = shutil.which("shellcheck")
    if sc_bin:
        out, _ = run([sc_bin, "-f", "json", str(target)], target.parent)
        s = out.find("[")
        e = out.rfind("]")
        if s != -1 and e > s:
            try:
                data = json.loads(out[s:e+1])
                tools.append("shellcheck")
                for item in data:
                    if not isinstance(item.get("message"), str):
                        continue
                    sl = max(1, int(item.get("line") or 1))
                    sc = max(1, int(item.get("column") or 1))
                    el = max(sl, int(item.get("endLine") or sl))
                    ec = max(sc + 1 if el == sl else 1, int(item.get("endColumn") or sc + 1))
                    lvl = item.get("level")
                    diagnostics.append({
                        "startLine": sl, "startColumn": sc, "endLine": el, "endColumn": ec,
                        "severity": "error" if lvl == "error" else ("info" if lvl in ("info", "style") else "warning"),
                        "message": item["message"], "source": "shellcheck",
                        "code": f"SC{item['code']}" if item.get("code") else None,
                    })
            except Exception:
                pass

print(json.dumps({"ok": True, "diagnostics": diagnostics[:200], "tools": tools}))
"""
        try:
            filesystem = SandboxBootstrapService.ensure_workspace_sandbox(project.workspace)
            runtime = get_sandbox_manager().get_or_create(filesystem)
            cmd = f"python3 -c {shlex.quote(lint_script)} {shlex.quote(str(target_posix))}"
            process = runtime.exec("bash", "-c", cmd, timeout=20)
            output = "".join(chunk.decode() if isinstance(chunk, bytes) else chunk for chunk in process.stdout)
            process.wait()
            parsed = _json.loads(output.strip()) if output.strip() else {"ok": True, "diagnostics": [], "tools": []}
            return Response(parsed)
        except Exception:
            return Response({"ok": True, "diagnostics": [], "tools": []})


class LocalCloneCredentialsView(APIView):
    """Return the signed-in user's own GitHub/GitLab OAuth token for Desktop local git clone.

    Only returns the user's connected personal OAuth token (never server-wide fallback tokens)
    and verifies the target HTTPS URL matches the provider's host.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        from urllib.parse import urlsplit

        provider = str(request.data.get("provider") or "").strip().lower()
        repo_url = str(request.data.get("repo_url") or "").strip()
        if provider not in ("github", "gitlab"):
            return Response({"error": "provider must be 'github' or 'gitlab'."}, status=400)

        parsed = urlsplit(repo_url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            return Response({"error": "repo_url must be a clean HTTPS repository URL."}, status=400)

        if provider == "github":
            if parsed.hostname.lower() != "github.com":
                return Response({"error": "repo_url host does not match GitHub."}, status=400)
            connection = get_github_connection(request.user, _requested_account(request))
            token = str((connection.extra_data or {}).get("access_token") or "").strip() if connection else ""
            if not token:
                return Response(
                    {"connected": False},
                    headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
                )
            return Response(
                {"connected": True, "username": "x-access-token", "token": token},
                headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
            )

        from authentication.gitlab_connection import _gitlab_config, fresh_gitlab_token, get_gitlab_connection

        gitlab_base, _, _ = _gitlab_config()
        allowed_host = (urlsplit(gitlab_base).hostname or "gitlab.com").lower()
        if parsed.hostname.lower() != allowed_host:
            return Response({"error": "repo_url host does not match configured GitLab."}, status=400)
        connection = get_gitlab_connection(request.user)
        token = str(fresh_gitlab_token(connection) or "").strip() if connection else ""
        if not token:
            return Response(
                {"connected": False},
                headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
            )
        return Response(
            {"connected": True, "username": "oauth2", "token": token},
            headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
        )


class RepositoryWriteView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    operation = "commit"

    def post(self, request, sandbox_uuid):
        project = _get_accessible_project(request.user, sandbox_uuid)
        if not _has_running_vm(project):
            return _no_vm_response()
        fetch_flag = request.data.get("fetch") is True
        data = {"message": request.data.get("message"), "branch": request.data.get("branch"), "create": request.data.get("create") is True,
                "files": request.data.get("files"), "all": request.data.get("all") is True, "staged_only": request.data.get("staged_only") is True,
                "author": request.user.get_full_name() or request.user.username, "email": request.user.email}
        if fetch_flag:
            data["fetch"] = True
        if self.operation == "push" or fetch_flag:
            token = _get_user_github_token(request.user, _requested_account(request))
            if token:
                data["token"] = token
        try:
            return Response(read_repository(project, self.operation, request.data.get("path", "/workspace"), data=data))
        except RepositoryUnavailable as error:
            return Response({"error": str(error), "code": error.code}, status=404)
        except ValueError as error:
            return Response({"error": str(error)}, status=400)
        except (OSError, subprocess.TimeoutExpired):
            return Response({"error": "Git could not complete this operation. Refresh and try again."}, status=400)
        except Exception:
            logger.exception("Workspace Git operation failed")
            return Response({"error": "The workspace is temporarily unavailable."}, status=503)


class RepositorySwitchView(RepositoryWriteView):
    operation = "switch"


class RepositoryWorktreeView(APIView):
    """Pick the branch a single chat works on, without touching the project folder or other chats.

    The URL sandbox only proves workspace access; the chat's own project decides which repository is used.
    """
    permission_classes = [permissions.IsAuthenticated]

    def _context(self, request, sandbox_uuid):
        from chat.models import Conversation
        from .services.sandbox_service import SandboxBootstrapService

        access = _get_accessible_project(request.user, sandbox_uuid)
        if not _has_running_vm(access):
            return None, None, _no_vm_response()
        conversation_id = request.data.get("conversation_id") or request.query_params.get("conversation_id")
        conversation = None
        try:
            if conversation_id:
                conversation = Conversation.objects.filter(pk=conversation_id).filter(
                    models.Q(user=request.user) | models.Q(workspace__memberships__user=request.user)
                ).distinct().first()
        except (ValueError, DjangoValidationError):
            conversation = None
        project = SandboxBootstrapService.conversation_project(conversation) if conversation else None
        if not project or project.workspace_id != access.workspace_id:
            return None, None, Response({"error": "Start the chat in this project before choosing its branch."}, status=404)
        requested = request.data.get("path") or request.query_params.get("path")
        if requested and str(requested).rstrip("/") != conversation_worktree.project_repository_path(project):
            return None, None, Response({"error": "This chat works in a different project."}, status=400)
        return project, conversation, None

    def _run(self, request, sandbox_uuid, action):
        project, conversation, failure = self._context(request, sandbox_uuid)
        if failure:
            return failure
        if getattr(project, "runtime_kind", "cloud") == "local":
            return Response(
                {"error": "Local computer repositories are managed locally by the Desktop app.", "code": "local_project_runtime"},
                status=400,
            )
        try:
            return Response(action(project, conversation))
        except RepositoryUnavailable as error:
            return Response({"error": str(error), "code": error.code}, status=404)
        except ValueError as error:
            return Response({"error": str(error)}, status=400)
        except (OSError, subprocess.TimeoutExpired):
            return Response({"error": "Git could not complete this operation. Refresh and try again."}, status=400)
        except Exception:
            logger.exception("Chat worktree operation failed")
            return Response({"error": "The workspace is temporarily unavailable."}, status=503)

    def get(self, request, sandbox_uuid):
        return self._run(request, sandbox_uuid, conversation_worktree.checkout_status)

    def post(self, request, sandbox_uuid):
        if "worktree_path" in request.data and not request.data.get("branch"):
            worktree_path = request.data.get("worktree_path") or ""
            if not isinstance(worktree_path, str):
                return Response({"error": "Choose a valid worktree path."}, status=400)
            return self._run(
                request,
                sandbox_uuid,
                lambda project, conversation: conversation_worktree.select_worktree(
                    project, conversation, worktree_path
                ),
            )
        branch = request.data.get("branch")
        if not isinstance(branch, str) or not branch:
            return Response({"error": "Choose a valid branch name."}, status=400)
        token = _get_user_github_token(request.user, _requested_account(request)) if request.data.get("fetch") is True else None
        return self._run(request, sandbox_uuid, lambda project, conversation: conversation_worktree.attach_branch(
            project, conversation, branch, create=request.data.get("create") is True, fetch=request.data.get("fetch") is True, token=token))

    def delete(self, request, sandbox_uuid):
        return self._run(request, sandbox_uuid, conversation_worktree.detach)


class RepositoryWorktreesView(APIView):
    """List, create, and remove first-class named Git worktrees for a project."""

    permission_classes = [permissions.IsAuthenticated]

    def _resolve_project(self, request, sandbox_uuid):
        from .models import Sandbox

        access = _get_accessible_project(request.user, sandbox_uuid)
        req_path = (request.data.get("path") if isinstance(request.data, dict) else None) or request.query_params.get("path") or ""
        cleaned = str(req_path).rstrip("/")
        if cleaned and cleaned != "/workspace" and access.filesystem_path.rstrip("/") != cleaned:
            matched = Sandbox.objects.filter(
                workspace_id=access.workspace_id,
                filesystem_path=cleaned,
            ).first()
            if matched:
                return matched
        return access

    def _resolve_conversation(self, request, project):
        from chat.models import Conversation

        conv_id = request.data.get("conversation_id") if isinstance(request.data, dict) else None
        if not conv_id:
            return None
        try:
            return Conversation.objects.filter(pk=conv_id, workspace_id=project.workspace_id).filter(
                models.Q(user=request.user) | models.Q(workspace__memberships__user=request.user)
            ).distinct().first()
        except (ValueError, DjangoValidationError):
            return None

    def get(self, request, sandbox_uuid):
        project = self._resolve_project(request, sandbox_uuid)
        if getattr(project, "runtime_kind", "cloud") == "local":
            return Response(
                {"error": "Local computer repositories are managed locally by the Desktop app.", "code": "local_project_runtime"},
                status=400,
            )
        repo_path = conversation_worktree.project_repository_path(project)
        if not _has_live_runtime(project):
            fallback = _db_environment_status(project.workspace, repo_path, request.user)
            if fallback:
                return Response({
                    "worktrees": [{
                        "path": repo_path,
                        "name": repo_path.rsplit("/", 1)[-1] or project.slug,
                        "branch": fallback.get("branch") or "main",
                        "head": "",
                        "is_main": True,
                        "dirty_count": 0,
                        "locked": False,
                        "prunable": False,
                        "conversation_count": 0,
                    }],
                    "branches": fallback.get("branches") or [],
                    "repository_path": repo_path,
                    "offline": True,
                })
            return _no_vm_response()
        try:
            return Response(conversation_worktree.list_worktrees(project))
        except RepositoryUnavailable as error:
            return Response({"error": str(error), "code": error.code}, status=404)
        except ValueError as error:
            return Response({"error": str(error)}, status=400)
        except (OSError, subprocess.TimeoutExpired):
            return Response({"error": "Git could not list worktrees. Refresh and try again."}, status=400)
        except Exception:
            logger.exception("Listing worktrees failed")
            return Response({"error": "The workspace is temporarily unavailable."}, status=503)

    def post(self, request, sandbox_uuid):
        project = self._resolve_project(request, sandbox_uuid)
        if getattr(project, "runtime_kind", "cloud") == "local":
            return Response(
                {"error": "Local computer repositories are managed locally by the Desktop app.", "code": "local_project_runtime"},
                status=400,
            )
        if not _has_running_vm(project):
            return _no_vm_response()
        branch = request.data.get("branch")
        if not isinstance(branch, str) or not branch.strip():
            return Response({"error": "Choose a valid branch name."}, status=400)
        name = request.data.get("name") or ""
        base_branch = request.data.get("base_branch") or ""
        create_branch = request.data.get("create_branch", True) is not False
        fetch = request.data.get("fetch") is True
        token = _get_user_github_token(request.user, _requested_account(request)) if fetch else None
        conversation = self._resolve_conversation(request, project)
        try:
            result = conversation_worktree.create_worktree(
                project,
                branch=branch.strip(),
                name=str(name).strip() if isinstance(name, str) else "",
                base_branch=str(base_branch).strip() if isinstance(base_branch, str) else "",
                create_branch=create_branch,
                fetch=fetch,
                token=token,
                conversation=conversation,
            )
            return Response(result, status=201)
        except RepositoryUnavailable as error:
            return Response({"error": str(error), "code": error.code}, status=404)
        except ValueError as error:
            return Response({"error": str(error)}, status=400)
        except (OSError, subprocess.TimeoutExpired):
            return Response({"error": "Git could not create the worktree. Refresh and try again."}, status=400)
        except Exception:
            logger.exception("Creating worktree failed")
            return Response({"error": "The workspace is temporarily unavailable."}, status=503)

    def delete(self, request, sandbox_uuid):
        project = self._resolve_project(request, sandbox_uuid)
        if getattr(project, "runtime_kind", "cloud") == "local":
            return Response(
                {"error": "Local computer repositories are managed locally by the Desktop app.", "code": "local_project_runtime"},
                status=400,
            )
        if not _has_running_vm(project):
            return _no_vm_response()
        worktree_path = (
            (request.data.get("worktree_path") if isinstance(request.data, dict) else None)
            or request.query_params.get("worktree_path")
            or ""
        )
        force = (
            (request.data.get("force") is True if isinstance(request.data, dict) else False)
            or request.query_params.get("force") in ("1", "true", "True")
        )
        if not isinstance(worktree_path, str) or not worktree_path.strip():
            return Response({"error": "Choose a worktree to remove."}, status=400)
        try:
            result = conversation_worktree.remove_worktree(project, worktree_path.strip(), force=force)
            return Response(result)
        except RepositoryUnavailable as error:
            return Response({"error": str(error), "code": error.code}, status=404)
        except ValueError as error:
            return Response({"error": str(error)}, status=400)
        except (OSError, subprocess.TimeoutExpired):
            return Response({"error": "Git could not remove the worktree. Refresh and try again."}, status=400)
        except Exception:
            logger.exception("Removing worktree failed")
            return Response({"error": "The workspace is temporarily unavailable."}, status=503)


class RepositoryPushView(RepositoryWriteView):
    operation = "push"


class RepositoryStageView(RepositoryWriteView):
    operation = "stage"


class RepositoryUnstageView(RepositoryWriteView):
    operation = "unstage"


# Every pull request request needs owner/repo, and reading it means a round trip to the workspace VM.
# The list page alone fires several of these at once, so remember the answer briefly.
_GITHUB_REPO_CACHE_KEY = "sandbox:github-repo:{project}:{path}"
_GITHUB_REPO_CACHE_SECONDS = 120
_GITHUB_REPO_SLUG_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def _get_github_repo_context(user, sandbox_uuid, request):
    project = _get_accessible_project(user, sandbox_uuid)
    if request.method == "GET":
        explicit_repo = (request.query_params.get("repo") or "").strip()
        if explicit_repo:
            if not _GITHUB_REPO_SLUG_RE.fullmatch(explicit_repo) or ".." in explicit_repo:
                return None, None, Response({"error": "Invalid GitHub repository slug."}, status=400)
            token = _get_user_github_token(user)
            headers = {"Accept": "application/vnd.github+json"}
            if token:
                headers["Authorization"] = f"Bearer {token}"
            return explicit_repo, headers, None
    req_path = request.query_params.get("path")
    if not req_path and hasattr(request, "data") and isinstance(request.data, dict):
        req_path = request.data.get("path")
    req_path = req_path or "/workspace"
    repo = None
    cache_key = _GITHUB_REPO_CACHE_KEY.format(project=project.uuid, path=req_path)
    cached_repo = cache.get(cache_key)
    if cached_repo:
        repo = cached_repo
    elif _has_live_runtime(project):
        try:
            # "describe" only reads the origin remote; "status" would also run git status/log/rev-list.
            repository = read_repository(project, "describe", req_path)
            repo = repository.get("github_repository")
            if repo:
                cache.set(cache_key, repo, _GITHUB_REPO_CACHE_SECONDS)
        except RepositoryUnavailable:
            repo = _db_github_repo_for_path(getattr(project, "workspace", None), req_path)
            if not repo:
                return None, None, Response({"error": "Repository unavailable.", "code": RepositoryUnavailable.code}, status=404)
        except (ValueError, OSError, subprocess.TimeoutExpired):
            repo = _db_github_repo_for_path(getattr(project, "workspace", None), req_path)
            if not repo:
                return None, None, Response({"error": "Choose a Git repository in this workspace."}, status=400)
        except Exception:
            repo = _db_github_repo_for_path(getattr(project, "workspace", None), req_path)
            if not repo:
                return None, None, Response({"error": "The workspace is temporarily unavailable."}, status=503)
    else:
        repo = _db_github_repo_for_path(getattr(project, "workspace", None), req_path)
        if not repo:
            return None, None, _no_vm_response()
    if not repo:
        return None, None, None
    token = _get_user_github_token(user)
    headers = {"Accept": "application/vnd.github+json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return repo, headers, None


def _handle_github_error(response, default_404="Repository unavailable. For private repositories, sign in with a GitHub account that has access."):
    message = "GitHub is temporarily unavailable. Try again later."
    if response.status_code == 404:
        message = default_404
    elif response.status_code == 401:
        message = "Your GitHub connection has expired. Sign in with GitHub again."
    elif response.status_code in (403, 429):
        message = "GitHub denied access or its request limit was reached. Try again later."
    return Response({"error": message}, status=502)


class RepositoryPullRequestsView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_requests": [], "has_next": False})
        state = request.query_params.get("state", "open")
        try:
            page = int(request.query_params.get("page", "1"))
        except (ValueError, TypeError):
            page = 0
        try:
            per_page = int(request.query_params.get("per_page", "30"))
        except (ValueError, TypeError):
            per_page = 30
        per_page = max(1, min(per_page, 100))
        if state not in ("open", "closed") or not 1 <= page <= 100:
            return Response({"error": "Invalid pull request filter."}, status=400)
        try:
            response = requests.get(
                f"https://api.github.com/repos/{repo}/pulls",
                headers=headers,
                params={"state": state, "page": page, "per_page": per_page, "sort": "updated", "direction": "desc"},
                timeout=15,
                allow_redirects=False,
            )
            if response.status_code != 200:
                return _handle_github_error(response)
            pulls = []
            for item in response.json():
                author_user = item.get("user") or {}
                raw_labels = item.get("labels") or []
                labels = [
                    {
                        "name": label["name"],
                        "color": label.get("color", "666666"),
                        "description": label.get("description") or "",
                    }
                    for label in raw_labels
                    if isinstance(label, dict) and "name" in label
                ]
                raw_assignees = item.get("assignees") or []
                assignees = [
                    {
                        "login": a["login"],
                        "avatar_url": a.get("avatar_url") or "",
                    }
                    for a in raw_assignees
                    if isinstance(a, dict) and "login" in a
                ]
                head_data = item.get("head") or {}
                base_data = item.get("base") or {}
                pulls.append({
                    "number": item["number"],
                    "title": item["title"],
                    "url": f"https://github.com/{repo}/pull/{item['number']}",
                    "state": "merged" if item.get("merged_at") else "draft" if item.get("draft") and item["state"] == "open" else item["state"],
                    "draft": bool(item.get("draft")),
                    "author": author_user.get("login", ""),
                    "author_avatar": author_user.get("avatar_url", ""),
                    "created_at": item.get("created_at"),
                    "updated_at": item.get("updated_at"),
                    "closed_at": item.get("closed_at"),
                    "merged_at": item.get("merged_at"),
                    "head": head_data.get("ref", ""),
                    "head_sha": head_data.get("sha", ""),
                    "base": base_data.get("ref", ""),
                    "base_sha": base_data.get("sha", ""),
                    "body": item.get("body") or "",
                    "labels": labels,
                    "assignees": assignees,
                    "comments": item.get("comments", 0),
                })
            return Response({"repository": repo, "pull_requests": pulls, "has_next": "next" in response.links})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull requests could not be loaded from GitHub. Try again."}, status=502)

    def post(self, request, sandbox_uuid):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to create a pull request."}, status=401)
        title = str(request.data.get("title") or "").strip()
        head = str(request.data.get("head") or "").strip()
        base = str(request.data.get("base") or "").strip()
        body = str(request.data.get("body") or "")
        draft = bool(request.data.get("draft"))
        if not title or not head:
            return Response({"error": "Pull request title and head branch are required."}, status=400)
        try:
            if not base:
                repo_resp = requests.get(f"https://api.github.com/repos/{repo}", headers=headers, timeout=10)
                if repo_resp.status_code == 200:
                    base = repo_resp.json().get("default_branch") or "main"
                else:
                    base = "main"
            response = requests.post(
                f"https://api.github.com/repos/{repo}/pulls",
                headers=headers,
                json={"title": title, "head": head, "base": base, "body": body, "draft": draft},
                timeout=15,
            )
            if response.status_code not in (200, 201):
                try:
                    err_json = response.json()
                    errors = err_json.get("errors") or []
                    first_err = errors[0].get("message") if errors and isinstance(errors[0], dict) else None
                    msg = first_err or err_json.get("message") or "Could not create pull request on GitHub."
                except ValueError:
                    msg = "Could not create pull request on GitHub."
                return Response({"error": msg}, status=400 if response.status_code == 422 else 502)
            item = response.json()
            author_user = item.get("user") or {}
            head_data = item.get("head") or {}
            base_data = item.get("base") or {}
            pull_data = {
                "number": item["number"],
                "title": item["title"],
                "url": item.get("html_url") or f"https://github.com/{repo}/pull/{item['number']}",
                "state": "draft" if item.get("draft") else item.get("state", "open"),
                "draft": bool(item.get("draft")),
                "author": author_user.get("login", ""),
                "author_avatar": author_user.get("avatar_url", ""),
                "created_at": item.get("created_at"),
                "updated_at": item.get("updated_at"),
                "head": head_data.get("ref", head),
                "base": base_data.get("ref", base),
                "body": item.get("body") or "",
            }
            return Response({"repository": repo, "pull_request": pull_data}, status=201)
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request could not be created on GitHub. Try again."}, status=502)


class RepositoryPullRequestCountsView(APIView):
    """Open and closed (incl. merged) pull request totals, for the filter badges."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "counts": {"open": 0, "closed": 0}})
        counts = {}
        try:
            for state in ("open", "closed"):
                response = requests.get(
                    "https://api.github.com/search/issues",
                    headers=headers,
                    params={"q": f"repo:{repo} is:pr is:{state}", "per_page": 1},
                    timeout=15,
                    allow_redirects=False,
                )
                if response.status_code != 200:
                    return _handle_github_error(response)
                counts[state] = int(response.json().get("total_count", 0))
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request counts could not be loaded from GitHub. Try again."}, status=502)
        return Response({"repository": repo, "counts": counts})


_PR_STATUS_MAX = 50
_CHECK_ROLLUP_STATES = {
    "SUCCESS": "success",
    "FAILURE": "failure",
    "ERROR": "failure",
    "PENDING": "pending",
    "EXPECTED": "pending",
}
_REVIEW_DECISIONS = {
    "APPROVED": "approved",
    "CHANGES_REQUESTED": "changes_requested",
    "REVIEW_REQUIRED": "review_required",
}


def _parse_pull_numbers(raw: str) -> list[int] | None:
    numbers: list[int] = []
    for part in (raw or "").split(","):
        part = part.strip()
        if not part:
            continue
        if not part.isdigit():
            return None
        value = int(part)
        if value <= 0:
            return None
        if value not in numbers:
            numbers.append(value)
    return numbers[:_PR_STATUS_MAX]


class RepositoryPullRequestStatusesView(APIView):
    """CI rollup, review decision and conflict state for a batch of pull requests.

    The REST list endpoint carries none of these, so the list page asks for them
    separately in one GraphQL round-trip. Missing data comes back as null so the
    UI can simply hide the badge.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid):
        numbers = _parse_pull_numbers(request.query_params.get("numbers", ""))
        if numbers is None:
            return Response({"error": "Invalid pull request numbers."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        # GraphQL needs an authenticated token; anonymous callers just get no badges.
        if not repo or not numbers or "Authorization" not in headers or "/" not in repo:
            return Response({"repository": repo, "statuses": {}})
        owner, name = repo.split("/", 1)
        fields = (
            "number reviewDecision mergeable "
            "commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }"
        )
        selections = " ".join(f"pr{number}: pullRequest(number: {number}) {{ {fields} }}" for number in numbers)
        query = f"query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ {selections} }} }}"
        try:
            response = requests.post(
                "https://api.github.com/graphql",
                headers=headers,
                json={"query": query, "variables": {"owner": owner, "name": name}},
                timeout=15,
                allow_redirects=False,
            )
            if response.status_code != 200:
                return _handle_github_error(response)
            payload = response.json()
            repository = (payload.get("data") or {}).get("repository") or {}
            statuses: dict[str, dict] = {}
            for number in numbers:
                node = repository.get(f"pr{number}")
                if not isinstance(node, dict):
                    continue
                commit_nodes = ((node.get("commits") or {}).get("nodes") or [])
                rollup = None
                if commit_nodes and isinstance(commit_nodes[-1], dict):
                    rollup = ((commit_nodes[-1].get("commit") or {}).get("statusCheckRollup") or {}).get("state")
                mergeable = node.get("mergeable")
                statuses[str(number)] = {
                    "checks": _CHECK_ROLLUP_STATES.get(rollup or ""),
                    "review": _REVIEW_DECISIONS.get(node.get("reviewDecision") or ""),
                    "conflicts": True if mergeable == "CONFLICTING" else False if mergeable == "MERGEABLE" else None,
                }
            return Response({"repository": repo, "statuses": statuses})
        except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
            return Response({"error": "Pull request statuses could not be loaded from GitHub."}, status=502)


def _extract_github_error_message(response, fallback: str) -> str:
    try:
        err_json = response.json()
        if isinstance(err_json, dict):
            errors = err_json.get("errors") or []
            for err in errors:
                if isinstance(err, dict) and err.get("message"):
                    return str(err["message"])
                if isinstance(err, str) and err.strip():
                    return err.strip()
            if err_json.get("message"):
                return str(err_json["message"])
    except ValueError:
        pass
    return fallback


def _serialize_pr_detail(repo: str, item: dict) -> dict:
    author_user = item.get("user") or {}
    raw_labels = item.get("labels") or []
    labels = [
        {
            "name": label["name"],
            "color": label.get("color", "666666"),
            "description": label.get("description") or "",
        }
        for label in raw_labels
        if isinstance(label, dict) and "name" in label
    ]
    raw_assignees = item.get("assignees") or []
    assignees = [
        {
            "login": a["login"],
            "avatar_url": a.get("avatar_url") or "",
        }
        for a in raw_assignees
        if isinstance(a, dict) and "login" in a
    ]
    raw_reviewers = item.get("requested_reviewers") or []
    requested_reviewers = [
        {
            "login": r["login"],
            "avatar_url": r.get("avatar_url") or "",
        }
        for r in raw_reviewers
        if isinstance(r, dict) and "login" in r
    ]
    raw_milestone = item.get("milestone")
    milestone = None
    if isinstance(raw_milestone, dict) and raw_milestone.get("title"):
        milestone = {
            "title": raw_milestone.get("title", ""),
            "state": raw_milestone.get("state", "open"),
            "due_on": raw_milestone.get("due_on"),
        }
    head_data = item.get("head") or {}
    base_data = item.get("base") or {}
    return {
        "number": item["number"],
        "node_id": item.get("node_id") or "",
        "title": item["title"],
        "url": f"https://github.com/{repo}/pull/{item['number']}",
        "state": "merged" if item.get("merged_at") else "draft" if item.get("draft") and item["state"] == "open" else item["state"],
        "draft": bool(item.get("draft")),
        "author": author_user.get("login", ""),
        "author_avatar": author_user.get("avatar_url", ""),
        "created_at": item.get("created_at"),
        "updated_at": item.get("updated_at"),
        "closed_at": item.get("closed_at"),
        "merged_at": item.get("merged_at"),
        "head": head_data.get("ref", ""),
        "head_sha": head_data.get("sha", ""),
        "base": base_data.get("ref", ""),
        "base_sha": base_data.get("sha", ""),
        "body": item.get("body") or "",
        "labels": labels,
        "assignees": assignees,
        "requested_reviewers": requested_reviewers,
        "milestone": milestone,
        "commits_count": item.get("commits", 0),
        "additions": item.get("additions", 0),
        "deletions": item.get("deletions", 0),
        "changed_files": item.get("changed_files", 0),
        "comments_count": item.get("comments", 0),
        "review_comments_count": item.get("review_comments", 0),
        "mergeable": item.get("mergeable"),
        "mergeable_state": item.get("mergeable_state"),
    }


class RepositoryPullRequestDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def _resolve_pull_number(self, request, pull_number):
        if pull_number is None:
            try:
                pull_number = int(request.query_params.get("pull_number") or request.query_params.get("number") or 0)
            except (ValueError, TypeError):
                pull_number = 0
        return pull_number

    def get(self, request, sandbox_uuid, pull_number=None):
        pull_number = self._resolve_pull_number(request, pull_number)
        if not pull_number:
            return Response({"error": "Pull request number is required."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_request": None})
        try:
            response = requests.get(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                headers=headers,
                timeout=15,
                allow_redirects=False,
            )
            if response.status_code != 200:
                return _handle_github_error(response, "Pull request not found.")
            item = response.json()
            return Response({"repository": repo, "pull_request": _serialize_pr_detail(repo, item)})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request details could not be loaded from GitHub. Try again."}, status=502)

    def patch(self, request, sandbox_uuid, pull_number=None):
        pull_number = self._resolve_pull_number(request, pull_number)
        if not pull_number:
            return Response({"error": "Pull request number is required."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to update a pull request."}, status=401)

        data = request.data if isinstance(request.data, dict) else {}
        patch_payload = {}
        if "title" in data:
            title = str(data.get("title") or "").strip()
            if not title:
                return Response({"error": "Pull request title cannot be empty."}, status=400)
            patch_payload["title"] = title
        if "body" in data:
            patch_payload["body"] = str(data.get("body") or "")
        if "state" in data:
            next_state = str(data.get("state") or "").strip().lower()
            if next_state not in ("open", "closed"):
                return Response({"error": "Invalid pull request state."}, status=400)
            patch_payload["state"] = next_state
        if "base" in data:
            base = str(data.get("base") or "").strip()
            if base:
                patch_payload["base"] = base

        has_draft_toggle = "draft" in data and isinstance(data.get("draft"), bool)
        if not patch_payload and not has_draft_toggle:
            return Response({"error": "No pull request fields provided to update."}, status=400)

        try:
            item = None
            if patch_payload:
                response = requests.patch(
                    f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                    headers=headers,
                    json=patch_payload,
                    timeout=15,
                    allow_redirects=False,
                )
                if response.status_code != 200:
                    if response.status_code == 422:
                        msg = _extract_github_error_message(response, "Could not update pull request on GitHub.")
                        return Response({"error": msg}, status=400)
                    return _handle_github_error(response, "Pull request not found.")
                item = response.json()

            if has_draft_toggle:
                want_draft = bool(data.get("draft"))
                if item is None:
                    pr_res = requests.get(
                        f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                        headers=headers,
                        timeout=15,
                        allow_redirects=False,
                    )
                    if pr_res.status_code != 200:
                        return _handle_github_error(pr_res, "Pull request not found.")
                    item = pr_res.json()
                node_id = item.get("node_id")
                if node_id and bool(item.get("draft")) != want_draft:
                    mutation = (
                        "mutation($id: ID!) { convertPullRequestToDraft(input: {pullRequestId: $id}) { pullRequest { isDraft } } }"
                        if want_draft
                        else "mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }"
                    )
                    gql_res = requests.post(
                        "https://api.github.com/graphql",
                        headers=headers,
                        json={"query": mutation, "variables": {"id": node_id}},
                        timeout=15,
                        allow_redirects=False,
                    )
                    if gql_res.status_code == 200:
                        gql_json = gql_res.json()
                        if isinstance(gql_json, dict) and gql_json.get("errors"):
                            first_err = gql_json["errors"][0]
                            msg = first_err.get("message") if isinstance(first_err, dict) else "Could not toggle draft status."
                            return Response({"error": msg or "Could not toggle draft status."}, status=400)
                        refreshed = requests.get(
                            f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                            headers=headers,
                            timeout=15,
                            allow_redirects=False,
                        )
                        if refreshed.status_code == 200:
                            item = refreshed.json()
                        else:
                            item["draft"] = want_draft

            return Response({"repository": repo, "pull_request": _serialize_pr_detail(repo, item)})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request could not be updated on GitHub. Try again."}, status=502)


class RepositoryPullRequestMergeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, sandbox_uuid, pull_number):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to merge a pull request."}, status=401)

        data = request.data if isinstance(request.data, dict) else {}
        merge_method = str(data.get("merge_method") or "merge").strip().lower()
        if merge_method not in ("merge", "squash", "rebase"):
            return Response({"error": "Invalid merge method. Choose merge, squash, or rebase."}, status=400)

        payload: dict = {"merge_method": merge_method}
        commit_title = str(data.get("commit_title") or "").strip()
        commit_message = str(data.get("commit_message") or "")
        sha = str(data.get("sha") or "").strip()
        if commit_title:
            payload["commit_title"] = commit_title
        if "commit_message" in data:
            payload["commit_message"] = commit_message
        if sha:
            payload["sha"] = sha

        delete_branch = bool(data.get("delete_branch"))
        head_branch = str(data.get("head") or "").strip()
        base_branch = str(data.get("base") or "").strip()

        try:
            if delete_branch and not head_branch:
                pr_res = requests.get(
                    f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                    headers=headers,
                    timeout=10,
                    allow_redirects=False,
                )
                if pr_res.status_code == 200:
                    pr_json = pr_res.json()
                    head_branch = ((pr_json.get("head") or {}).get("ref") or "").strip()
                    base_branch = base_branch or ((pr_json.get("base") or {}).get("ref") or "").strip()

            response = requests.put(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}/merge",
                headers=headers,
                json=payload,
                timeout=20,
                allow_redirects=False,
            )
            if response.status_code != 200:
                if response.status_code in (405, 409, 422):
                    msg = _extract_github_error_message(
                        response,
                        "Pull request cannot be merged. Resolve conflicts or failing status checks first.",
                    )
                    return Response({"error": msg}, status=400)
                return _handle_github_error(response, "Pull request not found.")

            merge_data = response.json() if response.content else {}
            branch_deleted = False
            if (
                delete_branch
                and head_branch
                and head_branch not in ("main", "master", base_branch)
            ):
                del_res = requests.delete(
                    f"https://api.github.com/repos/{repo}/git/refs/heads/{quote(head_branch, safe='/')}",
                    headers=headers,
                    timeout=10,
                    allow_redirects=False,
                )
                branch_deleted = del_res.status_code in (200, 204)

            # Auto-close linked workspace Issues pointing to this PR
            closed_issues: list[int] = []
            try:
                from issues.models import Issue
                from .models import Sandbox

                project = _get_accessible_project(request.user, sandbox_uuid)
                ws = getattr(project, "workspace", None)
                env_qs = (
                    Sandbox.objects.filter(workspace=ws, repo_full_name__iexact=repo)
                    if ws
                    else Sandbox.objects.filter(pk=project.pk)
                )
                cond = models.Q(pr_number=pull_number)
                if head_branch:
                    cond |= models.Q(branch=head_branch)
                open_linked = Issue.objects.filter(
                    sandbox__in=env_qs,
                    status__in=Issue.OPEN_STATUSES,
                ).filter(cond)
                now = timezone.now()
                for linked_issue in open_linked:
                    linked_issue.status = Issue.STATUS_DONE
                    linked_issue.closed_at = linked_issue.closed_at or now
                    if not linked_issue.pr_number:
                        linked_issue.pr_number = pull_number
                    if not linked_issue.pr_url:
                        linked_issue.pr_url = f"https://github.com/{repo}/pull/{pull_number}"
                    linked_issue.save(update_fields=["status", "closed_at", "pr_number", "pr_url", "updated_at"])
                    closed_issues.append(linked_issue.number)
            except Exception:
                logger.warning("Failed to auto-close linked issues after PR merge", exc_info=True)

            return Response({
                "repository": repo,
                "merged": bool(merge_data.get("merged", True)),
                "sha": merge_data.get("sha") or "",
                "message": merge_data.get("message") or "Pull request merged.",
                "branch_deleted": branch_deleted,
                "closed_issues": closed_issues,
            })
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request could not be merged on GitHub. Try again."}, status=502)


class RepositoryPullRequestFilesView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid, pull_number=None):
        if pull_number is None:
            try:
                pull_number = int(request.query_params.get("pull_number") or request.query_params.get("number") or 0)
            except (ValueError, TypeError):
                pull_number = 0
        if not pull_number:
            return Response({"error": "Pull request number is required."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_number": pull_number, "files": []})
        try:
            response = requests.get(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}/files",
                headers=headers,
                params={"per_page": 100},
                timeout=15,
                allow_redirects=False,
            )
            if response.status_code != 200:
                return _handle_github_error(response, "Pull request files not found.")
            raw_files = response.json() if isinstance(response.json(), list) else []
            files = [
                {
                    "sha": f.get("sha", ""),
                    "filename": f.get("filename", ""),
                    "status": f.get("status", "modified"),
                    "additions": f.get("additions", 0),
                    "deletions": f.get("deletions", 0),
                    "changes": f.get("changes", 0),
                    "patch": f.get("patch") or "",
                    "previous_filename": f.get("previous_filename"),
                }
                for f in raw_files
                if isinstance(f, dict)
            ]
            return Response({"repository": repo, "pull_number": pull_number, "files": files})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request files could not be loaded from GitHub. Try again."}, status=502)


class RepositoryPullRequestCommitsView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid, pull_number=None):
        if pull_number is None:
            try:
                pull_number = int(request.query_params.get("pull_number") or request.query_params.get("number") or 0)
            except (ValueError, TypeError):
                pull_number = 0
        if not pull_number:
            return Response({"error": "Pull request number is required."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_number": pull_number, "commits": []})
        try:
            response = requests.get(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}/commits",
                headers=headers,
                params={"per_page": 100},
                timeout=15,
                allow_redirects=False,
            )
            if response.status_code != 200:
                return _handle_github_error(response, "Pull request commits not found.")
            raw_commits = response.json() if isinstance(response.json(), list) else []
            commits = [
                {
                    "sha": c.get("sha", ""),
                    "short_sha": (c.get("sha") or "")[:7],
                    "message": ((c.get("commit") or {}).get("message") or "").strip(),
                    "author_name": ((c.get("commit") or {}).get("author") or {}).get("name", ""),
                    "author_login": (c.get("author") or {}).get("login", ""),
                    "author_avatar": (c.get("author") or {}).get("avatar_url", ""),
                    "date": ((c.get("commit") or {}).get("author") or {}).get("date", ""),
                    "url": c.get("html_url") or "",
                }
                for c in raw_commits
                if isinstance(c, dict)
            ]
            return Response({"repository": repo, "pull_number": pull_number, "commits": commits})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request commits could not be loaded from GitHub. Try again."}, status=502)


class RepositoryPullRequestCommentsView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def _resolve_pull_number(self, request, pull_number):
        if pull_number is None:
            try:
                pull_number = int(request.query_params.get("pull_number") or request.query_params.get("number") or 0)
            except (ValueError, TypeError):
                pull_number = 0
        return pull_number

    def get(self, request, sandbox_uuid, pull_number=None):
        pull_number = self._resolve_pull_number(request, pull_number)
        if not pull_number:
            return Response({"error": "Pull request number is required."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_number": pull_number, "comments": []})
        try:
            # Fetch both issue comments and review comments
            comments = []
            issue_res = requests.get(
                f"https://api.github.com/repos/{repo}/issues/{pull_number}/comments",
                headers=headers,
                params={"per_page": 100},
                timeout=15,
                allow_redirects=False,
            )
            if issue_res.status_code == 200 and isinstance(issue_res.json(), list):
                for c in issue_res.json():
                    if isinstance(c, dict):
                        comments.append({
                            "id": c.get("id"),
                            "url": c.get("html_url") or "",
                            "author": (c.get("user") or {}).get("login", ""),
                            "author_avatar": (c.get("user") or {}).get("avatar_url", ""),
                            "created_at": c.get("created_at"),
                            "updated_at": c.get("updated_at"),
                            "body": c.get("body") or "",
                            "type": "issue_comment",
                        })

            review_res = requests.get(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}/comments",
                headers=headers,
                params={"per_page": 100},
                timeout=15,
                allow_redirects=False,
            )
            if review_res.status_code == 200 and isinstance(review_res.json(), list):
                for c in review_res.json():
                    if isinstance(c, dict):
                        comments.append({
                            "id": c.get("id"),
                            "url": c.get("html_url") or "",
                            "author": (c.get("user") or {}).get("login", ""),
                            "author_avatar": (c.get("user") or {}).get("avatar_url", ""),
                            "created_at": c.get("created_at"),
                            "updated_at": c.get("updated_at"),
                            "body": c.get("body") or "",
                            "type": "review_comment",
                            "path": c.get("path"),
                            "line": c.get("line") or c.get("original_line"),
                            "side": c.get("side") or "RIGHT",
                            "diff_hunk": c.get("diff_hunk"),
                            "in_reply_to_id": c.get("in_reply_to_id"),
                        })

            comments.sort(key=lambda x: x.get("created_at") or "")
            return Response({"repository": repo, "pull_number": pull_number, "comments": comments})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request comments could not be loaded from GitHub. Try again."}, status=502)

    def post(self, request, sandbox_uuid, pull_number=None):
        pull_number = self._resolve_pull_number(request, pull_number)
        if not pull_number:
            return Response({"error": "Pull request number is required."}, status=400)
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to comment on a pull request."}, status=401)

        data = request.data if isinstance(request.data, dict) else {}
        body = str(data.get("body") or "").strip()
        if not body:
            return Response({"error": "Comment cannot be empty."}, status=400)

        file_path = str(data.get("path") or "").strip()
        in_reply_to = data.get("in_reply_to")

        try:
            if file_path or in_reply_to:
                review_payload: dict = {"body": body}
                if in_reply_to:
                    try:
                        review_payload["in_reply_to"] = int(in_reply_to)
                    except (TypeError, ValueError):
                        return Response({"error": "Invalid reply target."}, status=400)
                else:
                    try:
                        line_num = int(data.get("line") or 0)
                    except (TypeError, ValueError):
                        line_num = 0
                    if line_num <= 0:
                        return Response({"error": "A valid diff line number is required for inline comments."}, status=400)
                    commit_id = str(data.get("commit_id") or "").strip()
                    if not commit_id:
                        pr_res = requests.get(
                            f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                            headers=headers,
                            timeout=10,
                            allow_redirects=False,
                        )
                        if pr_res.status_code == 200:
                            commit_id = ((pr_res.json().get("head") or {}).get("sha") or "").strip()
                    if not commit_id:
                        return Response({"error": "Could not resolve pull request head commit."}, status=400)
                    side = str(data.get("side") or "RIGHT").upper()
                    if side not in ("LEFT", "RIGHT"):
                        side = "RIGHT"
                    review_payload.update({
                        "commit_id": commit_id,
                        "path": file_path,
                        "line": line_num,
                        "side": side,
                    })

                res = requests.post(
                    f"https://api.github.com/repos/{repo}/pulls/{pull_number}/comments",
                    headers=headers,
                    json=review_payload,
                    timeout=15,
                    allow_redirects=False,
                )
                if res.status_code not in (200, 201):
                    if res.status_code == 422:
                        msg = _extract_github_error_message(res, "Could not add inline comment on this diff line.")
                        return Response({"error": msg}, status=400)
                    return _handle_github_error(res)
                c = res.json()
                comment = {
                    "id": c.get("id"),
                    "url": c.get("html_url") or "",
                    "author": (c.get("user") or {}).get("login", ""),
                    "author_avatar": (c.get("user") or {}).get("avatar_url", ""),
                    "created_at": c.get("created_at"),
                    "updated_at": c.get("updated_at"),
                    "body": c.get("body") or body,
                    "type": "review_comment",
                    "path": c.get("path") or file_path,
                    "line": c.get("line") or c.get("original_line"),
                    "side": c.get("side") or "RIGHT",
                    "diff_hunk": c.get("diff_hunk"),
                    "in_reply_to_id": c.get("in_reply_to_id"),
                }
                return Response({"repository": repo, "comment": comment}, status=201)

            res = requests.post(
                f"https://api.github.com/repos/{repo}/issues/{pull_number}/comments",
                headers=headers,
                json={"body": body},
                timeout=15,
                allow_redirects=False,
            )
            if res.status_code not in (200, 201):
                if res.status_code == 422:
                    msg = _extract_github_error_message(res, "Could not post comment on GitHub.")
                    return Response({"error": msg}, status=400)
                return _handle_github_error(res)
            c = res.json()
            comment = {
                "id": c.get("id"),
                "url": c.get("html_url") or "",
                "author": (c.get("user") or {}).get("login", ""),
                "author_avatar": (c.get("user") or {}).get("avatar_url", ""),
                "created_at": c.get("created_at"),
                "updated_at": c.get("updated_at"),
                "body": c.get("body") or body,
                "type": "issue_comment",
            }
            return Response({"repository": repo, "comment": comment}, status=201)
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Comment could not be posted to GitHub. Try again."}, status=502)


class RepositoryPullRequestCommentDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def _endpoint(self, repo: str, comment_id: int, comment_type: str) -> str:
        if comment_type == "review_comment":
            return f"https://api.github.com/repos/{repo}/pulls/comments/{comment_id}"
        return f"https://api.github.com/repos/{repo}/issues/comments/{comment_id}"

    def patch(self, request, sandbox_uuid, pull_number, comment_id):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to edit comments."}, status=401)
        data = request.data if isinstance(request.data, dict) else {}
        body = str(data.get("body") or "").strip()
        if not body:
            return Response({"error": "Comment cannot be empty."}, status=400)
        comment_type = str(data.get("type") or request.query_params.get("type") or "issue_comment")
        try:
            res = requests.patch(
                self._endpoint(repo, comment_id, comment_type),
                headers=headers,
                json={"body": body},
                timeout=15,
                allow_redirects=False,
            )
            if res.status_code != 200:
                return _handle_github_error(res, "Comment not found or cannot be edited.")
            c = res.json()
            return Response({
                "repository": repo,
                "comment": {
                    "id": c.get("id", comment_id),
                    "url": c.get("html_url") or "",
                    "author": (c.get("user") or {}).get("login", ""),
                    "author_avatar": (c.get("user") or {}).get("avatar_url", ""),
                    "created_at": c.get("created_at"),
                    "updated_at": c.get("updated_at"),
                    "body": c.get("body") or body,
                    "type": "review_comment" if comment_type == "review_comment" else "issue_comment",
                    "path": c.get("path"),
                    "line": c.get("line") or c.get("original_line"),
                    "diff_hunk": c.get("diff_hunk"),
                },
            })
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Comment could not be updated on GitHub."}, status=502)

    def delete(self, request, sandbox_uuid, pull_number, comment_id):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to delete comments."}, status=401)
        data = request.data if isinstance(request.data, dict) else {}
        comment_type = str(data.get("type") or request.query_params.get("type") or "issue_comment")
        try:
            res = requests.delete(
                self._endpoint(repo, comment_id, comment_type),
                headers=headers,
                timeout=15,
                allow_redirects=False,
            )
            if res.status_code not in (200, 204):
                return _handle_github_error(res, "Comment not found or cannot be deleted.")
            return Response(status=204)
        except requests.RequestException:
            return Response({"error": "Comment could not be deleted on GitHub."}, status=502)


class RepositoryPullRequestReviewsView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid, pull_number):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_number": pull_number, "reviews": []})
        try:
            res = requests.get(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}/reviews",
                headers=headers,
                params={"per_page": 100},
                timeout=15,
                allow_redirects=False,
            )
            if res.status_code != 200:
                return _handle_github_error(res)
            raw = res.json() if isinstance(res.json(), list) else []
            reviews = []
            for r in raw:
                if not isinstance(r, dict):
                    continue
                state = str(r.get("state") or "").upper()
                if state == "PENDING":
                    continue
                user_obj = r.get("user") or {}
                reviews.append({
                    "id": r.get("id"),
                    "author": user_obj.get("login", ""),
                    "author_avatar": user_obj.get("avatar_url", ""),
                    "state": state,
                    "body": r.get("body") or "",
                    "submitted_at": r.get("submitted_at"),
                    "commit_id": r.get("commit_id") or "",
                    "url": r.get("html_url") or "",
                })
            return Response({"repository": repo, "pull_number": pull_number, "reviews": reviews})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request reviews could not be loaded from GitHub."}, status=502)

    def post(self, request, sandbox_uuid, pull_number):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to submit a review."}, status=401)

        data = request.data if isinstance(request.data, dict) else {}
        event = str(data.get("event") or "COMMENT").strip().upper()
        if event not in ("COMMENT", "APPROVE", "REQUEST_CHANGES"):
            return Response({"error": "Invalid review event. Choose COMMENT, APPROVE, or REQUEST_CHANGES."}, status=400)
        body = str(data.get("body") or "").strip()
        raw_comments = data.get("comments") if isinstance(data.get("comments"), list) else []
        if event in ("COMMENT", "REQUEST_CHANGES") and not body and not raw_comments:
            return Response({"error": "Review comment body is required for comments or change requests."}, status=400)

        payload: dict = {"event": event, "body": body}
        commit_id = str(data.get("commit_id") or "").strip()
        if commit_id:
            payload["commit_id"] = commit_id
        inline_comments = []
        for item in raw_comments:
            if not isinstance(item, dict):
                continue
            c_path = str(item.get("path") or "").strip()
            c_body = str(item.get("body") or "").strip()
            try:
                c_line = int(item.get("line") or 0)
            except (TypeError, ValueError):
                c_line = 0
            if c_path and c_body and c_line > 0:
                c_side = str(item.get("side") or "RIGHT").upper()
                inline_comments.append({
                    "path": c_path,
                    "line": c_line,
                    "side": c_side if c_side in ("LEFT", "RIGHT") else "RIGHT",
                    "body": c_body,
                })
        if inline_comments:
            payload["comments"] = inline_comments

        try:
            res = requests.post(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}/reviews",
                headers=headers,
                json=payload,
                timeout=15,
                allow_redirects=False,
            )
            if res.status_code not in (200, 201):
                if res.status_code == 422:
                    msg = _extract_github_error_message(res, "Could not submit review on GitHub.")
                    return Response({"error": msg}, status=400)
                return _handle_github_error(res)
            r = res.json()
            user_obj = r.get("user") or {}
            review = {
                "id": r.get("id"),
                "author": user_obj.get("login", ""),
                "author_avatar": user_obj.get("avatar_url", ""),
                "state": str(r.get("state") or event).upper(),
                "body": r.get("body") or body,
                "submitted_at": r.get("submitted_at"),
                "commit_id": r.get("commit_id") or commit_id,
                "url": r.get("html_url") or "",
            }
            return Response({"repository": repo, "review": review}, status=201)
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Review could not be submitted to GitHub. Try again."}, status=502)


class RepositoryGithubMetadataView(APIView):
    """Fetch repository branches, labels, and assignable/reviewable collaborators for in-app pickers."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "default_branch": "main", "branches": [], "labels": [], "collaborators": []})

        default_branch = "main"
        branches: list[str] = []
        labels: list[dict] = []
        collaborators: list[dict] = []
        try:
            repo_res = requests.get(
                f"https://api.github.com/repos/{repo}",
                headers=headers,
                timeout=10,
                allow_redirects=False,
            )
            if repo_res.status_code == 200 and isinstance(repo_res.json(), dict):
                default_branch = repo_res.json().get("default_branch") or "main"

            branches_res = requests.get(
                f"https://api.github.com/repos/{repo}/branches",
                headers=headers,
                params={"per_page": 100},
                timeout=10,
                allow_redirects=False,
            )
            if branches_res.status_code == 200 and isinstance(branches_res.json(), list):
                for b in branches_res.json():
                    if isinstance(b, dict) and b.get("name"):
                        branches.append(str(b["name"]))

            labels_res = requests.get(
                f"https://api.github.com/repos/{repo}/labels",
                headers=headers,
                params={"per_page": 100},
                timeout=10,
                allow_redirects=False,
            )
            if labels_res.status_code == 200 and isinstance(labels_res.json(), list):
                for l in labels_res.json():
                    if isinstance(l, dict) and l.get("name"):
                        labels.append({
                            "name": str(l["name"]),
                            "color": str(l.get("color") or "666666"),
                            "description": str(l.get("description") or ""),
                        })

            if "Authorization" in headers:
                collab_res = requests.get(
                    f"https://api.github.com/repos/{repo}/assignees",
                    headers=headers,
                    params={"per_page": 100},
                    timeout=10,
                    allow_redirects=False,
                )
                if collab_res.status_code == 200 and isinstance(collab_res.json(), list):
                    for u in collab_res.json():
                        if isinstance(u, dict) and u.get("login"):
                            collaborators.append({
                                "login": str(u["login"]),
                                "avatar_url": str(u.get("avatar_url") or ""),
                            })
        except (requests.RequestException, ValueError, TypeError):
            pass

        return Response({
            "repository": repo,
            "default_branch": default_branch,
            "branches": branches,
            "labels": labels,
            "collaborators": collaborators,
        })


class RepositoryPullRequestMetadataView(APIView):
    """Update PR labels, assignees, and requested reviewers in-app without visiting GitHub."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, sandbox_uuid, pull_number):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to update pull request metadata."}, status=401)

        data = request.data if isinstance(request.data, dict) else {}
        try:
            if "labels" in data and isinstance(data["labels"], list):
                label_names = [str(x).strip() for x in data["labels"] if str(x).strip()]
                l_res = requests.put(
                    f"https://api.github.com/repos/{repo}/issues/{pull_number}/labels",
                    headers=headers,
                    json={"labels": label_names},
                    timeout=15,
                    allow_redirects=False,
                )
                if l_res.status_code not in (200, 201):
                    msg = _extract_github_error_message(l_res, "Could not update labels on GitHub.")
                    return Response({"error": msg}, status=400 if l_res.status_code == 422 else 502)

            if "assignees" in data and isinstance(data["assignees"], list):
                assignee_logins = [str(x).strip().lstrip("@") for x in data["assignees"] if str(x).strip()]
                a_res = requests.patch(
                    f"https://api.github.com/repos/{repo}/issues/{pull_number}",
                    headers=headers,
                    json={"assignees": assignee_logins},
                    timeout=15,
                    allow_redirects=False,
                )
                if a_res.status_code != 200:
                    msg = _extract_github_error_message(a_res, "Could not update assignees on GitHub.")
                    return Response({"error": msg}, status=400 if a_res.status_code == 422 else 502)

            if "add_reviewers" in data and isinstance(data["add_reviewers"], list):
                add_list = [str(x).strip().lstrip("@") for x in data["add_reviewers"] if str(x).strip()]
                if add_list:
                    r_res = requests.post(
                        f"https://api.github.com/repos/{repo}/pulls/{pull_number}/requested_reviewers",
                        headers=headers,
                        json={"reviewers": add_list},
                        timeout=15,
                        allow_redirects=False,
                    )
                    if r_res.status_code not in (200, 201):
                        msg = _extract_github_error_message(r_res, "Could not request reviewers on GitHub.")
                        return Response({"error": msg}, status=400 if r_res.status_code == 422 else 502)

            if "remove_reviewers" in data and isinstance(data["remove_reviewers"], list):
                rem_list = [str(x).strip().lstrip("@") for x in data["remove_reviewers"] if str(x).strip()]
                if rem_list:
                    r_del = requests.delete(
                        f"https://api.github.com/repos/{repo}/pulls/{pull_number}/requested_reviewers",
                        headers=headers,
                        json={"reviewers": rem_list},
                        timeout=15,
                        allow_redirects=False,
                    )
                    if r_del.status_code not in (200, 204):
                        msg = _extract_github_error_message(r_del, "Could not remove reviewer on GitHub.")
                        return Response({"error": msg}, status=400 if r_del.status_code == 422 else 502)

            pr_res = requests.get(
                f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                headers=headers,
                timeout=15,
                allow_redirects=False,
            )
            if pr_res.status_code != 200:
                return _handle_github_error(pr_res)
            return Response({"repository": repo, "pull_request": _serialize_pr_detail(repo, pr_res.json())})
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Pull request metadata could not be updated on GitHub."}, status=502)


class RepositoryPullRequestChecksView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, sandbox_uuid, pull_number=None):
        if pull_number is None:
            try:
                pull_number = int(request.query_params.get("pull_number") or request.query_params.get("number") or 0)
            except (ValueError, TypeError):
                pull_number = 0
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"repository": None, "pull_number": pull_number, "total_count": 0, "checks": []})
        
        head_sha = request.query_params.get("ref") or request.query_params.get("sha")
        try:
            if not head_sha and pull_number:
                pr_res = requests.get(
                    f"https://api.github.com/repos/{repo}/pulls/{pull_number}",
                    headers=headers,
                    timeout=15,
                    allow_redirects=False,
                )
                if pr_res.status_code == 200:
                    head_sha = ((pr_res.json().get("head") or {}).get("sha"))
            if not head_sha:
                return Response({"repository": repo, "pull_number": pull_number, "total_count": 0, "checks": []})

            checks_res = requests.get(
                f"https://api.github.com/repos/{repo}/commits/{head_sha}/check-runs",
                headers=headers,
                params={"per_page": 100},
                timeout=15,
                allow_redirects=False,
            )
            checks = []
            if checks_res.status_code == 200:
                payload = checks_res.json()
                raw_runs = payload.get("check_runs", []) if isinstance(payload, dict) else []
                for r in raw_runs:
                    if isinstance(r, dict):
                        out = r.get("output") or {}
                        checks.append({
                            "id": r.get("id"),
                            "name": r.get("name", ""),
                            "status": r.get("status", "completed"),
                            "conclusion": r.get("conclusion"),
                            "url": r.get("html_url") or "",
                            "started_at": r.get("started_at"),
                            "completed_at": r.get("completed_at"),
                            "summary": out.get("summary") or out.get("title") or "",
                        })

            # Also merge legacy commit statuses (e.g. Vercel, Netlify, CircleCI, Buildkite)
            try:
                status_res = requests.get(
                    f"https://api.github.com/repos/{repo}/commits/{head_sha}/status",
                    headers=headers,
                    timeout=10,
                    allow_redirects=False,
                )
                if status_res.status_code == 200:
                    status_payload = status_res.json()
                    raw_statuses = status_payload.get("statuses", []) if isinstance(status_payload, dict) else []
                    existing_names = {c["name"].strip().lower() for c in checks if isinstance(c.get("name"), str)}
                    for st in raw_statuses:
                        if not isinstance(st, dict):
                            continue
                        ctx = str(st.get("context") or "").strip()
                        if not ctx or ctx.lower() in existing_names:
                            continue
                        existing_names.add(ctx.lower())
                        state = str(st.get("state") or "").strip().lower()
                        if state == "pending":
                            norm_status, norm_conclusion = "in_progress", None
                        elif state == "success":
                            norm_status, norm_conclusion = "completed", "success"
                        elif state in ("failure", "error"):
                            norm_status, norm_conclusion = "completed", "failure"
                        else:
                            norm_status, norm_conclusion = "completed", None
                        checks.append({
                            "id": st.get("id"),
                            "name": ctx,
                            "status": norm_status,
                            "conclusion": norm_conclusion,
                            "url": st.get("target_url") or "",
                            "started_at": st.get("created_at"),
                            "completed_at": st.get("updated_at") if norm_status == "completed" else None,
                            "summary": st.get("description") or "",
                        })
            except (requests.RequestException, ValueError, TypeError):
                logger.debug("Commit statuses lookup failed for %s@%s", repo, head_sha, exc_info=True)

            return Response({
                "repository": repo,
                "pull_number": pull_number,
                "head_sha": head_sha,
                "total_count": len(checks),
                "checks": checks,
            })
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Checks could not be loaded from GitHub. Try again."}, status=502)


class RepositoryPullRequestCheckDetailView(APIView):
    """Fetch in-app CI check output/annotations/logs and trigger check/job re-runs."""

    permission_classes = [permissions.IsAuthenticated]
    MAX_LOG_CHARS = 24_000

    def get(self, request, sandbox_uuid, pull_number, check_id):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)

        try:
            run_res = requests.get(
                f"https://api.github.com/repos/{repo}/check-runs/{check_id}",
                headers=headers,
                timeout=15,
                allow_redirects=False,
            )
            if run_res.status_code != 200:
                return _handle_github_error(run_res, "Check run not found.")
            run_data = run_res.json() if isinstance(run_res.json(), dict) else {}
            out = run_data.get("output") or {}
            annotations = []
            if (out.get("annotations_count") or 0) > 0:
                ann_res = requests.get(
                    f"https://api.github.com/repos/{repo}/check-runs/{check_id}/annotations",
                    headers=headers,
                    params={"per_page": 50},
                    timeout=10,
                    allow_redirects=False,
                )
                if ann_res.status_code == 200 and isinstance(ann_res.json(), list):
                    for a in ann_res.json():
                        if isinstance(a, dict):
                            annotations.append({
                                "path": a.get("path") or "",
                                "start_line": a.get("start_line"),
                                "end_line": a.get("end_line"),
                                "level": a.get("annotation_level") or "failure",
                                "title": a.get("title") or "",
                                "message": a.get("message") or "",
                            })

            logs_text = ""
            logs_truncated = False
            if "Authorization" in headers:
                log_res = requests.get(
                    f"https://api.github.com/repos/{repo}/actions/jobs/{check_id}/logs",
                    headers=headers,
                    timeout=15,
                    allow_redirects=False,
                )
                if log_res.status_code == 200:
                    logs_text = log_res.text or ""
                elif log_res.status_code in (301, 302, 303, 307, 308):
                    location = log_res.headers.get("Location") or ""
                    parsed = urlsplit(location)
                    if parsed.scheme == "https" and parsed.hostname:
                        blob_res = requests.get(location, timeout=20, allow_redirects=False)
                        if blob_res.status_code == 200:
                            logs_text = blob_res.text or ""

            if len(logs_text) > self.MAX_LOG_CHARS:
                logs_text = logs_text[-self.MAX_LOG_CHARS :]
                logs_truncated = True

            return Response({
                "repository": repo,
                "pull_number": pull_number,
                "check_id": check_id,
                "name": run_data.get("name") or "",
                "status": run_data.get("status") or "completed",
                "conclusion": run_data.get("conclusion"),
                "output": {
                    "title": out.get("title") or "",
                    "summary": out.get("summary") or "",
                    "text": (out.get("text") or "")[: self.MAX_LOG_CHARS],
                },
                "annotations": annotations,
                "logs": logs_text,
                "logs_truncated": logs_truncated,
            })
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return Response({"error": "Check details and logs could not be loaded from GitHub."}, status=502)

    def post(self, request, sandbox_uuid, pull_number, check_id):
        repo, headers, error_response = _get_github_repo_context(request.user, sandbox_uuid, request)
        if error_response:
            return error_response
        if not repo:
            return Response({"error": "This repository is not connected to GitHub."}, status=400)
        if "Authorization" not in headers:
            return Response({"error": "Connect your GitHub account to re-run CI checks."}, status=401)

        try:
            # Try GitHub Actions job rerun first, then Check Suite / Check Run rerequest
            job_res = requests.post(
                f"https://api.github.com/repos/{repo}/actions/jobs/{check_id}/rerun",
                headers=headers,
                timeout=15,
                allow_redirects=False,
            )
            if job_res.status_code in (200, 201, 204):
                return Response({"repository": repo, "check_id": check_id, "rerun_requested": True})

            chk_res = requests.post(
                f"https://api.github.com/repos/{repo}/check-runs/{check_id}/rerequest",
                headers=headers,
                timeout=15,
                allow_redirects=False,
            )
            if chk_res.status_code in (200, 201, 204):
                return Response({"repository": repo, "check_id": check_id, "rerun_requested": True})

            msg = _extract_github_error_message(
                job_res if job_res.status_code == 422 else chk_res,
                "GitHub could not re-run this check. It may already be running or not support individual re-runs.",
            )
            return Response({"error": msg}, status=400 if chk_res.status_code in (403, 422) else 502)
        except requests.RequestException:
            return Response({"error": "Check re-run request failed. Try again."}, status=502)
