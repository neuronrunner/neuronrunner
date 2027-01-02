"""
File tools for agent sandbox operations.
All operations run inside the user's project sandbox.
"""
from __future__ import annotations

import glob
import errno
import logging
import os
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any

try:
    from django.conf import settings
except ImportError:
    settings = None

logger = logging.getLogger(__name__)

WORKSPACE_ROOT = os.environ.get("WORKSPACE_ROOT", "/workspace")
SECRETS_PATH = Path("/var/lib/neuronrunner/secrets.json")
_RESERVED_ENV_KEYS = frozenset({
    "PATH", "HOME", "TERM", "PS1", "DISPLAY", "WORKSPACE_ROOT",
    "USER", "LOGNAME", "SHELL", "PWD", "OLDPWD", "LD_PRELOAD",
    "LD_LIBRARY_PATH", "PYTHONPATH", "PYTHONUNBUFFERED",
})


def _apply_vm_secrets(env: dict[str, str]) -> None:
    import json
    try:
        if not SECRETS_PATH.is_file():
            return
        data = json.loads(SECRETS_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            for k, v in data.items():
                if isinstance(k, str) and isinstance(v, str) and k not in _RESERVED_ENV_KEYS:
                    env[k] = v
    except (OSError, ValueError, TypeError):
        pass


class FileToolError(Exception):
    """Base exception for file tool errors."""
    pass


class FileNotFoundInSandbox(FileToolError):
    pass


class PathTraversalError(FileToolError):
    pass


def _get_workspace_root(workspace_root: str | Path | None = None) -> Path:
    if workspace_root is not None:
        return Path(workspace_root).resolve()
    import sys
    mod = sys.modules.get("sandbox.services.file_tools")
    mod_root = getattr(mod, "WORKSPACE_ROOT", None) if mod else None
    root = mod_root or os.environ.get("WORKSPACE_ROOT") or WORKSPACE_ROOT
    return Path(root).resolve()


def _normalize_path(path: str, workspace_root: str | None = None) -> Path:
    """Normalize and validate a path is within workspace root."""
    workspace_root_obj = _get_workspace_root(workspace_root)

    path_str = str(path or "").strip()
    if os.path.isabs(path_str):
        # 1. If path is already inside workspace_root (e.g. /workspace/default/foo or /tmp/.../foo)
        try:
            cand = Path(path_str).resolve()
            if cand == workspace_root_obj or str(cand).startswith(str(workspace_root_obj) + "/"):
                return cand
        except Exception:
            pass

        raise PathTraversalError(f"Path {path} is outside workspace root {workspace_root_obj}; use that root or a relative path")
    else:
        cand = (workspace_root_obj / path_str).resolve()
        if cand != workspace_root_obj and not str(cand).startswith(str(workspace_root_obj) + "/"):
            raise PathTraversalError(f"Path {path} is outside workspace root")
        return cand


def file_read(path: str, offset: int = 0, limit: int = 10000) -> dict:
    """Read a file from the sandbox workspace."""
    path_obj = None
    try:
        cand = _normalize_path(path)
        if cand.exists() and cand.is_file():
            path_obj = cand
    except Exception:
        pass

    if path_obj is None:
        # Fallback to .uploads/ directory (e.g. if agent requests "filename.md" instead of ".uploads/filename.md")
        filename = Path(str(path or "").strip()).name
        if filename:
            uploads_cand = _get_workspace_root() / ".uploads" / filename
            if uploads_cand.exists() and uploads_cand.is_file():
                path_obj = uploads_cand
            else:
                raise FileNotFoundInSandbox(f"File not found: {path}")
        else:
            raise FileNotFoundInSandbox(f"File not found: {path}")

    with open(path_obj, "r", encoding="utf-8") as f:
        f.seek(offset)
        content = f.read(limit)

    root_obj = _get_workspace_root()
    return {
        "path": str(path_obj.relative_to(root_obj)),
        "content": content,
        "size": path_obj.stat().st_size,
        "mime": "text/plain",
    }


def file_write(path: str, content: str, mode: str = "w") -> dict:
    """Write content to a file in the sandbox workspace."""
    path_obj = _normalize_path(path)
    path_obj.parent.mkdir(parents=True, exist_ok=True)

    with open(path_obj, mode, encoding="utf-8") as f:
        f.write(content)

    root_obj = _get_workspace_root()
    return {
        "path": str(path_obj.relative_to(root_obj)),
        "bytes_written": len(content.encode("utf-8")),
        "mode": mode,
    }


def file_patch(path: str, find: str, replace: str, count: int = 1) -> dict:
    """Find and replace text in a file."""
    path_obj = _normalize_path(path)
    if not path_obj.exists() or not path_obj.is_file():
        raise FileNotFoundInSandbox(f"File not found: {path}")

    with open(path_obj, "r", encoding="utf-8") as f:
        content = f.read()

    if find not in content:
        raise FileToolError(f"Pattern not found in file: {find}")

    occurrences = content.count(find)
    if count > 0 and occurrences > count:
        raise FileToolError(f"Pattern occurs {occurrences} times, but count={count} requested")

    new_content = content.replace(find, replace, count if count > 0 else occurrences)

    with open(path_obj, "w", encoding="utf-8") as f:
        f.write(new_content)

    root_obj = _get_workspace_root()
    return {
        "path": str(path_obj.relative_to(root_obj)),
        "replacements": min(count, occurrences) if count > 0 else occurrences,
    }


def file_content_search(pattern: str, directory: str | None = None, recursive: bool = True) -> dict:
    """Search for pattern in files within workspace."""
    import re

    root_obj = _get_workspace_root()
    if directory is None:
        base_path = root_obj
    else:
        base_path = _normalize_path(directory)
    matches = []

    if recursive:
        for root, dirs, files in os.walk(base_path):
            for file in files:
                file_path = os.path.join(root, file)
                try:
                    with open(file_path, "r", encoding="utf-8") as f:
                        content = f.read()
                        for line_num, line in enumerate(content.splitlines(), 1):
                            if pattern.lower() in line.lower() or re.search(pattern, line):
                                matches.append({
                                    "path": os.path.relpath(file_path, WORKSPACE_ROOT),
                                    "line": line_num,
                                    "line_content": line.strip()[:200],
                                })
                except (UnicodeDecodeError, PermissionError):
                    continue
    else:
        for file in os.listdir(base_path):
            file_path = base_path / file
            if file_path.is_file():
                try:
                    with open(file_path, "r", encoding="utf-8") as f:
                        content = f.read()
                        for line_num, line in enumerate(content.splitlines(), 1):
                            if pattern.lower() in line.lower():
                                matches.append({
                                    "path": file,
                                    "line": line_num,
                                    "line_content": line.strip()[:200],
                                })
                except (UnicodeDecodeError, PermissionError):
                    continue

    return {
        "pattern": pattern,
        "matches": matches,
        "count": len(matches),
    }


@contextmanager
def _shell_script(command):
    # Keep command text out of process argv so pkill -f cannot match the shell
    # merely because a server name appears in the script being executed.
    fd, path = tempfile.mkstemp(prefix="nr-shell-", suffix=".sh")
    try:
        with os.fdopen(fd, "w") as script:
            script.write(command)
        yield path
    finally:
        os.unlink(path)


def shell_exec(command: str, cwd: str | None = None, timeout: int = 30, on_output=None) -> dict:
    """Execute a shell command in the sandbox."""
    import os

    root_obj = _get_workspace_root()
    if cwd is None:
        safe_cwd = root_obj
    else:
        safe_cwd = _normalize_path(cwd)

    if not safe_cwd.is_dir():
        return {
            "command": command,
            "exit_code": 1,
            "stdout": "",
            "stderr": f"Working directory not found: {safe_cwd}. Create the project directory with directory_create('.') or choose an existing cwd inside {root_obj}.",
            "cwd": str(safe_cwd),
            "workspace_root": str(root_obj),
        }

    try:
        rel_cwd = str(safe_cwd.relative_to(root_obj))
    except Exception:
        rel_cwd = "."

    try:
        if on_output is not None:
            return _stream_shell_process(command, safe_cwd, rel_cwd, timeout, on_output)
        env = os.environ.copy()
        _apply_vm_secrets(env)
        with _shell_script(command) as script:
            result = subprocess.run(
                ["/bin/bash", script], cwd=str(safe_cwd),
                capture_output=True, text=True, timeout=timeout, env=env,
            )
        return {
            "command": command,
            "exit_code": result.returncode,
            "stdout": result.stdout,
            "stderr": result.stderr,
            "cwd": rel_cwd,
        }
    except subprocess.TimeoutExpired:
        return {
            "command": command,
            "exit_code": -1,
            "stdout": "",
            "stderr": f"Command timed out after {timeout} seconds",
            "cwd": rel_cwd,
        }
    except Exception as e:
        return {
            "command": command,
            "exit_code": -1,
            "stdout": "",
            "stderr": str(e),
            "cwd": rel_cwd,
        }


def _stream_shell_process(command, cwd, rel_cwd, timeout, on_output):
    with _shell_script(command) as script:
        return _stream_shell_script(script, command, cwd, rel_cwd, timeout, on_output)


def _stream_shell_script(script, command, cwd, rel_cwd, timeout, on_output):
    import codecs
    import selectors
    import signal
    import time

    output = {"stdout": [], "stderr": []}
    decoders = {name: codecs.getincrementaldecoder("utf-8")("replace") for name in output}
    env = os.environ.copy()
    _apply_vm_secrets(env)
    env["PYTHONUNBUFFERED"] = "1"
    process = subprocess.Popen(["/bin/bash", script], cwd=str(cwd),
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
                               env=env)
    deadline = time.monotonic() + timeout
    timed_out = False
    try:
        with selectors.DefaultSelector() as selector:
            for name in output:
                selector.register(getattr(process, name), selectors.EVENT_READ, name)
            while selector.get_map():
                if not timed_out and time.monotonic() >= deadline:
                    timed_out = True
                    os.killpg(process.pid, signal.SIGKILL)
                for key, _ in selector.select(0.1):
                    raw = os.read(key.fileobj.fileno(), 16384)
                    text = decoders[key.data].decode(raw, final=not raw)
                    if text:
                        output[key.data].append(text)
                        on_output(key.data, text)
                    if not raw:
                        selector.unregister(key.fileobj)
        exit_code = process.wait()
        if timed_out:
            text = f"\nCommand timed out after {timeout} seconds"
            output["stderr"].append(text)
            on_output("stderr", text)
        return {"command": command, "cwd": rel_cwd, "exit_code": -1 if timed_out else exit_code,
                **{name: "".join(chunks) for name, chunks in output.items()}}
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
        process.stdout.close()
        process.stderr.close()


def list_directory(path: str | None = None, recursive: bool = False) -> dict:
    """List files in a directory."""
    root_obj = _get_workspace_root()
    if path is None:
        base_path = root_obj
        raw_path = str(root_obj)
    else:
        base_path = _normalize_path(path)
        raw_path = path

    if not base_path.exists() or not base_path.is_dir():
        raise FileNotFoundInSandbox(f"Directory not found: {raw_path}")

    items = []
    for item in os.listdir(base_path):
        item_path = base_path / item
        stat = item_path.stat()
        items.append({
            "name": item,
            "path": str(Path(raw_path) / item).lstrip("/"),
            "size": stat.st_size,
            "is_directory": item_path.is_dir(),
            "modified": stat.st_mtime,
        })

    return {
        "path": raw_path.lstrip("/"),
        "items": items,
        "count": len(items),
    }


def glob_files(pattern: str, directory: str | None = None) -> dict:
    """Find files matching a glob pattern."""
    root_obj = _get_workspace_root()
    if directory is None:
        base_path = root_obj
    else:
        base_path = _normalize_path(directory)
    matches = []

    for file_path in glob.glob(os.path.join(base_path, pattern), recursive=True):
        if os.path.isfile(file_path):
            stat = os.stat(file_path)
            matches.append({
                "path": os.path.relpath(file_path, root_obj),
                "size": stat.st_size,
                "modified": stat.st_mtime,
            })

    return {
        "pattern": pattern,
        "matches": matches,
        "count": len(matches),
    }


def http_request(
    method: str = "GET",
    url: str = "",
    headers: dict | None = None,
    body: dict | None = None,
    timeout: int = 10,
    **kwargs,
) -> dict:
    """Make an HTTP request from inside the sandbox."""
    import requests

    method = method.upper()
    if method not in ("GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"):
        return {"error": f"Unsupported method: {method}"}

    try:
        resp = requests.request(
            method,
            url,
            headers=headers or {},
            json=body,
            timeout=timeout,
        )
        return {
            "status_code": resp.status_code,
            "headers": dict(resp.headers),
            "body": resp.json() if resp.headers.get("content-type", "").startswith("application/json") else resp.text[:10000],
        }
    except Exception as e:
        return {"error": str(e)}


import html
from html.parser import HTMLParser


class HTMLToTextParser(HTMLParser):
    """Zero-dependency HTML to clean plain text parser using standard library."""
    def __init__(self):
        super().__init__()
        self.text_parts = []
        self.ignore_depth = 0
        self.ignore_tags = {"script", "style", "head", "title", "svg", "nav", "footer", "aside"}
        self.current_tag = None

    def handle_starttag(self, tag, attrs):
        self.current_tag = tag.lower()
        if self.current_tag in self.ignore_tags:
            self.ignore_depth += 1
        if self.current_tag in {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "br"}:
            self.text_parts.append("\n")

    def handle_endtag(self, tag):
        tag_lower = tag.lower()
        if tag_lower in self.ignore_tags:
            self.ignore_depth = max(0, self.ignore_depth - 1)
        if tag_lower in {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr"}:
            self.text_parts.append("\n")

    def handle_data(self, data):
        if self.ignore_depth == 0:
            cleaned = data.strip()
            if cleaned:
                self.text_parts.append(html.unescape(cleaned) + " ")

    def get_text(self) -> str:
        raw = "".join(self.text_parts)
        lines = [line.strip() for line in raw.split("\n")]
        non_empty_lines = []
        for line in lines:
            if line:
                non_empty_lines.append(line)
            elif not non_empty_lines or non_empty_lines[-1] != "":
                non_empty_lines.append("")
        return "\n".join(non_empty_lines).strip()




def file_delete(path: str) -> dict:
    """Delete a file or directory in the sandbox workspace."""
    path_obj = _normalize_path(path)
    if not path_obj.exists():
        raise FileNotFoundInSandbox(f"Path not found: {path}")

    if path_obj.is_dir():
        import shutil
        shutil.rmtree(path_obj)
        deleted_type = "directory"
    else:
        path_obj.unlink()
        deleted_type = "file"

    return {
        "path": path,
        "success": True,
        "type": deleted_type,
    }


def file_rename(old_path: str, new_path: str) -> dict:
    """Rename or move a file or directory in the sandbox workspace."""
    old_obj = _normalize_path(old_path)
    new_obj = _normalize_path(new_path)

    if not old_obj.exists():
        raise FileNotFoundInSandbox(f"Source path not found: {old_path}")

    # Ensure parent of destination exists
    new_obj.parent.mkdir(parents=True, exist_ok=True)

    import shutil
    destination = new_obj / old_obj.name if new_obj.is_dir() else new_obj
    if destination == old_obj:
        return {"old_path": old_path, "new_path": new_path, "success": True}
    if old_obj.is_dir() and destination.is_relative_to(old_obj):
        raise FileToolError("Cannot move a directory into itself")
    try:
        os.rename(old_obj, destination)
    except OSError as exc:
        if exc.errno not in {errno.ENOSYS, errno.EXDEV, errno.EOPNOTSUPP}:
            raise
        # copy2/copystat also fail on object-storage mounts. Copy bytes only and
        # delete the source only after the entire copy has completed.
        if old_obj.is_dir():
            def copy_directory(source, target):
                target.mkdir()
                for entry in source.iterdir():
                    if entry.is_symlink():
                        raise FileToolError("Moving directories with symbolic links is unsupported on this storage mount")
                    if entry.is_dir():
                        copy_directory(entry, target / entry.name)
                    else:
                        shutil.copyfile(entry, target / entry.name)
            copy_directory(old_obj, destination)
            def remove_directory(path):
                for entry in path.iterdir():
                    if entry.is_dir() and not entry.is_symlink():
                        remove_directory(entry)
                    else:
                        entry.unlink()
                try:
                    path.rmdir()
                except OSError as error:
                    if error.errno == errno.ENOENT:
                        return
                    if error.errno not in {errno.ENOSYS, errno.EOPNOTSUPP, errno.EPERM} or any(path.iterdir()):
                        raise
            remove_directory(old_obj)
        else:
            shutil.copyfile(old_obj, destination)
            old_obj.unlink()

    return {
        "old_path": old_path,
        "new_path": new_path,
        "success": True,
    }


def directory_create(path: str) -> dict:
    """Create a directory in the sandbox workspace."""
    path_obj = _normalize_path(path)
    path_obj.mkdir(parents=True, exist_ok=True)

    return {
        "path": path,
        "success": True,
    }


# ─── Desktop Control (Linux desktop on DISPLAY :1 + PulseAudio nr_speaker) ───────

DESKTOP_STATE_DIR = Path("/var/lib/neuronrunner")
DESKTOP_SUPERVISOR_PATH = DESKTOP_STATE_DIR / "neuronrunner_desktop.py"
DESKTOP_SUPERVISOR_PATHS = (
    DESKTOP_STATE_DIR / "neuronrunner_desktop.py",
    Path("/usr/local/bin/neuronrunner-desktop.py"),
    Path("/usr/local/bin/start-desktop.sh"),
)
DESKTOP_RUNTIME_DIR = Path("/tmp/neuronrunner-desktop-runtime")
DESKTOP_RECORDING_PATH = DESKTOP_RUNTIME_DIR / "desktop-recording.json"
DESKTOP_CURSOR_EVENTS_PATH = DESKTOP_RUNTIME_DIR / "cursor-events.jsonl"
DESKTOP_CURSOR_EVENTS_MAX_BYTES = 65536
DESKTOP_AUDIO_SINK = "nr_speaker"


def _desktop_env() -> dict[str, str]:
    DESKTOP_RUNTIME_DIR.mkdir(mode=0o700, exist_ok=True)
    try:
        DESKTOP_RUNTIME_DIR.chmod(0o700)
    except OSError:
        pass
    env = {
        **os.environ,
        "DISPLAY": ":1",
        "XDG_RUNTIME_DIR": str(DESKTOP_RUNTIME_DIR),
        "HOME": str(Path.home()),
        "PULSE_SINK": DESKTOP_AUDIO_SINK,
        "PULSE_LATENCY_MSEC": "30",
    }
    env.pop("PULSE_SERVER", None)
    return env


def _emit_cursor_event(event: dict[str, Any]) -> None:
    """Append a compact cursor telemetry event for the live noVNC overlay (best-effort, never raises)."""
    import json
    import time

    try:
        DESKTOP_RUNTIME_DIR.mkdir(mode=0o700, exist_ok=True)
        payload = {"ts": round(time.time(), 4), "source": "desktop", **event}
        line = json.dumps(payload, separators=(",", ":"), ensure_ascii=False) + "\n"
        path = DESKTOP_CURSOR_EVENTS_PATH
        try:
            if path.is_file() and path.stat().st_size > DESKTOP_CURSOR_EVENTS_MAX_BYTES:
                tmp = path.with_suffix(".jsonl.tmp")
                tmp.write_text(line, encoding="utf-8")
                tmp.chmod(0o600)
                tmp.replace(path)
                return
        except OSError:
            pass
        fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, line.encode("utf-8"))
        finally:
            os.close(fd)
    except Exception:
        pass


def _ensure_desktop_packages() -> None:
    import shutil

    needed = ("xdotool", "scrot", "xclip", "xwininfo", "ffmpeg")
    if all(shutil.which(cmd) for cmd in needed):
        return
    if os.geteuid() != 0:
        return
    env = {**os.environ, "DEBIAN_FRONTEND": "noninteractive"}
    subprocess.run(["apt-get", "-o", "DPkg::Lock::Timeout=120", "update"], env=env, capture_output=True, timeout=180, check=False)
    subprocess.run(
        ["apt-get", "-o", "DPkg::Lock::Timeout=120", "install", "-y", "--no-install-recommends",
         "xdotool", "scrot", "xclip", "x11-utils", "ffmpeg", "pulseaudio", "pulseaudio-utils"],
        env=env, capture_output=True, timeout=300, check=False,
    )


def _ensure_desktop_audio(env: dict[str, str]) -> bool:
    import shutil

    if not shutil.which("pulseaudio") or not shutil.which("pactl"):
        return False
    try:
        if subprocess.run(["pactl", "info"], env=env, capture_output=True, timeout=3).returncode != 0:
            subprocess.run(["pulseaudio", "--start", "--exit-idle-time=-1", "--disallow-exit"],
                           env=env, capture_output=True, timeout=6, check=False)
        sinks = subprocess.run(["pactl", "list", "short", "sinks"], env=env, capture_output=True, text=True, timeout=3)
        if DESKTOP_AUDIO_SINK not in (sinks.stdout or ""):
            subprocess.run(["pactl", "load-module", "module-null-sink", f"sink_name={DESKTOP_AUDIO_SINK}",
                            "sink_properties=device.description=NeuronRunner_Speaker"],
                           env=env, capture_output=True, timeout=4, check=False)
        subprocess.run(["pactl", "set-default-sink", DESKTOP_AUDIO_SINK], env=env, capture_output=True, timeout=3, check=False)
        return True
    except Exception:
        return False


def _desktop_screen_size(env: dict[str, str]) -> tuple[int, int]:
    import re

    res = subprocess.run(["xwininfo", "-root"], env=env, capture_output=True, text=True, timeout=5)
    if res.returncode != 0:
        raise FileToolError(f"Desktop display :1 is not responding: {res.stderr.strip()}")
    match = re.search(r"Width:\s+(\d+)\s+Height:\s+(\d+)", res.stdout)
    if not match:
        raise FileToolError("Unable to read desktop geometry from xwininfo")
    return int(match.group(1)), int(match.group(2))


def _desktop_screen_size_safe(env: dict[str, str]) -> tuple[int, int]:
    try:
        return _desktop_screen_size(env)
    except Exception:
        return 1600, 900


def _ensure_desktop_ready() -> dict[str, str]:
    import shutil
    import sys
    import time

    _ensure_desktop_packages()
    env = _desktop_env()
    probe = subprocess.run(["xwininfo", "-root"], env=env, capture_output=True, timeout=3)
    if probe.returncode != 0:
        supervisors = (DESKTOP_SUPERVISOR_PATH, *(p for p in DESKTOP_SUPERVISOR_PATHS if p != DESKTOP_SUPERVISOR_PATH))
        for candidate in supervisors:
            if not candidate.is_file():
                continue
            if candidate.suffix == ".sh":
                cmd = [str(candidate)]
            else:
                cmd = [sys.executable, str(candidate), "--ensure"]
                if str(candidate).startswith("/var/lib/neuronrunner/") and os.geteuid() != 0 and shutil.which("sudo"):
                    cmd = ["sudo", "-n", *cmd]
            subprocess.run(cmd, capture_output=True, timeout=20, check=False)
            break
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            if subprocess.run(["xwininfo", "-root"], env=env, capture_output=True, timeout=2).returncode == 0:
                break
            time.sleep(0.25)
        else:
            raise FileToolError("Desktop display :1 could not be started. Open the Desktop tab or check the VM status.")
    _ensure_desktop_audio(env)
    return env


def _capture_desktop_screenshot(env: dict[str, str], save_path: str | None = None) -> dict:
    import base64

    width, height = _desktop_screen_size(env)
    if save_path:
        target = _normalize_path(save_path)
    else:
        target = Path("/workspace/.neuronrunner/desktop-latest.png")
    target.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(["scrot", "-p", "--overwrite", str(target)], env=env, capture_output=True, text=True, timeout=10)
    if res.returncode != 0 or not target.is_file():
        res = subprocess.run(["scrot", "--overwrite", str(target)], env=env, capture_output=True, text=True, timeout=10)
    if res.returncode != 0 or not target.is_file():
        raise FileToolError(f"Failed to capture desktop screenshot: {res.stderr.strip()}")
    raw = target.read_bytes()
    b64 = base64.b64encode(raw).decode("ascii")
    return {
        "width": width,
        "height": height,
        "path": str(target),
        "source": str(target),
        "mime": "image/png",
        "size_bytes": len(raw),
        "image_url": f"data:image/png;base64,{b64}",
    }


def _run_xdotool(env: dict[str, str], *args: str) -> None:
    res = subprocess.run(["xdotool", *args], env=env, capture_output=True, text=True, timeout=15)
    if res.returncode != 0:
        raise FileToolError(f"xdotool failed: {res.stderr.strip() or res.stdout.strip()}")


def _get_mouse_location(env: dict[str, str], screen_w: int, screen_h: int) -> tuple[int, int]:
    import re

    try:
        res = subprocess.run(["xdotool", "getmouselocation", "--shell"], env=env, capture_output=True, text=True, timeout=3)
        if res.returncode == 0:
            vals = dict(re.findall(r"^([A-Z]+)=(-?\d+)$", res.stdout or "", re.MULTILINE))
            if "X" in vals and "Y" in vals:
                cx = max(0, min(max(0, screen_w - 1), int(vals["X"])))
                cy = max(0, min(max(0, screen_h - 1), int(vals["Y"])))
                return cx, cy
    except Exception:
        pass
    return max(0, screen_w // 2), max(0, screen_h // 2)


def _bezier_points(x0: int, y0: int, x1: int, y1: int, steps: int) -> list[list[int]]:
    """Generate smooth ease-in-out quadratic Bezier waypoints ending exactly at (x1, y1)."""
    import math

    steps = max(2, int(steps))
    dx = x1 - x0
    dy = y1 - y0
    dist = math.hypot(dx, dy)
    if dist > 40.0:
        # Subtle perpendicular arc so cursor motion looks natural instead of robotic.
        arc = min(34.0, dist * 0.08) * (1.0 if (dx + dy) >= 0 else -1.0)
        cx = (x0 + x1) * 0.5 - (dy / dist) * arc
        cy = (y0 + y1) * 0.5 + (dx / dist) * arc
    else:
        cx = (x0 + x1) * 0.5
        cy = (y0 + y1) * 0.5

    points: list[list[int]] = []
    for i in range(1, steps + 1):
        u = i / steps
        # Cubic ease-in-out for organic acceleration and deceleration.
        t = 4.0 * u * u * u if u < 0.5 else 1.0 - ((-2.0 * u + 2.0) ** 3) / 2.0
        inv = 1.0 - t
        px = int(round(inv * inv * x0 + 2.0 * inv * t * cx + t * t * x1))
        py = int(round(inv * inv * y0 + 2.0 * inv * t * cy + t * t * y1))
        points.append([px, py])
    points[-1] = [int(x1), int(y1)]
    return points


def _smooth_mousemove(
    env: dict[str, str],
    target_x: int,
    target_y: int,
    *,
    screen_w: int,
    screen_h: int,
    animate: bool = True,
    duration_ms: int | None = None,
    source: str = "desktop",
    label: str | None = None,
    event_type: str = "move",
) -> tuple[int, int]:
    """Glide the X11 mouse smoothly to (target_x, target_y) and broadcast cursor waypoints."""
    import math

    tx = max(0, min(max(0, screen_w - 1), int(target_x)))
    ty = max(0, min(max(0, screen_h - 1), int(target_y)))
    x0, y0 = _get_mouse_location(env, screen_w, screen_h)
    dist = math.hypot(tx - x0, ty - y0)

    if not animate or dist < 3.0:
        _emit_cursor_event({
            "source": source,
            "type": event_type,
            "x": tx,
            "y": ty,
            "to_x": tx,
            "to_y": ty,
            "duration_ms": 0,
            "screen_w": screen_w,
            "screen_h": screen_h,
            **({"label": label} if label else {}),
        })
        _run_xdotool(env, "mousemove", str(tx), str(ty))
        return tx, ty

    dur = int(duration_ms) if duration_ms is not None else int(max(120, min(360, 110 + dist * 0.24)))
    steps = max(8, min(22, dur // 16))
    points = _bezier_points(x0, y0, tx, ty, steps)
    step_sleep = max(0.008, (dur / 1000.0) / steps)

    _emit_cursor_event({
        "source": source,
        "type": event_type,
        "x": x0,
        "y": y0,
        "to_x": tx,
        "to_y": ty,
        "points": points,
        "duration_ms": dur,
        "screen_w": screen_w,
        "screen_h": screen_h,
        **({"label": label} if label else {}),
    })

    # Chain all steps in one xdotool invocation so X11 hover/motion events fire smoothly with minimal overhead.
    cmd: list[str] = []
    for idx, (px, py) in enumerate(points):
        cmd.extend(["mousemove", str(px), str(py)])
        if idx + 1 < len(points):
            cmd.extend(["sleep", f"{step_sleep:.3f}"])
    _run_xdotool(env, *cmd)
    return tx, ty


def _resize_desktop_display(env: dict[str, str], width: int, height: int) -> dict:
    import shutil
    import sys

    width, height = int(width), int(height)
    if not (320 <= width <= 4096 and 200 <= height <= 2160):
        return {"error": "Desktop resolution must be between 320x200 and 4096x2160."}
    mode = f"{width}x{height}"
    for candidate in (DESKTOP_SUPERVISOR_PATH, Path("/usr/local/bin/neuronrunner-desktop.py")):
        if candidate.is_file():
            cmd = [sys.executable, str(candidate), "--resize", mode]
            if str(candidate).startswith("/var/lib/neuronrunner/") and os.geteuid() != 0 and shutil.which("sudo"):
                cmd = ["sudo", "-n", *cmd]
            res = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=10)
            if res.returncode == 0 and res.stdout.strip():
                try:
                    import json
                    parsed = json.loads(res.stdout.strip())
                    if parsed.get("status") == "ok":
                        return {"status": "ok", "action": "resize", "width": width, "height": height}
                except Exception:
                    pass
    query = subprocess.run(["xrandr", "--query"], env=env, capture_output=True, text=True, timeout=5)
    if query.returncode != 0:
        return {"error": "Desktop display :1 is not responding to xrandr."}
    output_name = "VNC-0"
    for line in (query.stdout or "").splitlines():
        if " connected" in line:
            output_name = line.split()[0]
            break
    if mode not in (query.stdout or "").split():
        subprocess.run(
            ["xrandr", "--newmode", mode, str(width * height * 60 / 1_000_000),
             str(width), "0", "0", str(width), str(height), "0", "0", str(height)],
            env=env, capture_output=True, timeout=5, check=False,
        )
        subprocess.run(["xrandr", "--addmode", output_name, mode], env=env, capture_output=True, timeout=5, check=False)
    applied = subprocess.run(["xrandr", "--output", output_name, "--mode", mode], env=env, capture_output=True, text=True, timeout=5)
    if applied.returncode != 0:
        return {"error": applied.stderr.strip() or "Could not resize the desktop."}
    return {"status": "ok", "action": "resize", "width": width, "height": height}


# Chrome-family names the agent may ask for; the guest image ships Google Chrome (with Chromium fallback on non-amd64).
_BROWSER_COMMANDS = {"google-chrome", "google-chrome-stable", "chrome", "chromium", "chromium-browser"}
_BROWSER_FALLBACKS = ("google-chrome-stable", "google-chrome", "chromium", "chromium-browser")
_BROWSER_DEFAULT_FLAGS = (
    "--no-sandbox",
    "--test-type",
    "--disable-dev-shm-usage",
    "--password-store=basic",
    "--no-first-run",
    "--no-default-browser-check",
)


def _resolve_launch_executable(name: str, env: dict[str, str]) -> tuple[str | None, str]:
    """Find the program to run for a desktop launch.

    Returns (executable, note). A browser that is not installed under the requested name maps to an
    installed Chrome-family browser (preferring Google Chrome) instead of failing; None means nothing
    suitable is installed.
    """
    import shutil

    search_path = env.get("PATH")
    found = shutil.which(name, path=search_path)
    if found:
        return found, ""
    if os.path.basename(name) in _BROWSER_COMMANDS:
        for candidate in _BROWSER_FALLBACKS:
            alternative = shutil.which(candidate, path=search_path)
            if alternative:
                return alternative, f"'{name}' is not installed here, so {os.path.basename(alternative)} was used instead."
    return None, ""


def desktop_control(
    action: str,
    x: int | None = None,
    y: int | None = None,
    to_x: int | None = None,
    to_y: int | None = None,
    button: str = "left",
    count: int = 1,
    direction: str = "down",
    amount: int = 3,
    key: str | None = None,
    keys: list[str] | None = None,
    text: str | None = None,
    press_enter: bool = False,
    command: str | list[str] | None = None,
    width: int | None = None,
    height: int | None = None,
    path: str | None = None,
    fps: int = 30,
    wait_ms: int | None = None,
    include_screenshot: bool | None = None,
    animate: bool = True,
    **kwargs,
) -> dict:
    """Control the live Linux desktop on DISPLAY :1 and return visual feedback."""
    import json
    import shlex
    import signal
    import time

    action = (action or "").strip().lower()
    valid_actions = {
        "screenshot", "screen_size", "resize", "move_mouse", "click",
        "double_click", "right_click", "drag", "scroll", "press",
        "write", "launch", "wait", "start_recording", "stop_recording",
    }
    if action not in valid_actions:
        return {"error": f"Unsupported desktop action '{action}'. Choose from: {', '.join(sorted(valid_actions))}."}

    env = _ensure_desktop_ready()

    if action == "screen_size":
        w, h = _desktop_screen_size(env)
        result = {"status": "ok", "action": action, "width": w, "height": h}
        if include_screenshot:
            result.update(_capture_desktop_screenshot(env, path))
        return result

    if action == "resize":
        if width is None or height is None:
            return {"error": "resize requires both width and height."}
        result = _resize_desktop_display(env, int(width), int(height))
        if "error" in result:
            return result
        if include_screenshot:
            result.update(_capture_desktop_screenshot(env, path))
        return result

    if action == "screenshot":
        snap = _capture_desktop_screenshot(env, path)
        return {
            "status": "ok",
            "action": action,
            **snap,
            "message": "Desktop screenshot captured and attached to your visual context.",
        }

    if action == "move_mouse":
        if x is None or y is None:
            return {"error": "move_mouse requires both x and y pixel coordinates."}
        w, h = _desktop_screen_size_safe(env)
        _smooth_mousemove(env, int(x), int(y), screen_w=w, screen_h=h, animate=bool(animate), label="Moving cursor")

    elif action in {"click", "double_click", "right_click"}:
        if action == "double_click":
            button, count = "left", 2
        elif action == "right_click":
            button, count = "right", 1
        buttons = {"left": "1", "middle": "2", "right": "3"}
        if button not in buttons or not (1 <= int(count) <= 3):
            return {"error": "Use button='left'|'middle'|'right' and count between 1 and 3."}
        if (x is None) != (y is None):
            return {"error": "Provide both x and y coordinates, or omit both to click at current cursor."}
        w, h = _desktop_screen_size_safe(env)
        click_label = "Double-clicking" if action == "double_click" else ("Right-clicking" if action == "right_click" else "Clicking")
        if x is not None and y is not None:
            cx, cy = _smooth_mousemove(env, int(x), int(y), screen_w=w, screen_h=h, animate=bool(animate), label=click_label)
            if animate:
                time.sleep(0.035)
        else:
            cx, cy = _get_mouse_location(env, w, h)
        _emit_cursor_event({
            "type": action,
            "x": cx,
            "y": cy,
            "button": button,
            "count": int(count),
            "screen_w": w,
            "screen_h": h,
            "label": click_label,
        })
        _run_xdotool(env, "click", "--repeat", str(int(count)), "--delay", "100", buttons[button])

    elif action == "drag":
        if None in (x, y, to_x, to_y):
            return {"error": "drag requires x, y, to_x, and to_y coordinates."}
        w, h = _desktop_screen_size_safe(env)
        sx, sy = _smooth_mousemove(env, int(x), int(y), screen_w=w, screen_h=h, animate=bool(animate), label="Dragging")
        tx = max(0, min(max(0, w - 1), int(to_x)))
        ty = max(0, min(max(0, h - 1), int(to_y)))
        _emit_cursor_event({"type": "drag_start", "x": sx, "y": sy, "to_x": tx, "to_y": ty, "screen_w": w, "screen_h": h, "label": "Dragging"})
        _run_xdotool(env, "mousedown", "1")
        try:
            if animate:
                import math
                dist = math.hypot(tx - sx, ty - sy)
                dur = int(max(180, min(480, 150 + dist * 0.3)))
                steps = max(10, min(26, dur // 16))
                points = _bezier_points(sx, sy, tx, ty, steps)
                step_sleep = max(0.008, (dur / 1000.0) / steps)
                _emit_cursor_event({
                    "type": "drag_move",
                    "x": sx,
                    "y": sy,
                    "to_x": tx,
                    "to_y": ty,
                    "points": points,
                    "duration_ms": dur,
                    "screen_w": w,
                    "screen_h": h,
                    "label": "Dragging",
                })
                cmd: list[str] = []
                for idx, (px, py) in enumerate(points):
                    cmd.extend(["mousemove", str(px), str(py)])
                    if idx + 1 < len(points):
                        cmd.extend(["sleep", f"{step_sleep:.3f}"])
                _run_xdotool(env, *cmd)
            else:
                _run_xdotool(env, "mousemove", str(tx), str(ty))
        finally:
            _run_xdotool(env, "mouseup", "1")
            _emit_cursor_event({"type": "drag_end", "x": tx, "y": ty, "screen_w": w, "screen_h": h})

    elif action == "scroll":
        buttons = {"up": "4", "down": "5", "left": "6", "right": "7"}
        if direction not in buttons or not (1 <= int(amount) <= 100):
            return {"error": "scroll requires direction in ('up','down','left','right') and amount 1-100."}
        w, h = _desktop_screen_size_safe(env)
        scroll_label = f"Scrolling {direction}"
        if x is not None and y is not None:
            cx, cy = _smooth_mousemove(env, int(x), int(y), screen_w=w, screen_h=h, animate=bool(animate), label=scroll_label)
        else:
            cx, cy = _get_mouse_location(env, w, h)
        qty = int(amount)
        delay_ms = max(12, min(35, int(900 / max(1, qty)))) if animate and qty > 1 else 12
        _emit_cursor_event({
            "type": "scroll",
            "x": cx,
            "y": cy,
            "direction": direction,
            "amount": qty,
            "duration_ms": qty * delay_ms,
            "screen_w": w,
            "screen_h": h,
            "label": scroll_label,
        })
        _run_xdotool(env, "click", "--repeat", str(qty), "--delay", str(delay_ms), buttons[direction])

    elif action == "press":
        seq = list(keys) if isinstance(keys, list) and keys else ([key] if isinstance(key, str) and key.strip() else [])
        if not seq or any(not isinstance(k, str) or not k.strip() or k.strip().startswith("-") for k in seq):
            return {"error": "press requires key (e.g. 'Return', 'ctrl+l', 'alt+Tab') or keys array."}
        w, h = _desktop_screen_size_safe(env)
        cx, cy = _get_mouse_location(env, w, h)
        _emit_cursor_event({
            "type": "press",
            "x": cx,
            "y": cy,
            "screen_w": w,
            "screen_h": h,
            "label": f"Pressing {seq[0]}",
        })
        _run_xdotool(env, "key", "--clearmodifiers", *[k.strip() for k in seq])

    elif action == "write":
        if text is None or not isinstance(text, str):
            return {"error": "write requires a text string."}
        w, h = _desktop_screen_size_safe(env)
        cx, cy = _get_mouse_location(env, w, h)
        _emit_cursor_event({
            "type": "type",
            "x": cx,
            "y": cy,
            "screen_w": w,
            "screen_h": h,
            "label": "Typing…",
        })
        clip = subprocess.run(["xclip", "-selection", "clipboard", "-in"], input=text, text=True, env=env, capture_output=True, timeout=5)
        if clip.returncode == 0:
            _run_xdotool(env, "key", "--clearmodifiers", "ctrl+v")
        else:
            _run_xdotool(env, "type", "--clearmodifiers", "--delay", "10", "--", text)
        if press_enter:
            time.sleep(0.08)
            _run_xdotool(env, "key", "--clearmodifiers", "Return")

    elif action == "launch":
        if not command:
            return {"error": "launch requires a command string or argv list (e.g. 'google-chrome https://example.com')."}
        argv = shlex.split(command) if isinstance(command, str) else [str(part) for part in command]
        if not argv:
            return {"error": "launch requires a non-empty command."}
        resolved, note = _resolve_launch_executable(argv[0], env)
        if resolved is None:
            return {
                "error": f"'{argv[0]}' is not installed in this environment, so it cannot be launched on the desktop. "
                "Use an installed application (for a web browser: google-chrome), or install it first with shell_exec.",
            }
        argv = [resolved, *argv[1:]]
        if os.path.basename(argv[0]) in _BROWSER_COMMANDS:
            missing_flags = [flag for flag in _BROWSER_DEFAULT_FLAGS if flag not in argv]
            if missing_flags:
                argv = [argv[0], *missing_flags, *argv[1:]]
        cwd = str(_get_workspace_root())
        if env.get("DISPLAY"):
            w, h = _desktop_screen_size_safe(env)
            _emit_cursor_event({
                "type": "launch",
                "x": w // 2,
                "y": h // 2,
                "screen_w": w,
                "screen_h": h,
                "label": f"Opening {os.path.basename(argv[0])}",
            })
        try:
            proc = subprocess.Popen(
                argv,
                cwd=cwd if Path(cwd).is_dir() else "/workspace",
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except OSError as exc:
            return {"error": f"Could not launch {argv[0]}: {exc.strerror or exc}"}
        delay = (wait_ms if wait_ms is not None else 1200) / 1000.0
        time.sleep(max(0.1, min(15.0, delay)))
        result = {"status": "ok", "action": action, "pid": proc.pid, "command": argv}
        if note:
            result["note"] = note
        if include_screenshot is not False:
            snap = _capture_desktop_screenshot(env, path)
            result.update(snap)
            result["message"] = f"Launched {' '.join(argv)} (PID {proc.pid}). {note + ' ' if note else ''}Screenshot attached to visual context."
        return result

    elif action == "wait":
        delay = (wait_ms if wait_ms is not None else 1000) / 1000.0
        time.sleep(max(0.1, min(15.0, delay)))

    elif action == "start_recording":
        fps = int(fps or 30)
        if not (1 <= fps <= 60):
            return {"error": "Recording fps must be between 1 and 60."}
        if DESKTOP_RECORDING_PATH.is_file():
            try:
                existing = json.loads(DESKTOP_RECORDING_PATH.read_text())
                old_pid = int(existing.get("pid", 0))
                if old_pid > 0 and Path(f"/proc/{old_pid}").exists():
                    return {"error": f"A desktop recording is already active (PID {old_pid}, path {existing.get('path')}). Stop it first with action='stop_recording'."}
            except Exception:
                pass
            DESKTOP_RECORDING_PATH.unlink(missing_ok=True)
        out_path = _normalize_path(path or f"desktop-recording-{int(time.time())}.mp4")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.unlink(missing_ok=True)
        w, h = _desktop_screen_size(env)
        has_audio = _ensure_desktop_audio(env)
        ffmpeg_cmd = [
            "ffmpeg", "-nostdin", "-y",
            "-f", "x11grab", "-draw_mouse", "1", "-video_size", f"{w}x{h}", "-framerate", str(fps), "-i", ":1",
        ]
        if has_audio:
            ffmpeg_cmd.extend(["-f", "pulse", "-i", f"{DESKTOP_AUDIO_SINK}.monitor"])
        ffmpeg_cmd.extend([
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", str(fps),
            "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        ])
        if has_audio:
            ffmpeg_cmd.extend(["-c:a", "aac", "-b:a", "128k"])
        ffmpeg_cmd.extend(["-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", str(out_path)])
        proc = subprocess.Popen(
            ffmpeg_cmd,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        time.sleep(0.3)
        if proc.poll() is not None and has_audio:
            # Fallback to video-only if pulse input fails in constrained container
            has_audio = False
            ffmpeg_cmd = [
                "ffmpeg", "-nostdin", "-y",
                "-f", "x11grab", "-draw_mouse", "1", "-video_size", f"{w}x{h}", "-framerate", str(fps), "-i", ":1",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", str(fps),
                "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", str(out_path),
            ]
            proc = subprocess.Popen(
                ffmpeg_cmd, env=env, stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
            )
            time.sleep(0.2)
        if proc.poll() is not None:
            return {"error": "ffmpeg exited immediately when starting desktop screen recording."}
        DESKTOP_RUNTIME_DIR.mkdir(mode=0o700, exist_ok=True)
        rec_meta = {"pid": proc.pid, "path": str(out_path), "fps": fps, "audio": has_audio, "started_at": time.time()}
        DESKTOP_RECORDING_PATH.write_text(json.dumps(rec_meta))
        return {
            "status": "ok",
            "action": action,
            **rec_meta,
            "message": f"Desktop screen recording started ({w}x{h} @ {fps}fps, audio={'enabled' if has_audio else 'disabled'}) -> {out_path}",
        }

    elif action == "stop_recording":
        if not DESKTOP_RECORDING_PATH.is_file():
            return {"error": "No active desktop recording found."}
        rec_meta = json.loads(DESKTOP_RECORDING_PATH.read_text())
        pid = int(rec_meta.get("pid", 0))
        rec_path = Path(rec_meta.get("path", ""))
        if pid > 0 and Path(f"/proc/{pid}").exists():
            try:
                os.kill(pid, signal.SIGINT)
            except ProcessLookupError:
                pass
            deadline = time.monotonic() + 10.0
            while time.monotonic() < deadline and Path(f"/proc/{pid}").exists():
                time.sleep(0.1)
            if Path(f"/proc/{pid}").exists():
                try:
                    os.kill(pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
        DESKTOP_RECORDING_PATH.unlink(missing_ok=True)
        size_bytes = rec_path.stat().st_size if rec_path.is_file() else 0
        result = {
            "status": "ok",
            "action": action,
            "path": str(rec_path),
            "size_bytes": size_bytes,
            "audio": rec_meta.get("audio", False),
            "message": f"Desktop recording saved to {rec_path} ({size_bytes} bytes).",
        }
        if include_screenshot:
            result.update(_capture_desktop_screenshot(env))
        return result

    if include_screenshot is not False:
        delay = (wait_ms if wait_ms is not None else 350) / 1000.0
        if delay > 0 and action != "wait":
            time.sleep(max(0.05, min(10.0, delay)))
        snap = _capture_desktop_screenshot(env, path)
        return {
            "status": "ok",
            "action": action,
            **snap,
            "message": f"Desktop action '{action}' completed. The updated desktop screenshot ({snap['width']}x{snap['height']}) is attached to your visual context.",
        }

    w, h = _desktop_screen_size(env)
    return {"status": "ok", "action": action, "width": w, "height": h}


# ─── Dispatcher ───────────────────────────────────────────────────────────────

TOOL_HANDLERS = {
    "file_read": file_read,
    "file_write": file_write,
    "file_patch": file_patch,
    "file_content_search": file_content_search,
    "shell_exec": shell_exec,
    "list_directory": list_directory,
    "glob_files": glob_files,
    "http_request": http_request,
    "file_delete": file_delete,
    "file_rename": file_rename,
    "directory_create": directory_create,
    "desktop": desktop_control,
}


def dispatch_file_tool(tool_name: str, arguments: dict) -> dict:
    """Dispatch a file tool call to the appropriate handler."""
    handler = TOOL_HANDLERS.get(tool_name)
    if not handler:
        return {"error": f"Unknown tool: {tool_name}"}

    # Filter out metadata arguments starting with an underscore
    clean_args = {k: v for k, v in arguments.items() if not k.startswith("_")}

    try:
        return handler(**clean_args)
    except FileNotFoundInSandbox as e:
        return {"error": f"File not found: {e}"}
    except Exception as e:
        logger.exception(f"Tool {tool_name} failed: {e}")
        return {"error": str(e)}
