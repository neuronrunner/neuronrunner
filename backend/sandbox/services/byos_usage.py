"""Live subscription quota probing for BYOS CLI harnesses running inside a workspace VM."""
from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import re
from typing import Any

from django.core.cache import cache

from sandbox.services.byos_models import _read_vm_command_output

logger = logging.getLogger(__name__)

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_CACHE_TTL_SECONDS = 45
_NEGATIVE_CACHE_TTL_SECONDS = 10

_VM_CODEX_QUOTA_SCRIPT = (
    "python3 -c '"
    "import glob, json, os\n"
    "files = sorted(glob.glob(os.path.expanduser(\"~/.codex/sessions/*/*/*/*.jsonl\")), "
    "key=lambda p: os.path.getmtime(p), reverse=True)\n"
    "for f in files[:6]:\n"
    "    try:\n"
    "        with open(f, \"rb\") as fh:\n"
    "            fh.seek(0, os.SEEK_END)\n"
    "            sz = fh.tell()\n"
    "            fh.seek(max(0, sz - 262144))\n"
    "            data = fh.read().decode(\"utf-8\", \"ignore\")\n"
    "        for line in reversed(data.splitlines()):\n"
    "            if \"rate_limits\" not in line:\n"
    "                continue\n"
    "            d = json.loads(line)\n"
    "            rl = (d.get(\"payload\") or {}).get(\"rate_limits\") or d.get(\"rate_limits\")\n"
    "            if isinstance(rl, dict) and (rl.get(\"primary\") or rl.get(\"secondary\")):\n"
    "                print(json.dumps(rl))\n"
    "                raise SystemExit(0)\n"
    "    except Exception:\n"
    "        pass\n"
    "' 2>/dev/null"
)

_VM_CLAUDE_QUOTA_SCRIPT = (
    "python3 -c '"
    "import json, os, urllib.request\n"
    "for rel in (\"~/.claude/.credentials.json\", \"~/.config/claude/credentials.json\", "
    "\"/home/workspace/.claude/.credentials.json\", \"/root/.claude/.credentials.json\"):\n"
    "    p = os.path.expanduser(rel)\n"
    "    if not os.path.isfile(p):\n"
    "        continue\n"
    "    try:\n"
    "        d = json.load(open(p))\n"
    "        tok = (d.get(\"claudeAiOauth\") or {}).get(\"accessToken\") or d.get(\"accessToken\")\n"
    "        if not tok:\n"
    "            continue\n"
    "        req = urllib.request.Request(\n"
    "            \"https://api.anthropic.com/api/oauth/usage\",\n"
    "            headers={\"Authorization\": \"Bearer \" + tok, \"Accept\": \"application/json\", "
    "\"anthropic-beta\": \"oauth-2025-04-20\"},\n"
    "        )\n"
    "        with urllib.request.urlopen(req, timeout=5) as resp:\n"
    "            print(resp.read().decode(\"utf-8\", \"ignore\"))\n"
    "            raise SystemExit(0)\n"
    "    except Exception:\n"
    "        pass\n"
    "' 2>/dev/null"
)


def _clamp_percent(value: float) -> int:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return 0
    return max(0, min(100, int(round(num))))


