import { execFile } from "node:child_process";
import crypto from "node:crypto";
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

function shSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

function assertSafeDockerProjectPath(innerPath: string): string {
  const normalized = path.posix.normalize(innerPath || "/workspace").replace(/\/+$/, "") || "/";
  if (normalized === "/workspace" || normalized === "/home") {
    throw new Error("Choose a subfolder name inside /workspace (e.g. /workspace/my-project).");
  }
  const inWorkspace = normalized.startsWith("/workspace/");
  // Require at least /home/<user>/<project>, never /home or /home/<user> itself
  const inHomeSubdir = /^\/home\/[^/]+\/.+/.test(normalized);
  if (!inWorkspace && !inHomeSubdir) {
    throw new Error("Choose a project folder inside /workspace.");
  }
  return normalized;
}

function runDockerGitExec(
  containerName: string,
  script: string,
  options?: { timeoutMs?: number; extraEnv?: NodeJS.ProcessEnv },
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: buildDockerPath(process.env.PATH || ""),
      ...(options?.extraEnv || {}),
    };
    const dockerArgs = ["exec"];
    if (options?.extraEnv) {
      for (const key of Object.keys(options.extraEnv)) {
        if (options.extraEnv[key] !== undefined) {
          // Pass env var name only so values stay out of /proc/<pid>/cmdline
          dockerArgs.push("-e", key);
        }
      }
    }
    dockerArgs.push(containerName, "sh", "-lc", script);
    execFile(
      "docker",
      dockerArgs,
      {
        env,
        timeout: options?.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || ""),
          stderr: String(stderr || (err ? err.message : "")),
        });
      },
    );
  });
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
  options?: { timeoutMs?: number; nonInteractive?: boolean; extraEnv?: NodeJS.ProcessEnv; stdin?: string },
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options?.extraEnv || {}),
    PATH: buildGitPath(process.env.PATH || ""),
    ...(options?.nonInteractive ? { GIT_TERMINAL_PROMPT: "0" } : {}),
  };
  return new Promise((resolve) => {
    const child = execFile(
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
    if (options?.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    }
  });
}

function runDockerGitArgs(
  containerName: string,
  containerDir: string,
  args: string[],
  options?: { timeoutMs?: number; nonInteractive?: boolean; extraEnv?: NodeJS.ProcessEnv; stdin?: string },
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: buildDockerPath(process.env.PATH || ""),
    ...(options?.extraEnv || {}),
    ...(options?.nonInteractive !== false ? { GIT_TERMINAL_PROMPT: "0" } : {}),
  };
  const dockerArgs = ["exec"];
  if (options?.stdin !== undefined) {
    dockerArgs.push("-i");
  }
  dockerArgs.push("-w", containerDir);
  if (options?.nonInteractive !== false) {
    dockerArgs.push("-e", "GIT_TERMINAL_PROMPT");
  }
  if (options?.extraEnv) {
    for (const key of Object.keys(options.extraEnv)) {
      if (options.extraEnv[key] !== undefined) {
        dockerArgs.push("-e", key);
      }
    }
  }
  dockerArgs.push(containerName, "git", "-c", "core.quotepath=false", ...args);
  return new Promise((resolve) => {
    const child = execFile(
      "docker",
      dockerArgs,
      {
        encoding: "utf8",
        timeout: options?.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        env,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as any).code === "number" ? (err as any).code : 1;
          resolve({ ok: false, stdout: String(stdout || ""), stderr: String(stderr || err.message || ""), code });
        } else {
          resolve({ ok: true, stdout: String(stdout || ""), stderr: String(stderr || ""), code: 0 });
        }
      },
    );
    if (options?.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    }
  });
}

function assertSafeStashRef(ref: string): string {
  const clean = (ref || "").trim();
  if (!/^stash@\{\d+\}$/.test(clean)) {
    throw new Error("Invalid stash reference.");
  }
  return clean;
}

function resolveConflictMarkers(content: string, strategy: "ours" | "theirs" | "both"): { resolved: string; hadMarkers: boolean } {
  const lines = content.split("\n");
  const out: string[] = [];
  let state: "normal" | "ours" | "base" | "theirs" = "normal";
  let oursBuf: string[] = [];
  let theirsBuf: string[] = [];
  let hadMarkers = false;

  for (const line of lines) {
    const trimmedCr = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (state === "normal") {
      if (trimmedCr === "<<<<<<<" || trimmedCr.startsWith("<<<<<<< ")) {
        hadMarkers = true;
        state = "ours";
        oursBuf = [];
        theirsBuf = [];
      } else {
        out.push(line);
      }
    } else if (state === "ours") {
      if (trimmedCr === "|||||||" || trimmedCr.startsWith("||||||| ")) {
        state = "base";
      } else if (trimmedCr === "=======") {
        state = "theirs";
      } else {
        oursBuf.push(line);
      }
    } else if (state === "base") {
      if (trimmedCr === "=======") {
        state = "theirs";
      }
    } else if (state === "theirs") {
      if (trimmedCr === ">>>>>>>" || trimmedCr.startsWith(">>>>>>> ")) {
        if (strategy === "ours") {
          out.push(...oursBuf);
        } else if (strategy === "theirs") {
          out.push(...theirsBuf);
        } else {
          out.push(...oursBuf, ...theirsBuf);
        }
        state = "normal";
        oursBuf = [];
        theirsBuf = [];
      } else {
        theirsBuf.push(line);
      }
    }
  }
  if (state !== "normal") {
    return { resolved: content, hadMarkers: false };
  }
  return { resolved: out.join("\n"), hadMarkers };
}

function validateHunkPatch(patch: string, targetRel: string): string {
  if (!patch.trim() || !patch.includes("@@")) {
    throw new Error("Invalid diff hunk patch.");
  }
  const normalized = patch.endsWith("\n") ? patch : `${patch}\n`;
  const expectedA = `a/${targetRel}`;
  const expectedB = `b/${targetRel}`;
  let sawHeader = false;
  let sawHunk = false;
  for (const line of normalized.split("\n")) {
    if (line.startsWith("@@")) {
      sawHunk = true;
      continue;
    }
    if (sawHunk && (line === "" || line.startsWith(" ") || line.startsWith("+") || line.startsWith("-") || line.startsWith("\\"))) {
      continue;
    }
    if (line.startsWith("diff --git ")) {
      if (line !== `diff --git ${expectedA} ${expectedB}`) {
        throw new Error("Patch targets an unexpected file.");
      }
      sawHeader = true;
    } else if (line.startsWith("--- ")) {
      const src = line.slice(4).split("\t")[0].trim();
      if (src !== expectedA && src !== "/dev/null") {
        throw new Error("Patch source path does not match target file.");
      }
      sawHeader = true;
    } else if (line.startsWith("+++ ")) {
      const dst = line.slice(4).split("\t")[0].trim();
      if (dst !== expectedB && dst !== "/dev/null") {
        throw new Error("Patch destination path does not match target file.");
      }
      sawHeader = true;
    } else if (/^(old|new|new file|deleted file) mode /.test(line)) {
      if (line.includes("120000")) {
        throw new Error("Symlink mode changes are not permitted in hunk patches.");
      }
    } else if (/^(rename from |rename to |copy from |copy to |GIT binary patch)/.test(line)) {
      throw new Error("Rename or binary directives are not permitted in hunk patches.");
    }
  }
  if (!sawHeader || !sawHunk) {
    throw new Error("Invalid diff hunk patch.");
  }
  return normalized;
}

