import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseDockerFsUri, resolveSafeLocalPath } from "./local-fs";
import { buildDockerPath } from "../local-runtime/docker-runtime";

const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15_000;
const GIT_CLONE_TIMEOUT_MS = 180_000;
const HISTORY_PAGE_SIZE = 30;
const MAX_DIFF_CHARS = 250_000;

const BLOCKED_INIT_SUBTREES = [
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/lib",
  "/lib64",
  "/proc",
  "/root",
  "/run",
  "/sbin",
  "/sys",
  "/usr",
  "/var",
  "/System",
];

function buildGitPath(basePath = process.env.PATH || ""): string {
  const sep = process.platform === "win32" ? ";" : ":";
  const extra =
    process.platform === "win32"
      ? []
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", path.join(os.homedir(), ".local", "bin")];
  const seen = new Set<string>();
  return [...extra, ...basePath.split(sep).filter(Boolean)]
    .filter((entry) => {
      if (seen.has(entry)) return false;
      seen.add(entry);
      return true;
    })
    .join(sep);
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function assertSafeLocalProjectDestination(rawPath: string): string {
  const trimmed = (rawPath || "").trim();
  if (!trimmed) {
    throw new Error("Project folder path is required.");
  }
  const resolved = resolveSafeLocalPath(trimmed);
  const parsed = path.parse(resolved);
  const home = path.resolve(os.homedir());
  const normalizedLower = resolved.toLowerCase();
  const isBlockedSubtree = BLOCKED_INIT_SUBTREES.some(
    (blocked) => resolved === blocked || resolved.startsWith(`${blocked}${path.sep}`),
  );
  if (
    resolved === parsed.root ||
    resolved === home ||
    isBlockedSubtree ||
    /^[a-z]:\\?$/i.test(resolved) ||
    normalizedLower === "c:\\windows" ||
    normalizedLower.startsWith("c:\\windows\\")
  ) {
    throw new Error("Choose a project folder inside your user directory rather than a system or home root.");
  }
  return resolved;
}

function assertSafeCloneUrl(rawUrl: string): string {
  const clean = (rawUrl || "").trim();
  if (!clean || clean.startsWith("-") || /[\0\r\n\s]/.test(clean)) {
    throw new Error("Invalid repository URL.");
  }
  if (/^https:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      if (parsed.protocol !== "https:" || !parsed.hostname) {
        throw new Error("Invalid HTTPS repository URL.");
      }
      return clean;
    } catch {
      throw new Error("Invalid HTTPS repository URL.");
    }
  }
  if (/^git@[A-Za-z0-9._-]+:[A-Za-z0-9._/@-]+(?:\.git)?$/.test(clean)) {
    return clean;
  }
  throw new Error("Only HTTPS or SSH Git repository URLs are supported.");
}

function runGit(
  cwd: string,
  args: string[],
  options?: { timeoutMs?: number; nonInteractive?: boolean; extraEnv?: NodeJS.ProcessEnv },
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options?.extraEnv || {}),
    PATH: buildGitPath(process.env.PATH || ""),
    ...(options?.nonInteractive ? { GIT_TERMINAL_PROMPT: "0" } : {}),
  };
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-c", "core.quotepath=false", ...args],
      { cwd, env, maxBuffer: GIT_MAX_BUFFER, timeout: options?.timeoutMs ?? GIT_TIMEOUT_MS },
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

export interface LocalGitSyncCredentials {
  apiUrl: string;
  token: string;
}

