"""Agent tools for managing isolated Git worktrees bound to the active conversation's project.

Scope always comes from the conversation (``_conversation_id`` is injected by the executor and cannot be forged by
the model), so an agent only ever sees and manipulates worktrees belonging to its bound project.
"""
from __future__ import annotations

import logging

from . import register

logger = logging.getLogger(__name__)

WORKTREE_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "worktree_list",
            "description": (
                "List the project's main checkout and all linked Git worktrees (path, branch, dirty_count, active). "
                "Use this to check existing worktrees before creating a new one."
            ),
            "parameters": {
                "type": "object",
                "properties": {},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "worktree_create",
            "description": (
                "Create a managed isolated Git worktree for this project on a new or existing branch, run the "
                "project's maintenance script if configured, and (by default) switch this conversation and UI panels "
                "(Files, Git, Terminal) to it. Always prefer this over raw `git worktree add` so the workspace "
                "stays synchronized."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "branch": {
                        "type": "string",
                        "description": "Git branch name for the worktree (e.g. 'feat/auth-refactor' or 'fix/login-bug').",
                    },
                    "base_branch": {
                        "type": "string",
                        "description": "Optional base branch to branch from (defaults to the repository's current/default branch).",
                    },
                    "name": {
                        "type": "string",
                        "description": "Optional short folder slug for the worktree (defaults to a slug derived from branch).",
                    },
                    "create_branch": {
                        "type": "boolean",
                        "description": "Create the branch if it does not exist yet (default true).",
                    },
                    "switch": {
                        "type": "boolean",
                        "description": "Bind this conversation to the newly created worktree (default true).",
                    },
                },
                "required": ["branch"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "worktree_switch",
            "description": (
                "Switch this conversation (and synced UI panels) to an existing project worktree path, "
                "or pass an empty string '' to return to the main project folder."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "worktree_path": {
                        "type": "string",
                        "description": "Path of an existing project worktree from worktree_list, or '' for the main checkout.",
                    },
                },
                "required": ["worktree_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "worktree_remove",
            "description": (
                "Remove a finished linked Git worktree belonging to this project and detach conversations using it. "
                "Cannot remove the main project checkout."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "worktree_path": {
                        "type": "string",
                        "description": "Exact path of the linked worktree to remove (from worktree_list).",
                    },
                    "force": {
                        "type": "boolean",
                        "description": "Force removal even if the worktree has uncommitted changes (default false).",
                    },
                },
                "required": ["worktree_path"],
            },
        },
    },
]

WORKTREE_TOOL_NAMES = tuple(tool["function"]["name"] for tool in WORKTREE_TOOLS)


def _context(user, arguments):
    """Return (conversation, project) for the calling conversation, or an error dict."""
    from chat.models import Conversation
    from sandbox.services.sandbox_service import SandboxBootstrapService

    conversation_id = (arguments or {}).get("_conversation_id")
    if not conversation_id:
        return None, None, {"error": "Worktree tools require an active conversation."}
    try:
        conversation = Conversation.objects.select_related("workspace").get(pk=conversation_id)
    except Conversation.DoesNotExist:
        return None, None, {"error": "Conversation not found."}
    has_access = conversation.user_id == user.id or (
        conversation.workspace_id is not None
        and conversation.workspace.memberships.filter(user=user).exists()
    )
    if not has_access:
        return None, None, {"error": "You do not have access to this conversation."}
    project = SandboxBootstrapService.conversation_project(conversation)
    if not project:
        return None, None, {"error": "This conversation is not bound to a project repository."}
    if getattr(project, "runtime_kind", "cloud") == "local":
        return None, None, {"error": "Local computer repositories are managed locally by the Desktop app."}
    return conversation, project, None


def _active_marker(conversation, project) -> str:
    from sandbox.services.conversation_worktree import active_worktree_path

    return active_worktree_path(conversation, project) or ""


