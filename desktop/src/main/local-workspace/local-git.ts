import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveSafeLocalPath } from "./local-fs";

const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15_000;
const HISTORY_PAGE_SIZE = 30;
const MAX_DIFF_CHARS = 250_000;

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-c", "core.quotepath=false", ...args],
      { cwd, maxBuffer: GIT_MAX_BUFFER, timeout: GIT_TIMEOUT_MS },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as any).code === "number" ? (err as any).code : 1;
          resolve({ ok: false, stdout: stdout || "", stderr: stderr || err.message || "", code });
        } else {
          resolve({ ok: true, stdout: stdout || "", stderr: stderr || "", code: 0 });
        }
      },
    );
  });
}

function parseGithubSlug(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  const httpsMatch = trimmed.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
  return httpsMatch ? httpsMatch[1] : null;
}

function assertSafeRefName(name: string, label = "branch"): string {
  const clean = (name || "").trim();
  if (!clean || clean.startsWith("-") || clean.includes("\0") || clean.includes("..") || /[\x00-\x1f\x7f\s~^:?*[\]\\]/.test(clean)) {
    throw new Error(`Invalid ${label} name.`);
  }
  return clean;
}

function assertSafeRelativeFile(file: string): string {
  const clean = (file || "").trim().replace(/\\/g, "/");
  if (!clean || clean.startsWith("/") || clean.startsWith("-") || clean.includes("\0") || clean.split("/").includes("..")) {
    throw new Error("Invalid file path.");
  }
  return clean;
}

function classifyChange(indexStatus: string, worktreeStatus: string): "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict" {
  const pair = `${indexStatus}${worktreeStatus}`;
  if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(pair)) return "conflict";
  if (pair === "??") return "untracked";
  if (indexStatus === "R" || worktreeStatus === "R") return "renamed";
  if (indexStatus === "A" || worktreeStatus === "A" || indexStatus === "C") return "added";
  if (indexStatus === "D" || worktreeStatus === "D") return "deleted";
  return "modified";
}

function parsePorcelainStatus(raw: string) {
  const files: Array<{
    path: string;
    previous_path: string | null;
    status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
    staged: boolean;
    index_status: string;
    worktree_status: string;
  }> = [];

  const tokens = raw.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i++];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    let previousPath: string | null = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      previousPath = tokens[i++] || null;
    }
    if (x === "!" && y === "!") continue;
    files.push({
      path: filePath,
      previous_path: previousPath,
      status: classifyChange(x, y),
      staged: x !== " " && x !== "?",
      index_status: x,
      worktree_status: y,
    });
  }
  return files;
}

function parseCommitLog(raw: string) {
  const commits: Array<{ hash: string; subject: string; author: string; date: string }> = [];
  for (const record of raw.split("\x1e")) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const [hash, author, date, subject] = trimmed.split("\x1f");
    if (hash) {
      commits.push({
        hash: hash.trim(),
        author: (author || "").trim(),
        date: (date || "").trim(),
        subject: (subject || "").trim(),
      });
    }
  }
  return commits;
}

export class LocalWorkspaceGit {
  async discoverRepositories(rootPath?: string | null) {
    const root = resolveSafeLocalPath(rootPath || os.homedir());
    const found = new Map<string, { path: string; name: string; github_repository: string | null; remote_url: string | null }>();

    const inspectRepo = async (dir: string) => {
      const top = await runGit(dir, ["rev-parse", "--show-toplevel"]);
      if (!top.ok || !top.stdout.trim()) return;
      const repoRoot = toPosix(path.resolve(top.stdout.trim()));
      if (found.has(repoRoot)) return;
      const remoteRes = await runGit(repoRoot, ["remote", "get-url", "origin"]);
      const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() || null : null;
      found.set(repoRoot, {
        path: repoRoot,
        name: path.basename(repoRoot) || repoRoot,
        github_repository: parseGithubSlug(remoteUrl),
        remote_url: remoteUrl,
      });
    };

    if (fs.existsSync(root)) {
      await inspectRepo(root);
      // Also inspect 1-level child directories when the chosen folder contains multiple repos
      try {
        const dirents = await fsp.readdir(root, { withFileTypes: true });
        for (const d of dirents) {
          if (!d.isDirectory() || d.name.startsWith(".") || d.name === "node_modules") continue;
          const child = path.join(root, d.name);
          if (fs.existsSync(path.join(child, ".git"))) {
            await inspectRepo(child);
          }
        }
      } catch {
        // Ignore unreadable folder
      }
    }

    return { repositories: Array.from(found.values()) };
  }

