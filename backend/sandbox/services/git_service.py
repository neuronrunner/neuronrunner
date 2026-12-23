"""Sandbox Git Service.

Provides Git version control integration for sandbox projects, including:
- Automatic repository initialization
- File changes diff computation
- Undo / revert capability via git
- Checkpointing for turns/generations

All Git commands execute inside the workspace sandbox container runtime with
hardened Git configuration flags so untrusted ``.git/config`` or ``.git/hooks``
files can never execute on the backend host.
"""
from __future__ import annotations

import logging
import os
import re
import subprocess
from pathlib import Path, PurePosixPath
from typing import Any

from django.conf import settings

logger = logging.getLogger(__name__)

# A workspace with node_modules or generated artifacts can otherwise produce a
# multi-gigabyte diff in memory and spike the backend process.
MAX_DIFF_BYTES = 2_000_000
MAX_DIFF_LINES = 50_000
MAX_DIFF_FILES = 500
EXCLUDED_DIFF_PATHS = (
    "node_modules", ".venv", "venv", "__pycache__", ".next", "dist", "build",
    "target", "vendor", ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache",
    "coverage", ".turbo",
)

# Hardened git config flags applied on every container git invocation.
# Note: never pass `-c diff.external=` (empty value makes git try to exec "" and fail);
# external diff drivers are disabled via `--no-ext-diff --no-textconv` on diff commands.
SAFE_GIT_CONFIG_ARGS: tuple[str, ...] = (
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false",
    "-c", "protocol.ext.allow=never",
    "-c", "safe.directory=*",
)

SAFE_GIT_ENV_ARGS: tuple[str, ...] = (
    "LC_ALL=C",
    "GIT_OPTIONAL_LOCKS=0",
    "GIT_TERMINAL_PROMPT=0",
)

# Strict ref pattern: printable ref characters only, never starting with '-'.
GIT_REF_RE = re.compile(r"^[A-Za-z0-9._/@^{}~-]+$")
GIT_BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")


def _has_control_or_nul(value: str) -> bool:
    return "\x00" in value or any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def get_shared_workspace_root(project: Any) -> Path:
    """Return the local filesystem root shared by projects in one team workspace."""
    workspace = getattr(project, "workspace", None)
    workspace_id = getattr(workspace, "storage_key", None) or f"user-{getattr(project, 'user_id', 'unknown')}"
    storage_dir = getattr(settings, "LOCAL_WORKSPACE_ROOT", None)
    if not storage_dir:
        storage_dir = getattr(settings, "BASE_DIR", Path.cwd()) / "workspaces"
    shared_dir = Path(storage_dir) / str(workspace_id)
    shared_dir.mkdir(parents=True, exist_ok=True)
    return shared_dir


def get_project_relative_path(project: Any) -> str:
    configured = str(getattr(project, "filesystem_path", "") or "").strip()
    if configured.rstrip("/") == "/workspace":
        return ""
    if configured.startswith("/workspace/"):
        return configured[len("/workspace/"):].strip("/")
    return (getattr(project, "slug", "") or str(getattr(project, "uuid", "unknown"))).strip("/")