def handle_worktree_list(user, arguments):
    from sandbox.services.conversation_worktree import list_worktrees

    conversation, project, err = _context(user, arguments)
    if err:
        return err
    try:
        listing = list_worktrees(project)
        active = _active_marker(conversation, project)
        worktrees = []
        for item in listing.get("worktrees") or []:
            is_active = (item.get("path") == active) if active else bool(item.get("is_main"))
            worktrees.append({**item, "active": is_active})
        return {
            "status": "ok",
            "project_uuid": str(project.uuid),
            "active_worktree_path": active,
            "repository_path": listing.get("repository_path", ""),
            "worktrees": worktrees,
            "branches": listing.get("branches") or [],
        }
    except Exception as exc:  # noqa: BLE001
        logger.warning("worktree_list failed: %s", exc)
        return {"error": str(exc) or "Could not list worktrees."}


def handle_worktree_create(user, arguments):
    from sandbox.services.conversation_worktree import create_worktree

    conversation, project, err = _context(user, arguments)
    if err:
        return err
    branch = str((arguments or {}).get("branch") or "").strip()
    if not branch:
        return {"error": "branch is required."}
    base_branch = str((arguments or {}).get("base_branch") or "").strip()
    name = str((arguments or {}).get("name") or "").strip()
    create_branch = (arguments or {}).get("create_branch", True) is not False
    should_switch = (arguments or {}).get("switch", True) is not False
    try:
        listing = create_worktree(
            project,
            branch=branch,
            name=name,
            base_branch=base_branch,
            create_branch=create_branch,
            conversation=conversation if should_switch else None,
        )
        conversation.refresh_from_db(fields=["worktree_path"])
        active = _active_marker(conversation, project)
        worktrees = listing.get("worktrees") or []
        created = listing.get("created") or next(
            (w for w in worktrees if not w.get("is_main") and w.get("branch") == branch),
            next((w for w in worktrees if w.get("path") == active), None),
        )
        return {
            "status": "ok",
            "project_uuid": str(project.uuid),
            "switched": should_switch,
            "worktree_path": (created or {}).get("path") or active,
            "worktree_name": (created or {}).get("name") or name or branch,
            "branch": (created or {}).get("branch") or branch,
            "active_worktree_path": active,
            "worktrees": worktrees,
        }
    except Exception as exc:  # noqa: BLE001
        logger.warning("worktree_create failed: %s", exc)
        return {"error": str(exc) or "Could not create worktree."}


def handle_worktree_switch(user, arguments):
    from sandbox.services.conversation_worktree import select_worktree

    conversation, project, err = _context(user, arguments)
    if err:
        return err
    worktree_path = str((arguments or {}).get("worktree_path") or "").strip()
    try:
        result = select_worktree(project, conversation, worktree_path)
        wt_path = result.get("worktree_path") or ""
        return {
            "status": "ok",
            "project_uuid": str(project.uuid),
            "worktree_path": wt_path,
            "worktree_name": wt_path.rsplit("/", 1)[-1] if wt_path else "",
            "branch": result.get("branch") or "",
            "is_main": not bool(wt_path),
            "active_worktree_path": wt_path,
        }
    except Exception as exc:  # noqa: BLE001
        logger.warning("worktree_switch failed: %s", exc)
        return {"error": str(exc) or "Could not switch worktree."}


def handle_worktree_remove(user, arguments):
    from sandbox.services.conversation_worktree import remove_worktree

    conversation, project, err = _context(user, arguments)
    if err:
        return err
    worktree_path = str((arguments or {}).get("worktree_path") or "").strip()
    if not worktree_path:
        return {"error": "worktree_path is required."}
    force = (arguments or {}).get("force") is True
    try:
        listing = remove_worktree(project, worktree_path, force=force)
        conversation.refresh_from_db(fields=["worktree_path"])
        active = _active_marker(conversation, project)
        return {
            "status": "ok",
            "project_uuid": str(project.uuid),
            "removed_worktree_path": worktree_path,
            "active_worktree_path": active,
            "worktrees": listing.get("worktrees") or [],
        }
    except Exception as exc:  # noqa: BLE001
        logger.warning("worktree_remove failed: %s", exc)
        return {"error": str(exc) or "Could not remove worktree."}


register("worktree_list", handle_worktree_list)
register("worktree_create", handle_worktree_create)
register("worktree_switch", handle_worktree_switch)
register("worktree_remove", handle_worktree_remove)
