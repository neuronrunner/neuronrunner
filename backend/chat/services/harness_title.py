"""Standalone, read-only session lookup shared by Desktop and BYOS guests."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys


def clean_title(value):
    if not isinstance(value, str) or any(ord(c) < 32 for c in value):
        return ""
    value = " ".join(value.split())
    if len(value) > 80 or value.startswith(("<", "#", "Prior conversation", "Docker sandbox desktop")):
        return ""
    if re.fullmatch(r"\(?untitled(?: conversation)?\)?|new (?:chat|conversation|session)(?: - .*)?|conversation|session", value, re.I):
        return ""
    return value


def database_title(path, table, sid):
    if not path.is_file():
        return ""
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.1)
    try:
        # Codex often puts the entire prompt (including harness instructions)
        # in the title column until it has a distinct thread name.
        where = " AND title IS NOT first_user_message" if table == "threads" else ""
        row = db.execute(f"SELECT title FROM {table} WHERE id = ?{where}", (sid,)).fetchone()
        return clean_title(row[0]) if row else ""
    finally:
        db.close()


def recent_records(path):
    if not path.is_file():
        return
    with path.open("rb") as stream:
        size = stream.seek(0, 2)
        stream.seek(max(0, size - 256 * 1024))
        for line in reversed(stream.read().splitlines()):
            try:
                record = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            if isinstance(record, dict):
                yield record


def lookup(provider, sid, cwd):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}", sid):
        return ""
    home = Path.home()
    if provider == "opencode":
        data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
        db = data / "opencode/opencode.db"
        for table in ("session_v2", "session"):
            try:
                title = database_title(db, table, sid)
                if title:
                    return title
            except sqlite3.Error:
                continue
    elif provider == "codex":
        root = Path(os.environ.get("CODEX_HOME") or home / ".codex")
        for item in recent_records(root / "session_index.jsonl"):
            if item.get("id") == sid:
                return clean_title(item.get("thread_name"))
        for db in sorted(root.glob("state_*.sqlite"), reverse=True)[:3]:
            try:
                title = database_title(db, "threads", sid)
                if title:
                    return title
            except sqlite3.Error:
                continue
    elif provider == "claude":
        root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude")
        project = re.sub(r"[^a-zA-Z0-9]", "-", str(Path(cwd).resolve()))
        for item in recent_records(root / "projects" / project / (sid + ".jsonl")):
            if item.get("sessionId", sid) == sid and item.get("type") in ("custom-title", "ai-title"):
                return clean_title(item.get("customTitle") or item.get("aiTitle"))
    elif provider in ("agy", "antigravity"):
        result = subprocess.run(
            ["agy", "conversations", "list", "--limit", "40", "--sort", "age"],
            capture_output=True, timeout=1, encoding="utf-8", env=dict(os.environ, NO_COLOR="1"),
        )
        column = None
        for line in result.stdout.splitlines():
            if line.startswith("ID ") and "TITLE" in line:
                column = line.index("TITLE")
            elif column is not None and line.split(maxsplit=1)[:1] == [sid]:
                return clean_title(line[column:])
    return ""


if __name__ == "__main__":
    try:
        print(lookup(*sys.argv[1:4]))
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError):
        pass  # Missing CLI, profile, or unsupported schema: keep the normal fallback.
