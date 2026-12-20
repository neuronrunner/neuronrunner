"""Token-based context window inspection for a conversation."""
from __future__ import annotations

import json
import math
from typing import Any

from chat.models import Conversation, ConversationProviderSession, Message, Request, Tool as BuiltinTool
from chat.services.byos_runner import (
    _RESUMABLE_CLI_BINARIES,
    _WORKSPACE_MCP_INSTRUCTIONS,
    _agent_environment_notes,
    byos_max_prompt_bytes,
    hash_system_prompt,
    is_byos_model,
)
from chat.services.chat_service import ChatService
from chat.services.tool_history import tool_history_text


def estimate_tokens(text: str | None) -> int:
    """Estimate token count using ~4 characters per token (minimum 1 for non-empty text)."""
    if not text:
        return 0
    s = str(text)
    if not s:
        return 0
    return max(1, math.ceil(len(s) / 4))


def _resolve_model_for_context(conversation: Conversation, model_name: str | None):
    from model.models import Model

    workspace = getattr(conversation, 'workspace', None)
    if model_name:
        cleaned = str(model_name).strip()
        base_name = cleaned.split(':', 1)[0].strip() if ':' in cleaned else cleaned
        candidates = [base_name] if base_name == cleaned else [base_name, cleaned]
        for candidate in candidates:
            if not candidate:
                continue
            if workspace is not None:
                found = Model.objects.filter(name=candidate, workspace=workspace).select_related('llm_config').first()
                if found:
                    return found
            found = Model.objects.filter(name=candidate, workspace__isnull=True).select_related('llm_config').first()
            if found:
                return found

    last_req = (
        Request.objects
        .filter(conversation=conversation, model__isnull=False)
        .select_related('model', 'model__llm_config')
        .order_by('-created_at')
        .first()
    )
    return last_req.model if last_req else None


def _active_message_chain(conversation: Conversation) -> list[Message]:
    """Return the active linear message chain ending at the latest message without N+1 queries."""
    all_messages = list(
        conversation.messages
        .defer('search_vector')
        .prefetch_related('attachments')
    )
    if not all_messages:
        return []

    by_id = {m.pk: m for m in all_messages}
    latest = max(all_messages, key=lambda m: (m.created_at, m.pk))

    chain: list[Message] = []
    curr: Message | None = latest
    seen: set[int] = set()
    while curr is not None and curr.pk not in seen:
        seen.add(curr.pk)
        chain.append(curr)
        curr = by_id.get(curr.parent_id) if curr.parent_id else None
    chain.reverse()
    return chain


