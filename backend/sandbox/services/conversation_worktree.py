"""First-class project Git worktrees and per-conversation checkout binding.

Each project can have multiple named linked worktrees under
`/workspace/.worktrees/<project-namespace>/<slug>` in addition to its main
project folder. Multiple chats (and Files, Git, Terminal) can target the same
worktree, while legacy per-chat paths (`/workspace/.worktrees/<conv>-<repo>`)
remain supported.
"""
import hashlib
import re

from .repository_browser import read_repository

WORKTREE_ROOT = "/workspace/.worktrees"
_SLUG_INVALID = re.compile(r"[^A-Za-z0-9._-]+")
_NAMED_WORKTREE_RE = re.compile(
    r"^/workspace/\.worktrees/([A-Za-z0-9][A-Za-z0-9._-]{0,79})/([A-Za-z0-9][A-Za-z0-9._-]{0,79})$"
)


def project_repository_path(project) -> str:
    return (project.filesystem_path or f"/workspace/{project.slug}").rstrip("/") or "/workspace"


def project_repo_hash(project) -> str:
    return hashlib.sha1(project_repository_path(project).encode()).hexdigest()[:8]


def project_worktree_namespace(project) -> str:
    """Stable folder namespace under /workspace/.worktrees for a project's named worktrees."""
    repo_hash = project_repo_hash(project)
    raw_slug = getattr(project, "slug", "") or project_repository_path(project).rsplit("/", 1)[-1]
    clean = _SLUG_INVALID.sub("-", raw_slug).strip(".-").lower()[:40] or "repo"
    return f"{clean}-{repo_hash}"


def slugify_worktree_name(raw: str) -> str:
    cleaned = _SLUG_INVALID.sub("-", (raw or "").strip().replace("/", "-")).strip(".-").lower()
    cleaned = re.sub(r"-{2,}", "-", cleaned)[:60].strip(".-")
    return cleaned or "worktree"


def worktree_path_for(conversation, project) -> str:
    """Legacy deterministic location tied to one chat and repository."""
    return f"{WORKTREE_ROOT}/{conversation.uuid.hex}-{project_repo_hash(project)}"


def is_valid_project_worktree_path(project, path: str) -> bool:
    """Return True if `path` is a valid named worktree belonging to `project`."""
    if not project or not isinstance(path, str) or not path:
        return False
    match = _NAMED_WORKTREE_RE.fullmatch(path.rstrip("/"))
    if not match:
        return False
    return match.group(1) == project_worktree_namespace(project)


def is_project_legacy_worktree_path(project, path: str) -> bool:
    """Return True if `path` is a legacy per-chat worktree belonging to `project`'s repository."""
    if not project or not isinstance(path, str) or not path:
        return False
    return bool(re.fullmatch(rf"/workspace/\.worktrees/[0-9a-f]{{32}}-{re.escape(project_repo_hash(project))}", path.rstrip("/")))


def is_owned_project_worktree_path(project, path: str) -> bool:
    """Return True if `path` belongs to `project` (either a named worktree or a legacy one)."""
    return is_valid_project_worktree_path(project, path) or is_project_legacy_worktree_path(project, path)


def active_worktree_path(conversation, project) -> str | None:
    """The chat's active worktree checkout, or None when it uses the main project folder."""
    if not conversation or not project:
        return None
    stored = (getattr(conversation, "worktree_path", "") or "").rstrip("/")
    if not stored:
        return None
    if stored == worktree_path_for(conversation, project) or is_owned_project_worktree_path(project, stored):
        return stored
    return None


def _ensure_project_ready(project) -> None:
    if getattr(project, "repo_url", "") or getattr(project, "repo_full_name", ""):
        try:
            from sandbox.services.environment_bootstrap import ensure_environment_ready
            from sandbox.services.sandbox_session import get_sandbox_manager

            runtime = get_sandbox_manager().get_or_create(project)
            ensure_environment_ready(project, runtime)
        except Exception:  # noqa: BLE001
            pass


def _run_maintenance(project, worktree_path: str) -> None:
    if getattr(project, "maintenance_script", ""):
        try:
            from sandbox.services.environment_bootstrap import run_maintenance_script
            from sandbox.services.sandbox_session import get_sandbox_manager

            runtime = get_sandbox_manager().get_or_create(project)
            run_maintenance_script(project, runtime, worktree_path)
        except Exception:  # noqa: BLE001
            pass


def _annotate_conversation_counts(project, listing: dict) -> dict:
    try:
        from django.db.models import Count
        from chat.models import Conversation

        worktrees = listing.get("worktrees") or []
        paths = [w["path"] for w in worktrees if not w.get("is_main") and w.get("path")]
        counts: dict[str, int] = {}
        if paths and getattr(project, "workspace_id", None):
            rows = (
                Conversation.objects.filter(workspace_id=project.workspace_id, worktree_path__in=paths)
                .values("worktree_path")
                .annotate(total=Count("pk"))
            )
            counts = {row["worktree_path"]: row["total"] for row in rows}
        for item in worktrees:
            item["conversation_count"] = counts.get(item.get("path", ""), 0)
    except Exception:  # noqa: BLE001
        for item in listing.get("worktrees") or []:
            item.setdefault("conversation_count", 0)
    return listing