  async getStatus(repoPath: string) {
    const root = resolveSafeLocalPath(repoPath);
    const top = await runGit(root, ["rev-parse", "--show-toplevel"]);
    if (!top.ok || !top.stdout.trim()) {
      const err: any = new Error("Not a Git repository.");
      err.code = "repository_unavailable";
      throw err;
    }
    const repoRoot = toPosix(path.resolve(top.stdout.trim()));

    const [statusRes, branchRes, headRes, remoteRes, refsRes, abRes, logRes, countRes] = await Promise.all([
      runGit(repoRoot, ["status", "--porcelain=v1", "-uall", "-z"]),
      runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGit(repoRoot, ["rev-parse", "HEAD"]),
      runGit(repoRoot, ["remote", "get-url", "origin"]),
      runGit(repoRoot, ["for-each-ref", "--format=%(refname:short)\t%(refname)", "refs/heads", "refs/remotes"]),
      runGit(repoRoot, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]),
      runGit(repoRoot, ["log", "-n", String(HISTORY_PAGE_SIZE + 1), "--format=%H%x1f%an%x1f%aI%x1f%s%x1e"]),
      runGit(repoRoot, ["rev-list", "--count", "HEAD"]),
    ]);

    const branchRaw = branchRes.ok ? branchRes.stdout.trim() : "";
    const headCommit = headRes.ok ? headRes.stdout.trim() : "";
    const branch = branchRaw === "HEAD" ? (headCommit ? `HEAD (${headCommit.slice(0, 7)})` : "HEAD") : branchRaw;
    const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() || null : null;

    const branches: Array<{ name: string; remote: boolean }> = [];
    const seen = new Set<string>();
    if (refsRes.ok) {
      for (const line of refsRes.stdout.split("\n")) {
        const [shortName, fullRef] = line.split("\t");
        if (!shortName || !fullRef) continue;
        if (fullRef.endsWith("/HEAD")) continue;
        const isRemote = fullRef.startsWith("refs/remotes/");
        const key = `${isRemote}:${shortName}`;
        if (seen.has(key)) continue;
        seen.add(key);
        branches.push({ name: shortName, remote: isRemote });
      }
    }

    let upstream: string | null = null;
    let ahead = 0;
    let behind = 0;
    if (abRes.ok && abRes.stdout.trim()) {
      const parts = abRes.stdout.trim().split(/\s+/);
      ahead = Number(parts[0] || 0);
      behind = Number(parts[1] || 0);
      const upRes = await runGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
      upstream = upRes.ok ? upRes.stdout.trim() || null : null;
    }

    const parsedLog = logRes.ok ? parseCommitLog(logRes.stdout) : [];
    const hasNext = parsedLog.length > HISTORY_PAGE_SIZE;
    const history = hasNext ? parsedLog.slice(0, HISTORY_PAGE_SIZE) : parsedLog;
    const totalCommits = countRes.ok ? Number(countRes.stdout.trim()) || history.length : history.length;