def _estimate_attachment_tokens(message: Message) -> tuple[int, int]:
    """Return (tokens, count) for attachments stored on a user message."""
    tokens = 0
    count = 0
    for att in message.attachments.all():
        count += 1
        ctype = (att.content_type or '').lower()
        if ctype.startswith('image/'):
            tokens += 1024
        else:
            # Cap per-file text contribution to match attachment extraction bounds.
            size_bytes = max(0, int(att.file_size or 0))
            tokens += min(6000, max(64, size_bytes // 4))
    return tokens, count


def _estimate_api_tool_schema_tokens(conversation: Conversation) -> tuple[int, int]:
    """Estimate token footprint of enabled built-in + MCP tool definitions for non-BYOS models."""
    excluded = {
        'sandbox_create', 'sandbox_list', 'sandbox_use', 'display_image',
        'title_generation', 'web_fetch', 'view_image', 'image_search',
        'directory_create', 'file_rename', 'desktop',
    }
    tools_qs = BuiltinTool.objects.filter(enabled=True, is_builtin=True).exclude(name__in=excluded)
    schemas = [t.to_function_schema() for t in tools_qs]
    if not schemas:
        return 0, 0
    return estimate_tokens(json.dumps(schemas, ensure_ascii=False)), len(schemas)


def compute_conversation_context_usage(
    conversation: Conversation,
    *,
    user=None,
    model_name: str | None = None,
    system_prompt: str | None = None,
    system_prompt_chars: int | None = None,
) -> dict[str, Any]:
    """Compute a detailed token-based context window breakdown for a conversation."""
    model_obj = _resolve_model_for_context(conversation, model_name)
    provider = getattr(model_obj, 'provider_name', '') or ''
    byos = bool(model_obj and is_byos_model(model_obj))
    context_limit = ChatService._resolve_max_context_tokens(model_obj) if model_obj else 128_000

    chain = _active_message_chain(conversation)

    # 1. System & environment instructions
    effective_system = system_prompt or ''
    custom_system_tokens = 0
    if effective_system:
        custom_system_tokens = estimate_tokens(effective_system)
    elif system_prompt_chars is not None and system_prompt_chars > 0:
        capped_chars = min(int(system_prompt_chars), 1_000_000)
        custom_system_tokens = max(1, math.ceil(capped_chars / 4))
    else:
        last_sys_req = (
            Request.objects
            .filter(conversation=conversation)
            .exclude(system_prompt__isnull=True)
            .exclude(system_prompt='')
            .order_by('-created_at')
            .first()
        )
        if last_sys_req:
            effective_system = last_sys_req.system_prompt or ''
            custom_system_tokens = estimate_tokens(effective_system)

    env_notes = _agent_environment_notes()
    if byos:
        system_parts = [env_notes, _WORKSPACE_MCP_INSTRUCTIONS, 'Workspace directory: /workspace']
        system_tokens = custom_system_tokens + sum(estimate_tokens(p) for p in system_parts if p)
        tool_def_tokens, tool_def_count = 0, 0
    else:
        # API/local models include the built-in tool guide (~1400 tokens) + tool schemas
        system_parts = [env_notes]
        system_tokens = 1400 + custom_system_tokens + sum(estimate_tokens(p) for p in system_parts if p)
        tool_def_tokens, tool_def_count = _estimate_api_tool_schema_tokens(conversation)

    # 2. Messages, tool activity, and attachments in active chain
    user_tokens = 0
    user_count = 0
    assistant_tokens = 0
    assistant_count = 0
    tool_activity_tokens = 0
    tool_call_count = 0
    attachment_tokens = 0
    attachment_count = 0

    assistant_indices = [idx for idx, m in enumerate(chain) if m.role == 'assistant']
    recent_assistant_indices = set(assistant_indices[-4:])

    for idx, msg in enumerate(chain):
        if msg.role == 'user':
            user_count += 1
            user_tokens += 4 + estimate_tokens(msg.content)
            att_tok, att_cnt = _estimate_attachment_tokens(msg)
            attachment_tokens += att_tok
            attachment_count += att_cnt
        elif msg.role == 'assistant':
            assistant_count += 1
            assistant_tokens += 4 + estimate_tokens(msg.content)
            calls = msg.tool_calls or []
            if isinstance(calls, list) and calls:
                tool_call_count += len(calls)
                limit = 8000 if idx in recent_assistant_indices else 1200
                activity = tool_history_text(calls, max_chars=limit)
                tool_activity_tokens += estimate_tokens(activity)

    estimated_total = (
        system_tokens
        + tool_def_tokens
        + user_tokens
        + assistant_tokens
        + tool_activity_tokens
        + attachment_tokens
    )

    # 3. Latest completed request's actual provider-reported token usage
    last_completed_req = (
        Request.objects
        .filter(conversation=conversation, status='completed')
        .select_related('model')
        .order_by('-completed_at', '-created_at')
        .first()
    )
    last_request_usage = None
    session_overhead_tokens = 0
    source = 'estimated'

    if last_completed_req and (
        last_completed_req.input_tokens
        or last_completed_req.output_tokens
        or last_completed_req.last_context_tokens
    ):
        req_input = int(last_completed_req.input_tokens or 0)
        req_output = int(last_completed_req.output_tokens or 0)
        req_cached = int(last_completed_req.cached_input_tokens or 0)
        req_last_ctx = int(last_completed_req.last_context_tokens or 0)
        last_req_model_name = last_completed_req.model.name if last_completed_req.model else None
        last_request_usage = {
            'input_tokens': req_input,
            'output_tokens': req_output,
            'cached_input_tokens': req_cached,
            'last_context_tokens': req_last_ctx or None,
            'model_name': last_req_model_name,
            'provider': last_completed_req.provider or '',
            'created_at': (last_completed_req.completed_at or last_completed_req.created_at).isoformat(),
        }
        same_target = (
            (model_obj is not None and last_completed_req.model_id == model_obj.pk)
            or (bool(provider) and last_completed_req.provider == provider)
            or model_obj is None
        )
        # Prefer the recorded single-window context occupancy (`last_context_tokens`) over
        # cumulative billing totals (`input_tokens + output_tokens`), which sum across all
        # tool-call rounds and would otherwise wildly inflate context occupancy.
        latest_assistant_msg = next((m for m in reversed(chain) if m.role == 'assistant'), None)
        latest_had_tools = bool(latest_assistant_msg and getattr(latest_assistant_msg, 'tool_calls', None))
        if req_last_ctx > 0:
            reported_total = req_last_ctx
        elif req_input > 0 and not latest_had_tools:
            reported_total = req_input + req_output
        else:
            reported_total = 0

        if same_target and reported_total > 0 and reported_total > estimated_total:
            session_overhead_tokens = reported_total - estimated_total
            source = 'provider_usage'

    # 4. Cross-agent session sync status
    sessions = list(
        ConversationProviderSession.objects
        .filter(conversation=conversation)
        .order_by('-updated_at')
    )
    synced_providers = [
        {
            'provider': s.provider,
            'updated_at': s.updated_at.isoformat(),
        }
        for s in sessions
    ]

    sync_mode = 'api'
    delta_turns = 0
    if byos:
        sync_mode = 'fresh'
        matching_session = next((s for s in sessions if s.provider == provider), None)
        binary_ok = (
            not matching_session.cli_binary
            or matching_session.cli_binary in _RESUMABLE_CLI_BINARIES
        ) if matching_session else False
        prompt_ok = True
        if matching_session and matching_session.system_prompt_hash and system_prompt is not None:
            prompt_ok = matching_session.system_prompt_hash == hash_system_prompt(system_prompt)
        if matching_session and binary_ok and prompt_ok and matching_session.last_synced_message_id and chain:
            match_idx = next(
                (i for i, m in enumerate(chain) if m.pk == matching_session.last_synced_message_id),
                None,
            )
            if match_idx is not None:
                delta_turns = max(0, len(chain) - 1 - match_idx)
                sync_mode = 'resume' if delta_turns == 0 else 'delta'

    used_tokens = estimated_total + session_overhead_tokens
    remaining_tokens = max(0, context_limit - used_tokens)
    used_percent = round(min(100.0, (used_tokens / context_limit) * 100.0), 2) if context_limit > 0 else 0.0
    remaining_percent = round(max(0.0, 100.0 - used_percent), 2)

    breakdown = [
        {'key': 'system', 'tokens': system_tokens, 'count': 1 if system_tokens else 0},
        {'key': 'tools', 'tokens': tool_def_tokens, 'count': tool_def_count},
        {'key': 'user_messages', 'tokens': user_tokens, 'count': user_count},
        {'key': 'assistant_messages', 'tokens': assistant_tokens, 'count': assistant_count},
        {'key': 'tool_activity', 'tokens': tool_activity_tokens, 'count': tool_call_count},
        {'key': 'attachments', 'tokens': attachment_tokens, 'count': attachment_count},
        {'key': 'session_overhead', 'tokens': session_overhead_tokens, 'count': 1 if session_overhead_tokens else 0},
    ]

    return {
        'conversation_id': str(conversation.uuid),
        'model': {
            'name': model_obj.name if model_obj else (model_name or ''),
            'display_name': (model_obj.display_name or model_obj.name) if model_obj else (model_name or ''),
            'provider': provider,
            'is_byos': byos,
            'context_length': context_limit,
        },
        'context_limit': context_limit,
        'used_tokens': used_tokens,
        'remaining_tokens': remaining_tokens,
        'used_percent': used_percent,
        'remaining_percent': remaining_percent,
        'source': source,
        'last_request_usage': last_request_usage,
        'breakdown': breakdown,
        'sync': {
            'mode': sync_mode,
            'delta_turns': delta_turns,
            'synced_providers': synced_providers,
            'handoff_byte_limit': byos_max_prompt_bytes(provider) if byos else None,
        },
    }