export class LocalWorkspaceGit {
  private readonly getSyncCredentials?: () => LocalGitSyncCredentials | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options?: {
    getSyncCredentials?: () => LocalGitSyncCredentials | null;
    fetchImpl?: typeof fetch;
  }) {
    this.getSyncCredentials = options?.getSyncCredentials;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private async resolveCloudCloneAuthHeader(
    repoUrl: string,
    providerHint?: string,
  ): Promise<{ env: NodeJS.ProcessEnv; secretToken?: string; encodedBasic?: string } | null> {
    if (!this.getSyncCredentials || !/^https:\/\//i.test(repoUrl)) return null;
    const creds = this.getSyncCredentials();
    if (!creds?.apiUrl || !creds?.token) return null;

    let parsed: URL;
    try {
      parsed = new URL(repoUrl);
    } catch {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    const provider =
      providerHint === "github" || providerHint === "gitlab"
        ? providerHint
        : host === "github.com"
          ? "github"
          : host.includes("gitlab")
            ? "gitlab"
            : null;
    if (!provider) return null;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const endpoint = `${creds.apiUrl.replace(/\/+$/, "")}/sandbox/git/local-clone-credentials/`;
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creds.token}`,
        },
        body: JSON.stringify({ provider, repo_url: repoUrl }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!response.ok) return null;
      const data = (await response.json()) as {
        connected?: boolean;
        username?: string;
        token?: string;
      };
      if (!data?.connected || !data.token) return null;
      const username = data.username || (provider === "gitlab" ? "oauth2" : "x-access-token");
      const basic = Buffer.from(`${username}:${data.token}`, "utf8").toString("base64");
      return {
        secretToken: data.token,
        encodedBasic: basic,
        env: {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: `http.${parsed.origin}/.extraHeader`,
          GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
        },
      };
    } catch {
      // Fall back silently to local Git credentials
      return null;
    }
  }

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

  async initRepository(targetPath: string, options?: { defaultBranch?: string }) {
    const resolved = assertSafeLocalProjectDestination(targetPath);
    const branch = options?.defaultBranch ? assertSafeRefName(options.defaultBranch, "branch") : "main";

    if (fs.existsSync(resolved)) {
      const st = await fsp.stat(resolved);
      if (!st.isDirectory()) {
        throw new Error("A file already exists at that path.");
      }
      const existing = await fsp.readdir(resolved);
      if (existing.length > 0) {
        throw new Error(
          fs.existsSync(path.join(resolved, ".git"))
            ? "This folder is already a Git repository. Use 'Existing folder' to add it."
            : "This folder already exists and is not empty. Choose a new folder name or use 'Existing folder'.",
        );
      }
    } else {
      await fsp.mkdir(resolved, { recursive: true });
    }

    let initRes = await runGit(resolved, ["init", "-b", branch]);
    if (!initRes.ok) {
      // Fallback for older Git versions without `init -b`
      initRes = await runGit(resolved, ["init"]);
      if (initRes.ok) {
        await runGit(resolved, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
      }
    }
    if (!initRes.ok) {
      throw new Error(initRes.stderr.trim() || initRes.stdout.trim() || "Failed to initialize Git repository.");
    }

    const posix = toPosix(resolved);
    return {
      path: posix,
      name: path.basename(resolved) || posix,
      branch,
    };
  }

  async cloneRepository(input: { url: string; path: string; branch?: string; provider?: string }) {
    const url = assertSafeCloneUrl(input.url);
    const resolved = assertSafeLocalProjectDestination(input.path);
    const requestedBranch = input.branch?.trim() ? assertSafeRefName(input.branch.trim(), "branch") : undefined;

    const existedBefore = fs.existsSync(resolved);
    if (existedBefore) {
      const st = await fsp.stat(resolved);
      if (!st.isDirectory()) {
        throw new Error("A file already exists at the destination path.");
      }
      const existing = await fsp.readdir(resolved);
      if (existing.length > 0) {
        throw new Error("Destination folder already exists and is not empty.");
      }
    }

    const cleanupPartialClone = async () => {
      if (existedBefore || !fs.existsSync(resolved)) return;
      try {
        await fsp.rm(resolved, { recursive: true, force: true });
      } catch {
        // non-fatal
      }
    };

    const parentDir = path.dirname(resolved);
    await fsp.mkdir(parentDir, { recursive: true });

    const auth = await this.resolveCloudCloneAuthHeader(url, input.provider);
    const cloneArgs = requestedBranch
      ? ["clone", "--branch", requestedBranch, "--", url, resolved]
      : ["clone", "--", url, resolved];

    let cloneRes = await runGit(parentDir, cloneArgs, {
      timeoutMs: GIT_CLONE_TIMEOUT_MS,
      nonInteractive: true,
      extraEnv: auth?.env,
    });

    // If the requested branch doesn't exist on remote, retry cloning the repository's default branch
    if (!cloneRes.ok && requestedBranch && /remote branch .* not found/i.test(cloneRes.stderr)) {
      await cleanupPartialClone();
      cloneRes = await runGit(parentDir, ["clone", "--", url, resolved], {
        timeoutMs: GIT_CLONE_TIMEOUT_MS,
        nonInteractive: true,
        extraEnv: auth?.env,
      });
    }

    // If the connected account token failed (e.g. different repo owner/org), fall back to local system Git credentials
    if (
      !cloneRes.ok &&
      auth &&
      /authentication failed|could not read username|repository not found|403/i.test(cloneRes.stderr)
    ) {
      await cleanupPartialClone();
      cloneRes = await runGit(parentDir, cloneArgs, {
        timeoutMs: GIT_CLONE_TIMEOUT_MS,
        nonInteractive: true,
      });
    }

    if (!cloneRes.ok) {
      await cleanupPartialClone();
      let rawErr = (cloneRes.stderr || cloneRes.stdout || "").trim();
      if (auth?.secretToken) {
        rawErr = rawErr.split(auth.secretToken).join("***");
      }
      if (auth?.encodedBasic) {
        rawErr = rawErr.split(auth.encodedBasic).join("***");
      }
      if (/authentication failed|could not read username|permission denied \(publickey\)|repository not found/i.test(rawErr)) {
        throw new Error(
          "Could not clone repository (authentication required). Connect your GitHub/GitLab account above, or sign in locally with Git/GitHub CLI (gh auth login) and try again.",
        );
      }
      throw new Error(rawErr || "Failed to clone repository.");
    }

    const branchRes = await runGit(resolved, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const resolvedBranch = branchRes.ok && branchRes.stdout.trim() ? branchRes.stdout.trim() : requestedBranch || "main";
    const posix = toPosix(resolved);
    return {
      path: posix,
      name: path.basename(resolved) || posix,
      branch: resolvedBranch,
      remote_url: url,
    };
  }

  private async runDockerGit(containerName: string, containerDir: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile(
        "docker",
        ["exec", "-w", containerDir, containerName, "git", ...args],
        {
          encoding: "utf8",
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER,
          env: { ...process.env, PATH: buildDockerPath(process.env.PATH || ""), GIT_TERMINAL_PROMPT: "0" },
        },
        (error, stdout, stderr) => {
          resolve({ ok: !error, stdout: stdout || "", stderr: stderr || (error ? error.message : "") });
        },
      );
    });
  }

  /**
   * Returns HEAD file content and unified diff for any host or Docker file path so
   * the Monaco editor can render VS Code-style git gutter markers and DiffEditor.
   */
  async getFileHeadAndDiff(rawFilePath: string): Promise<{
    isGitRepo: boolean;
    isUntracked: boolean;
    originalContent: string | null;
    diff: string;
    repoRoot?: string;
    relativePath?: string;
  }> {
    if (!rawFilePath || !rawFilePath.trim()) {
      return { isGitRepo: false, isUntracked: false, originalContent: null, diff: "" };
    }

    const dockerTarget = parseDockerFsUri(rawFilePath);
    if (dockerTarget) {
      const fileDir = path.posix.dirname(dockerTarget.innerPath);
      const top = await this.runDockerGit(dockerTarget.containerName, fileDir, ["rev-parse", "--show-toplevel"]);
      if (!top.ok || !top.stdout.trim()) {
        return { isGitRepo: false, isUntracked: false, originalContent: null, diff: "" };
      }
      const repoRoot = top.stdout.trim();
      const relPath = path.posix.relative(repoRoot, dockerTarget.innerPath);
      if (!relPath || relPath.startsWith("..") || relPath.split("/").includes(".git")) {
        return { isGitRepo: false, isUntracked: false, originalContent: null, diff: "" };
      }
      const [trackedRes, headRes, diffRes] = await Promise.all([
        this.runDockerGit(dockerTarget.containerName, repoRoot, ["ls-files", "--", relPath]),
        this.runDockerGit(dockerTarget.containerName, repoRoot, ["show", `HEAD:${relPath}`]),
        this.runDockerGit(dockerTarget.containerName, repoRoot, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", "--", relPath]),
      ]);
      const isUntracked = !trackedRes.stdout.trim() && !headRes.ok;
      return {
        isGitRepo: true,
        isUntracked,
        originalContent: headRes.ok ? headRes.stdout : isUntracked ? "" : null,
        diff: (diffRes.stdout || "").slice(0, MAX_DIFF_CHARS),
        repoRoot,
        relativePath: relPath,
      };
    }

    const resolved = resolveSafeLocalPath(rawFilePath);
    if (!fs.existsSync(resolved)) {
      return { isGitRepo: false, isUntracked: false, originalContent: null, diff: "" };
    }
    const fileDir = path.dirname(resolved);
    const top = await runGit(fileDir, ["rev-parse", "--show-toplevel"]);
    if (!top.ok || !top.stdout.trim()) {
      return { isGitRepo: false, isUntracked: false, originalContent: null, diff: "" };
    }
    const repoRoot = path.resolve(top.stdout.trim());
    const relPath = toPosix(path.relative(repoRoot, resolved));
    if (!relPath || relPath.startsWith("..") || relPath.split("/").includes(".git")) {
      return { isGitRepo: false, isUntracked: false, originalContent: null, diff: "" };
    }

    const [trackedRes, headRes, diffRes] = await Promise.all([
      runGit(repoRoot, ["ls-files", "--", relPath]),
      runGit(repoRoot, ["show", `HEAD:${relPath}`]),
      runGit(repoRoot, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", "--", relPath]),
    ]);
    const isUntracked = !trackedRes.stdout.trim() && !headRes.ok;
    return {
      isGitRepo: true,
      isUntracked,
      originalContent: headRes.ok ? headRes.stdout : isUntracked ? "" : null,
      diff: (diffRes.stdout || "").slice(0, MAX_DIFF_CHARS),
      repoRoot: toPosix(repoRoot),
      relativePath: relPath,
    };
  }
}