def list_worktrees(project) -> dict:
    """List the project's main checkout and all linked Git worktrees."""
    _ensure_project_ready(project)
    repository = project_repository_path(project)
    listing = read_repository(project, "worktrees_list", repository)
    return _annotate_conversation_counts(project, listing)


def create_worktree(
    project,
    *,
    branch: str,
    name: str = "",
    base_branch: str = "",
    create_branch: bool = True,
    fetch: bool = False,
    token: str | None = None,
    conversation=None,
) -> dict:
    """Create a named project worktree and optionally bind `conversation` to it."""
    _ensure_project_ready(project)
    repository = project_repository_path(project)
    slug = slugify_worktree_name(name or branch)
    namespace = project_worktree_namespace(project)
    target_path = f"{WORKTREE_ROOT}/{namespace}/{slug}"

    # Avoid colliding with an already existing worktree folder if name wasn't explicitly set.
    if not name:
        existing = read_repository(project, "worktrees_list", repository).get("worktrees") or []
        existing_paths = {item.get("path") for item in existing}
        if target_path in existing_paths:
            suffix = 2
            while f"{WORKTREE_ROOT}/{namespace}/{slug}-{suffix}" in existing_paths and suffix < 100:
                suffix += 1
            target_path = f"{WORKTREE_ROOT}/{namespace}/{slug}-{suffix}"

    payload = {
        "branch": branch,
        "base_branch": base_branch,
        "create_branch": create_branch,
        "fetch": fetch,
        "worktree_path": target_path,
    }
    if token:
        payload["token"] = token

    listing = read_repository(project, "worktree_create", repository, data=payload)
    _run_maintenance(project, target_path)
    if conversation is not None:
        _save(conversation, target_path)
    return _annotate_conversation_counts(project, listing)


def remove_worktree(project, worktree_path: str, *, force: bool = False) -> dict:
    """Remove a linked project worktree and detach any conversations pointing to it."""
    repository = project_repository_path(project)
    cleaned = (worktree_path or "").rstrip("/")
    if not cleaned or cleaned == repository:
        raise ValueError("The main project folder cannot be removed as a worktree.")
    if not is_owned_project_worktree_path(project, cleaned):
        raise ValueError("Choose a worktree belonging to this project.")

    listing = read_repository(
        project,
        "worktree_remove",
        repository,
        data={"worktree_path": cleaned, "force": force},
    )
    try:
        from chat.models import Conversation

        if getattr(project, "workspace_id", None):
            Conversation.objects.filter(
                workspace_id=project.workspace_id,
                worktree_path=cleaned,
            ).update(worktree_path="")
    except Exception:  # noqa: BLE001
        pass
    return _annotate_conversation_counts(project, listing)


def select_worktree(project, conversation, worktree_path: str) -> dict:
    """Point `conversation` at an existing project worktree (or main folder when empty)."""
    repository = project_repository_path(project)
    cleaned = (worktree_path or "").rstrip("/")
    if not cleaned or cleaned == repository:
        _save(conversation, "")
        status = read_repository(project, "status", repository)
        return {**status, "worktree_path": ""}

    if not is_owned_project_worktree_path(project, cleaned):
        raise ValueError("Choose a valid worktree belonging to this project.")

    status = read_repository(project, "status", cleaned)
    _save(conversation, cleaned)
    return {**status, "worktree_path": cleaned}


def checkout_status(project, conversation) -> dict:
    """Repository status of the checkout this chat works in (its worktree, else the project folder)."""
    worktree = active_worktree_path(conversation, project)
    status = read_repository(project, "status", worktree or project_repository_path(project))
    return {**status, "worktree_path": worktree or ""}


def _save(conversation, path: str) -> None:
    conversation.worktree_path = path
    conversation.save(update_fields=["worktree_path"])


def attach_branch(project, conversation, branch: str, create: bool = False, fetch: bool = False, token: str | None = None) -> dict:
    """Point the chat at `branch` and return the repository status of its checkout.

    Choosing the branch the project folder already has keeps the chat on the project
    folder; any other branch gets a private worktree.
    """
    repository = project_repository_path(project)
    _ensure_project_ready(project)
    current = read_repository(project, "status", repository)
    if branch == current.get("branch") and not create:
        if conversation.worktree_path:
            detach(project, conversation, status=False)
        return {**current, "worktree_path": ""}
    data = {"branch": branch, "create": create, "fetch": fetch, "worktree_path": worktree_path_for(conversation, project)}
    if token:
        data["token"] = token
    status = read_repository(project, "worktree_attach", repository, data=data)
    _save(conversation, data["worktree_path"])
    _run_maintenance(project, data["worktree_path"])
    return {**status, "worktree_path": data["worktree_path"]}


def detach(project, conversation, status: bool = True) -> dict | None:
    """Return the chat to the project folder. Legacy private worktrees are removed; shared named worktrees are kept."""
    repository = project_repository_path(project)
    path = conversation.worktree_path
    if path:
        if path == worktree_path_for(conversation, project):
            read_repository(project, "worktree_detach", repository, data={"worktree_path": path})
        _save(conversation, "")
    return read_repository(project, "status", repository) if status else None
