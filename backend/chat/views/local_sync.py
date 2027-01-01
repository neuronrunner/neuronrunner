"""Idempotent Cloud Sync & On-Demand Live Relay endpoints for Desktop Local Agents."""
from __future__ import annotations

import logging
import threading
import uuid as uuid_lib
from typing import Any

from django.db import close_old_connections, connection, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from utils.cache import is_request_cancelled

from chat.models import Conversation, ConversationProviderSession, Message, Request as RequestModel
from chat.services.harness_title import clean_title
from chat.services.title_generation import save_generated_title
from chat.services.request_events import emit_request_event, get_request_viewer_count

from .serializers import serialize_request

logger = logging.getLogger(__name__)


def _parse_uuid(raw: Any) -> uuid_lib.UUID | None:
    if not raw:
        return None
    try:
        return uuid_lib.UUID(str(raw).strip())
    except (ValueError, TypeError, AttributeError):
        return None


def _resolve_workspace_for_sync(request):
    try:
        from sandbox.services.workspace_auth import resolve_workspace
        return resolve_workspace(request)
    except Exception:
        return None


def _update_search_vector_for_messages(message_pks: list[int]) -> None:
    if not message_pks or connection.vendor != "postgresql":
        return
    try:
        from django.contrib.postgres.search import SearchVector
        Message.objects.filter(pk__in=message_pks).update(
            search_vector=SearchVector("content", config="english")
        )
    except Exception as exc:
        logger.debug("Skipping search_vector update during local sync: %s", exc)


def _get_or_create_owned_conversation(
    user,
    conv_uuid: uuid_lib.UUID,
    *,
    title: str | None = None,
    runtime_name: str | None = None,
    workspace=None,
) -> tuple[Conversation | None, bool, int]:
    """Return (conversation, created, status_code). 403 if owned by another user."""
    existing = Conversation.objects.filter(uuid=conv_uuid).first()
    if existing is not None:
        if existing.user_id != user.pk:
            return None, False, 403
        update_fields: list[str] = []
        if title and not existing.title:
            existing.title = str(title)[:255]
            update_fields.append("title")
        if runtime_name is not None:
            clean_rt = str(runtime_name)[:24]
            if clean_rt and existing.runtime_name != clean_rt:
                existing.runtime_name = clean_rt
                update_fields.append("runtime_name")
        if update_fields:
            existing.save(update_fields=update_fields)
        return existing, False, 200

    clean_rt = str(runtime_name or "")[:24]
    conv = Conversation.objects.create(
        uuid=conv_uuid,
        user=user,
        workspace=workspace,
        title=str(title)[:255] if title else None,
        runtime_name=clean_rt,
    )
    return conv, True, 201


def _upsert_provider_session(
    conversation: Conversation,
    session_data: dict[str, Any] | None,
    last_message: Message | None = None,
) -> None:
    if not isinstance(session_data, dict):
        return
    provider = str(session_data.get("provider") or "").strip()[:32]
    external_session_id = str(session_data.get("external_session_id") or "").strip()[:255]
    if not provider or not external_session_id:
        return
    defaults: dict[str, Any] = {
        "external_session_id": external_session_id,
        "cwd": str(session_data.get("cwd") or "")[:500],
        "cli_binary": str(session_data.get("cli_binary") or "")[:64],
    }
    if last_message is not None:
        defaults["last_synced_message"] = last_message
    ConversationProviderSession.objects.update_or_create(
        conversation=conversation,
        provider=provider,
        defaults=defaults,
    )


def _schedule_local_memory_extraction(user, user_msg: Message | None, conversation: Conversation, workspace) -> None:
    """Run grounded background memory extraction for synced local turns when a workspace BYOK key exists."""
    if not user_msg or user_msg.role != "user" or not (user_msg.content or "").strip():
        return
    try:
        from chat.services.memory_service import memory_available
        from sandbox.services.provider_keys import auxiliary_target

        if not memory_available(user, conversation):
            return
        target = auxiliary_target(workspace, chat_model=None)
        if target is None:
            return

        def _worker():
            close_old_connections()
            try:
                from chat.services.memory_extraction import extract_memories

                extract_memories(user, user_msg, conversation, **target)
            except Exception:
                logger.warning("Background memory extraction failed for local conversation %s", conversation.uuid)
            finally:
                close_old_connections()

        threading.Thread(
            target=_worker,
            name=f"local-memory-{str(user_msg.uuid)[:8]}",
            daemon=True,
        ).start()
    except Exception:
        logger.debug("Skipping local memory extraction scheduling", exc_info=True)


