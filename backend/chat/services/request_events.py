"""
Monotonic, sequence-numbered event bus for Chat Request streaming.

Provides a single unified event log per Request backed by Redis Streams when
REDIS_URL is configured (with an automatic thread-safe in-memory ring buffer
fallback for local development, self-hosted setups without Redis, and tests).

Also dispatches live events to Django Channels in strict per-request order
without blocking the LLM streaming thread.
"""
from __future__ import annotations

import json
import logging
import sys
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional, Tuple

from django.conf import settings

logger = logging.getLogger(__name__)

EVENT_STREAM_TTL_SECONDS = 3600
EVENT_STREAM_MAXLEN = 5000
IN_MEMORY_MAXLEN = 2000
IN_MEMORY_MAX_REQUESTS = 500

# Atomic Redis Lua script: assigns monotonic seq, appends to stream with explicit
# "<seq>-0" entry ID so XRANGE queries map directly to seq numbers, and refreshes TTL.
_REDIS_EMIT_LUA = """
local seq = redis.call('INCR', KEYS[1])
local entry_id = tostring(seq) .. '-0'
redis.call('XADD', KEYS[2], 'MAXLEN', '~', tonumber(ARGV[2]), entry_id, 'payload', ARGV[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
return seq
"""

_redis_client = None
_redis_emit_script = None
_redis_init_lock = threading.Lock()
_redis_disabled = False

# In-memory fallback store
_mem_lock = threading.Lock()
_mem_streams: Dict[str, Dict[str, Any]] = {}

# Per-request ordered broadcast queue (eliminates ThreadPoolExecutor reordering races)
_broadcast_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="req_event_ws")
_dispatch_lock = threading.Lock()
_dispatch_queues: Dict[str, deque] = {}
_dispatch_active: set[str] = set()


def _use_redis() -> bool:
    if _redis_disabled:
        return False
    redis_url = getattr(settings, "REDIS_URL", "") or ""
    if not redis_url or "test" in sys.argv:
        return False
    return True


def _get_redis():
    global _redis_client, _redis_emit_script, _redis_disabled
    if not _use_redis():
        return None, None
    if _redis_client is not None:
        return _redis_client, _redis_emit_script
    with _redis_init_lock:
        if _redis_client is not None:
            return _redis_client, _redis_emit_script
        try:
            import redis

            client = redis.Redis.from_url(
                settings.REDIS_URL,
                decode_responses=True,
                socket_connect_timeout=2,
                socket_timeout=2,
            )
            script = client.register_script(_REDIS_EMIT_LUA)
            _redis_client = client
            _redis_emit_script = script
            return _redis_client, _redis_emit_script
        except Exception as exc:
            logger.warning("RequestEventBus: failed to initialize Redis, falling back to in-memory: %s", exc)
            _redis_disabled = True
            return None, None


def _seq_key(request_id: str) -> str:
    return f"chat:req:{request_id}:seq"


def _stream_key(request_id: str) -> str:
    return f"chat:req:{request_id}:events"


def _prune_mem_streams_locked() -> None:
    if len(_mem_streams) <= IN_MEMORY_MAX_REQUESTS:
        return
    now = time.monotonic()
    expired = [
        rid for rid, entry in _mem_streams.items()
        if (now - entry["updated_at"]) > EVENT_STREAM_TTL_SECONDS
    ]
    for rid in expired:
        _mem_streams.pop(rid, None)
    if len(_mem_streams) > IN_MEMORY_MAX_REQUESTS:
        oldest = sorted(_mem_streams.items(), key=lambda kv: kv[1]["updated_at"])
        for rid, _ in oldest[: len(_mem_streams) - IN_MEMORY_MAX_REQUESTS]:
            _mem_streams.pop(rid, None)


def _append_in_memory(request_id: str, event_type: str, data: Dict[str, Any]) -> Dict[str, Any]:
    now = time.monotonic()
    with _mem_lock:
        entry = _mem_streams.get(request_id)
        if entry is None:
            entry = {
                "seq": 0,
                "events": deque(maxlen=IN_MEMORY_MAXLEN),
                "updated_at": now,
            }
            _mem_streams[request_id] = entry
            _prune_mem_streams_locked()
        entry["seq"] += 1
        seq = entry["seq"]
        event = {
            "seq": seq,
            "type": event_type,
            "data": data,
        }
        entry["events"].append(event)
        entry["updated_at"] = now
        return event


def _drain_request_queue(request_id: str) -> None:
    from asgiref.sync import async_to_sync
    from channels.layers import get_channel_layer

    group_name = f"request_{request_id}"
    while True:
        with _dispatch_lock:
            q = _dispatch_queues.get(request_id)
            if not q:
                _dispatch_queues.pop(request_id, None)
                _dispatch_active.discard(request_id)
                return
            channel_message = q.popleft()

        try:
            channel_layer = get_channel_layer()
            if channel_layer:
                async_to_sync(channel_layer.group_send)(group_name, channel_message)
        except Exception:
            # Never crash the drain worker; clients can recover via after_seq/sync.
            pass