function buildHeuristicCommitMessage(
  files: Array<{ path: string; status: string }>,
  diff: string,
): string {
  const paths = files.map((f) => f.path);
  const allDocs = paths.every((p) => /\.(md|mdx|txt|rst)$/i.test(p) || p.startsWith("docs/"));
  const allTests = paths.every((p) => /(^|\/)(__tests__|tests?|spec)\//i.test(p) || /\.(test|spec)\.[a-z]+$/i.test(p));
  const allConfig = paths.every((p) =>
    /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig\.json|Dockerfile|\.github\/|requirements\.txt|pyproject\.toml)$/i.test(p) ||
    /\.(json|ya?ml|toml|lock)$/i.test(p),
  );
  const allStyles = paths.every((p) => /\.(css|scss|sass|less)$/i.test(p));
  const allNew = files.every((f) => f.status === "added" || f.status === "untracked");
  const allDeleted = files.every((f) => f.status === "deleted");

  let type = "chore";
  if (allDocs) type = "docs";
  else if (allTests) type = "test";
  else if (allStyles) type = "style";
  else if (allConfig) type = "chore";
  else if (allNew) type = "feat";
  else if (allDeleted) type = "refactor";
  else if (/\bfix(es|ed)?\b|\bbug\b|\berror\b/i.test(diff.slice(0, 2000))) type = "fix";
  else type = "feat";

  // Infer concise scope from common top-level meaningful directory
  const segments = paths
    .map((p) => p.split("/").filter((s) => s && s !== "src" && s !== "core" && s !== "app"))
    .filter((parts) => parts.length > 1)
    .map((parts) => parts[0]);
  const commonScope =
    segments.length > 0 && segments.every((s) => s === segments[0]) && /^[a-z0-9._-]{2,24}$/i.test(segments[0])
      ? segments[0].toLowerCase()
      : "";

  const scopePrefix = commonScope ? `${type}(${commonScope})` : type;
  if (files.length === 1) {
    const file = files[0];
    const base = path.posix.basename(file.path);
    const verb =
      file.status === "added" || file.status === "untracked"
        ? "add"
        : file.status === "deleted"
          ? "remove"
          : file.status === "renamed"
            ? "rename"
            : "update";
    return `${scopePrefix}: ${verb} ${base}`;
  }
  const topNames = files.slice(0, 2).map((f) => path.posix.basename(f.path));
  const verb = allNew ? "add" : allDeleted ? "remove" : "update";
  const rest = files.length - topNames.length;
  return rest > 0
    ? `${scopePrefix}: ${verb} ${topNames.join(", ")} and ${rest} more file${rest === 1 ? "" : "s"}`
    : `${scopePrefix}: ${verb} ${topNames.join(" and ")}`;
}

function parseBlamePorcelain(raw: string): Array<{
  line: number;
  hash: string;
  author: string;
  date: string;
  summary: string;
}> {
  const lines: Array<{ line: number; hash: string; author: string; date: string; summary: string }> = [];
  const metaByHash = new Map<string, { author: string; authorTime: number; summary: string }>();
  const rawLines = raw.split("\n");
  let currentHash = "";
  let currentFinalLine = 0;

  for (const l of rawLines) {
    if (l.startsWith("\t")) {
      if (currentHash && currentFinalLine > 0) {
        const meta = metaByHash.get(currentHash) || { author: "", authorTime: 0, summary: "" };
        lines.push({
          line: currentFinalLine,
          hash: currentHash,
          author: meta.author,
          date: meta.authorTime ? new Date(meta.authorTime * 1000).toISOString() : "",
          summary: meta.summary,
        });
        if (lines.length >= 5000) break;
      }
      currentHash = "";
      currentFinalLine = 0;
      continue;
    }
    const headerMatch = l.match(/^([0-9a-f]{40}|[0-9a-f]{64})\s+\d+\s+(\d+)(?:\s+\d+)?$/);
    if (headerMatch) {
      currentHash = headerMatch[1];
      currentFinalLine = Number(headerMatch[2]);
      if (!metaByHash.has(currentHash)) {
        metaByHash.set(currentHash, { author: "", authorTime: 0, summary: "" });
      }
      continue;
    }
    if (!currentHash) continue;
    const meta = metaByHash.get(currentHash)!;
    if (l.startsWith("author ")) {
      meta.author = l.slice("author ".length).trim();
    } else if (l.startsWith("author-time ")) {
      meta.authorTime = Number(l.slice("author-time ".length).trim()) || 0;
    } else if (l.startsWith("summary ")) {
      meta.summary = l.slice("summary ".length).trim();
    }
  }
  return lines;
}

function parseGithubSlug(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  const httpsMatch = trimmed.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
  return httpsMatch ? httpsMatch[1] : null;
}