def _link_conversation_to_sandbox(
    user,
    workspace,
    conversation: Conversation,
    *,
    sandbox_uuid: Any = None,
    cwd: Any = None,
):
    """Attach a synced local conversation to its Local Environment and return the linked project (if any)."""
    try:
        from sandbox.models import Sandbox
        from sandbox.views import _accessible_projects
    except Exception:
        return None

    project = None
    parsed_sandbox = _parse_uuid(sandbox_uuid)
    accessible = _accessible_projects(user)
    if parsed_sandbox is not None:
        project = accessible.filter(uuid=parsed_sandbox).first()

    if project is None and workspace is not None and isinstance(cwd, str) and cwd.strip():
        clean_cwd = cwd.strip().replace("\\", "/").rstrip("/") or cwd.strip()
        project = (
            accessible.filter(
                workspace=workspace,
                runtime_kind=Sandbox.RUNTIME_KIND_LOCAL,
                filesystem_path=clean_cwd,
            )
            .first()
        )

    if project is None:
        return None

    # Keep single-project-per-conversation semantics
    for other in conversation.workspaces.exclude(pk=project.pk):
        other.conversations.remove(conversation)
        if other.conversation_id == conversation.pk:
            other.conversation = other.conversations.first()
            other.save(update_fields=["conversation", "updated_at"])

    project.conversations.add(conversation)
    if project.conversation_id != conversation.pk:
        project.conversation = conversation
        project.save(update_fields=["conversation", "updated_at"])
    else:
        project.save(update_fields=["updated_at"])
    return project