def _to_iso_if_valid(raw: Any) -> str | None:
    if isinstance(raw, (int, float)) and raw > 0:
        ts = float(raw) / 1000.0 if float(raw) > 1e12 else float(raw)
        try:
            return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(raw, str) and raw.strip():
        candidate = raw.strip()
        try:
            parsed = datetime.fromisoformat(candidate.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        except ValueError:
            return None
    return None


def _is_expired(iso_str: str | None, now_ts: float) -> bool:
    if not iso_str:
        return False
    try:
        parsed = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp() <= now_ts
    except ValueError:
        return False


def _format_window_label(window_val: str | None, fallback_name: str | None = None) -> str:
    w = (window_val or "").strip().lower()
    n = (fallback_name or "").strip().lower()
    if w == "5h" or "five hour" in n or "5-hour" in n or "5h" in n:
        return "5h"
    if w in ("weekly", "7d") or "weekly" in n or "7-day" in n or "7d" in n:
        return "Weekly"
    if w in ("daily", "24h") or "daily" in n:
        return "Daily"
    return (fallback_name or window_val or "Limit").strip()


def _format_minutes_label(minutes: float | None) -> tuple[str, str]:
    if not minutes or minutes <= 0:
        return "limit", "Limit"
    if minutes >= 10000:
        return "weekly", "Weekly"
    if minutes >= 1400:
        days = int(round(minutes / 1440.0))
        return f"{days}d", ("Weekly" if days == 7 else f"{days}d")
    if minutes >= 60:
        hours = int(round(minutes / 60.0))
        return f"{hours}h", f"{hours}h"
    mins = int(round(minutes))
    return f"{mins}m", f"{mins}m"


def parse_antigravity_usage_output(raw_output: str) -> list[dict[str, Any]]:
    """Parse `agy usage --json` or tab-separated `agy usage` output into normalized quota groups."""
    cleaned = _ANSI_RE.sub("", raw_output or "").strip()
    if not cleaned:
        return []

    brace_idx = cleaned.find("{")
    if brace_idx != -1:
        try:
            parsed = json.loads(cleaned[brace_idx:])
            raw_groups = (
                ((parsed.get("command") or {}).get("data") or {}).get("groups")
                or (parsed.get("data") or {}).get("groups")
                or parsed.get("groups")
            )
            if isinstance(raw_groups, list):
                groups: list[dict[str, Any]] = []
                for group in raw_groups:
                    if not isinstance(group, dict):
                        continue
                    name = str(group.get("name") or "").strip()
                    buckets: list[dict[str, Any]] = []
                    for bucket in group.get("buckets") or []:
                        if not isinstance(bucket, dict):
                            continue
                        frac = bucket.get("remaining_fraction")
                        if frac is None:
                            frac = bucket.get("remainingFraction")
                        if not isinstance(frac, (int, float)):
                            continue
                        win = str(bucket.get("window") or "").strip() or None
                        bkt: dict[str, Any] = {
                            "id": str(bucket.get("id") or f"{name}-{win or len(buckets)}"),
                            "label": _format_window_label(win, str(bucket.get("name") or "")),
                            "window": win,
                            "remainingPercent": _clamp_percent(float(frac) * 100.0),
                            "resetAt": _to_iso_if_valid(bucket.get("reset_time") or bucket.get("resetTime")),
                        }
                        if isinstance(bucket.get("description"), str):
                            bkt["description"] = bucket["description"]
                        buckets.append(bkt)
                    buckets.sort(
                        key=lambda b: 0 if b["label"] == "5h" else (1 if b["label"] == "Weekly" else 2)
                    )
                    if name and buckets:
                        entry: dict[str, Any] = {"name": name, "buckets": buckets}
                        if isinstance(group.get("description"), str):
                            entry["modelsHint"] = group["description"]
                        groups.append(entry)
                if groups:
                    return groups
        except ValueError:
            pass

    # TSV fallback: Group\tLimit Name\t95%\t2027-01-01T16:35:50Z
    by_group: dict[str, list[dict[str, Any]]] = {}
    for line in cleaned.splitlines():
        parts = [p.strip() for p in line.split("\t")]
        if len(parts) < 3:
            continue
        group_name, limit_name, pct_str = parts[0], parts[1], parts[2]
        reset_str = parts[3] if len(parts) > 3 else ""
        match = re.search(r"(\d+(?:\.\d+)?)\s*%", pct_str)
        if not group_name or not match:
            continue
        label = _format_window_label(None, limit_name)
        by_group.setdefault(group_name, []).append(
            {
                "id": re.sub(r"[^a-z0-9]+", "-", f"{group_name}-{label}".lower()).strip("-"),
                "label": label,
                "window": label.lower(),
                "remainingPercent": _clamp_percent(float(match.group(1))),
                "resetAt": _to_iso_if_valid(reset_str),
            }
        )
    return [
        {
            "name": name,
            "buckets": sorted(
                buckets,
                key=lambda b: 0 if b["label"] == "5h" else (1 if b["label"] == "Weekly" else 2),
            ),
        }
        for name, buckets in by_group.items()
    ]


def parse_codex_rate_limits(
    rate_limits: Any, *, now_ts: float | None = None
) -> tuple[list[dict[str, Any]], str | None]:
    if not isinstance(rate_limits, dict):
        return [], None
    now = now_ts if now_ts is not None else datetime.now(timezone.utc).timestamp()
    buckets: list[dict[str, Any]] = []
    for key, fallback_mins in (("primary", 300), ("secondary", 10080)):
        entry = rate_limits.get(key)
        if not isinstance(entry, dict):
            continue
        used = entry.get("used_percent")
        if not isinstance(used, (int, float)):
            continue
        window_mins = entry.get("window_minutes") or fallback_mins
        win, label = _format_minutes_label(float(window_mins))
        reset_iso = _to_iso_if_valid(entry.get("resets_at"))
        expired = _is_expired(reset_iso, now)
        buckets.append(
            {
                "id": f"codex-{key}",
                "label": label,
                "window": win,
                "remainingPercent": 100 if expired else _clamp_percent(100.0 - float(used)),
                "resetAt": None if expired else reset_iso,
            }
        )
    raw_plan = str(rate_limits.get("plan_type") or "").strip()
    plan_label = raw_plan.capitalize() if raw_plan else None
    if not buckets:
        return [], plan_label
    return [
        {
            "name": f"Codex ({plan_label})" if plan_label else "Codex",
            "buckets": buckets,
        }
    ], plan_label


def parse_claude_usage_payload(
    payload: Any, *, now_ts: float | None = None
) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    now = now_ts if now_ts is not None else datetime.now(timezone.utc).timestamp()
    buckets: list[dict[str, Any]] = []
    for field, win, label in (("five_hour", "5h", "5h"), ("seven_day", "weekly", "Weekly")):
        raw = payload.get(field)
        if not isinstance(raw, dict):
            continue
        util = raw.get("utilization")
        if not isinstance(util, (int, float)):
            continue
        reset_iso = _to_iso_if_valid(raw.get("resets_at"))
        expired = _is_expired(reset_iso, now)
        buckets.append(
            {
                "id": f"claude-{field}",
                "label": label,
                "window": win,
                "remainingPercent": 100 if expired else _clamp_percent(100.0 - float(util)),
                "resetAt": None if expired else reset_iso,
            }
        )
    if not buckets:
        return []
    return [{"name": "Claude Code", "buckets": buckets}]


def fetch_vm_byos_usage(
    provider: str,
    *,
    runtime=None,
    workspace_id: str = "",
    runtime_scope: str = "",
    force_refresh: bool = False,
) -> dict[str, Any]:
    """Probe BYOS subscription quota inside an already-running workspace VM runtime."""
    fetched_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    if provider not in ("antigravity_sub", "openai_sub", "anthropic_sub"):
        return {
            "ok": False,
            "provider": provider,
            "source": "unavailable",
            "groups": [],
            "fetchedAt": fetched_at,
        }

    scope_part = runtime_scope or "default"
    cache_key = f"byos_usage:{workspace_id}:{scope_part}:{provider}"
    if workspace_id and not force_refresh:
        cached = cache.get(cache_key)
        if isinstance(cached, dict):
            return cached

    if runtime is None:
        return {
            "ok": False,
            "provider": provider,
            "source": "no_running_vm",
            "groups": [],
            "fetchedAt": fetched_at,
        }

    snapshot: dict[str, Any] = {
        "ok": False,
        "provider": provider,
        "source": "unavailable",
        "groups": [],
        "fetchedAt": fetched_at,
    }

    try:
        if provider == "antigravity_sub":
            stdout, _code = _read_vm_command_output(runtime, "agy usage --json", timeout=10)
            groups = parse_antigravity_usage_output(stdout)
            if groups:
                snapshot = {
                    "ok": True,
                    "provider": provider,
                    "source": "agy_cli",
                    "planLabel": None,
                    "groups": groups,
                    "fetchedAt": fetched_at,
                }
        elif provider == "openai_sub":
            stdout, _code = _read_vm_command_output(runtime, _VM_CODEX_QUOTA_SCRIPT, timeout=6)
            if stdout.strip():
                groups, plan_label = parse_codex_rate_limits(json.loads(stdout.strip()))
                if groups:
                    snapshot = {
                        "ok": True,
                        "provider": provider,
                        "source": "codex_sessions",
                        "planLabel": plan_label,
                        "groups": groups,
                        "fetchedAt": fetched_at,
                    }
        elif provider == "anthropic_sub":
            stdout, _code = _read_vm_command_output(runtime, _VM_CLAUDE_QUOTA_SCRIPT, timeout=7)
            if stdout.strip():
                groups = parse_claude_usage_payload(json.loads(stdout.strip()))
                if groups:
                    snapshot = {
                        "ok": True,
                        "provider": provider,
                        "source": "claude_oauth",
                        "planLabel": None,
                        "groups": groups,
                        "fetchedAt": fetched_at,
                    }
    except Exception as exc:
        logger.debug("VM BYOS usage probe failed for %s: %s", provider, exc)

    if workspace_id:
        cache.set(
            cache_key,
            snapshot,
            timeout=_CACHE_TTL_SECONDS if snapshot.get("ok") else _NEGATIVE_CACHE_TTL_SECONDS,
        )
    return snapshot
