"""Read workspace Git repositories and execute explicit index/commit/branch actions.

This module is also executed inside remote workspace runtimes; keep it stdlib-only.
"""
from __future__ import annotations

import difflib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

SKIP_DIRS = {".git", ".worktrees", "node_modules", ".venv", "venv", "__pycache__", ".next", "vendor"}
WORKTREE_PATH = re.compile(
    r"/workspace/\.worktrees/(?:[0-9a-f]{32}-[0-9a-f]{8}|[A-Za-z0-9][A-Za-z0-9._-]{0,79}/[A-Za-z0-9][A-Za-z0-9._-]{0,79})"
)


class RepositoryUnavailable(ValueError):
    code = "repository_unavailable"

    def __init__(self, message="This repository folder was removed or no longer contains a Git repository."):
        super().__init__(message)


def directory(root: Path, workspace_path: str) -> Path:
    path = PurePosixPath(workspace_path)
    if not path.is_absolute() or path.parts[:2] != ("/", "workspace") or ".." in path.parts:
        raise ValueError("Choose a repository inside this workspace.")
    target = (root / str(path.relative_to("/workspace"))).resolve()
    if not target.is_relative_to(root.resolve()):
        raise ValueError("Choose a repository inside this workspace.")
    return target


def is_repository(path: Path, root: Path) -> bool:
    entry = path / ".git"
    if not path.is_dir() or not entry.exists():
        return False
    git_dir = entry.resolve()
    if entry.is_file():
        try:
            with entry.open(errors="replace") as stream:
                text = stream.read(4096).strip()
        except FileNotFoundError:
            return False
        if not text.startswith("gitdir: "):
            return False
        git_dir = (path / text[8:]).resolve()
    return git_dir.is_dir() and git_dir.is_relative_to(root.resolve())


def git(path: Path, *args: str, required: bool = False, timeout: int = 20, input_text: str | None = None) -> str:
    try:
        result = subprocess.run(
            ["git", "--literal-pathspecs", "-c", f"safe.directory={path}", *args], cwd=path,
            env={**os.environ, "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0"},
            input=input_text,
            capture_output=True, text=True, errors="replace", timeout=timeout,
        )
    except FileNotFoundError:
        if not path.is_dir():
            raise RepositoryUnavailable() from None
        raise
    if required and result.returncode:
        message = result.stderr.strip()
        if "would be overwritten" in message or "local changes" in message:
            raise ValueError("Commit your changes before switching branches; Git would overwrite them.")
        if "already checked out" in message or "already used by worktree" in message:
            raise ValueError("This branch is already checked out by another chat or the project folder. Choose a different branch or create a new one.")
        if "Permission denied" in message:
            raise ValueError("The workspace runtime cannot write to this repository. Check its file permissions.")
        if ".lock" in message and "File exists" in message:
            raise ValueError("Another Git operation holds a repository lock. Wait for it to finish and retry.")
        if "Authentication failed" in message or "could not read Username" in message or "403" in message:
            raise ValueError("GitHub authentication failed. Make sure your GitHub account is connected with write access.")
        if "non-fast-forward" in message or "[rejected]" in message:
            raise ValueError("Remote has newer commits. Pull or rebase before pushing.")
        if message:
            raise ValueError(message.splitlines()[0][:300])
        raise ValueError("Git could not complete this operation. Check for conflicts or repository locks and try again.")
    return result.stdout if not result.returncode else ""


def git_auth_args(token: str | None) -> list[str]:
    if not token or not isinstance(token, str):
        return []
    import base64
    basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
    return ["-c", f"http.https://github.com/.extraheader=AUTHORIZATION: basic {basic}"]


def github_repository(remote: str) -> str | None:
    match = re.fullmatch(r"(?:https?://(?:[^/@]+@)?github\.com/|(?:[^@/]+@)?github\.com:|ssh://(?:[^@/]+@)?github\.com/)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?", remote.strip())
    return match[1] if match else None


def branch_names(path: Path, remote: bool = False) -> list[str]:
    prefix = "refs/remotes/" if remote else "refs/heads/"
    # refname:short abbreviates origin/HEAD to origin and can expand ambiguous
    # branch names. Full references preserve the actual checkout name.
    output = git(path, "for-each-ref", "--format=%(refname)%00%(symref)", prefix)
    names = []
    for line in output.splitlines():
        reference, _, symbolic_target = line.partition("\0")
        if not reference.startswith(prefix) or symbolic_target:
            continue
        name = reference[len(prefix):]
        if not remote or not name.endswith("/HEAD"):
            names.append(name)
    return names


def describe(path: Path, root: Path) -> dict:
    repo = github_repository(git(path, "remote", "get-url", "origin").strip())
    relative = path.relative_to(root.resolve()).as_posix()
    return {
        "path": "/workspace" + (f"/{relative}" if relative != "." else ""),
        "name": path.name if relative != "." else "Workspace",
        "github_repository": repo,
        "remote_url": f"https://github.com/{repo}" if repo else None,
    }