def _upsert_message(
    conversation: Conversation,
    msg_data: dict[str, Any],
) -> tuple[Message, bool]:
    msg_uuid = _parse_uuid(msg_data.get("uuid")) or uuid_lib.uuid4()
    parent_uuid = _parse_uuid(msg_data.get("parent_uuid"))
    parent_msg = (
        Message.objects.filter(conversation=conversation, uuid=parent_uuid).first()
        if parent_uuid
        else None
    )
    role = str(msg_data.get("role") or "user").strip()[:20]
    if role not in ("user", "assistant", "system"):
        role = "assistant"
    content = str(msg_data.get("content") or "")
    thinking = msg_data.get("thinking")
    thinking_summary = msg_data.get("thinking_summary")
    thinking_segments = msg_data.get("thinking_segments")
    phases = msg_data.get("phases")
    tool_calls = msg_data.get("tool_calls")
    file_diff = msg_data.get("file_diff")

    existing = Message.objects.filter(uuid=msg_uuid).first()
    if existing is not None:
        if existing.conversation_id != conversation.pk:
            raise PermissionError("Message UUID belongs to a different conversation")
        update_fields: list[str] = []
        if content and content != existing.content:
            existing.content = content
            update_fields.append("content")
        if thinking is not None and thinking != existing.thinking:
            existing.thinking = thinking
            update_fields.append("thinking")
        if thinking_summary is not None and thinking_summary != existing.thinking_summary:
            existing.thinking_summary = thinking_summary
            update_fields.append("thinking_summary")
        if thinking_segments is not None and thinking_segments != existing.thinking_segments:
            existing.thinking_segments = thinking_segments
            update_fields.append("thinking_segments")
        if phases is not None and phases != existing.phases:
            existing.phases = phases
            update_fields.append("phases")
        if tool_calls is not None and tool_calls != existing.tool_calls:
            existing.tool_calls = tool_calls
            update_fields.append("tool_calls")
        if file_diff is not None and file_diff != existing.file_diff:
            existing.file_diff = file_diff
            update_fields.append("file_diff")
        if parent_msg is not None and existing.parent_id is None:
            existing.parent = parent_msg
            update_fields.append("parent")
        if update_fields:
            existing.save(update_fields=update_fields)
        return existing, False

    created_msg = Message.objects.create(
        uuid=msg_uuid,
        conversation=conversation,
        parent=parent_msg,
        role=role,
        content=content,
        thinking=thinking,
        thinking_summary=thinking_summary,
        thinking_segments=thinking_segments,
        phases=phases,
        tool_calls=tool_calls,
        file_diff=file_diff,
    )
    return created_msg, True


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def sync_local_conversation(request):
    """
    Idempotent bulk/turn sync endpoint for locally executed conversations.
    Safe to retry on network failures: conversation_uuid and message.uuid act as
    idempotency keys so duplicate rows are never created.
    """
    data = request.data if isinstance(request.data, dict) else {}
    conv_uuid = _parse_uuid(data.get("conversation_uuid")) or uuid_lib.uuid4()
    title = data.get("title")
    runtime_name = data.get("runtime_name")
    raw_messages = data.get("messages") or []
    if not isinstance(raw_messages, list):
        return Response({"error": "messages must be a list"}, status=400)
    if len(raw_messages) > 200:
        return Response({"error": "Too many messages in a single sync batch (max 200)"}, status=400)

    workspace = _resolve_workspace_for_sync(request)
    try:
        with transaction.atomic():
            conv, created, status_code = _get_or_create_owned_conversation(
                request.user,
                conv_uuid,
                title=title,
                runtime_name=runtime_name,
                workspace=workspace,
            )
            if conv is None:
                return Response({"error": "Conversation belongs to another user"}, status=status_code)

            synced_ids: list[str] = []
            saved_pks: list[int] = []
            new_user_msgs: list[Message] = []
            last_assistant: Message | None = None
            for item in raw_messages:
                if not isinstance(item, dict):
                    continue
                msg, msg_created = _upsert_message(conv, item)
                synced_ids.append(str(msg.uuid))
                saved_pks.append(msg.pk)
                if msg_created and msg.role == "user":
                    new_user_msgs.append(msg)
                if msg.role == "assistant":
                    last_assistant = msg

            _upsert_provider_session(conv, data.get("provider_session"), last_message=last_assistant)
            provider_session_cwd = (
                data.get("provider_session", {}).get("cwd")
                if isinstance(data.get("provider_session"), dict)
                else None
            )
            _link_conversation_to_sandbox(
                request.user,
                workspace,
                conv,
                sandbox_uuid=data.get("sandbox_uuid") or data.get("project_uuid"),
                cwd=data.get("cwd") or provider_session_cwd,
            )
    except PermissionError as exc:
        return Response({"error": str(exc)}, status=403)

    _update_search_vector_for_messages(saved_pks)
    for user_msg in new_user_msgs:
        _schedule_local_memory_extraction(request.user, user_msg, conv, workspace)
    return Response({
        "ok": True,
        "conversation_uuid": str(conv.uuid),
        "created": created,
        "synced_message_uuids": synced_ids,
        "synced_count": len(synced_ids),
    })


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def sync_local_run_start(request):
    """
    Register the start of a local agent run in Cloud so other devices immediately
    see the conversation as active and can attach to live updates.
    """
    data = request.data if isinstance(request.data, dict) else {}
    conv_uuid = _parse_uuid(data.get("conversation_uuid")) or uuid_lib.uuid4()
    req_uuid = _parse_uuid(data.get("request_uuid")) or uuid_lib.uuid4()
    user_msg_uuid = _parse_uuid(data.get("user_message_uuid")) or uuid_lib.uuid4()
    parent_uuid = _parse_uuid(data.get("parent_uuid"))
    prompt = str(data.get("content") or "")
    title = data.get("title") or (prompt.strip().splitlines()[0][:80] if prompt.strip() else "Local Agent Run")
    runtime_name = str(data.get("runtime_name") or "local")[:24]
    provider = str(data.get("provider") or "local")[:32]

    workspace = _resolve_workspace_for_sync(request)
    now = timezone.now()
    try:
        with transaction.atomic():
            conv, _, status_code = _get_or_create_owned_conversation(
                request.user,
                conv_uuid,
                title=title,
                runtime_name=runtime_name,
                workspace=workspace,
            )
            if conv is None:
                return Response({"error": "Conversation belongs to another user"}, status=status_code)

            project = _link_conversation_to_sandbox(
                request.user,
                workspace,
                conv,
                sandbox_uuid=data.get("sandbox_uuid") or data.get("project_uuid"),
                cwd=data.get("cwd"),
            )

            user_msg, _ = _upsert_message(
                conv,
                {
                    "uuid": str(user_msg_uuid),
                    "role": "user",
                    "content": prompt,
                    "parent_uuid": str(parent_uuid) if parent_uuid else None,
                },
            )

            existing_req = RequestModel.objects.filter(uuid=req_uuid).first()
            if existing_req is not None:
                if existing_req.user_id != request.user.pk:
                    return Response({"error": "Request belongs to another user"}, status=403)
                req_obj = existing_req
            else:
                req_obj = RequestModel.objects.create(
                    uuid=req_uuid,
                    user=request.user,
                    workspace=workspace,
                    conversation=conv,
                    parent=user_msg,
                    status="processing",
                    started_at=now,
                    last_activity_at=now,
                    provider=provider,
                    uses_byok=bool(data.get("uses_byok", False)),
                )
    except PermissionError as exc:
        return Response({"error": str(exc)}, status=403)

    _update_search_vector_for_messages([user_msg.pk])
    serialized = serialize_request(req_obj)
    emit_request_event(str(req_obj.uuid), "snapshot", {"request": serialized})
    viewers = get_request_viewer_count(str(req_obj.uuid))

    from chat.services.byos_mcp_bridge import issue_byos_mcp_token
    from chat.services.byos_runner import build_workspace_mcp_instructions
    from chat.services.memory_service import build_saved_context, memory_available

    memory_allowed = memory_available(request.user, conv)
    mcp_bridge_token = issue_byos_mcp_token(
        user=request.user,
        conversation=conv,
        project=project,
        workspace=workspace,
        cwd=str(data.get("cwd") or "/workspace"),
    )
    prev_user_texts = list(
        Message.objects.filter(conversation=conv, role="user")
        .exclude(pk=user_msg.pk)
        .order_by("-created_at")
        .values_list("content", flat=True)[:1]
    )
    saved_context = build_saved_context(
        request.user,
        conv,
        prompt,
        previous_user_messages=prev_user_texts,
    )
    mcp_instructions = build_workspace_mcp_instructions(
        memory_allowed=memory_allowed,
        local_agent=True,
    )
    return Response({
        "ok": True,
        "conversation_uuid": str(conv.uuid),
        "request_uuid": str(req_obj.uuid),
        "user_message_uuid": str(user_msg.uuid),
        "viewers": viewers,
        "canceled": req_obj.status == "canceled" or is_request_cancelled(str(req_obj.uuid)),
        "mcp_bridge_token": mcp_bridge_token,
        "memory_allowed": memory_allowed,
        "saved_context": saved_context,
        "mcp_instructions": mcp_instructions,
    })


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def sync_local_run_delta(request):
    """
    Publish a batched live delta from a running local agent onto RequestEventBus
    so other connected devices (mobile/web) receive real-time progress.
    """
    data = request.data if isinstance(request.data, dict) else {}
    req_uuid = _parse_uuid(data.get("request_uuid"))
    if not req_uuid:
        return Response({"error": "request_uuid is required"}, status=400)

    req_obj = get_object_or_404(RequestModel.objects.select_related("conversation"), uuid=req_uuid, user=request.user)
    viewers = get_request_viewer_count(str(req_obj.uuid))
    canceled = req_obj.status == "canceled" or is_request_cancelled(str(req_obj.uuid))
    if canceled or req_obj.status in ("completed", "failed"):
        return Response({
            "ok": True,
            "canceled": canceled,
            "status": req_obj.status,
            "viewers": viewers,
        })

    delta_payload: dict[str, Any] = {}
    for field in ("content", "thinking", "tool_calls", "phases", "content_delta", "thinking_delta"):
        if field in data and data[field] is not None:
            delta_payload[field] = data[field]

    now = timezone.now()
    # Always publish live deltas immediately to RequestEventBus (Redis Streams + Channels),
    # but throttle PostgreSQL partial_* writes to at most once every 3s so live viewers
    # never hammer Postgres with high-frequency UPDATEs.
    should_persist_db = (
        req_obj.last_activity_at is None
        or (now - req_obj.last_activity_at).total_seconds() >= 3.0
    )
    if should_persist_db:
        update_fields = ["last_activity_at"]
        req_obj.last_activity_at = now
        if isinstance(data.get("content"), str):
            req_obj.partial_content = data["content"]
            update_fields.append("partial_content")
        if isinstance(data.get("thinking"), str):
            req_obj.partial_thinking = data["thinking"]
            update_fields.append("partial_thinking")
        if data.get("tool_calls") is not None:
            req_obj.partial_tool_calls = data["tool_calls"]
            update_fields.append("partial_tool_calls")
        if data.get("phases") is not None:
            req_obj.partial_phases = data["phases"]
            update_fields.append("partial_phases")
        req_obj.save(update_fields=update_fields)

    if delta_payload:
        emit_request_event(str(req_obj.uuid), "delta", delta_payload)

    title = data.get("title")
    if title and req_obj.conversation and not req_obj.conversation.title:
        req_obj.conversation.title = str(title)[:255]
        req_obj.conversation.save(update_fields=["title"])
        emit_request_event(
            str(req_obj.uuid),
            "title",
            {"title": req_obj.conversation.title, "conversation_id": str(req_obj.conversation_id)},
        )

    return Response({
        "ok": True,
        "canceled": False,
        "status": req_obj.status,
        "viewers": viewers,
    })


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def sync_local_run_finish(request):
    """
    Finalize a local agent run: idempotently persist the assistant message,
    mark the Request terminal, and broadcast the final snapshot to all viewers.
    """
    data = request.data if isinstance(request.data, dict) else {}
    req_uuid = _parse_uuid(data.get("request_uuid"))
    if not req_uuid:
        return Response({"error": "request_uuid is required"}, status=400)

    content = str(data.get("content") or "")
    thinking = data.get("thinking")
    phases = data.get("phases")
    tool_calls = data.get("tool_calls")
    file_diff = data.get("file_diff")
    error_message = data.get("error_message")
    assistant_uuid = _parse_uuid(data.get("assistant_message_uuid")) or uuid_lib.uuid4()
    now = timezone.now()

    saved_msg: Message | None = None
    with transaction.atomic():
        req_obj = (
            RequestModel.objects.select_for_update(of=("self",))
            .select_related("conversation", "parent")
            .filter(uuid=req_uuid, user=request.user)
            .first()
        )
        if req_obj is None:
            return Response({"error": "Not found"}, status=404)

        was_already_completed = req_obj.status == "completed"
        status_val = str(data.get("status") or "completed").strip().lower()
        if status_val not in ("completed", "failed", "canceled"):
            status_val = "completed"
        # Preserve remote cancellation so a finishing local process cannot overwrite
        # a user's cancel action from mobile/web due to a race condition.
        if req_obj.status == "canceled" or is_request_cancelled(str(req_obj.uuid)):
            status_val = "canceled"

        if req_obj.conversation and (content or thinking or tool_calls or phases or status_val == "completed"):
            saved_msg, _ = _upsert_message(
                req_obj.conversation,
                {
                    "uuid": str(assistant_uuid),
                    "role": "assistant",
                    "parent_uuid": str(req_obj.parent.uuid) if req_obj.parent else None,
                    "content": content,
                    "thinking": thinking,
                    "phases": phases,
                    "tool_calls": tool_calls,
                    "file_diff": file_diff,
                },
            )
            _upsert_provider_session(
                req_obj.conversation,
                data.get("provider_session"),
                last_message=saved_msg,
            )

        req_obj.status = status_val
        req_obj.completed_at = req_obj.completed_at or now
        req_obj.last_activity_at = now
        if req_obj.started_at:
            req_obj.duration_seconds = max(0.0, (req_obj.completed_at - req_obj.started_at).total_seconds())
        if error_message:
            req_obj.error_message = str(error_message)
        if content:
            req_obj.partial_content = content
        if thinking is not None:
            req_obj.partial_thinking = thinking
        if phases is not None:
            req_obj.partial_phases = phases
        if tool_calls is not None:
            req_obj.partial_tool_calls = tool_calls
        req_obj.save(
            update_fields=[
                "status",
                "completed_at",
                "last_activity_at",
                "duration_seconds",
                "error_message",
                "partial_content",
                "partial_thinking",
                "partial_phases",
                "partial_tool_calls",
            ]
        )

        title = data.get("title")
        provisional = data.get("provisional_title")
        conv = req_obj.conversation
        updated_title = None
        if (conv and req_obj.parent and provisional and status_val == "completed"
                and not was_already_completed and not req_obj.parent.parent_id
                and provisional == req_obj.parent.content.strip().split("\n")[0].strip()[:80]
                and not conv.messages.filter(role="user").exclude(pk=req_obj.parent.pk).exists()
                and not conv.messages.filter(role="assistant").exclude(pk=saved_msg.pk).exists()):
            updated_title = save_generated_title(conv, clean_title(title), original_title=provisional)
        elif title and conv and not conv.title and not provisional:
            conv.title = str(title)[:255]
            conv.save(update_fields=["title"])

    if updated_title:
        emit_request_event(str(req_obj.uuid), "title", {
            "title": updated_title, "conversation_id": str(conv.uuid),
        })
    if saved_msg is not None:
        _update_search_vector_for_messages([saved_msg.pk])

    if status_val == "completed" and not was_already_completed and req_obj.conversation and req_obj.parent:
        _schedule_local_memory_extraction(
            request.user,
            req_obj.parent,
            req_obj.conversation,
            req_obj.workspace or req_obj.conversation.workspace,
        )

    serialized = serialize_request(req_obj)
    emit_request_event(str(req_obj.uuid), "snapshot", {"request": serialized})
    return Response({
        "ok": True,
        "request": serialized,
        "assistant_message_uuid": str(saved_msg.uuid) if saved_msg else None,
    })