def enqueue_group_message(request_id: str, channel_message: Dict[str, Any]) -> None:
    """Enqueue a Channels group_send for a request in strict FIFO order."""
    rid = str(request_id)
    should_schedule = False
    with _dispatch_lock:
        q = _dispatch_queues.get(rid)
        if q is None:
            q = deque()
            _dispatch_queues[rid] = q
        q.append(channel_message)
        if rid not in _dispatch_active:
            _dispatch_active.add(rid)
            should_schedule = True

    if should_schedule:
        try:
            _broadcast_executor.submit(_drain_request_queue, rid)
        except Exception:
            with _dispatch_lock:
                _dispatch_active.discard(rid)


def emit_request_event(
    request_id: str,
    event_type: str,
    data: Dict[str, Any],
    *,
    broadcast: bool = True,
) -> Dict[str, Any]:
    """Append a sequence-numbered event to the request stream and broadcast it."""
    rid = str(request_id)
    event: Optional[Dict[str, Any]] = None

    client, emit_script = _get_redis()
    if client is not None and emit_script is not None:
        try:
            payload_json = json.dumps({"type": event_type, "data": data}, separators=(",", ":"))
            seq = int(
                emit_script(
                    keys=[_seq_key(rid), _stream_key(rid)],
                    args=[payload_json, EVENT_STREAM_MAXLEN, EVENT_STREAM_TTL_SECONDS],
                )
            )
            event = {
                "seq": seq,
                "type": event_type,
                "data": data,
            }
        except Exception as exc:
            logger.warning("RequestEventBus: Redis emit failed for %s, using in-memory: %s", rid, exc)

    if event is None:
        event = _append_in_memory(rid, event_type, data)

    if broadcast:
        enqueue_group_message(
            rid,
            {
                "type": "request_event",
                "event": event,
            },
        )

    return event


def get_latest_request_seq(request_id: str) -> int:
    """Return the latest assigned sequence number for a request (0 if none)."""
    rid = str(request_id)
    client, _ = _get_redis()
    if client is not None:
        try:
            raw = client.get(_seq_key(rid))
            return int(raw) if raw is not None else 0
        except Exception:
            pass
    with _mem_lock:
        entry = _mem_streams.get(rid)
        return int(entry["seq"]) if entry else 0


def read_request_events(
    request_id: str,
    after_seq: int = 0,
    limit: int = 500,
) -> Tuple[List[Dict[str, Any]], bool, int]:
    """
    Read events with seq > after_seq.

    Returns (events, has_gap, latest_seq).
    has_gap is True when after_seq > 0 and some events after after_seq were
    trimmed/expired so the client should resync from a full snapshot.
    """
    rid = str(request_id)
    after_seq = max(0, int(after_seq or 0))
    limit = max(1, min(int(limit or 500), 2000))

    client, _ = _get_redis()
    if client is not None:
        try:
            seq_raw = client.get(_seq_key(rid))
            latest_seq = int(seq_raw) if seq_raw is not None else 0
            if latest_seq == 0:
                return [], after_seq > 0, 0
            if after_seq >= latest_seq:
                return [], False, latest_seq

            stream_key = _stream_key(rid)
            first_entries = client.xrange(stream_key, min="-", max="+", count=1)
            if not first_entries:
                return [], True, latest_seq
            first_seq = int(str(first_entries[0][0]).split("-", 1)[0])
            if after_seq > 0 and first_seq > after_seq + 1:
                return [], True, latest_seq

            start_id = f"{after_seq + 1}-0"
            raw_entries = client.xrange(stream_key, min=start_id, max="+", count=limit)
            events: List[Dict[str, Any]] = []
            for entry_id, fields in raw_entries:
                seq = int(str(entry_id).split("-", 1)[0])
                raw_payload = fields.get("payload")
                if not raw_payload:
                    continue
                parsed = json.loads(raw_payload)
                events.append({
                    "seq": seq,
                    "type": parsed.get("type"),
                    "data": parsed.get("data") or {},
                })
            return events, False, latest_seq
        except Exception as exc:
            logger.warning("RequestEventBus: Redis read failed for %s: %s", rid, exc)

    with _mem_lock:
        entry = _mem_streams.get(rid)
        if not entry:
            return [], after_seq > 0, 0
        latest_seq = int(entry["seq"])
        if after_seq >= latest_seq:
            return [], False, latest_seq
        buf = entry["events"]
        if not buf:
            return [], True, latest_seq
        first_seq = int(buf[0]["seq"])
        if after_seq > 0 and first_seq > after_seq + 1:
            return [], True, latest_seq
        events = [ev for ev in buf if int(ev["seq"]) > after_seq][:limit]
        return events, False, latest_seq


def clear_request_events(request_id: str) -> None:
    """Clear stored events for a request (primarily for tests)."""
    rid = str(request_id)
    with _mem_lock:
        _mem_streams.pop(rid, None)
    client, _ = _get_redis()
    if client is not None:
        try:
            client.delete(_seq_key(rid), _stream_key(rid))
        except Exception:
            pass