def read_history(path: Path, data: dict | None = None) -> dict:
    data = data or {}
    try:
        offset = int(data.get("offset", 0))
    except (ValueError, TypeError):
        raise ValueError("Choose a valid history offset.") from None
    if offset < 0:
        raise ValueError("Choose a valid history offset.")
    head = data.get("head") or git(path, "rev-parse", "--verify", "HEAD").strip()
    if head and (not isinstance(head, str) or not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", head)):
        raise ValueError("Choose a valid history commit.")
    history = []
    total_commits = 0
    if head:
        output = git(path, "log", "-21", f"--skip={offset}", "--format=%H%x00%P%x00%D%x00%s%x00%an%x00%aI", head, "--", required=True)
        for line in output.splitlines():
            parts = line.split("\0")
            if len(parts) == 6:
                commit_hash, parents_raw, refs_raw, subject, author, date = parts
                parents = [p for p in parents_raw.strip().split() if p]
                refs = [r.strip().removeprefix("HEAD -> ") for r in refs_raw.split(",") if r.strip()]
                history.append({
                    "hash": commit_hash,
                    "parents": parents,
                    "refs": refs,
                    "subject": subject,
                    "author": author,
                    "date": date,
                })
        count = git(path, "rev-list", "--count", head).strip()
        try:
            total_commits = int(count)
        except (ValueError, TypeError):
            total_commits = len(history)
    has_next = len(history) > 20
    return {"history": history[:20], "has_next": has_next, "next_offset": offset + 20 if has_next else None, "head_commit": head, "total_commits": total_commits}


def _safe_rel_file(path: Path, filename: str) -> tuple[str, Path]:
    if not isinstance(filename, str) or not filename.strip() or "\0" in filename:
        raise ValueError("Choose a valid file inside this repository.")
    clean = filename.strip().replace("\\", "/")
    while clean.startswith("./"):
        clean = clean[2:]
    clean = clean.rstrip("/")
    relative = PurePosixPath(clean)
    if (
        not clean
        or clean == "."
        or relative.is_absolute()
        or ".." in relative.parts
        or "." in relative.parts
        or ".git" in relative.parts
        or clean.startswith("-")
    ):
        raise ValueError("Choose a file inside this repository.")
    repo_resolved = path.resolve()
    raw_target = path / clean
    parent_resolved = raw_target.parent.resolve()
    if not parent_resolved.is_relative_to(repo_resolved):
        raise ValueError("Choose a file inside this repository.")
    if not raw_target.is_symlink():
        resolved = raw_target.resolve()
        if resolved == repo_resolved or not resolved.is_relative_to(repo_resolved):
            raise ValueError("Choose a file inside this repository.")
    return clean, raw_target


def _author_args(data: dict | None) -> list[str]:
    data = data or {}
    author = str(data.get("author") or "NeuronRunner")[:100].replace("\n", " ").replace("\r", " ")
    email = str(data.get("email") or "user@neuronrunner.local")[:200].replace("\n", " ").replace("\r", " ")
    return ["-c", f"user.name={author}", "-c", f"user.email={email}"]


def _validate_hunk_patch(patch: str, target_rel: str) -> str:
    if not patch.strip() or "@@" not in patch:
        raise ValueError("Invalid diff hunk patch.")
    if not patch.endswith("\n"):
        patch += "\n"
    expected_a = f"a/{target_rel}"
    expected_b = f"b/{target_rel}"
    saw_header = False
    saw_hunk = False
    for line in patch.splitlines():
        if line.startswith("@@"):
            saw_hunk = True
            continue
        if saw_hunk and line.startswith((" ", "+", "-", "\\")):
            continue
        if line.startswith("diff --git "):
            if line != f"diff --git {expected_a} {expected_b}":
                raise ValueError("Patch targets an unexpected file.")
            saw_header = True
        elif line.startswith("--- "):
            src = line[4:].split("\t", 1)[0].strip()
            if src not in (expected_a, "/dev/null"):
                raise ValueError("Patch source path does not match target file.")
            saw_header = True
        elif line.startswith("+++ "):
            dst = line[4:].split("\t", 1)[0].strip()
            if dst not in (expected_b, "/dev/null"):
                raise ValueError("Patch destination path does not match target file.")
            saw_header = True
        elif line.startswith(("old mode ", "new mode ", "new file mode ", "deleted file mode ")):
            if "120000" in line:
                raise ValueError("Symlink mode changes are not permitted in hunk patches.")
        elif line.startswith(("rename from ", "rename to ", "copy from ", "copy to ", "GIT binary patch")):
            raise ValueError("Rename or binary directives are not permitted in hunk patches.")
    if not saw_header or not saw_hunk:
        raise ValueError("Invalid diff hunk patch.")
    return patch


def _resolve_conflict_markers(content: str, strategy: str) -> tuple[str, bool]:
    lines = content.split("\n")
    out: list[str] = []
    state = "normal"
    ours_buf: list[str] = []
    theirs_buf: list[str] = []
    had_markers = False
    for line in lines:
        stripped = line.rstrip("\r")
        if state == "normal":
            if stripped == "<<<<<<<" or stripped.startswith("<<<<<<< "):
                had_markers = True
                state = "ours"
                ours_buf = []
                theirs_buf = []
            else:
                out.append(line)
        elif state == "ours":
            if stripped == "|||||||" or stripped.startswith("||||||| "):
                state = "base"
            elif stripped == "=======":
                state = "theirs"
            else:
                ours_buf.append(line)
        elif state == "base":
            if stripped == "=======":
                state = "theirs"
        elif state == "theirs":
            if stripped == ">>>>>>>" or stripped.startswith(">>>>>>> "):
                if strategy == "ours":
                    out.extend(ours_buf)
                elif strategy == "theirs":
                    out.extend(theirs_buf)
                else:
                    out.extend(ours_buf)
                    out.extend(theirs_buf)
                state = "normal"
                ours_buf = []
                theirs_buf = []
            else:
                theirs_buf.append(line)
    if state != "normal":
        return content, False
    return "\n".join(out), had_markers


def _parse_blame_porcelain(raw: str) -> list[dict]:
    from datetime import datetime, timezone
    lines: list[dict] = []
    meta_by_hash: dict[str, dict] = {}
    cur_hash = ""
    cur_line = 0
    header_re = re.compile(r"^([0-9a-f]{40}|[0-9a-f]{64})\s+\d+\s+(\d+)(?:\s+\d+)?$")
    for raw_line in raw.splitlines():
        if raw_line.startswith("\t"):
            if cur_hash and cur_line > 0:
                meta = meta_by_hash.get(cur_hash, {})
                ts = meta.get("time", 0)
                iso = datetime.fromtimestamp(ts, tz=timezone.utc).isoformat() if ts else ""
                lines.append({
                    "line": cur_line,
                    "hash": cur_hash,
                    "author": meta.get("author", ""),
                    "date": iso,
                    "summary": meta.get("summary", ""),
                })
                if len(lines) >= 5000:
                    break
            cur_hash = ""
            cur_line = 0
            continue
        m = header_re.match(raw_line)
        if m:
            cur_hash = m.group(1)
            cur_line = int(m.group(2))
            meta_by_hash.setdefault(cur_hash, {})
            continue
        if not cur_hash:
            continue
        meta = meta_by_hash[cur_hash]
        if raw_line.startswith("author "):
            meta["author"] = raw_line[len("author "):].strip()
        elif raw_line.startswith("author-time "):
            try:
                meta["time"] = int(raw_line[len("author-time "):].strip())
            except ValueError:
                meta["time"] = 0
        elif raw_line.startswith("summary "):
            meta["summary"] = raw_line[len("summary "):].strip()
    return lines


def switch_branch(path: Path, data: dict) -> None:
    branch = data.get("branch")
    if not isinstance(branch, str) or not branch or len(branch) > 250:
        raise ValueError("Choose a valid branch name.")
    git(path, "check-ref-format", "--branch", branch, required=True)
    current_branch = git(path, "symbolic-ref", "HEAD").strip().removeprefix("refs/heads/")
    if not data.get("create") and current_branch == branch:
        return
    local = branch_names(path)
    if data.get("create") is True:
        if current_branch == branch:
            return
        if branch in local:
            git(path, "switch", "--no-guess", branch, required=True)
        else:
            git(path, "switch", "-c", branch, required=True)
        return
    fetch_remote_branch(path, data, local)
    remote = branch_names(path, remote=True)
    if branch in local:
        git(path, "switch", "--no-guess", branch, required=True)
    elif branch in remote and "/" in branch:
        local_name = branch.partition("/")[2]
        if local_name in local:
            check_tracking(path, local_name, branch)
            git(path, "switch", "--no-guess", local_name, required=True)
        else:
            git(path, "switch", "--track", branch, required=True)
    elif data.get("fetch") is True and f"origin/{branch}" in remote and "/" not in branch:
        git(path, "switch", "--track", f"origin/{branch}", required=True)
    else:
        raise ValueError("This branch no longer exists. Refresh the branch list.")


def fetch_remote_branch(path: Path, data: dict, local: list[str]) -> None:
    branch = data["branch"]
    if data.get("fetch") is True and branch not in local:
        clean_remote = branch.partition("/")[2] if branch.startswith("origin/") else branch
        git(path, *git_auth_args(data.get("token")), "fetch", "--quiet", "origin", f"{clean_remote}:refs/remotes/origin/{clean_remote}")


def check_tracking(path: Path, local_name: str, remote_branch: str) -> None:
    upstream = git(path, "for-each-ref", "--format=%(upstream)", f"refs/heads/{local_name}").strip()
    if upstream != f"refs/remotes/{remote_branch}":
        raise ValueError("A local branch with this name already exists and tracks a different branch. Choose the local branch or create a different name.")


def worktree_location(root: Path, data: dict) -> Path:
    location = data.get("worktree_path")
    if not isinstance(location, str) or not WORKTREE_PATH.fullmatch(location):
        raise ValueError("Choose a valid agent workspace location.")
    return directory(root, location)


def attach_worktree(root: Path, repository: Path, data: dict) -> str:
    """Give one chat its own checkout of a branch so parallel agents never share a working tree."""
    branch = data.get("branch")
    if not isinstance(branch, str) or not branch or len(branch) > 250:
        raise ValueError("Choose a valid branch name.")
    git(repository, "check-ref-format", "--branch", branch, required=True)
    worktree = worktree_location(root, data)
    location = data["worktree_path"]
    if is_repository(worktree, root):
        switch_branch(worktree, data)
        return location
    if worktree.exists():
        raise ValueError("The agent workspace folder is in the way. Remove it and try again.")
    exclude = Path(git(repository, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").strip())
    if exclude.parent.is_dir() and ".worktrees/" not in (exclude.read_text(errors="replace").splitlines() if exclude.exists() else []):
        with exclude.open("a") as stream:
            stream.write(".worktrees/\n")
    worktree.parent.mkdir(parents=True, exist_ok=True)
    git(repository, "worktree", "prune")
    local = branch_names(repository)
    if branch in local:
        git(repository, "worktree", "add", str(worktree), branch, required=True, timeout=120)
    elif data.get("create") is True:
        git(repository, "worktree", "add", "-b", branch, str(worktree), required=True, timeout=120)
    else:
        fetch_remote_branch(repository, data, local)
        remote = branch_names(repository, remote=True)
        if branch in remote and "/" in branch:
            local_name = branch.partition("/")[2]
            if local_name in local:
                check_tracking(repository, local_name, branch)
                git(repository, "worktree", "add", str(worktree), local_name, required=True, timeout=120)
            else:
                git(repository, "worktree", "add", "--track", "-b", local_name, str(worktree), branch, required=True, timeout=120)
        elif data.get("fetch") is True and f"origin/{branch}" in remote and "/" not in branch:
            git(repository, "worktree", "add", "--track", "-b", branch, str(worktree), f"origin/{branch}", required=True, timeout=120)
        else:
            raise ValueError("This branch no longer exists. Refresh the branch list.")
    return location


def detach_worktree(root: Path, repository: Path, data: dict) -> None:
    """Remove a chat's checkout. Git refuses when it holds uncommitted work, so nothing is lost."""
    worktree = worktree_location(root, data)
    if not worktree.exists():
        git(repository, "worktree", "prune")
        return
    if not is_repository(worktree, root):
        raise ValueError("The agent workspace folder is not a Git checkout.")
    if not data.get("force") and git(worktree, "status", "--porcelain=v1", "--untracked-files=all").strip():
        raise ValueError("This worktree has uncommitted changes. Commit, discard, or force remove it.")
    args = ["worktree", "remove"]
    if data.get("force") is True:
        args.append("--force")
    args.append(str(worktree))
    git(repository, *args, required=True)


def list_worktrees(root: Path, repository: Path) -> dict:
    """List the main checkout and all linked git worktrees with branch and dirty counts."""
    git(repository, "worktree", "prune")
    raw = git(repository, "worktree", "list", "--porcelain", required=True)
    repo_resolved = repository.resolve()
    root_resolved = root.resolve()
    entries: list[dict] = []
    block: dict[str, object] = {}

    def flush_block() -> None:
        wt_raw = block.get("worktree")
        if not isinstance(wt_raw, str) or not wt_raw:
            return
        wt_path = Path(wt_raw).resolve()
        if not wt_path.is_relative_to(root_resolved):
            return
        rel = wt_path.relative_to(root_resolved)
        ws_path = "/workspace" if str(rel) == "." else f"/workspace/{rel.as_posix()}"
        is_main = wt_path == repo_resolved
        branch_ref = block.get("branch")
        if isinstance(branch_ref, str) and branch_ref:
            branch = branch_ref.removeprefix("refs/heads/")
        elif block.get("detached"):
            branch = "Detached HEAD"
        else:
            branch = git(wt_path, "symbolic-ref", "HEAD").strip().removeprefix("refs/heads/") or "Detached HEAD"
        head = str(block.get("HEAD") or "")[:7]
        dirty_count = 0
        if wt_path.is_dir() and is_repository(wt_path, root_resolved):
            porcelain = git(wt_path, "status", "--porcelain=v1", "--untracked-files=all")
            dirty_count = sum(1 for ln in porcelain.splitlines() if ln.strip())
        entries.append({
            "path": ws_path,
            "name": wt_path.name,
            "branch": branch,
            "head": head,
            "is_main": is_main,
            "dirty_count": dirty_count,
            "locked": bool(block.get("locked")),
            "prunable": bool(block.get("prunable")),
        })

    for line in raw.splitlines():
        if not line.strip():
            flush_block()
            block = {}
            continue
        key, _, value = line.partition(" ")
        if key in {"detached", "bare", "locked", "prunable"}:
            block[key] = True
        else:
            block[key] = value.strip()
    flush_block()

    # Keep main checkout first, then linked worktrees alphabetically.
    entries.sort(key=lambda item: (0 if item["is_main"] else 1, str(item["name"]).lower()))
    local = branch_names(repository)
    remote = branch_names(repository, remote=True)
    branches = [{"name": name, "remote": False} for name in local]
    branches.extend({"name": name, "remote": True} for name in remote if not name.endswith("/HEAD"))
    repo_rel = repo_resolved.relative_to(root_resolved)
    repo_ws = "/workspace" if str(repo_rel) == "." else f"/workspace/{repo_rel.as_posix()}"
    return {"worktrees": entries, "branches": branches, "repository_path": repo_ws}


def create_worktree(root: Path, repository: Path, data: dict) -> dict:
    """Create a named linked worktree for a new or existing branch."""
    branch = data.get("branch")
    if not isinstance(branch, str) or not branch.strip() or len(branch.strip()) > 250:
        raise ValueError("Choose a valid branch name.")
    branch = branch.strip()
    git(repository, "check-ref-format", "--branch", branch, required=True)
    worktree = worktree_location(root, data)
    if worktree.exists():
        raise ValueError("A worktree with this name already exists. Choose a different name.")

    exclude = Path(git(repository, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").strip())
    if exclude.parent.is_dir() and ".worktrees/" not in (exclude.read_text(errors="replace").splitlines() if exclude.exists() else []):
        with exclude.open("a") as stream:
            stream.write(".worktrees/\n")

    worktree.parent.mkdir(parents=True, exist_ok=True)
    git(repository, "worktree", "prune")

    base_branch = data.get("base_branch")
    if isinstance(base_branch, str):
        base_branch = base_branch.strip()
    else:
        base_branch = ""
    local = branch_names(repository)
    remote = branch_names(repository, remote=True)
    if base_branch:
        if base_branch.startswith("-") or "\0" in base_branch:
            raise ValueError("Choose a valid base branch.")
        git(repository, "check-ref-format", "--branch", base_branch.removeprefix("origin/"), required=True)
        if base_branch not in local and base_branch not in remote:
            raise ValueError("Base branch not found. Refresh branches and try again.")

    create_new = data.get("create_branch")
    if branch in local:
        git(repository, "worktree", "add", str(worktree), branch, required=True, timeout=120)
    elif create_new is False:
        if data.get("fetch") is True:
            fetch_remote_branch(repository, {"branch": branch, "fetch": True, "token": data.get("token")}, local)
            remote = branch_names(repository, remote=True)
        if branch in remote and "/" in branch:
            local_name = branch.partition("/")[2]
            if local_name in local:
                check_tracking(repository, local_name, branch)
                git(repository, "worktree", "add", str(worktree), local_name, required=True, timeout=120)
            else:
                git(repository, "worktree", "add", "--track", "-b", local_name, str(worktree), branch, required=True, timeout=120)
        elif f"origin/{branch}" in remote and "/" not in branch:
            git(repository, "worktree", "add", "--track", "-b", branch, str(worktree), f"origin/{branch}", required=True, timeout=120)
        else:
            raise ValueError("Branch not found. Choose an existing branch or enable creating a new branch.")
    else:
        cmd = ["worktree", "add", "-b", branch, str(worktree)]
        if base_branch:
            cmd.append(base_branch)
        git(repository, *cmd, required=True, timeout=120)

    listing = list_worktrees(root, repository)
    created = next((item for item in listing["worktrees"] if item["path"] == data["worktree_path"]), None)
    return {**listing, "created": created}


def read(root: Path, operation: str, workspace_path: str = "/workspace", file: str = "", data: dict | None = None) -> dict:
    root = root.resolve()
    if operation == "list":
        repositories = []
        visited = 0
        for current, dirs, _ in os.walk(root, followlinks=False):
            visited += 1
            path = Path(current)
            dirs[:] = sorted(name for name in dirs if name not in SKIP_DIRS and not (path / name).is_symlink())
            try:
                if is_repository(path, root):
                    repositories.append(describe(path, root))
            except (FileNotFoundError, RepositoryUnavailable):
                # A folder can disappear while discovery is walking the tree.
                continue
            if visited >= 10000 or len(repositories) >= 100:
                break
        return {"repositories": repositories}

    path = directory(root, workspace_path)
    if operation == "initialize":
        source = (data or {}).get("source")
        if source == "existing":
            if not is_repository(path, root):
                raise ValueError("Choose an existing folder containing a Git repository.")
        elif source == "new":
            if path.exists():
                raise ValueError("This folder already exists. Choose a new folder path.")
            path.mkdir(parents=True)
            git(path, "init", "--quiet", "--initial-branch=main", required=True)
        else:
            raise ValueError("Choose a valid project source.")
        return describe(path, root)
    if not is_repository(path, root):
        raise RepositoryUnavailable()
    if operation == "describe":
        return describe(path, root)
    if operation == "history":
        return read_history(path, data)
    if operation in {"stage", "unstage"}:
        data = data or {}
        status = read(root, "status", workspace_path)
        if data.get("all") is True:
            paths = ["."]
        else:
            requested = data.get("files")
            if not isinstance(requested, list) or not 1 <= len(requested) <= 1000 or any(not isinstance(item, str) for item in requested):
                raise ValueError("Choose one or more changed files.")
            changes = {item["path"]: item for item in status["files"]}
            paths = []
            for filename in dict.fromkeys(requested):
                relative = PurePosixPath(filename)
                target = (path / filename).resolve()
                if (not filename or "\0" in filename or relative.is_absolute() or ".." in relative.parts
                        or ".git" in relative.parts or not target.is_relative_to(path) or filename not in changes):
                    raise ValueError("Choose a changed file inside this repository.")
                paths.append(filename)
                previous = changes[filename]["previous_path"]
                if previous:
                    paths.append(previous)
        if operation == "stage":
            # A staged rename's old path is already absent from the index; only
            # include paths Git still tracks or that exist in the working tree.
            paths = [item for item in paths if item == "." or (path / item).exists()
                     or git(path, "ls-files", "--", item).strip()]
            if paths:
                git(path, "add", "-A", "--", *paths, required=True)
        elif status["head_commit"]:
            git(path, "reset", "--quiet", "HEAD", "--", *paths, required=True)
        else:
            # On an unborn branch there is no HEAD to restore. Remove only the
            # index entries, preserving every working-tree byte.
            git(path, "rm", "--cached", "-r", "-f", "--ignore-unmatch", "--", *paths, required=True)
        return read(root, "status", workspace_path)
    if operation == "commit":
        data = data or {}
        amend = data.get("amend") is True
        raw_message = data.get("message")
        message = "" if (raw_message is None and amend) else raw_message
        if not isinstance(message, str) or len(message) > 2000 or "\0" in message:
            raise ValueError("Enter a commit message (up to 2000 characters).")
        if not message.strip() and not amend:
            raise ValueError("Enter a commit message (up to 2000 characters).")
        status = read(root, "status", workspace_path)
        if any(item["status"] == "conflict" for item in status["files"]):
            raise ValueError("Resolve merge conflicts before committing.")
        if not amend and not status["files"]:
            raise ValueError("There are no changes to commit.")
        if data.get("staged_only") is True:
            if not amend and not any(item["staged"] for item in status["files"]):
                raise ValueError("Stage changes before committing.")
        elif status["files"]:
            git(path, "add", "-A", "--", ".", required=True)
        commit_args = [*_author_args(data), "commit"]
        if amend:
            commit_args.append("--amend")
        if message.strip():
            commit_args.extend(["-m", message.strip()])
        else:
            commit_args.append("--no-edit")
        git(path, *commit_args, required=True)
        return read(root, "status", workspace_path)
    if operation == "undo_commit":
        head = git(path, "rev-parse", "--verify", "HEAD").strip()
        if not head:
            raise ValueError("There are no commits to undo.")
        has_parent = bool(git(path, "rev-parse", "--verify", "HEAD~1").strip())
        if has_parent:
            git(path, "reset", "--soft", "HEAD~1", required=True)
        else:
            symref = git(path, "symbolic-ref", "HEAD").strip()
            if not symref or not symref.startswith("refs/heads/"):
                raise ValueError("Cannot undo the root commit on a detached HEAD.")
            git(path, "update-ref", "-d", symref, required=True)
        return read(root, "status", workspace_path)
    if operation == "discard":
        import shutil
        data = data or {}
        status = read(root, "status", workspace_path)
        changes = {item["path"]: item for item in status["files"]}
        if data.get("all") is True:
            targets = [item["path"] for item in status["files"] if item["worktree_status"] != " " or item["status"] == "untracked"]
        else:
            requested = data.get("files")
            if not isinstance(requested, list) or not 1 <= len(requested) <= 1000:
                raise ValueError("Choose one or more files to discard.")
            targets = [f for f in requested if isinstance(f, str)]
        tracked_restore: list[str] = []
        untracked_remove: list[Path] = []
        for filename in dict.fromkeys(targets):
            clean, target = _safe_rel_file(path, filename)
            entry = changes.get(clean)
            if not entry:
                raise ValueError("Choose a changed file inside this repository.")
            if entry["status"] == "untracked":
                untracked_remove.append(target)
            elif git(path, "ls-files", "--", clean).strip():
                tracked_restore.append(clean)
        if tracked_restore:
            git(path, "checkout", "--", *tracked_restore, required=True)
        for target in untracked_remove:
            if target.is_symlink():
                target.unlink(missing_ok=True)
            elif target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
            elif target.exists():
                target.unlink(missing_ok=True)
        return read(root, "status", workspace_path)
    if operation == "commit_details":
        data = data or {}
        commit_hash = str(data.get("hash") or "").strip()
        if not re.fullmatch(r"[0-9a-f]{7,64}", commit_hash):
            raise ValueError("Choose a valid commit hash.")
        req_file = str(data.get("file") or file or "").strip()
        if req_file:
            clean, _ = _safe_rel_file(path, req_file)
            diff_out = git(
                path, "-c", "core.quotePath=false", "show", "-m", "--first-parent",
                "--no-color", "--no-ext-diff", "--no-textconv", "--format=", commit_hash, "--", clean, required=True,
            )
            return {"hash": commit_hash, "file": clean, "diff": diff_out[:200000], "truncated": len(diff_out) > 200000}
        meta = git(path, "show", "-s", "--format=%H%x1f%P%x1f%D%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b", commit_hash, required=True)
        parts = meta.split("\x1f")
        full_hash = (parts[0] if len(parts) > 0 else commit_hash).strip()
        parents = [p for p in (parts[1] if len(parts) > 1 else "").strip().split() if p]
        refs = [r.strip().removeprefix("HEAD -> ") for r in (parts[2] if len(parts) > 2 else "").split(",") if r.strip()]
        author = (parts[3] if len(parts) > 3 else "").strip()
        email = (parts[4] if len(parts) > 4 else "").strip()
        date = (parts[5] if len(parts) > 5 else "").strip()
        subject = (parts[6] if len(parts) > 6 else "").strip()
        body = (parts[7] if len(parts) > 7 else "").strip()
        ns_raw = git(path, "-c", "core.quotePath=false", "show", "-m", "--first-parent", "--name-status", "-z", "--format=", commit_hash)
        status_by_file: dict[str, str] = {}
        ns_tokens = [t for t in ns_raw.split("\0") if t]
        idx = 0
        while idx < len(ns_tokens):
            code = ns_tokens[idx]
            idx += 1
            if code.startswith(("R", "C")):
                if idx + 1 < len(ns_tokens):
                    fp = ns_tokens[idx + 1]
                    status_by_file[fp] = "renamed" if code.startswith("R") else "added"
                    idx += 2
            elif idx < len(ns_tokens):
                fp = ns_tokens[idx]
                status_by_file[fp] = "added" if code.startswith("A") else "deleted" if code.startswith("D") else "modified"
                idx += 1
        numstat_raw = git(path, "-c", "core.quotePath=false", "show", "-m", "--first-parent", "--numstat", "-z", "--format=", commit_hash)
        files_list = []
        num_tokens = numstat_raw.split("\0")
        idx = 0
        while idx < len(num_tokens):
            entry = num_tokens[idx]
            idx += 1
            if not entry:
                continue
            cols = entry.split("\t")
            if len(cols) < 3:
                continue
            adds = 0 if cols[0] == "-" else int(cols[0])
            dels = 0 if cols[1] == "-" else int(cols[1])
            fp = cols[2]
            if fp == "" and idx + 1 < len(num_tokens):
                # git -z --numstat represents renames as: adds\tdels\t\0old\0new\0
                fp = num_tokens[idx + 1]
                idx += 2
            if fp:
                files_list.append({"path": fp, "status": status_by_file.get(fp, "modified"), "additions": adds, "deletions": dels})
        return {"hash": full_hash, "parents": parents, "refs": refs, "author": author, "email": email, "date": date, "subject": subject, "body": body, "files": files_list}
    if operation == "hunk":
        data = data or {}
        clean, _ = _safe_rel_file(path, str(data.get("file") or ""))
        patch = _validate_hunk_patch(str(data.get("patch") or ""), clean)
        mode = str(data.get("mode") or "stage")
        args = ["apply", "--unidiff-zero", "--whitespace=nowarn"]
        if mode == "stage":
            args.append("--cached")
        elif mode == "unstage":
            args.extend(["--cached", "--reverse"])
        elif mode == "revert":
            args.append("--reverse")
        else:
            raise ValueError("Choose a valid hunk mode.")
        args.append("-")
        git(path, *args, required=True, input_text=patch)
        return read(root, "status", workspace_path)
    if operation == "stash_list":
        raw = git(path, "stash", "list", "--format=%gd%x1f%H%x1f%aI%x1f%gs%x1e")
        stashes = []
        for rec in raw.split("\x1e"):
            rec = rec.strip()
            if not rec:
                continue
            cols = rec.split("\x1f")
            if cols and cols[0].strip():
                stashes.append({
                    "ref": cols[0].strip(),
                    "hash": (cols[1] if len(cols) > 1 else "").strip(),
                    "date": (cols[2] if len(cols) > 2 else "").strip(),
                    "message": (cols[3] if len(cols) > 3 else "").strip(),
                })
        return {"stashes": stashes}
    if operation == "stash_push":
        data = data or {}
        args = [*_author_args(data), "stash", "push"]
        if data.get("include_untracked") is True:
            args.append("-u")
        msg = str(data.get("message") or "").strip()
        if msg:
            args.extend(["-m", msg[:200]])
        git(path, *args, required=True)
        return {"status": read(root, "status", workspace_path), "stashes": read(root, "stash_list", workspace_path)["stashes"]}
    if operation == "stash_apply":
        data = data or {}
        ref = str(data.get("ref") or "stash@{0}").strip()
        if not re.fullmatch(r"stash@\{\d+\}", ref):
            raise ValueError("Invalid stash reference.")
        action = "pop" if data.get("pop") is True else "apply"
        try:
            res = subprocess.run(
                ["git", "--literal-pathspecs", "-c", f"safe.directory={path}", "stash", action, ref],
                cwd=path,
                env={**os.environ, "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0"},
                capture_output=True, text=True, errors="replace", timeout=30,
            )
        except FileNotFoundError:
            if not path.is_dir():
                raise RepositoryUnavailable() from None
            raise
        st = read(root, "status", workspace_path)
        has_conflicts = any(item["status"] == "conflict" for item in st["files"])
        if res.returncode and not has_conflicts:
            lines = (res.stderr or res.stdout).strip().splitlines()
            raise ValueError(lines[0][:300] if lines else f"Failed to {action} stash.")
        return {"status": st, "stashes": read(root, "stash_list", workspace_path)["stashes"], "conflict": has_conflicts}
    if operation == "stash_drop":
        data = data or {}
        ref = str(data.get("ref") or "stash@{0}").strip()
        if not re.fullmatch(r"stash@\{\d+\}", ref):
            raise ValueError("Invalid stash reference.")
        git(path, "stash", "drop", ref, required=True)
        return {"status": read(root, "status", workspace_path), "stashes": read(root, "stash_list", workspace_path)["stashes"]}
    if operation == "conflict_resolve":
        data = data or {}
        clean, target = _safe_rel_file(path, str(data.get("file") or ""))
        strategy = str(data.get("strategy") or "mark_resolved")
        if strategy not in {"ours", "theirs", "both", "mark_resolved"}:
            raise ValueError("Choose a valid conflict resolution strategy.")
        status = read(root, "status", workspace_path)
        entry = next((item for item in status["files"] if item["path"] == clean), None)
        if not entry or entry["status"] != "conflict":
            raise ValueError("This file does not currently have a merge conflict.")
        pair = f"{entry['index_status']}{entry['worktree_status']}"
        if strategy in {"ours", "theirs", "both"}:
            if (strategy == "ours" and pair in {"DU", "DD"}) or (strategy == "theirs" and pair in {"UD", "DD"}):
                git(path, "rm", "-f", "--", clean, required=True)
                return read(root, "status", workspace_path)
            resolved_markers = False
            if target.is_file() and not target.is_symlink():
                text = target.read_text(encoding="utf-8", errors="replace")
                resolved_text, had_markers = _resolve_conflict_markers(text, strategy)
                if had_markers:
                    target.write_text(resolved_text, encoding="utf-8")
                    resolved_markers = True
            if not resolved_markers:
                if strategy == "ours":
                    git(path, "checkout", "--ours", "--", clean, required=True)
                elif strategy == "theirs":
                    git(path, "checkout", "--theirs", "--", clean, required=True)
                else:
                    raise ValueError("No inline conflict markers found to combine both sides.")
        git(path, "add", "--", clean, required=True)
        return read(root, "status", workspace_path)
    if operation == "branch_delete":
        data = data or {}
        branch = str(data.get("branch") or "").strip()
        if not branch or len(branch) > 250:
            raise ValueError("Choose a valid branch name.")
        git(path, "check-ref-format", "--branch", branch, required=True)
        git(path, "branch", "-D" if data.get("force") is True else "-d", branch, required=True)
        return read(root, "status", workspace_path)
    if operation == "branch_merge":
        data = data or {}
        branch = str(data.get("branch") or "").strip()
        if not branch or len(branch) > 250:
            raise ValueError("Choose a valid branch name.")
        git(path, "check-ref-format", "--branch", branch, required=True)
        try:
            res = subprocess.run(
                ["git", "--literal-pathspecs", "-c", f"safe.directory={path}", *_author_args(data), "merge", "--no-edit", branch],
                cwd=path,
                env={**os.environ, "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0"},
                capture_output=True, text=True, errors="replace", timeout=30,
            )
        except FileNotFoundError:
            if not path.is_dir():
                raise RepositoryUnavailable() from None
            raise
        st = read(root, "status", workspace_path)
        has_conflicts = any(item["status"] == "conflict" for item in st["files"])
        if res.returncode and not has_conflicts:
            lines = (res.stderr or res.stdout).strip().splitlines()
            raise ValueError(lines[0][:300] if lines else f"Failed to merge {branch}.")
        return {**st, "merged": res.returncode == 0, "conflict": has_conflicts}
    if operation == "fetch":
        data = data or {}
        git(path, *git_auth_args(data.get("token")), "fetch", "--all", "--prune", required=True, timeout=60)
        return read(root, "status", workspace_path)
    if operation == "pull":
        data = data or {}
        try:
            res = subprocess.run(
                ["git", "--literal-pathspecs", "-c", f"safe.directory={path}", *_author_args(data), *git_auth_args(data.get("token")), "pull", "--no-edit"],
                cwd=path,
                env={**os.environ, "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0"},
                capture_output=True, text=True, errors="replace", timeout=60,
            )
        except FileNotFoundError:
            if not path.is_dir():
                raise RepositoryUnavailable() from None
            raise
        st = read(root, "status", workspace_path)
        has_conflicts = any(item["status"] == "conflict" for item in st["files"])
        if res.returncode and not has_conflicts:
            lines = (res.stderr or res.stdout).strip().splitlines()
            raise ValueError(lines[0][:300] if lines else "Pull failed.")
        return {**st, "conflict": has_conflicts}
    if operation == "blame":
        clean, _ = _safe_rel_file(path, str((data or {}).get("file") or file or ""))
        out = git(path, "blame", "--line-porcelain", "--", clean, timeout=25)
        return {"file": clean, "lines": _parse_blame_porcelain(out)}
    if operation == "pending_diff":
        data = data or {}
        status = read(root, "status", workspace_path)
        staged = [f for f in status["files"] if f["staged"]]
        use_staged = (data.get("staged_only") is True) or bool(staged)
        target_files = staged if use_staged else status["files"]
        flags = ("--no-ext-diff", "--no-textconv", "--no-color")
        diff_out = git(path, "diff", *flags, *(["--cached"] if use_staged else []))
        if not diff_out.strip() and not use_staged:
            previews: list[str] = []
            budget = 10000
            for f in target_files[:8]:
                if f.get("status") != "untracked" or budget <= 0:
                    continue
                try:
                    clean, target = _safe_rel_file(path, f["path"])
                    if target.is_file() and not target.is_symlink() and target.stat().st_size <= 20000:
                        raw_bytes = target.read_bytes()
                        if b"\0" not in raw_bytes[:2048]:
                            snippet = raw_bytes.decode("utf-8", errors="replace")[:budget]
                            previews.append(f"+++ b/{clean}\n{snippet}")
                            budget -= len(snippet)
                except (ValueError, OSError):
                    continue
            diff_out = "\n".join(previews)
        return {
            "diff": diff_out[:14000],
            "files": [{"path": f["path"], "status": f["status"]} for f in target_files],
        }
    if operation == "switch":
        switch_branch(path, data or {})
        return read(root, "status", workspace_path)
    if operation == "worktree_attach":
        worktree = attach_worktree(root, path, data or {})
        return read(root, "status", worktree)
    if operation == "worktree_detach":
        detach_worktree(root, path, data or {})
        return read(root, "status", workspace_path)
    if operation == "worktrees_list":
        return list_worktrees(root, path)
    if operation == "worktree_create":
        return create_worktree(root, path, data or {})
    if operation == "worktree_remove":
        detach_worktree(root, path, data or {})
        return list_worktrees(root, path)
    if operation == "push":
        data = data or {}
        branch = data.get("branch") or git(path, "symbolic-ref", "HEAD").strip().removeprefix("refs/heads/")
        if not isinstance(branch, str) or not branch or branch == "Detached HEAD" or len(branch) > 250:
            raise ValueError("Switch to a valid branch before pushing.")
        git(path, "check-ref-format", "--branch", branch, required=True)
        git(path, *git_auth_args(data.get("token")), "push", "--set-upstream", "origin", f"HEAD:refs/heads/{branch}", required=True)
        return read(root, "status", workspace_path)
    if operation == "status":
        changes = []
        entries = iter(git(path, "status", "--porcelain=v1", "-z", "--untracked-files=all", required=True).split("\0"))
        for entry in entries:
            if not entry:
                continue
            code, filename = entry[:2], entry[3:]
            previous_path = next(entries, "") if "R" in code or "C" in code else None
            conflict = "U" in code or code in ("AA", "DD")
            status = "conflict" if conflict else "untracked" if code == "??" else "renamed" if "R" in code else "deleted" if "D" in code else "added" if "A" in code else "modified"
            changes.append({"path": filename, "previous_path": previous_path, "status": status, "staged": not conflict and code[0] not in (" ", "?"), "index_status": code[0], "worktree_status": code[1]})
        history = read_history(path)
        local = branch_names(path)
        remote = branch_names(path, remote=True)
        branch = git(path, "symbolic-ref", "HEAD").strip().removeprefix("refs/heads/") or "Detached HEAD"
        branches = [{"name": name, "remote": False} for name in local]
        if not local and branch != "Detached HEAD":
            branches.append({"name": branch, "remote": False})
        branches.extend({"name": name, "remote": True} for name in remote if not name.endswith("/HEAD"))
        upstream = git(path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}").strip()
        counts = git(path, "rev-list", "--left-right", "--count", "HEAD...@{upstream}").split() if upstream else []
        ahead, behind = (map(int, counts) if len(counts) == 2 else (0, 0))
        stash_lines = [ln for ln in git(path, "stash", "list", "--format=%gd").splitlines() if ln.strip()]
        return {**describe(path, root), "branch": branch, "branches": branches, "head_commit": history["head_commit"], "files": changes, "history": history["history"],
                "has_conflicts": any(c["status"] == "conflict" for c in changes), "stash_count": len(stash_lines),
                "history_has_next": history["has_next"], "history_next_offset": history["next_offset"], "total_commits": history["total_commits"],
                "upstream": upstream or None, "ahead": ahead, "behind": behind}
    if operation == "diff":
        relative = PurePosixPath(file)
        target = (path / file).resolve()
        if relative.is_absolute() or ".." in relative.parts or ".git" in relative.parts or not target.is_relative_to(path) or not file:
            raise ValueError("Choose a file inside this repository.")
        head = git(path, "rev-parse", "--verify", "HEAD").strip()
        flags = ("--no-ext-diff", "--no-textconv", "--no-color")
        mode = (data or {}).get("mode", "all")
        if mode not in {"all", "staged", "unstaged"}:
            raise ValueError("Choose a valid diff view.")
        refs = ["--cached"] if mode == "staged" else ["HEAD"] if mode == "all" and head else []
        diff = git(path, "diff", *flags, *refs, "--", file)
        if mode == "all" and not head:
            diff = git(path, "diff", *flags, "--cached", "--", file) + diff
        tracked = git(path, "ls-files", "--", file).strip()
        if mode != "staged" and not tracked and target.is_file():
            if target.stat().st_size > 200000:
                return {"path": file, "diff": "", "message": "This file is too large to preview."}
            data = target.read_bytes()
            if b"\0" in data:
                return {"path": file, "diff": "", "message": "Binary file preview is unavailable."}
            diff = "".join(difflib.unified_diff([], data.decode("utf-8", errors="replace").splitlines(keepends=True), fromfile="/dev/null", tofile=f"b/{file}"))
        return {"path": file, "diff": diff[:200000], "truncated": len(diff) > 200000}
    raise ValueError("Unknown repository operation.")


if __name__ == "__main__":
    try:
        print(json.dumps(read(Path(sys.argv[1]), **json.loads(sys.argv[2]))))
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        result = {"error": str(error) if isinstance(error, ValueError) else "Git could not complete this operation."}
        if isinstance(error, RepositoryUnavailable):
            result["code"] = error.code
        print(json.dumps(result))