class SandboxGitService:
    @staticmethod
    def validate_git_ref(ref: Any, *, field_name: str = "commit ref") -> str:
        """Strictly validate a Git commit reference to prevent option/range injection."""
        if not isinstance(ref, str):
            raise ValueError(f"Invalid {field_name}.")
        cleaned = ref.strip()
        if not cleaned or len(cleaned) > 256:
            raise ValueError(f"Invalid {field_name}.")
        if _has_control_or_nul(cleaned):
            raise ValueError(f"Invalid {field_name}.")
        if cleaned.startswith("-") or ".." in cleaned or "//" in cleaned:
            raise ValueError(f"Invalid {field_name}.")
        if not GIT_REF_RE.fullmatch(cleaned):
            raise ValueError(f"Invalid {field_name}.")
        return cleaned

    @staticmethod
    def validate_branch_name(branch: Any) -> str:
        """Strictly validate a Git branch name."""
        if not isinstance(branch, str):
            raise ValueError("Invalid branch name.")
        cleaned = branch.strip()
        if not cleaned or len(cleaned) > 250:
            raise ValueError("Invalid branch name.")
        if _has_control_or_nul(cleaned):
            raise ValueError("Invalid branch name.")
        if (
            cleaned.startswith("-")
            or cleaned.startswith("/")
            or cleaned.endswith("/")
            or cleaned.endswith(".")
            or cleaned.endswith(".lock")
            or ".." in cleaned
            or "//" in cleaned
            or "@{" in cleaned
            or cleaned == "@"
        ):
            raise ValueError("Invalid branch name.")
        if not GIT_BRANCH_RE.fullmatch(cleaned):
            raise ValueError("Invalid branch name.")
        return cleaned

    @staticmethod
    def validate_file_path(path: Any) -> str:
        """Validate a relative repository file path (reject leading '-', control chars, traversal)."""
        if not isinstance(path, str):
            raise ValueError("Invalid file path.")
        cleaned = path.strip()
        if not cleaned or len(cleaned) > 1024:
            raise ValueError("Invalid file path.")
        if _has_control_or_nul(cleaned):
            raise ValueError("Invalid file path.")
        if cleaned.startswith("-") or cleaned.startswith("/"):
            raise ValueError("Invalid file path.")
        posix = PurePosixPath(cleaned)
        if ".." in posix.parts:
            raise ValueError("Invalid file path.")
        return posix.as_posix()

    @staticmethod
    def _validate_container_workspace_path(path: str) -> str:
        """Ensure a container workspace directory stays strictly inside /workspace."""
        if not isinstance(path, str) or not path or _has_control_or_nul(path):
            raise ValueError("Invalid workspace path.")
        posix = PurePosixPath(path.strip())
        if not posix.is_absolute() or posix.parts[:2] != ("/", "workspace") or ".." in posix.parts:
            raise ValueError("Workspace path must stay inside /workspace.")
        normalized = posix.as_posix()
        if normalized.startswith("-"):
            raise ValueError("Invalid workspace path.")
        return normalized

    @classmethod
    def get_container_workspace_path(cls, project: Any, workspace_path: str | None = None) -> str:
        """Return the validated POSIX directory path inside the sandbox container."""
        if workspace_path:
            return cls._validate_container_workspace_path(workspace_path)
        rel = get_project_relative_path(project)
        if not rel:
            return "/workspace"
        return cls._validate_container_workspace_path(f"/workspace/{rel}")

    @staticmethod
    def _exclude_pathspecs() -> list[str]:
        return [f":(exclude){path}" for path in EXCLUDED_DIFF_PATHS]

    @staticmethod
    def _write_git_excludes(ws_dir: Path) -> None:
        """Keep dependency/build directories out of local git operations (refuses symlinks)."""
        git_dir = ws_dir / ".git"
        if git_dir.is_symlink():
            return
        info_dir = git_dir / "info"
        if info_dir.is_symlink():
            return
        exclude_file = info_dir / "exclude"
        if exclude_file.is_symlink():
            return
        try:
            info_dir.mkdir(parents=True, exist_ok=True)
            existing = exclude_file.read_text(encoding="utf-8") if exclude_file.exists() else ""
            lines = set(existing.splitlines())
            additions = [f"{path}/" for path in EXCLUDED_DIFF_PATHS if f"{path}/" not in lines]
            if additions:
                with exclude_file.open("a", encoding="utf-8") as handle:
                    if existing and not existing.endswith("\n"):
                        handle.write("\n")
                    handle.write("\n".join(additions) + "\n")
        except Exception:
            pass

    @classmethod
    def _write_git_excludes_in_container(cls, runtime: Any, container_cwd: str) -> None:
        """Write .git/info/exclude inside the sandbox container so host symlinks are never touched."""
        script = (
            "import sys\n"
            "from pathlib import Path\n"
            "root = Path(sys.argv[1])\n"
            "excludes = sys.argv[2:]\n"
            "git_dir = root / '.git'\n"
            "if not git_dir.is_dir() or git_dir.is_symlink():\n"
            "    sys.exit(0)\n"
            "info_dir = git_dir / 'info'\n"
            "if info_dir.is_symlink():\n"
            "    sys.exit(0)\n"
            "exclude_file = info_dir / 'exclude'\n"
            "if exclude_file.is_symlink():\n"
            "    sys.exit(0)\n"
            "info_dir.mkdir(parents=True, exist_ok=True)\n"
            "existing = exclude_file.read_text(encoding='utf-8') if exclude_file.exists() else ''\n"
            "lines = set(existing.splitlines())\n"
            "additions = [f'{p}/' for p in excludes if f'{p}/' not in lines]\n"
            "if additions:\n"
            "    with exclude_file.open('a', encoding='utf-8') as h:\n"
            "        if existing and not existing.endswith('\\n'):\n"
            "            h.write('\\n')\n"
            "        h.write('\\n'.join(additions) + '\\n')\n"
        )
        try:
            proc = runtime.exec("python3", "-c", script, container_cwd, *EXCLUDED_DIFF_PATHS, timeout=30)
            cls._read_stream(getattr(proc, "stdout", None))
            cls._read_stream(getattr(proc, "stderr", None))
            proc.wait()
        except Exception:
            pass

    @staticmethod
    def _read_stream(stream: Any) -> bytes:
        if stream is None:
            return b""
        if hasattr(stream, "read"):
            data = stream.read()
            if data is None:
                return b""
            return data if isinstance(data, bytes) else str(data).encode("utf-8", errors="replace")
        chunks: list[bytes] = []
        for chunk in stream:
            chunks.append(chunk if isinstance(chunk, bytes) else str(chunk).encode("utf-8", errors="replace"))
        return b"".join(chunks)

    @staticmethod
    def _read_limited_stream(stream: Any, limit: int, kill_fn: Any = None) -> tuple[str, bool]:
        chunks: list[bytes] = []
        total = 0
        truncated = False
        if stream is None:
            return "", False
        if hasattr(stream, "read"):
            while True:
                raw = stream.read(65536)
                if not raw:
                    break
                chunk = raw if isinstance(raw, bytes) else str(raw).encode("utf-8", errors="replace")
                remaining = limit - total
                if remaining <= 0:
                    truncated = True
                    if kill_fn:
                        kill_fn()
                    break
                if len(chunk) > remaining:
                    chunks.append(chunk[:remaining])
                    truncated = True
                    if kill_fn:
                        kill_fn()
                    break
                chunks.append(chunk)
                total += len(chunk)
        else:
            for raw in stream:
                chunk = raw if isinstance(raw, bytes) else str(raw).encode("utf-8", errors="replace")
                remaining = limit - total
                if remaining <= 0:
                    truncated = True
                    if kill_fn:
                        kill_fn()
                    break
                if len(chunk) > remaining:
                    chunks.append(chunk[:remaining])
                    truncated = True
                    if kill_fn:
                        kill_fn()
                    break
                chunks.append(chunk)
                total += len(chunk)
        return b"".join(chunks).decode("utf-8", errors="replace"), truncated

    @classmethod
    def _run_limited(cls, cmd: list[str], cwd: Path, limit: int) -> tuple[str, bool]:
        """Run a non-git helper command and read at most ``limit`` bytes of stdout."""
        if cmd and os.path.basename(str(cmd[0])) == "git":
            raise RuntimeError("Host-side git execution is forbidden; use container runtime execution.")
        process = subprocess.Popen(cmd, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            return cls._read_limited_stream(process.stdout, limit, kill_fn=process.kill)
        finally:
            process.wait()

    @classmethod
    def _get_runtime(cls, project: Any):
        """Return the sandbox container runtime for this project's workspace."""
        from sandbox.services.sandbox_session import get_sandbox_manager

        workspace = getattr(project, "workspace", None)
        target = project
        if workspace is not None and getattr(workspace, "pk", None) is not None:
            from sandbox.services.sandbox_service import SandboxBootstrapService
            target = SandboxBootstrapService.ensure_workspace_sandbox(workspace)
        return get_sandbox_manager().get_or_create(target)

    @classmethod
    def _exec_in_container(cls, runtime: Any, cmd: list[str], *, timeout: int = 60) -> tuple[int, str, str]:
        proc = runtime.exec(*cmd, timeout=timeout)
        stdout_bytes = cls._read_stream(getattr(proc, "stdout", None))
        stderr_bytes = cls._read_stream(getattr(proc, "stderr", None))
        exit_code = proc.wait()
        return (
            int(exit_code or 0),
            stdout_bytes.decode("utf-8", errors="replace"),
            stderr_bytes.decode("utf-8", errors="replace"),
        )

    @classmethod
    def _exec_git(
        cls,
        runtime: Any,
        container_cwd: str,
        args: list[str],
        *,
        check: bool = False,
        timeout: int = 60,
    ) -> tuple[int, str, str]:
        """Execute a hardened git command inside the sandbox container runtime."""
        cmd = [
            "env",
            *SAFE_GIT_ENV_ARGS,
            "git",
            *SAFE_GIT_CONFIG_ARGS,
            "-C",
            container_cwd,
            *args,
        ]
        rc, stdout, stderr = cls._exec_in_container(runtime, cmd, timeout=timeout)
        if check and rc != 0:
            raise RuntimeError(f"git {args[0] if args else ''} failed (exit {rc}): {stderr.strip()}")
        return rc, stdout, stderr

    @classmethod
    def _exec_git_limited(
        cls,
        runtime: Any,
        container_cwd: str,
        args: list[str],
        limit: int,
        *,
        timeout: int = 60,
    ) -> tuple[str, bool]:
        """Execute a hardened git command inside the container and bound stdout to ``limit`` bytes."""
        cmd = [
            "env",
            *SAFE_GIT_ENV_ARGS,
            "git",
            *SAFE_GIT_CONFIG_ARGS,
            "-C",
            container_cwd,
            *args,
        ]
        proc = runtime.exec(*cmd, timeout=timeout)
        kill_fn = getattr(proc, "kill", None)
        try:
            output, truncated = cls._read_limited_stream(getattr(proc, "stdout", None), limit, kill_fn=kill_fn)
        finally:
            try:
                proc.wait()
            except Exception:
                pass
        return output, truncated

    @staticmethod
    def get_workspace_dir(project: Any, workspace_path: str | None = None) -> Path:
        """Return the local root directory for this sandbox project, or for a chat's private worktree."""
        if workspace_path:
            validated = SandboxGitService._validate_container_workspace_path(workspace_path)
            return get_shared_workspace_root(project) / validated.removeprefix("/workspace/").strip("/")
        return get_shared_workspace_root(project) / get_project_relative_path(project)

    @classmethod
    def is_git_repo(cls, project: Any, workspace_path: str | None = None) -> bool:
        from sandbox.services.runtime_provider import uses_docker

        try:
            container_cwd = cls.get_container_workspace_path(project, workspace_path)
        except ValueError:
            return False
        if uses_docker():
            ws_dir = cls.get_workspace_dir(project, workspace_path)
            git_entry = ws_dir / ".git"
            if workspace_path:
                return git_entry.exists() and not git_entry.is_symlink()
            return git_entry.is_dir() and not git_entry.is_symlink()
        try:
            runtime = cls._get_runtime(project)
            flag = "-e" if workspace_path else "-d"
            rc, _, _ = cls._exec_in_container(runtime, ["test", flag, f"{container_cwd}/.git"], timeout=15)
            return rc == 0
        except Exception:
            return False

    @classmethod
    def ensure_git_repo(cls, project: Any, workspace_path: str | None = None) -> bool:
        """Initialize a git repository inside the sandbox container if it doesn't already exist."""
        from sandbox.services.runtime_provider import uses_docker

        try:
            container_cwd = cls.get_container_workspace_path(project, workspace_path)
        except ValueError:
            return False

        if workspace_path:
            # A worktree's .git is a file pointing at the project repository; never initialize one here.
            if uses_docker():
                ws_dir = cls.get_workspace_dir(project, workspace_path)
                return (ws_dir / ".git").exists()
            try:
                runtime = cls._get_runtime(project)
                rc, _, _ = cls._exec_in_container(runtime, ["test", "-e", f"{container_cwd}/.git"], timeout=15)
                return rc == 0
            except Exception:
                return False

        # Git initialization belongs to explicit project creation. A chat in
        # the Files root must not create a repository or a missing directory.
        if not get_project_relative_path(project):
            return False

        if uses_docker():
            ws_dir = cls.get_workspace_dir(project)
            if not ws_dir.is_dir():
                return False

        try:
            runtime = cls._get_runtime(project)
            dir_rc, _, _ = cls._exec_in_container(runtime, ["test", "-d", container_cwd], timeout=15)
            if dir_rc != 0:
                return False

            git_rc, _, _ = cls._exec_in_container(runtime, ["test", "-d", f"{container_cwd}/.git"], timeout=15)
            if git_rc == 0:
                cls._write_git_excludes_in_container(runtime, container_cwd)
                return True

            cls._exec_git(runtime, container_cwd, ["init"], check=True)
            cls._write_git_excludes_in_container(runtime, container_cwd)
            cls._exec_git(runtime, container_cwd, ["config", "user.name", "NeuronRunner Agent"], check=True)
            cls._exec_git(runtime, container_cwd, ["config", "user.email", "agent@neuronrunner.ai"], check=True)
            cls._exec_git(runtime, container_cwd, ["add", "-A"], check=True)
            cls._exec_git(
                runtime,
                container_cwd,
                ["commit", "-m", "Initial workspace state", "--allow-empty", "--"],
                check=True,
            )
            logger.info("Initialized git repository for sandbox %s at %s", getattr(project, "uuid", project), container_cwd)
            return True
        except Exception as e:
            logger.error("Failed to initialize git repository for sandbox %s: %s", getattr(project, "uuid", project), e)
            return False

    @classmethod
    def create_checkpoint(cls, project: Any, label: str = "Turn checkpoint", workspace_path: str | None = None) -> str | None:
        """Create a git commit checkpoint inside the container so changes can be tracked or undone."""
        if not cls.ensure_git_repo(project, workspace_path):
            return None
        container_cwd = cls.get_container_workspace_path(project, workspace_path)
        safe_label = (str(label or "Turn checkpoint").replace("\x00", "")).strip() or "Turn checkpoint"
        try:
            runtime = cls._get_runtime(project)
            cls._exec_git(runtime, container_cwd, ["add", "-A"], check=True)
            cls._exec_git(runtime, container_cwd, ["commit", "-m", safe_label, "--allow-empty", "--"], check=True)
            _, stdout, _ = cls._exec_git(runtime, container_cwd, ["rev-parse", "HEAD"], check=True)
            commit_hash = stdout.strip()
            logger.info("Created git checkpoint %s for sandbox %s (%s)", commit_hash, getattr(project, "uuid", project), safe_label)
            return commit_hash
        except Exception as e:
            logger.warning("Failed to create git checkpoint for sandbox %s: %s", getattr(project, "uuid", project), e)
            return None

    @classmethod
    def get_diff(cls, project: Any, base_commit: str | None = None, workspace_path: str | None = None) -> dict:
        """Compute the git diff of changes made in the sandbox workspace (inside the container)."""
        validated_base: str | None = None
        if base_commit is not None and base_commit != "":
            validated_base = cls.validate_git_ref(base_commit, field_name="base_commit")

        if not cls.ensure_git_repo(project, workspace_path):
            return {
                "has_changes": False,
                "files": [],
                "total_additions": 0,
                "total_deletions": 0,
                "raw_diff": "",
                "truncated": False,
            }

        container_cwd = cls.get_container_workspace_path(project, workspace_path)

        try:
            runtime = cls._get_runtime(project)
            exclude = cls._exclude_pathspecs()
            # Stage intent for untracked files so they show up in `git diff`,
            # but never walk dependency/build directories.
            cls._exec_git(runtime, container_cwd, ["add", "-N", "--", ".", *exclude], check=False)

            ref_args = [validated_base] if validated_base else ["HEAD"]
            # Check if HEAD exists (repo has at least one commit)
            head_rc, _, _ = cls._exec_git(runtime, container_cwd, ["rev-parse", "--verify", "HEAD"], check=False)
            if head_rc != 0:
                ref_args = []

            # 1. Get numstat summary first: it is cheap and tells us whether the
            # full diff is safe to materialize.
            numstat_rc, numstat_stdout, _ = cls._exec_git(
                runtime,
                container_cwd,
                ["diff", "--no-ext-diff", "--no-textconv", "--numstat", *ref_args, "--", ".", *exclude],
                check=False,
            )
            numstat_output = numstat_stdout if numstat_rc == 0 else ""

            numstat_lines = 0
            numstat_files = 0
            for line in numstat_output.splitlines():
                parts = line.strip().split("\t")
                if len(parts) >= 3:
                    numstat_files += 1
                    if parts[0].isdigit():
                        numstat_lines += int(parts[0])
                    if parts[1].isdigit():
                        numstat_lines += int(parts[1])

            diff_truncated = numstat_lines > MAX_DIFF_LINES or numstat_files > MAX_DIFF_FILES
            if diff_truncated:
                raw_diff = ""
            else:
                raw_diff, diff_truncated = cls._exec_git_limited(
                    runtime,
                    container_cwd,
                    ["diff", "--no-ext-diff", "--no-textconv", "--no-color", *ref_args, "--", ".", *exclude],
                    MAX_DIFF_BYTES,
                )

            # 2. Get status porcelain (modified, added, deleted)
            status_rc, status_stdout, _ = cls._exec_git(
                runtime,
                container_cwd,
                ["status", "--porcelain", "--", ".", *exclude],
                check=False,
            )
            status_output = status_stdout if status_rc == 0 else ""

            status_map: dict[str, str] = {}
            for line in status_output.splitlines():
                if len(line) >= 4:
                    code = line[:2].strip()
                    file_path = line[3:].strip()
                    # Handle renames e.g. old -> new
                    if " -> " in file_path:
                        file_path = file_path.split(" -> ")[1].strip()
                    if "A" in code or "??" in code:
                        status_map[file_path] = "added"
                    elif "D" in code:
                        status_map[file_path] = "deleted"
                    else:
                        status_map[file_path] = "modified"

            # Parse per-file diff blocks
            file_diff_blocks: dict[str, str] = {}
            if raw_diff:
                current_file = None
                current_lines: list[str] = []
                for line in raw_diff.splitlines():
                    if line.startswith("diff --git "):
                        if current_file and current_lines:
                            file_diff_blocks[current_file] = "\n".join(current_lines)
                        # Extract target filename: diff --git a/foo b/foo
                        parts = line.split(" ")
                        if len(parts) >= 4:
                            b_path = parts[3]
                            if b_path.startswith("b/"):
                                current_file = b_path[2:]
                            else:
                                current_file = b_path
                        current_lines = [line]
                    else:
                        if current_file is not None:
                            current_lines.append(line)
                if current_file and current_lines:
                    file_diff_blocks[current_file] = "\n".join(current_lines)

            files: list[dict] = []
            total_additions = 0
            total_deletions = 0

            for line in numstat_output.splitlines():
                parts = line.strip().split("\t")
                if len(parts) >= 3:
                    add_str, del_str, path = parts[0], parts[1], parts[2]
                    # Binary files show '-'
                    add_count = int(add_str) if add_str.isdigit() else 0
                    del_count = int(del_str) if del_str.isdigit() else 0
                    total_additions += add_count
                    total_deletions += del_count

                    status = status_map.get(path, "modified")
                    f_diff = file_diff_blocks.get(path, "")

                    files.append({
                        "path": path,
                        "status": status,
                        "additions": add_count,
                        "deletions": del_count,
                        "diff": f_diff,
                    })

            # Check if any files from status_map were omitted by numstat (e.g. empty new files)
            recorded_paths = {f["path"] for f in files}
            for path, status in status_map.items():
                if path not in recorded_paths:
                    files.append({
                        "path": path,
                        "status": status,
                        "additions": 0,
                        "deletions": 0,
                        "diff": file_diff_blocks.get(path, ""),
                    })

            has_changes = len(files) > 0 or bool(raw_diff.strip())

            rev_rc, rev_stdout, _ = cls._exec_git(runtime, container_cwd, ["rev-parse", "HEAD"], check=False)
            head_commit = rev_stdout.strip() if rev_rc == 0 else ""

            return {
                "has_changes": has_changes,
                "files": files,
                "total_additions": total_additions,
                "total_deletions": total_deletions,
                "raw_diff": raw_diff,
                "truncated": diff_truncated,
                "head_commit": head_commit,
            }
        except Exception as e:
            logger.error("Error computing git diff for sandbox %s: %s", getattr(project, "uuid", project), e)
            return {
                "has_changes": False,
                "files": [],
                "total_additions": 0,
                "total_deletions": 0,
                "raw_diff": "",
                "truncated": False,
                "error": str(e),
            }

    @staticmethod
    def _file_diff_signature(item: dict) -> tuple[str, int, int, str]:
        return (
            str(item.get("status") or ""),
            int(item.get("additions") or 0),
            int(item.get("deletions") or 0),
            str(item.get("diff") or ""),
        )

    @classmethod
    def subtract_baseline_diff(cls, after_diff: dict | None, before_diff: dict | None) -> dict:
        """Filter out file changes that were already present before the turn started.

        This prevents pre-existing uncommitted changes (e.g., dirty submodules that
        ``git add -A && git commit`` cannot clear, or files left dirty when
        checkpointing fails) from being attributed to a turn that made no changes.
        """
        if not isinstance(after_diff, dict) or not after_diff.get("has_changes"):
            return after_diff or {
                "has_changes": False,
                "files": [],
                "total_additions": 0,
                "total_deletions": 0,
                "raw_diff": "",
                "truncated": False,
            }
        if not isinstance(before_diff, dict) or not before_diff.get("has_changes"):
            return after_diff

        before_files = before_diff.get("files") or []
        after_files = after_diff.get("files") or []
        before_by_path = {
            f["path"]: cls._file_diff_signature(f)
            for f in before_files
            if isinstance(f, dict) and f.get("path")
        }

        changed_files = [
            f
            for f in after_files
            if isinstance(f, dict)
            and before_by_path.get(f.get("path")) != cls._file_diff_signature(f)
        ]

        if not changed_files:
            after_raw = str(after_diff.get("raw_diff") or "")
            before_raw = str(before_diff.get("raw_diff") or "")
            if not after_raw.strip() or after_raw == before_raw:
                return {
                    "has_changes": False,
                    "files": [],
                    "total_additions": 0,
                    "total_deletions": 0,
                    "raw_diff": "",
                    "truncated": False,
                    "head_commit": after_diff.get("head_commit", ""),
                }

        if len(changed_files) == len(after_files):
            return after_diff

        total_additions = sum(int(f.get("additions") or 0) for f in changed_files)
        total_deletions = sum(int(f.get("deletions") or 0) for f in changed_files)
        raw_diff = "" if after_diff.get("truncated") else "\n".join(
            str(f.get("diff") or "") for f in changed_files if f.get("diff")
        )

        return {
            **after_diff,
            "has_changes": bool(changed_files),
            "files": changed_files,
            "total_additions": total_additions,
            "total_deletions": total_deletions,
            "raw_diff": raw_diff,
            "truncated": bool(after_diff.get("truncated")) if changed_files else False,
        }

    @classmethod
    def undo_changes(cls, project: Any, target_commit: str | None = None, workspace_path: str | None = None) -> dict:
        """
        Revert all uncommitted file changes in the workspace using git inside the container,
        or reset hard to a specific commit checkpoint.
        """
        validated_target: str | None = None
        if target_commit is not None and target_commit != "":
            try:
                validated_target = cls.validate_git_ref(target_commit, field_name="target_commit")
            except ValueError as exc:
                return {"success": False, "error": str(exc)}

        if not cls.ensure_git_repo(project, workspace_path):
            return {"success": False, "error": "Git is not available in this workspace"}

        container_cwd = cls.get_container_workspace_path(project, workspace_path)

        try:
            runtime = cls._get_runtime(project)
            if validated_target:
                # Reset hard to target commit (ref strictly validated, '--' terminates options/paths)
                rc, _, stderr = cls._exec_git(runtime, container_cwd, ["reset", "--hard", validated_target, "--"], check=False)
                if rc != 0:
                    return {"success": False, "error": stderr.strip() or "git reset failed"}
            else:
                # Unstage everything and restore files
                cls._exec_git(runtime, container_cwd, ["restore", "--staged", "--", "."], check=False)
                cls._exec_git(runtime, container_cwd, ["restore", "--", "."], check=False)

            # Clean untracked files and directories
            _, clean_stdout, _ = cls._exec_git(runtime, container_cwd, ["clean", "-fd", "--"], check=False)

            # Synchronize file tree in sandbox manager / DB
            try:
                from sandbox.services.sandbox_session import get_sandbox_manager
                get_sandbox_manager()._sync_file_tree_to_db(project)
            except Exception as sync_e:
                logger.warning("Failed to sync file tree after git undo: %s", sync_e)

            logger.info("Successfully reverted file changes via git for sandbox %s", getattr(project, "uuid", project))
            return {
                "success": True,
                "message": "File changes successfully reverted via git.",
                "clean_output": clean_stdout.strip(),
            }
        except Exception as e:
            logger.exception("Failed to undo changes via git for sandbox %s", getattr(project, "uuid", project))
            return {"success": False, "error": str(e)}

    @classmethod
    def get_status(cls, project: Any) -> dict:
        """Get the repository status: current branch, changed files, commit history."""
        if not cls.is_git_repo(project):
            return {
                "is_git_repo": False,
                "branch": None,
                "has_changes": False,
                "changed_files_count": 0,
            }

        container_cwd = cls.get_container_workspace_path(project)
        runtime = cls._get_runtime(project)
        _, branch_stdout, _ = cls._exec_git(runtime, container_cwd, ["branch", "--show-current"], check=False)
        branch = branch_stdout.strip() or "main"

        diff_info = cls.get_diff(project)
        return {
            "is_git_repo": True,
            "branch": branch,
            "has_changes": diff_info["has_changes"],
            "changed_files_count": len(diff_info["files"]),
            "files": diff_info["files"],
            "total_additions": diff_info["total_additions"],
            "total_deletions": diff_info["total_deletions"],
        }