function assertSafeRefName(name: string, label = "branch"): string {
  const clean = (name || "").trim();
  if (
    !clean ||
    clean.length > 250 ||
    clean.startsWith("-") ||
    clean.startsWith("/") ||
    clean.endsWith("/") ||
    clean.endsWith(".") ||
    clean.includes("\0") ||
    clean.includes("..") ||
    clean.includes("@{") ||
    /[\x00-\x1f\x7f\s~^:?*[\]\\$()`"';{}<>|&!]/.test(clean)
  ) {
    throw new Error(`Invalid ${label} name.`);
  }
  return clean;
}

function assertSafeRelativeFile(file: string): string {
  let clean = (file || "").trim().replace(/\\/g, "/");
  while (clean.startsWith("./")) {
    clean = clean.slice(2);
  }
  clean = clean.replace(/\/+$/, "");
  const parts = clean.split("/");
  if (
    !clean ||
    clean === "." ||
    clean.startsWith("/") ||
    clean.startsWith("-") ||
    clean.includes("\0") ||
    parts.includes("..") ||
    parts.includes(".") ||
    parts.includes(".git")
  ) {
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
  const commits: Array<{
    hash: string;
    parents: string[];
    refs: string[];
    subject: string;
    author: string;
    date: string;
  }> = [];
  for (const record of raw.split("\x1e")) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\x1f");
    if (parts.length >= 6) {
      const [hash, parentsRaw, refsRaw, author, date, subject] = parts;
      if (hash) {
        const parents = (parentsRaw || "").trim().split(/\s+/).filter(Boolean);
        const refs = (refsRaw || "")
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean)
          .map((r) => r.replace(/^HEAD -> /, ""));
        commits.push({
          hash: hash.trim(),
          parents,
          refs,
          author: (author || "").trim(),
          date: (date || "").trim(),
          subject: (subject || "").trim(),
        });
      }
    } else {
      const [hash, author, date, subject] = parts;
      if (hash) {
        commits.push({
          hash: hash.trim(),
          parents: [],
          refs: [],
          author: (author || "").trim(),
          date: (date || "").trim(),
          subject: (subject || "").trim(),
        });
      }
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

  private async resolveRepoContext(repoPath: string): Promise<{
    isDocker: boolean;
    containerName?: string;
    repoRoot: string;
    canonicalPath: string;
    name: string;
    run: (
      args: string[],
      opts?: { timeoutMs?: number; nonInteractive?: boolean; extraEnv?: NodeJS.ProcessEnv; stdin?: string },
    ) => Promise<{ ok: boolean; stdout: string; stderr: string; code: number }>;
    readFile: (relPath: string) => Promise<Buffer | null>;
    writeFile: (relPath: string, content: string) => Promise<void>;
    removeFile: (relPath: string) => Promise<void>;
  }> {
    const dockerTarget = parseDockerFsUri(repoPath);
    if (dockerTarget) {
      const container = dockerTarget.containerName;
      const startDir = dockerTarget.innerPath || "/workspace";
      const top = await runDockerGitArgs(container, startDir, ["rev-parse", "--show-toplevel"]);
      if (!top.ok || !top.stdout.trim()) {
        const err: any = new Error("Not a Git repository.");
        err.code = "repository_unavailable";
        throw err;
      }
      const repoRoot = top.stdout.trim();
      const canonicalPath = `docker://${container}${repoRoot.startsWith("/") ? repoRoot : `/${repoRoot}`}`;
      return {
        isDocker: true,
        containerName: container,
        repoRoot,
        canonicalPath,
        name: path.posix.basename(repoRoot) || repoRoot,
        run: (args, opts) => runDockerGitArgs(container, repoRoot, args, opts),
        readFile: (relPath) =>
          new Promise((resolve) => {
            const safeRel = assertSafeRelativeFile(relPath);
            const abs = path.posix.join(repoRoot, safeRel);
            execFile(
              "docker",
              ["exec", container, "sh", "-c", `if [ -f "$1" ] && [ ! -L "$1" ]; then cat -- "$1"; else exit 1; fi`, "--", abs],
              {
                encoding: "buffer",
                maxBuffer: MAX_DIFF_CHARS * 4,
                timeout: GIT_TIMEOUT_MS,
                env: { ...process.env, PATH: buildDockerPath(process.env.PATH || "") },
                windowsHide: true,
              },
              (err, stdout) => {
                if (err || !stdout) resolve(null);
                else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
              },
            );
          }),
        writeFile: (relPath, content) =>
          new Promise((resolve, reject) => {
            const safeRel = assertSafeRelativeFile(relPath);
            const abs = path.posix.join(repoRoot, safeRel);
            const child = execFile(
              "docker",
              ["exec", "-i", container, "sh", "-c", `if [ -L "$1" ]; then exit 2; fi; cat > "$1"`, "--", abs],
              {
                timeout: GIT_TIMEOUT_MS,
                env: { ...process.env, PATH: buildDockerPath(process.env.PATH || "") },
                windowsHide: true,
              },
              (err, _stdout, stderr) => {
                if (err) reject(new Error(String(stderr || err.message || "Failed to write file in container.")));
                else resolve();
              },
            );
            if (child.stdin) {
              child.stdin.on("error", () => {});
              child.stdin.end(content, "utf8");
            }
          }),
        removeFile: async (relPath) => {
          const safeRel = assertSafeRelativeFile(relPath);
          const abs = path.posix.join(repoRoot, safeRel);
          await runDockerGitExec(
            container,
            `if [ -L ${shSingleQuote(abs)} ]; then rm -f -- ${shSingleQuote(abs)}; else rm -rf -- ${shSingleQuote(abs)}; fi`,
          );
        },
      };
    }

    const root = resolveSafeLocalPath(repoPath);
    const top = await runGit(root, ["rev-parse", "--show-toplevel"]);
    if (!top.ok || !top.stdout.trim()) {
      const err: any = new Error("Not a Git repository.");
      err.code = "repository_unavailable";
      throw err;
    }
    const repoRoot = path.resolve(top.stdout.trim());
    const repoRootReal = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : repoRoot;
    const posixRoot = toPosix(repoRoot);
    const safeHostTarget = (relPath: string, options?: { allowSymlinkLeaf?: boolean }) => {
      const safeRel = assertSafeRelativeFile(relPath);
      const target = path.resolve(repoRoot, safeRel);
      const rel = path.relative(repoRoot, target);
      if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error("Invalid file path outside repository.");
      }
      const parentDir = path.dirname(target);
      if (fs.existsSync(parentDir)) {
        const parentReal = fs.realpathSync(parentDir);
        const parentRel = path.relative(repoRootReal, parentReal);
        if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) {
          throw new Error("Invalid file path outside repository.");
        }
      }
      if (fs.existsSync(target)) {
        const lst = fs.lstatSync(target);
        if (lst.isSymbolicLink()) {
          if (!options?.allowSymlinkLeaf) {
            throw new Error("Symlink targets cannot be read or modified directly.");
          }
        } else {
          const targetReal = fs.realpathSync(target);
          const targetRel = path.relative(repoRootReal, targetReal);
          if (!targetRel || targetRel === "." || targetRel.startsWith("..") || path.isAbsolute(targetRel)) {
            throw new Error("Invalid file path outside repository.");
          }
        }
      }
      return target;
    };
    return {
      isDocker: false,
      repoRoot,
      canonicalPath: posixRoot,
      name: path.basename(repoRoot) || posixRoot,
      run: (args, opts) => runGit(repoRoot, args, opts),
      readFile: async (relPath) => {
        try {
          const target = safeHostTarget(relPath);
          const st = await fsp.lstat(target);
          if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_DIFF_CHARS * 4) return null;
          return await fsp.readFile(target);
        } catch {
          return null;
        }
      },
      writeFile: async (relPath, content) => {
        const target = safeHostTarget(relPath);
        await fsp.writeFile(target, content, "utf8");
      },
      removeFile: async (relPath) => {
        const target = safeHostTarget(relPath, { allowSymlinkLeaf: true });
        try {
          const st = await fsp.lstat(target);
          if (st.isSymbolicLink()) {
            await fsp.unlink(target);
            return;
          }
        } catch {
          return;
        }
        await fsp.rm(target, { recursive: true, force: true });
      },
    };
  }

  private async resolveRemoteAuthForRepo(
    ctx: Awaited<ReturnType<LocalWorkspaceGit["resolveRepoContext"]>>,
  ): Promise<{ env: NodeJS.ProcessEnv; secretToken?: string; encodedBasic?: string } | null> {
    const remoteRes = await ctx.run(["remote", "get-url", "origin"]);
    const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : "";
    if (!remoteUrl || !/^https:\/\//i.test(remoteUrl)) return null;
    return this.resolveCloudCloneAuthHeader(remoteUrl);
  }

  private sanitizeGitError(raw: string, auth?: { secretToken?: string; encodedBasic?: string } | null): string {
    let cleaned = (raw || "").trim();
    if (auth?.secretToken) cleaned = cleaned.split(auth.secretToken).join("***");
    if (auth?.encodedBasic) cleaned = cleaned.split(auth.encodedBasic).join("***");
    return cleaned;
  }

  async discoverRepositories(rootPath?: string | null) {
    const dockerTarget = rootPath ? parseDockerFsUri(rootPath) : null;
    if (dockerTarget) {
      const container = dockerTarget.containerName;
      const startDir = dockerTarget.innerPath || "/workspace";
      const found = new Map<string, { path: string; name: string; github_repository: string | null; remote_url: string | null }>();
      const inspectDockerDir = async (dir: string) => {
        const top = await runDockerGitArgs(container, dir, ["rev-parse", "--show-toplevel"]);
        if (!top.ok || !top.stdout.trim()) return;
        const repoRoot = top.stdout.trim();
        const uri = `docker://${container}${repoRoot.startsWith("/") ? repoRoot : `/${repoRoot}`}`;
        if (found.has(uri)) return;
        const remoteRes = await runDockerGitArgs(container, repoRoot, ["remote", "get-url", "origin"]);
        const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() || null : null;
        found.set(uri, {
          path: uri,
          name: path.posix.basename(repoRoot) || repoRoot,
          github_repository: parseGithubSlug(remoteUrl),
          remote_url: remoteUrl,
        });
      };

      await inspectDockerDir(startDir);
      const listScript = [
        `if [ -d ${shSingleQuote(startDir)} ]; then`,
        `  for d in ${shSingleQuote(startDir)}/*; do`,
        `    [ -d "$d" ] && [ -e "$d/.git" ] && printf '%s\\n' "$d"`,
        `  done`,
        `fi`,
      ].join("\n");
      const listRes = await runDockerGitExec(container, listScript);
      if (listRes.ok && listRes.stdout.trim()) {
        for (const child of listRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          await inspectDockerDir(child);
        }
      }
      return { repositories: Array.from(found.values()) };
    }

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
    const ctx = await this.resolveRepoContext(repoPath);

    const [statusRes, branchRes, headRes, remoteRes, refsRes, abRes, logRes, countRes, stashRes] = await Promise.all([
      ctx.run(["status", "--porcelain=v1", "-uall", "-z"]),
      ctx.run(["rev-parse", "--abbrev-ref", "HEAD"]),
      ctx.run(["rev-parse", "HEAD"]),
      ctx.run(["remote", "get-url", "origin"]),
      ctx.run(["for-each-ref", "--format=%(refname:short)\t%(refname)", "refs/heads", "refs/remotes"]),
      ctx.run(["rev-list", "--left-right", "--count", "HEAD...@{u}"]),
      ctx.run(["log", "-n", String(HISTORY_PAGE_SIZE + 1), "--format=%H%x1f%P%x1f%D%x1f%an%x1f%aI%x1f%s%x1e"]),
      ctx.run(["rev-list", "--count", "HEAD"]),
      ctx.run(["stash", "list", "--format=%gd"]),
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
      const upRes = await ctx.run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
      upstream = upRes.ok ? upRes.stdout.trim() || null : null;
    }

    const parsedLog = logRes.ok ? parseCommitLog(logRes.stdout) : [];
    const hasNext = parsedLog.length > HISTORY_PAGE_SIZE;
    const history = hasNext ? parsedLog.slice(0, HISTORY_PAGE_SIZE) : parsedLog;
    const totalCommits = countRes.ok ? Number(countRes.stdout.trim()) || history.length : history.length;
    const files = statusRes.ok ? parsePorcelainStatus(statusRes.stdout) : [];
    const stashCount = stashRes.ok
      ? stashRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length
      : 0;

    return {
      path: ctx.canonicalPath,
      name: ctx.name,
      github_repository: parseGithubSlug(remoteUrl),
      remote_url: remoteUrl,
      branch,
      branches,
      head_commit: headCommit,
      upstream,
      ahead,
      behind,
      files,
      has_conflicts: files.some((f) => f.status === "conflict"),
      stash_count: stashCount,
      history,
      history_has_next: hasNext,
      history_next_offset: hasNext ? HISTORY_PAGE_SIZE : null,
      total_commits: totalCommits,
    };
  }

  async getHistory(repoPath: string, head: string, offset = 0) {
    const ctx = await this.resolveRepoContext(repoPath);
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const safeHead = head ? assertSafeRefName(head, "commit") : "HEAD";
    const [logRes, countRes] = await Promise.all([
      ctx.run([
        "log",
        safeHead,
        "--skip",
        String(safeOffset),
        "-n",
        String(HISTORY_PAGE_SIZE + 1),
        "--format=%H%x1f%P%x1f%D%x1f%an%x1f%aI%x1f%s%x1e",
      ]),
      ctx.run(["rev-list", "--count", safeHead]),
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
    const ctx = await this.resolveRepoContext(repoPath);
    const rel = assertSafeRelativeFile(file);

    const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
    if (mode === "staged") {
      diffArgs.push("--cached", "--", rel);
    } else if (mode === "all") {
      const hasHead = await ctx.run(["rev-parse", "--verify", "HEAD"]);
      diffArgs.push(hasHead.ok ? "HEAD" : EMPTY_TREE_SHA, "--", rel);
    } else {
      diffArgs.push("--", rel);
    }

    const res = await ctx.run(diffArgs);
    let diff = res.ok ? res.stdout : "";

    // Untracked file fallback: only synthesize a new-file diff when Git confirms the file is untracked & non-ignored
    if (!diff && mode !== "staged") {
      const untrackedRes = await ctx.run(["ls-files", "--others", "--exclude-standard", "--", rel]);
      if (untrackedRes.ok && untrackedRes.stdout.trim()) {
        const buf = await ctx.readFile(rel);
        if (buf && buf.length <= MAX_DIFF_CHARS) {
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
      }
    }

    const truncated = diff.length > MAX_DIFF_CHARS;
    return {
      diff: truncated ? diff.slice(0, MAX_DIFF_CHARS) : diff,
      truncated,
    };
  }

  async stage(repoPath: string, input: { files?: string[]; all?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    if (input.all) {
      const res = await ctx.run(["add", "-A"]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to stage changes.");
    } else if (Array.isArray(input.files) && input.files.length > 0) {
      const safeFiles = input.files.map(assertSafeRelativeFile);
      const res = await ctx.run(["add", "--", ...safeFiles]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to stage files.");
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async unstage(repoPath: string, input: { files?: string[]; all?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const hasHead = await ctx.run(["rev-parse", "--verify", "HEAD"]);
    if (input.all) {
      const res = hasHead.ok
        ? await ctx.run(["reset", "HEAD"])
        : await ctx.run(["rm", "--cached", "-r", "--quiet", "."]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to unstage changes.");
    } else if (Array.isArray(input.files) && input.files.length > 0) {
      const safeFiles = input.files.map(assertSafeRelativeFile);
      const res = hasHead.ok
        ? await ctx.run(["reset", "HEAD", "--", ...safeFiles])
        : await ctx.run(["rm", "--cached", "--quiet", "--", ...safeFiles]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Failed to unstage files.");
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async discard(repoPath: string, input: { files?: string[]; all?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const statusRes = await ctx.run(["status", "--porcelain=v1", "-uall", "-z"]);
    const entries = statusRes.ok ? parsePorcelainStatus(statusRes.stdout) : [];
    const entryByPath = new Map(entries.map((e) => [e.path, e]));

    const targets = input.all
      ? entries.filter((e) => e.worktree_status !== " " || e.status === "untracked").map((e) => e.path)
      : (Array.isArray(input.files) ? input.files : []).map(assertSafeRelativeFile);

    const trackedToRestore: string[] = [];
    const untrackedToRemove: string[] = [];
    for (const rel of targets) {
      const entry = entryByPath.get(rel);
      if (!entry) {
        throw new Error("Choose a changed file inside this repository.");
      }
      if (entry.status === "untracked") {
        untrackedToRemove.push(rel);
      } else {
        const trackedCheck = await ctx.run(["ls-files", "--error-unmatch", "--", rel]);
        if (trackedCheck.ok) {
          trackedToRestore.push(rel);
        }
      }
    }

    if (trackedToRestore.length > 0) {
      const restoreRes = await ctx.run(["checkout", "--", ...trackedToRestore]);
      if (!restoreRes.ok) {
        throw new Error(restoreRes.stderr.trim() || "Failed to discard file changes.");
      }
    }
    for (const rel of untrackedToRemove) {
      await ctx.removeFile(rel);
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async commit(repoPath: string, input: { message?: string; staged_only?: boolean; amend?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const message = (input.message || "").trim();
    const amend = Boolean(input.amend);
    if (!message && !amend) throw new Error("Commit message is required.");
    if (!input.staged_only) {
      const addRes = await ctx.run(["add", "-A"]);
      if (!addRes.ok) throw new Error(addRes.stderr.trim() || "Failed to stage files before commit.");
    }
    const args = ["commit"];
    if (amend) args.push("--amend");
    if (message) {
      args.push("-m", message);
    } else {
      args.push("--no-edit");
    }
    const res = await ctx.run(args);
    if (!res.ok) throw new Error(res.stderr.trim() || res.stdout.trim() || "Commit failed.");
    return this.getStatus(ctx.canonicalPath);
  }

  async undoLastCommit(repoPath: string) {
    const ctx = await this.resolveRepoContext(repoPath);
    const hasHead = await ctx.run(["rev-parse", "--verify", "HEAD"]);
    if (!hasHead.ok || !hasHead.stdout.trim()) {
      throw new Error("There are no commits to undo.");
    }
    const hasParent = await ctx.run(["rev-parse", "--verify", "HEAD~1"]);
    if (hasParent.ok) {
      const res = await ctx.run(["reset", "--soft", "HEAD~1"]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Could not undo the last commit.");
    } else {
      const sym = await ctx.run(["symbolic-ref", "HEAD"]);
      const ref = sym.ok ? sym.stdout.trim() : "";
      if (!ref || !ref.startsWith("refs/heads/")) {
        throw new Error("Cannot undo the root commit on a detached HEAD.");
      }
      const res = await ctx.run(["update-ref", "-d", ref]);
      if (!res.ok) throw new Error(res.stderr.trim() || "Could not undo the last commit.");
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async getCommitDetails(repoPath: string, hash: string, file?: string) {
    const ctx = await this.resolveRepoContext(repoPath);
    const safeHash = assertSafeRefName(hash, "commit");

    if (file && file.trim()) {
      const rel = assertSafeRelativeFile(file);
      const diffRes = await ctx.run([
        "show",
        "-m",
        "--first-parent",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--format=",
        safeHash,
        "--",
        rel,
      ]);
      if (!diffRes.ok) throw new Error(diffRes.stderr.trim() || "Failed to read commit file diff.");
      const truncated = diffRes.stdout.length > MAX_DIFF_CHARS;
      return {
        hash: safeHash,
        file: rel,
        diff: truncated ? diffRes.stdout.slice(0, MAX_DIFF_CHARS) : diffRes.stdout,
        truncated,
      };
    }

    const [metaRes, numstatRes, nameStatusRes] = await Promise.all([
      ctx.run(["show", "-s", "--format=%H%x1f%P%x1f%D%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b", safeHash]),
      ctx.run(["show", "-m", "--first-parent", "--numstat", "-z", "--format=", safeHash]),
      ctx.run(["show", "-m", "--first-parent", "--name-status", "-z", "--format=", safeHash]),
    ]);
    if (!metaRes.ok) {
      throw new Error(metaRes.stderr.trim() || "Commit not found.");
    }
    const [fullHash, parentsRaw, refsRaw, author, email, date, subject, body] = metaRes.stdout.split("\x1f");
    const statusByFile = new Map<string, string>();
    if (nameStatusRes.ok) {
      const nsTokens = nameStatusRes.stdout.split("\0").filter((t) => t.length > 0);
      let i = 0;
      while (i < nsTokens.length) {
        const code = nsTokens[i++];
        if (code.startsWith("R") || code.startsWith("C")) {
          if (i + 1 < nsTokens.length) {
            const newPath = nsTokens[i + 1];
            statusByFile.set(newPath, code.startsWith("R") ? "renamed" : "added");
            i += 2;
          }
        } else if (i < nsTokens.length) {
          const fPath = nsTokens[i++];
          statusByFile.set(
            fPath,
            code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified",
          );
        }
      }
    }
    const files: Array<{ path: string; status: string; additions: number; deletions: number }> = [];
    if (numstatRes.ok) {
      const numTokens = numstatRes.stdout.split("\0");
      let i = 0;
      while (i < numTokens.length) {
        const entry = numTokens[i++];
        if (!entry) continue;
        const parts = entry.split("\t");
        if (parts.length < 3) continue;
        const additions = parts[0] === "-" ? 0 : Number(parts[0]) || 0;
        const deletions = parts[1] === "-" ? 0 : Number(parts[1]) || 0;
        let fPath = parts.slice(2).join("\t");
        if (fPath === "" && i + 1 < numTokens.length) {
          // git -z --numstat emits: adds\tdels\t\0old\0new\0
          fPath = numTokens[i + 1];
          i += 2;
        }
        if (fPath) {
          files.push({
            path: fPath,
            status: statusByFile.get(fPath) || "modified",
            additions,
            deletions,
          });
        }
      }
    }

    return {
      hash: (fullHash || safeHash).trim(),
      parents: (parentsRaw || "").trim().split(/\s+/).filter(Boolean),
      refs: (refsRaw || "")
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => r.replace(/^HEAD -> /, "")),
      author: (author || "").trim(),
      email: (email || "").trim(),
      date: (date || "").trim(),
      subject: (subject || "").trim(),
      body: (body || "").trim(),
      files,
    };
  }

  async applyHunk(
    repoPath: string,
    input: { file: string; patch: string; mode: "stage" | "unstage" | "revert" },
  ) {
    const ctx = await this.resolveRepoContext(repoPath);
    const safeRel = assertSafeRelativeFile(input.file);
    const normalizedPatch = validateHunkPatch(String(input.patch || ""), safeRel);
    const args = ["apply", "--unidiff-zero", "--whitespace=nowarn"];
    if (input.mode === "stage") {
      args.push("--cached");
    } else if (input.mode === "unstage") {
      args.push("--cached", "--reverse");
    } else if (input.mode === "revert") {
      args.push("--reverse");
    } else {
      throw new Error("Invalid hunk mode.");
    }
    args.push("-");
    const res = await ctx.run(args, { stdin: normalizedPatch });
    if (!res.ok) {
      throw new Error(res.stderr.trim() || `Failed to ${input.mode} hunk.`);
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async listStashes(repoPath: string) {
    const ctx = await this.resolveRepoContext(repoPath);
    const res = await ctx.run(["stash", "list", "--format=%gd%x1f%H%x1f%aI%x1f%gs%x1e"]);
    const stashes: Array<{ ref: string; hash: string; date: string; message: string }> = [];
    if (res.ok) {
      for (const rec of res.stdout.split("\x1e")) {
        const trimmed = rec.trim();
        if (!trimmed) continue;
        const [ref, hash, date, message] = trimmed.split("\x1f");
        if (ref) {
          stashes.push({
            ref: ref.trim(),
            hash: (hash || "").trim(),
            date: (date || "").trim(),
            message: (message || "").trim(),
          });
        }
      }
    }
    return { stashes };
  }

  async pushStash(repoPath: string, input: { message?: string; include_untracked?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const args = ["stash", "push"];
    if (input.include_untracked) args.push("-u");
    const msg = (input.message || "").trim();
    if (msg) args.push("-m", msg);
    const res = await ctx.run(args);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || "Failed to stash changes.");
    }
    const [status, list] = await Promise.all([
      this.getStatus(ctx.canonicalPath),
      this.listStashes(ctx.canonicalPath),
    ]);
    return { status, stashes: list.stashes };
  }

  async applyStash(repoPath: string, input: { ref: string; pop?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const ref = assertSafeStashRef(input.ref);
    const res = await ctx.run(["stash", input.pop ? "pop" : "apply", ref]);
    const [status, list] = await Promise.all([
      this.getStatus(ctx.canonicalPath),
      this.listStashes(ctx.canonicalPath),
    ]);
    if (!res.ok && !status.has_conflicts) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || `Failed to ${input.pop ? "pop" : "apply"} stash.`);
    }
    return { status, stashes: list.stashes, conflict: status.has_conflicts };
  }

  async dropStash(repoPath: string, input: { ref: string }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const ref = assertSafeStashRef(input.ref);
    const res = await ctx.run(["stash", "drop", ref]);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || "Failed to drop stash.");
    }
    const [status, list] = await Promise.all([
      this.getStatus(ctx.canonicalPath),
      this.listStashes(ctx.canonicalPath),
    ]);
    return { status, stashes: list.stashes };
  }

  async resolveConflict(
    repoPath: string,
    input: { file: string; strategy: "ours" | "theirs" | "both" | "mark_resolved" },
  ) {
    const ctx = await this.resolveRepoContext(repoPath);
    const rel = assertSafeRelativeFile(input.file);
    const strategy = input.strategy;
    if (!["ours", "theirs", "both", "mark_resolved"].includes(strategy)) {
      throw new Error("Invalid conflict resolution strategy.");
    }

    const statusRes = await ctx.run(["status", "--porcelain=v1", "-uall", "-z"]);
    const entries = statusRes.ok ? parsePorcelainStatus(statusRes.stdout) : [];
    const entry = entries.find((e) => e.path === rel);
    if (!entry || entry.status !== "conflict") {
      throw new Error("This file does not currently have a merge conflict.");
    }
    const pair = `${entry.index_status}${entry.worktree_status}`;

    if (strategy === "ours" || strategy === "theirs" || strategy === "both") {
      if ((strategy === "ours" && (pair === "DU" || pair === "DD")) || (strategy === "theirs" && (pair === "UD" || pair === "DD"))) {
        const rmRes = await ctx.run(["rm", "-f", "--", rel]);
        if (!rmRes.ok) throw new Error(rmRes.stderr.trim() || "Could not stage file deletion.");
        return this.getStatus(ctx.canonicalPath);
      }
      const buf = await ctx.readFile(rel);
      let resolvedByMarkers = false;
      if (buf) {
        const text = buf.toString("utf8");
        const { resolved, hadMarkers } = resolveConflictMarkers(text, strategy);
        if (hadMarkers) {
          await ctx.writeFile(rel, resolved);
          resolvedByMarkers = true;
        }
      }
      if (!resolvedByMarkers) {
        if (strategy === "ours") {
          const r = await ctx.run(["checkout", "--ours", "--", rel]);
          if (!r.ok) throw new Error(r.stderr.trim() || "Could not accept current version.");
        } else if (strategy === "theirs") {
          const r = await ctx.run(["checkout", "--theirs", "--", rel]);
          if (!r.ok) throw new Error(r.stderr.trim() || "Could not accept incoming version.");
        } else {
          throw new Error("No inline conflict markers found to combine both sides.");
        }
      }
    }

    const addRes = await ctx.run(["add", "--", rel]);
    if (!addRes.ok) {
      throw new Error(addRes.stderr.trim() || "Failed to mark conflict as resolved.");
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async switchBranch(repoPath: string, input: { branch: string; create?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const branch = assertSafeRefName(input.branch, "branch");
    const args = input.create ? ["switch", "-c", branch] : ["switch", branch];
    let res = await ctx.run(args);
    if (!res.ok && !input.create && branch.includes("/")) {
      const localName = assertSafeRefName(branch.replace(/^[^/]+\//, ""), "branch");
      res = await ctx.run(["switch", "--track", branch]);
      if (!res.ok) {
        res = await ctx.run(["checkout", "-b", localName, branch]);
      }
    }
    if (!res.ok) throw new Error(res.stderr.trim() || `Failed to switch to branch ${branch}.`);
    return this.getStatus(ctx.canonicalPath);
  }

  async deleteBranch(repoPath: string, input: { branch: string; force?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const branch = assertSafeRefName(input.branch, "branch");
    const res = await ctx.run(["branch", input.force ? "-D" : "-d", branch]);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || `Failed to delete branch ${branch}.`);
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async mergeBranch(repoPath: string, input: { branch: string }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const branch = assertSafeRefName(input.branch, "branch");
    const res = await ctx.run(["merge", "--no-edit", branch]);
    const status = await this.getStatus(ctx.canonicalPath);
    if (!res.ok && !status.has_conflicts) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || `Failed to merge ${branch}.`);
    }
    return {
      ...status,
      merged: res.ok,
      conflict: status.has_conflicts,
    };
  }

  async fetch(repoPath: string) {
    const ctx = await this.resolveRepoContext(repoPath);
    const auth = await this.resolveRemoteAuthForRepo(ctx);
    const authRetryRe = /authentication failed|could not read username|401|403|unauthorized|repository not found/i;
    let res = await ctx.run(["fetch", "--all", "--prune"], {
      timeoutMs: 60_000,
      nonInteractive: true,
      extraEnv: auth?.env,
    });
    if (!res.ok && auth && authRetryRe.test(res.stderr)) {
      res = await ctx.run(["fetch", "--all", "--prune"], {
        timeoutMs: 60_000,
        nonInteractive: true,
      });
    }
    if (!res.ok) {
      throw new Error(this.sanitizeGitError(res.stderr || res.stdout, auth) || "Fetch failed.");
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async push(repoPath: string, options?: { publish?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const auth = await this.resolveRemoteAuthForRepo(ctx);
    const authRetryRe = /authentication failed|could not read username|401|403|unauthorized|repository not found/i;
    const upRes = await ctx.run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    const needsPublish = Boolean(options?.publish) || !upRes.ok || !upRes.stdout.trim();
    const args = needsPublish ? ["push", "-u", "origin", "HEAD"] : ["push"];
    let res = await ctx.run(args, {
      timeoutMs: 60_000,
      nonInteractive: true,
      extraEnv: auth?.env,
    });
    if (!res.ok && auth && authRetryRe.test(res.stderr)) {
      res = await ctx.run(args, {
        timeoutMs: 60_000,
        nonInteractive: true,
      });
    }
    if (!res.ok) {
      throw new Error(this.sanitizeGitError(res.stderr || res.stdout, auth) || "Push failed.");
    }
    return this.getStatus(ctx.canonicalPath);
  }

  async pull(repoPath: string) {
    const ctx = await this.resolveRepoContext(repoPath);
    const auth = await this.resolveRemoteAuthForRepo(ctx);
    const authRetryRe = /authentication failed|could not read username|401|403|unauthorized|repository not found/i;
    let res = await ctx.run(["pull", "--no-edit"], {
      timeoutMs: 60_000,
      nonInteractive: true,
      extraEnv: auth?.env,
    });
    if (!res.ok && auth && authRetryRe.test(res.stderr)) {
      res = await ctx.run(["pull", "--no-edit"], {
        timeoutMs: 60_000,
        nonInteractive: true,
      });
    }
    const status = await this.getStatus(ctx.canonicalPath);
    if (!res.ok && !status.has_conflicts) {
      throw new Error(this.sanitizeGitError(res.stderr || res.stdout, auth) || "Pull failed.");
    }
    return { ...status, conflict: status.has_conflicts };
  }

  async getBlame(repoPath: string, file: string) {
    const ctx = await this.resolveRepoContext(repoPath);
    const rel = assertSafeRelativeFile(file);
    const res = await ctx.run(["blame", "--line-porcelain", "--", rel], { timeoutMs: 25_000 });
    if (!res.ok) {
      return { file: rel, lines: [], error: res.stderr.trim() || "Blame unavailable for this file." };
    }
    return {
      file: rel,
      lines: parseBlamePorcelain(res.stdout),
    };
  }

  async generateCommitMessage(repoPath: string, input?: { staged_only?: boolean }) {
    const ctx = await this.resolveRepoContext(repoPath);
    const statusRes = await ctx.run(["status", "--porcelain=v1", "-uall", "-z"]);
    const files = statusRes.ok ? parsePorcelainStatus(statusRes.stdout) : [];
    const stagedFiles = files.filter((f) => f.staged);
    const useStaged = Boolean(input?.staged_only) || stagedFiles.length > 0;
    const targetFiles = useStaged ? stagedFiles : files;
    if (targetFiles.length === 0) {
      throw new Error("No changes to describe.");
    }

    const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
    if (useStaged) diffArgs.push("--cached");
    const diffRes = await ctx.run(diffArgs);
    let diff = diffRes.ok ? diffRes.stdout : "";
    if (!diff && !useStaged) {
      const untrackedPreview = targetFiles
        .slice(0, 12)
        .map((f) => `${f.status}: ${f.path}`)
        .join("\n");
      diff = untrackedPreview;
    }

    const message = buildHeuristicCommitMessage(targetFiles, diff);
    return {
      message,
      source: "heuristic" as const,
      diff: diff.slice(0, 14_000),
      files: targetFiles.map((f) => ({ path: f.path, status: f.status })),
    };
  }

  async initRepository(targetPath: string, options?: { defaultBranch?: string }) {
    const branch = options?.defaultBranch ? assertSafeRefName(options.defaultBranch, "branch") : "main";
    const dockerTarget = parseDockerFsUri(targetPath);
    if (dockerTarget) {
      const innerPath = assertSafeDockerProjectPath(dockerTarget.innerPath);
      const qPath = shSingleQuote(innerPath);
      const qBranch = shSingleQuote(branch);
      const qRef = shSingleQuote(`refs/heads/${branch}`);
      const script = [
        `if [ -e ${qPath} ]; then`,
        `  if [ ! -d ${qPath} ]; then echo "A file already exists at that path." >&2; exit 2; fi`,
        `  if [ -n "$(ls -A ${qPath} 2>/dev/null)" ]; then`,
        `    if [ -d ${qPath}/.git ]; then echo "This folder is already a Git repository." >&2; else echo "This folder already exists and is not empty." >&2; fi`,
        `    exit 3`,
        `  fi`,
        `else`,
        `  mkdir -p ${qPath}`,
        `fi`,
        `git -C ${qPath} init -b ${qBranch} || (git -C ${qPath} init && git -C ${qPath} symbolic-ref HEAD ${qRef})`,
      ].join("\n");
      const res = await runDockerGitExec(dockerTarget.containerName, script);
      if (!res.ok) {
        throw new Error(res.stderr.trim() || res.stdout.trim() || "Failed to initialize Git repository in container.");
      }
      return {
        path: innerPath,
        name: path.posix.basename(innerPath) || innerPath,
        branch,
      };
    }

    const resolved = assertSafeLocalProjectDestination(targetPath);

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
    const requestedBranch = input.branch?.trim() ? assertSafeRefName(input.branch.trim(), "branch") : undefined;
    const dockerTarget = parseDockerFsUri(input.path);
    if (dockerTarget) {
      const innerPath = assertSafeDockerProjectPath(dockerTarget.innerPath);
      const parentDir = path.posix.dirname(innerPath);
      const qPath = shSingleQuote(innerPath);
      const qParent = shSingleQuote(parentDir);
      const qUrl = shSingleQuote(url);
      const checkScript = [
        `if [ -e ${qPath} ]; then`,
        `  if [ ! -d ${qPath} ]; then echo "A file already exists at the destination path." >&2; exit 2; fi`,
        `  if [ -n "$(ls -A ${qPath} 2>/dev/null)" ]; then echo "Destination folder already exists and is not empty." >&2; exit 3; fi`,
        `  echo "EXISTED_BEFORE"`,
        `fi`,
        `mkdir -p ${qParent}`,
      ].join("\n");
      const checkRes = await runDockerGitExec(dockerTarget.containerName, checkScript);
      if (!checkRes.ok) {
        throw new Error(checkRes.stderr.trim() || "Could not prepare destination folder in container.");
      }
      const existedBeforeDocker = checkRes.stdout.includes("EXISTED_BEFORE");
      const cleanupDockerPartial = async () => {
        if (existedBeforeDocker) return;
        await runDockerGitExec(dockerTarget.containerName, `rm -rf -- ${qPath}`);
      };

      const auth = await this.resolveCloudCloneAuthHeader(url, input.provider);
      const buildCloneScript = (branchArg?: string) =>
        branchArg
          ? `GIT_TERMINAL_PROMPT=0 git clone --branch ${shSingleQuote(branchArg)} -- ${qUrl} ${qPath}`
          : `GIT_TERMINAL_PROMPT=0 git clone -- ${qUrl} ${qPath}`;

      let cloneRes = await runDockerGitExec(dockerTarget.containerName, buildCloneScript(requestedBranch), {
        timeoutMs: GIT_CLONE_TIMEOUT_MS,
        extraEnv: auth?.env,
      });

      if (!cloneRes.ok && requestedBranch && /remote branch .* not found/i.test(cloneRes.stderr)) {
        await cleanupDockerPartial();
        cloneRes = await runDockerGitExec(dockerTarget.containerName, buildCloneScript(undefined), {
          timeoutMs: GIT_CLONE_TIMEOUT_MS,
          extraEnv: auth?.env,
        });
      }

      if (
        !cloneRes.ok &&
        auth &&
        /authentication failed|could not read username|401|403|unauthorized|repository not found/i.test(cloneRes.stderr)
      ) {
        await cleanupDockerPartial();
        cloneRes = await runDockerGitExec(dockerTarget.containerName, buildCloneScript(requestedBranch), {
          timeoutMs: GIT_CLONE_TIMEOUT_MS,
        });
      }

      if (!cloneRes.ok) {
        await cleanupDockerPartial();
        let rawErr = (cloneRes.stderr || cloneRes.stdout || "").trim();
        if (auth?.secretToken) rawErr = rawErr.split(auth.secretToken).join("***");
        if (auth?.encodedBasic) rawErr = rawErr.split(auth.encodedBasic).join("***");
        if (/authentication failed|could not read username|permission denied \(publickey\)|repository not found/i.test(rawErr)) {
          throw new Error(
            "Could not clone repository (authentication required). Connect your GitHub/GitLab account above and try again.",
          );
        }
        throw new Error(rawErr || "Failed to clone repository in container.");
      }

      const branchRes = await runDockerGitExec(
        dockerTarget.containerName,
        `git -C ${qPath} rev-parse --abbrev-ref HEAD`,
      );
      const resolvedBranch =
        branchRes.ok && branchRes.stdout.trim() ? branchRes.stdout.trim() : requestedBranch || "main";
      return {
        path: innerPath,
        name: path.posix.basename(innerPath) || innerPath,
        branch: resolvedBranch,
      };
    }

    const resolved = assertSafeLocalProjectDestination(input.path);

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

  private async runDockerGit(
    containerName: string,
    containerDir: string,
    args: string[],
    timeoutMs = GIT_TIMEOUT_MS,
  ): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    const res = await runDockerGitArgs(containerName, containerDir, args, {
      timeoutMs,
      nonInteractive: true,
    });
    return { ok: res.ok, stdout: res.stdout, stderr: res.stderr };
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

  private slugifyWorktreeName(raw: string): string {
    const cleaned = (raw || "")
      .trim()
      .replace(/\//g, "-")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^[.-]+|[.-]+$/g, "")
      .toLowerCase()
      .slice(0, 60)
      .replace(/^[.-]+|[.-]+$/g, "");
    return cleaned || "worktree";
  }

  private parsePorcelainWorktrees(raw: string): Array<{
    worktree: string;
    head: string;
    branch: string;
    detached: boolean;
    locked: boolean;
    prunable: boolean;
  }> {
    const blocks: Array<{
      worktree: string;
      head: string;
      branch: string;
      detached: boolean;
      locked: boolean;
      prunable: boolean;
    }> = [];
    let cur: Record<string, string | boolean> = {};
    const flush = () => {
      if (typeof cur.worktree === "string" && cur.worktree) {
        const ref = typeof cur.branch === "string" ? cur.branch : "";
        blocks.push({
          worktree: cur.worktree,
          head: typeof cur.HEAD === "string" ? cur.HEAD.slice(0, 7) : "",
          branch: ref ? ref.replace(/^refs\/heads\//, "") : cur.detached ? "Detached HEAD" : "Detached HEAD",
          detached: Boolean(cur.detached),
          locked: Boolean(cur.locked),
          prunable: Boolean(cur.prunable),
        });
      }
      cur = {};
    };
    for (const line of (raw || "").split(/\r?\n/)) {
      if (!line.trim()) {
        flush();
        continue;
      }
      const spaceIdx = line.indexOf(" ");
      if (spaceIdx === -1) {
        cur[line.trim()] = true;
      } else {
        cur[line.slice(0, spaceIdx)] = line.slice(spaceIdx + 1).trim();
      }
    }
    flush();
    return blocks;
  }

  private async listBranchesForRepo(
    run: (args: string[]) => Promise<{ ok: boolean; stdout: string }>,
  ): Promise<Array<{ name: string; remote: boolean }>> {
    const [localRes, remoteRes] = await Promise.all([
      run(["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
      run(["for-each-ref", "--format=%(refname:short)", "refs/remotes"]),
    ]);
    const branches: Array<{ name: string; remote: boolean }> = [];
    if (localRes.ok) {
      for (const line of localRes.stdout.split(/\r?\n/)) {
        const name = line.trim();
        if (name) branches.push({ name, remote: false });
      }
    }
    if (remoteRes.ok) {
      for (const line of remoteRes.stdout.split(/\r?\n/)) {
        const name = line.trim();
        if (name && !name.endsWith("/HEAD")) branches.push({ name, remote: true });
      }
    }
    return branches;
  }

  async listWorktrees(repoPath: string): Promise<{
    worktrees: Array<{
      path: string;
      name: string;
      branch: string;
      head: string;
      is_main: boolean;
      dirty_count: number;
      locked?: boolean;
      prunable?: boolean;
    }>;
    branches: Array<{ name: string; remote: boolean }>;
    repository_path: string;
  }> {
    const dockerTarget = parseDockerFsUri(repoPath);
    if (dockerTarget) {
      const container = dockerTarget.containerName;
      const top = await this.runDockerGit(container, dockerTarget.innerPath, ["rev-parse", "--show-toplevel"]);
      if (!top.ok || !top.stdout.trim()) {
        throw new Error("This folder is not a Git repository.");
      }
      const repoRoot = top.stdout.trim();
      // Resolve the main worktree path from --git-common-dir so calling listWorktrees from a linked worktree works cleanly
      await this.runDockerGit(container, repoRoot, ["worktree", "prune"]);
      const listRes = await this.runDockerGit(container, repoRoot, ["worktree", "list", "--porcelain"]);
      if (!listRes.ok) {
        throw new Error(listRes.stderr.trim() || "Failed to list Git worktrees.");
      }
      const parsed = this.parsePorcelainWorktrees(listRes.stdout);
      const mainPath = parsed[0]?.worktree || repoRoot;
      const worktrees = await Promise.all(
        parsed.map(async (entry, idx) => {
          const st = await this.runDockerGit(container, entry.worktree, ["status", "--porcelain=v1", "--untracked-files=all"]);
          const dirtyCount = st.ok ? st.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length : 0;
          return {
            path: entry.worktree,
            name: path.posix.basename(entry.worktree) || entry.branch,
            branch: entry.branch,
            head: entry.head,
            is_main: idx === 0,
            dirty_count: dirtyCount,
            locked: entry.locked,
            prunable: entry.prunable,
          };
        }),
      );
      worktrees.sort((a, b) => (a.is_main === b.is_main ? a.name.localeCompare(b.name) : a.is_main ? -1 : 1));
      const branches = await this.listBranchesForRepo((args) => this.runDockerGit(container, mainPath, args));
      return { worktrees, branches, repository_path: mainPath };
    }

    const resolved = resolveSafeLocalPath(repoPath);
    const top = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
    if (!top.ok || !top.stdout.trim()) {
      throw new Error("This folder is not a Git repository.");
    }
    const repoRoot = path.resolve(top.stdout.trim());
    await runGit(repoRoot, ["worktree", "prune"]);
    const listRes = await runGit(repoRoot, ["worktree", "list", "--porcelain"]);
    if (!listRes.ok) {
      throw new Error(listRes.stderr.trim() || "Failed to list Git worktrees.");
    }
    const parsed = this.parsePorcelainWorktrees(listRes.stdout);
    const mainPath = parsed[0]?.worktree ? path.resolve(parsed[0].worktree) : repoRoot;
    const worktrees = await Promise.all(
      parsed.map(async (entry, idx) => {
        const wtAbs = path.resolve(entry.worktree);
        const st = await runGit(wtAbs, ["status", "--porcelain=v1", "--untracked-files=all"]);
        const dirtyCount = st.ok ? st.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length : 0;
        return {
          path: toPosix(wtAbs),
          name: path.basename(wtAbs) || entry.branch,
          branch: entry.branch,
          head: entry.head,
          is_main: idx === 0,
          dirty_count: dirtyCount,
          locked: entry.locked,
          prunable: entry.prunable,
        };
      }),
    );
    worktrees.sort((a, b) => (a.is_main === b.is_main ? a.name.localeCompare(b.name) : a.is_main ? -1 : 1));
    const branches = await this.listBranchesForRepo((args) => runGit(mainPath, args));
    return { worktrees, branches, repository_path: toPosix(mainPath) };
  }

  async createWorktree(
    repoPath: string,
    input: { branch: string; base_branch?: string; name?: string; create_branch?: boolean },
  ) {
    const branch = assertSafeRefName(input.branch, "branch");
    const baseBranch = input.base_branch?.trim() ? assertSafeRefName(input.base_branch.trim(), "base branch") : "";
    const slug = this.slugifyWorktreeName(input.name || branch);
    const createNew = input.create_branch !== false;

    const currentListing = await this.listWorktrees(repoPath);
    const mainRepoPath = currentListing.repository_path;
    const existingPaths = new Set(currentListing.worktrees.map((w) => w.path));
    const localBranches = new Set(currentListing.branches.filter((b) => !b.remote).map((b) => b.name));
    const remoteBranches = new Set(currentListing.branches.filter((b) => b.remote).map((b) => b.name));

    const hash8 = crypto.createHash("sha1").update(mainRepoPath).digest("hex").slice(0, 8);
    const repoBaseName = this.slugifyWorktreeName(path.posix.basename(mainRepoPath) || "repo").slice(0, 40);
    const namespace = `${repoBaseName}-${hash8}`;

    const dockerTarget = parseDockerFsUri(repoPath);
    if (dockerTarget) {
      const container = dockerTarget.containerName;
      let targetPath = `/workspace/.worktrees/${namespace}/${slug}`;
      if (!input.name) {
        let suffix = 2;
        while (suffix < 100) {
          const existsOnDisk = await runDockerGitExec(container, `[ -e ${shSingleQuote(targetPath)} ]`);
          if (!existingPaths.has(targetPath) && !existsOnDisk.ok) break;
          targetPath = `/workspace/.worktrees/${namespace}/${slug}-${suffix++}`;
        }
      }
      await runDockerGitExec(container, `mkdir -p ${shSingleQuote(path.posix.dirname(targetPath))}`);
      let args: string[];
      if (localBranches.has(branch)) {
        args = ["worktree", "add", targetPath, branch];
      } else if (!createNew && remoteBranches.has(`origin/${branch}`)) {
        args = ["worktree", "add", "--track", "-b", branch, targetPath, `origin/${branch}`];
      } else {
        args = baseBranch ? ["worktree", "add", "-b", branch, targetPath, baseBranch] : ["worktree", "add", "-b", branch, targetPath];
      }
      const addRes = await this.runDockerGit(container, mainRepoPath, args, 60_000);
      if (!addRes.ok) {
        throw new Error(addRes.stderr.trim() || addRes.stdout.trim() || "Failed to create worktree in container.");
      }
      const updated = await this.listWorktrees(repoPath);
      const created = updated.worktrees.find((w) => w.path === targetPath) || null;
      return { ...updated, created };
    }

    const mainAbs = path.resolve(mainRepoPath);
    const worktreesBase = path.join(path.dirname(mainAbs), ".neuronrunner-worktrees", namespace);
    let targetAbs = path.join(worktreesBase, slug);
    if (!input.name) {
      let suffix = 2;
      while ((existingPaths.has(toPosix(targetAbs)) || fs.existsSync(targetAbs)) && suffix < 100) {
        targetAbs = path.join(worktreesBase, `${slug}-${suffix++}`);
      }
    }
    await fsp.mkdir(path.dirname(targetAbs), { recursive: true });
    let args: string[];
    if (localBranches.has(branch)) {
      args = ["worktree", "add", targetAbs, branch];
    } else if (!createNew && remoteBranches.has(`origin/${branch}`)) {
      args = ["worktree", "add", "--track", "-b", branch, targetAbs, `origin/${branch}`];
    } else {
      args = baseBranch ? ["worktree", "add", "-b", branch, targetAbs, baseBranch] : ["worktree", "add", "-b", branch, targetAbs];
    }
    const addRes = await runGit(mainAbs, args, { timeoutMs: 60_000 });
    if (!addRes.ok) {
      throw new Error(addRes.stderr.trim() || addRes.stdout.trim() || "Failed to create Git worktree.");
    }
    const updated = await this.listWorktrees(repoPath);
    const targetPosix = toPosix(targetAbs);
    const created = updated.worktrees.find((w) => w.path === targetPosix) || null;
    return { ...updated, created };
  }

  async removeWorktree(repoPath: string, worktreePath: string, force = false) {
    const rawTarget = (worktreePath || "").trim().replace(/\/+$/, "");
    const parsedTargetDocker = parseDockerFsUri(rawTarget);
    const cleanTarget = (parsedTargetDocker ? parsedTargetDocker.innerPath : rawTarget).replace(/\/+$/, "");
    if (!cleanTarget) {
      throw new Error("Worktree path is required.");
    }
    const listing = await this.listWorktrees(repoPath);
    const match = listing.worktrees.find((w) => w.path.replace(/\/+$/, "") === cleanTarget);
    if (!match) {
      throw new Error("Worktree not found for this repository.");
    }
    if (match.is_main) {
      throw new Error("The main project folder cannot be removed as a worktree.");
    }
    if (!force && match.dirty_count > 0) {
      throw new Error("This worktree has uncommitted changes. Commit, discard, or force remove it.");
    }

    const args = force ? ["worktree", "remove", "--force", match.path] : ["worktree", "remove", match.path];
    const dockerTarget = parseDockerFsUri(repoPath);
    if (dockerTarget) {
      const rmRes = await this.runDockerGit(dockerTarget.containerName, listing.repository_path, args, 30_000);
      if (!rmRes.ok) {
        throw new Error(rmRes.stderr.trim() || rmRes.stdout.trim() || "Failed to remove worktree.");
      }
      return this.listWorktrees(repoPath);
    }

    const rmRes = await runGit(path.resolve(listing.repository_path), args, { timeoutMs: 30_000 });
    if (!rmRes.ok) {
      throw new Error(rmRes.stderr.trim() || rmRes.stdout.trim() || "Failed to remove worktree.");
    }
    return this.listWorktrees(repoPath);
  }
}