    return {
      path: repoRoot,
      name: path.basename(repoRoot) || repoRoot,
      github_repository: parseGithubSlug(remoteUrl),
      remote_url: remoteUrl,
      branch,
      branches,
      head_commit: headCommit,
      upstream,
      ahead,
      behind,
      files: statusRes.ok ? parsePorcelainStatus(statusRes.stdout) : [],
      history,
      history_has_next: hasNext,
      history_next_offset: hasNext ? HISTORY_PAGE_SIZE : null,
      total_commits: totalCommits,
    };
  }

  async getHistory(repoPath: string, head: string, offset = 0) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const safeHead = head ? assertSafeRefName(head, "commit") : "HEAD";
    const [logRes, countRes] = await Promise.all([
      runGit(repoRoot, [
        "log",
        safeHead,
        "--skip",
        String(safeOffset),
        "-n",
        String(HISTORY_PAGE_SIZE + 1),
        "--format=%H%x1f%an%x1f%aI%x1f%s%x1e",
      ]),
      runGit(repoRoot, ["rev-list", "--count", safeHead]),
    ]);
    const parsed = logRes.ok ? parseCommitLog(logRes.stdout) : [];
    const hasNext = parsed.length > HISTORY_PAGE_SIZE;
    const history = hasNext ? parsed.slice(0, HISTORY_PAGE_SIZE) : parsed;
    return {
      history,
      head_commit: safeHead,
      has_next: hasNext,
      next_offset: hasNext ? safeOffset + HISTORY_PAGE_SIZE : null,
      total_commits: countRes.ok ? Number(countRes.stdout.trim()) || undefined : undefined,
    };
  }

  async getFileDiff(repoPath: string, file: string, mode: "all" | "staged" | "unstaged" = "all") {
    const repoRoot = resolveSafeLocalPath(repoPath);
    const rel = assertSafeRelativeFile(file);

    const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
    if (mode === "staged") {
      diffArgs.push("--cached", "--", rel);
    } else if (mode === "all") {
      const hasHead = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
      diffArgs.push(hasHead.ok ? "HEAD" : EMPTY_TREE_SHA, "--", rel);
    } else {
      diffArgs.push("--", rel);
    }

    let res = await runGit(repoRoot, diffArgs);
    let diff = res.ok ? res.stdout : "";

    // Untracked file fallback: synthesize a clean unified diff preview
    if (!diff && mode !== "staged") {
      const fullPath = path.join(repoRoot, rel);
      try {
        const st = await fsp.stat(fullPath);
        if (st.isFile() && st.size <= MAX_DIFF_CHARS) {
          const buf = await fsp.readFile(fullPath);
          const isBinary = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
          if (isBinary) {
            return { diff: "", message: "Binary file preview unavailable." };
          }
          const lines = buf.toString("utf8").split("\n");
          diff = [
            `diff --git a/${rel} b/${rel}`,
            "new file mode 100644",
            "--- /dev/null",
            `+++ b/${rel}`,
            `@@ -0,0 +1,${lines.length} @@`,
            ...lines.map((l) => `+${l}`),
          ].join("\n");
        }
      } catch {
        // Ignore missing/deleted files
      }
    }

    const truncated = diff.length > MAX_DIFF_CHARS;
    return {
      diff: truncated ? diff.slice(0, MAX_DIFF_CHARS) : diff,
      truncated,
    };
  }

  async stage(repoPath: string, input: { files?: string[]; all?: boolean }) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    if (input.all) {
      const res = await runGit(repoRoot, ["add", "-A"]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to stage changes.");
    } else if (Array.isArray(input.files) && input.files.length > 0) {
      const safeFiles = input.files.map(assertSafeRelativeFile);
      const res = await runGit(repoRoot, ["add", "--", ...safeFiles]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to stage files.");
    }
    return this.getStatus(repoRoot);
  }

  async unstage(repoPath: string, input: { files?: string[]; all?: boolean }) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    if (input.all) {
      const res = await runGit(repoRoot, ["reset", "HEAD"]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to unstage changes.");
    } else if (Array.isArray(input.files) && input.files.length > 0) {
      const safeFiles = input.files.map(assertSafeRelativeFile);
      const res = await runGit(repoRoot, ["reset", "HEAD", "--", ...safeFiles]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to unstage files.");
    }
    return this.getStatus(repoRoot);
  }

  async commit(repoPath: string, input: { message: string; staged_only?: boolean }) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    const message = (input.message || "").trim();
    if (!message) throw new Error("Commit message is required.");
    if (!input.staged_only) {
      const addRes = await runGit(repoRoot, ["add", "-A"]);
      if (!addRes.ok) throw new Error(addRes.stderr.trim() || "Failed to stage files before commit.");
    }
    const res = await runGit(repoRoot, ["commit", "-m", message]);
    if (!res.ok) throw new Error(res.stderr.trim() || res.stdout.trim() || "Commit failed.");
    return this.getStatus(repoRoot);
  }

  async switchBranch(repoPath: string, input: { branch: string; create?: boolean }) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    const branch = assertSafeRefName(input.branch, "branch");
    const args = input.create ? ["switch", "-c", branch] : ["switch", branch];
    let res = await runGit(repoRoot, args);
    if (!res.ok && !input.create && branch.includes("/")) {
      // Allow switching to remote tracking branch like origin/feat
      const localName = branch.replace(/^[^/]+\//, "");
      res = await runGit(repoRoot, ["switch", "--track", branch]);
      if (!res.ok) {
        res = await runGit(repoRoot, ["checkout", "-b", localName, branch]);
      }
    }
    if (!res.ok) throw new Error(res.stderr.trim() || `Failed to switch to branch ${branch}.`);
    return this.getStatus(repoRoot);
  }

  async push(repoPath: string) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    const res = await runGit(repoRoot, ["push"]);
    if (!res.ok) throw new Error(res.stderr.trim() || "Push failed.");
    return this.getStatus(repoRoot);
  }

  async pull(repoPath: string) {
    const repoRoot = resolveSafeLocalPath(repoPath);
    const res = await runGit(repoRoot, ["pull"]);
    if (!res.ok) throw new Error(res.stderr.trim() || "Pull failed.");
    return this.getStatus(repoRoot);
  }
}
