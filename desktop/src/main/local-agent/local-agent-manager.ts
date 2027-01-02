import { harnessTitle } from "./harness-title";
import { codexLastStep, contextTokens, estimateTokens, handoff, promptByteLimit } from "./context";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import type {
  LocalContextUsage,
  HarnessQuotaSnapshot,
  LocalAgentCapabilities,
  LocalAgentProvider,
  LocalAgentProviderStatus,
  LocalAgentStreamEvent,
  LocalAgentTarget,
  StartLocalAgentRunInput,
  StartLocalAgentRunResult,
} from "../../shared/bridge-types";
import { fetchLocalHarnessQuota } from "./harness-quota";
import fileToolsPy from "../../../../backend/sandbox/services/file_tools.py";
import cdpCursorBridgePy from "../../../../backend/mcp/cdp_cursor_bridge.py";
import playwrightGuestPy from "../../../../backend/mcp/playwright_guest.py";
import stdioGuestPy from "../../../../backend/mcp/stdio_guest.py";
import {
  buildDockerPath,
  captureContainerAgentCredentials,
  injectHostCredentialsIntoContainer,
  isManagedContainerName,
  validateWorkspaceMountPath,
} from "../local-runtime/docker-runtime";
import type { CloudSyncManager } from "../sync/sync-outbox";

export interface LocalAgentProcessLike {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  on: (event: string, listener: (...args: any[]) => void) => any;
}

export type LocalAgentSpawnFn = (
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv }
) => LocalAgentProcessLike;

export interface PreparedMcpConfig {
  scriptPath: string;
  tokenConfigPath: string;
  claudeConfigPath?: string;
  runnerCommand: string;
  runnerArgs: string[];
  electronAsNode?: boolean;
  cleanupPaths: string[];
  isDocker?: boolean;
}

export interface LocalAgentManagerOptions {
  userDataDir: string;
  cloudSync: CloudSyncManager;
  getSyncCredentials: () => { apiUrl: string; token: string } | null;
  getLocalBrowserEndpoint?: () => Promise<{ url: string; token: string }>;
  onStreamEvent: (event: LocalAgentStreamEvent) => void;
  onRunFinished?: (info: {
    conversationId: string;
    requestId: string;
    status: "completed" | "failed" | "canceled";
    title: string;
  }) => void;
  spawnImpl?: LocalAgentSpawnFn;
  whichImpl?: (cmd: string) => Promise<boolean>;
  prepareDockerMcpImpl?: (
    containerName: string,
    requestId: string,
    bridgeUrl: string,
    bridgeToken: string,
    provider: Exclude<LocalAgentProvider, "auto">
  ) => Promise<PreparedMcpConfig | null>;
  liveDeltaIntervalMs?: number;
}

interface ActiveRun {
  requestId: string;
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  parentMessageId?: string;
  sandboxUuid?: string;
  cwd?: string;
  prompt: string;
  title: string;
  allowHarnessTitle: boolean;
  provider: string;
  providerKey: string;
  target: LocalAgentTarget;
  runtimeName: string;
  child: LocalAgentProcessLike;
  seq: number;
  content: string;
  thinking: string;
  toolCalls: Array<Record<string, any>>;
  phases: Array<Record<string, any>>;
  externalSessionId?: string;
  sessionFile?: string;
  context: LocalContextUsage;
  codexTotal?: number;
  previousCodexTotal: number;
  viewers: number;
  cloudStartSynced: boolean;
  dirtyForLiveRelay: boolean;
  lastLiveDeltaContentLen: number;
  lastHeartbeatAt: number;
  liveTimer: NodeJS.Timeout | null;
  canceled: boolean;
  finished: boolean;
  startedAt: number;
  mcpCleanupPaths: string[];
  mcpCleanupDocker: boolean;
}

interface ParsedCliLine {
  failure?: string;
  recovered?: boolean;
  contentDelta?: string;
  contentFull?: string;
  thinkingDelta?: string;
  toolCall?: Record<string, any>;
  externalSessionId?: string;
}

const PROVIDER_DEFS: Array<{
  id: Exclude<LocalAgentProvider, "auto">;
  providerKey: "anthropic_sub" | "openai_sub" | "opencode_sub" | "antigravity_sub";
  name: string;
  command: string;
}> = [
  { id: "claude", providerKey: "anthropic_sub", name: "Claude Code", command: "claude" },
  { id: "codex", providerKey: "openai_sub", name: "Codex CLI", command: "codex" },
  { id: "opencode", providerKey: "opencode_sub", name: "OpenCode", command: "opencode" },
  { id: "antigravity", providerKey: "antigravity_sub", name: "Antigravity CLI", command: "agy" },
];

export function buildEnrichedPath(basePath = process.env.PATH || "", homeDir = os.homedir()): string {
  const sep = process.platform === "win32" ? ";" : ":";
  const extra =
    process.platform === "win32"
      ? []
      : [
          path.join(homeDir, ".local", "bin"),
          path.join(homeDir, ".npm-global", "bin"),
          path.join(homeDir, ".opencode", "bin"),
          path.join(homeDir, ".gemini", "bin"),
          "/opt/homebrew/bin",
          "/home/linuxbrew/.linuxbrew/bin",
          "/usr/local/bin",
        ];
  const parts = [...extra, ...basePath.split(sep).filter(Boolean)];
  const seen = new Set<string>();
  return parts
    .filter((p) => {
      if (seen.has(p)) return false;
      seen.add(p);
      return true;
    })
    .join(sep);
}

function hasNonEmptyFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function inspectClaudeCredentialsFile(filePath: string): "valid" | "expired" | "missing" {
  if (!hasNonEmptyFile(filePath)) return "missing";
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return "missing";
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && parsed.claudeAiOauth && typeof parsed.claudeAiOauth === "object") {
      const oauth = parsed.claudeAiOauth as Record<string, unknown>;
      if (oauth.loginEnded) return "expired";
      const accessToken = typeof oauth.accessToken === "string" ? oauth.accessToken.trim() : "";
      const refreshToken = typeof oauth.refreshToken === "string" ? oauth.refreshToken.trim() : "";
      if (!accessToken && !refreshToken) return "expired";
      const nowMs = Date.now();
      const expiresAt = typeof oauth.expiresAt === "number" ? oauth.expiresAt : 0;
      const refreshExpiresAt = typeof oauth.refreshTokenExpiresAt === "number" ? oauth.refreshTokenExpiresAt : 0;
      const accessExpired = !accessToken || (expiresAt > 0 && expiresAt <= nowMs);
      const refreshValid = Boolean(refreshToken) && !(refreshExpiresAt > 0 && refreshExpiresAt <= nowMs);
      if (accessExpired && !refreshValid) return "expired";
      return "valid";
    }
    return "valid";
  } catch {
    return "valid";
  }
}

export function isLocalProviderAuthenticated(
  providerId: Exclude<LocalAgentProvider, "auto">,
  available: boolean,
  homeDir = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!available) return false;
  switch (providerId) {
    case "claude": {
      if (env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
        return true;
      }
      const primaryState = inspectClaudeCredentialsFile(path.join(homeDir, ".claude", ".credentials.json"));
      if (primaryState === "valid") return true;
      const fallbackState = inspectClaudeCredentialsFile(path.join(homeDir, ".claude", "credentials.json"));
      if (fallbackState === "valid") return true;
      if (primaryState === "expired" || fallbackState === "expired") {
        return false;
      }
      // macOS Claude Code stores OAuth tokens in Keychain and records oauthAccount in ~/.claude.json
      const claudeJsonPath = path.join(homeDir, ".claude.json");
      if (hasNonEmptyFile(claudeJsonPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(claudeJsonPath, "utf8")) as Record<string, unknown>;
          if (parsed && typeof parsed.oauthAccount === "object" && parsed.oauthAccount !== null) {
            return true;
          }
        } catch {
          // ignore invalid json
        }
      }
      return false;
    }
    case "codex": {
      if (env.OPENAI_API_KEY) return true;
      return hasNonEmptyFile(path.join(homeDir, ".codex", "auth.json"));
    }
    case "antigravity": {
      if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return true;
      return (
        hasNonEmptyFile(path.join(homeDir, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified")) ||
        hasNonEmptyFile(path.join(homeDir, ".gemini", "antigravity-cli", "antigravity-oauth-token")) ||
        hasNonEmptyFile(path.join(homeDir, ".config", "antigravity", "credential-user-scope")) ||
        hasNonEmptyFile(path.join(homeDir, ".gemini", "oauth_creds.json"))
      );
    }
    case "opencode": {
      // OpenCode's free models work with no sign-in once the CLI is installed.
      return true;
    }
  }
}

export function buildLocalLoginCommand(providerId: Exclude<LocalAgentProvider, "auto">): string {
  const pathExport =
    'export PATH="$HOME/.opencode/bin:$HOME/.gemini/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:$PATH"';
  switch (providerId) {
    case "claude":
      return `${pathExport}; (command -v claude >/dev/null 2>&1 || npm install -g @anthropic-ai/claude-code) && (claude auth login || claude login)`;
    case "codex":
      return `${pathExport}; (command -v codex >/dev/null 2>&1 || npm install -g @openai/codex) && codex login --device-auth`;
    case "antigravity":
      return `${pathExport}; (command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash) && (agy login || agy -p "Say OK" --output-format text)`;
    case "opencode":
      return `${pathExport}; (command -v opencode >/dev/null 2>&1 || npm install -g @opencode/cli) && opencode auth login --standalone`;
  }
}

export function buildLocalInstallCommand(providerId: Exclude<LocalAgentProvider, "auto">): string | undefined {
  if (providerId !== "opencode") return undefined;
  const pathExport =
    'export PATH="$HOME/.opencode/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:$PATH"';
  return `${pathExport}; (command -v opencode >/dev/null 2>&1 || npm install -g @opencode/cli) && echo "OpenCode is ready."`;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

export function buildDockerLoginCommand(containerName: string, innerCommand: string): string {
  if (!isManagedContainerName(containerName)) {
    throw new Error("Invalid managed Docker container name.");
  }
  return `docker exec -it ${containerName} sh -lc ${shellSingleQuote(innerCommand)}`;
}

export function parseDockerCapabilitiesOutput(
  stdout: string
): Map<Exclude<LocalAgentProvider, "auto">, { available: boolean; authenticated: boolean }> {
  const result = new Map<Exclude<LocalAgentProvider, "auto">, { available: boolean; authenticated: boolean }>();
  for (const rawLine of (stdout || "").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const [id, availStr, authStr] = line.split(":");
    if (id === "claude" || id === "codex" || id === "opencode" || id === "antigravity") {
      result.set(id, {
        available: availStr === "1",
        authenticated: authStr === "1",
      });
    }
  }
  return result;
}

const PROVIDER_CREDENTIAL_ENV_VARS: Record<Exclude<LocalAgentProvider, "auto">, readonly string[]> = {
  claude: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  codex: ["OPENAI_API_KEY"],
  antigravity: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  opencode: [],
};

const DOCKER_CAPABILITIES_PROBE_SCRIPT = [
  'export PATH="$HOME/.opencode/bin:$HOME/.gemini/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"',
  'has_file() { [ -f "$1" ] && [ ! -L "$1" ] && [ -s "$1" ]; }',
  'has_valid_claude_cred() { has_file "$1" || return 1; if command -v python3 >/dev/null 2>&1; then python3 - "$1" <<"PY"\nimport json, sys, time\ntry:\n  d = json.load(open(sys.argv[1]))\nexcept Exception:\n  sys.exit(0)\noa = d.get("claudeAiOauth") if isinstance(d, dict) else None\nif not isinstance(oa, dict):\n  sys.exit(0)\nif oa.get("loginEnded"):\n  sys.exit(1)\nat = (oa.get("accessToken") or "").strip() if isinstance(oa.get("accessToken"), str) else ""\nrt = (oa.get("refreshToken") or "").strip() if isinstance(oa.get("refreshToken"), str) else ""\nif not at and not rt:\n  sys.exit(1)\nnow_ms = int(time.time() * 1000)\nexp = oa.get("expiresAt") if isinstance(oa.get("expiresAt"), (int, float)) else 0\nrexp = oa.get("refreshTokenExpiresAt") if isinstance(oa.get("refreshTokenExpiresAt"), (int, float)) else 0\naccess_expired = (not at) or (exp > 0 and exp <= now_ms)\nrefresh_valid = bool(rt) and not (rexp > 0 and rexp <= now_ms)\nsys.exit(1 if (access_expired and not refresh_valid) else 0)\nPY\n  return $?; fi; return 0; }',
  'c_avail=0; c_auth=0; if command -v claude >/dev/null 2>&1; then c_avail=1; if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] || [ -n "$ANTHROPIC_API_KEY" ] || [ -n "$ANTHROPIC_AUTH_TOKEN" ] || has_valid_claude_cred "$HOME/.claude/.credentials.json" || has_valid_claude_cred "$HOME/.claude/credentials.json" || has_valid_claude_cred "/root/.claude/.credentials.json"; then c_auth=1; fi; fi; echo "claude:$c_avail:$c_auth"',
  'x_avail=0; x_auth=0; if command -v codex >/dev/null 2>&1; then x_avail=1; if [ -n "$OPENAI_API_KEY" ] || has_file "$HOME/.codex/auth.json" || has_file "/root/.codex/auth.json"; then x_auth=1; fi; fi; echo "codex:$x_avail:$x_auth"',
  'o_avail=0; if command -v opencode >/dev/null 2>&1; then o_avail=1; fi; echo "opencode:$o_avail:$o_avail"',
  'a_avail=0; a_auth=0; if command -v agy >/dev/null 2>&1; then a_avail=1; if [ -n "$GEMINI_API_KEY" ] || [ -n "$GOOGLE_API_KEY" ] || has_file "$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified" || has_file "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" || has_file "$HOME/.gemini/oauth_creds.json" || has_file "/root/.gemini/antigravity-cli/antigravity-oauth-token-unified" || has_file "/root/.gemini/antigravity-cli/antigravity-oauth-token" || has_file "/root/.gemini/oauth_creds.json"; then a_auth=1; fi; fi; echo "antigravity:$a_avail:$a_auth"',
].join("\n");

function inspectDockerContainerCapabilities(
  containerName: string
): Promise<Map<Exclude<LocalAgentProvider, "auto">, { available: boolean; authenticated: boolean }>> {
  return new Promise((resolve) => {
    if (!isManagedContainerName(containerName)) {
      resolve(new Map());
      return;
    }
    // Never forward host API keys into capability probes; combine host env presence on the host side below.
    const execArgs = ["exec", containerName, "sh", "-c", DOCKER_CAPABILITIES_PROBE_SCRIPT];
    execFile(
      "docker",
      execArgs,
      {
        timeout: 5000,
        encoding: "utf8",
        env: { ...process.env, PATH: buildDockerPath(process.env.PATH || "") },
      },
      (err, stdout) => {
        if (err) {
          resolve(new Map());
          return;
        }
        const parsed = parseDockerCapabilitiesOutput(stdout || "");
        for (const [provider, envVars] of Object.entries(PROVIDER_CREDENTIAL_ENV_VARS) as Array<
          [Exclude<LocalAgentProvider, "auto">, readonly string[]]
        >) {
          const entry = parsed.get(provider);
          if (entry && entry.available && !entry.authenticated && envVars.some((k) => Boolean(process.env[k]))) {
            entry.authenticated = true;
          }
        }
        resolve(parsed);
      }
    );
  });
}

function defaultWhich(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const checker = process.platform === "win32" ? "where" : "which";
    execFile(
      checker,
      [cmd],
      { timeout: 3000, env: { ...process.env, PATH: buildEnrichedPath() } },
      (err) => resolve(!err)
    );
  });
}

function defaultSpawn(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv }
): ChildProcess {
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export const LOCAL_MCP_BRIDGE_SCRIPT = `"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const PROTOCOL_VERSION = "2024-11-05";

const LOCAL_BROWSER_TOOL = {
  name: "browser",
  description:
    "Control the embedded live Chromium browser in the right-hand Browser panel on this computer (with a smoothly moving visible agent mouse cursor that does not hijack the user's real OS mouse). " +
    "Actions: navigate (url), back, snapshot, find, click (target or x/y), hover (target or x/y), move_mouse (target or x/y), scroll (direction, amount, optional target or x/y), " +
    "type (target, text, submit), select_option (target, values), press_key (key), drag (startTarget, endTarget), wait (time), screenshot, evaluate (function), console, network, tabs, close.",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "navigate", "back", "snapshot", "find", "click", "hover", "move_mouse", "scroll",
          "type", "select_option", "press_key", "drag", "wait", "screenshot",
          "evaluate", "console", "network", "tabs", "close",
        ],
      },
      url: { type: "string" },
      target: { type: "string" },
      element: { type: "string" },
      text: { type: "string" },
      regex: { type: "string" },
      key: { type: "string" },
      values: { type: "array", items: { type: "string" } },
      time: { type: "number" },
      function: { type: "string" },
      x: { type: "integer" },
      y: { type: "integer" },
      to_x: { type: "integer" },
      to_y: { type: "integer" },
      direction: { type: "string", enum: ["up", "down", "left", "right"], default: "down" },
      amount: { type: "integer", minimum: 1, maximum: 100, default: 5 },
      animate: { type: "boolean", default: true },
      doubleClick: { type: "boolean" },
      button: { type: "string", enum: ["left", "middle", "right"] },
      submit: { type: "boolean" },
      fullPage: { type: "boolean" },
      type: { type: "string" },
      startTarget: { type: "string" },
      endTarget: { type: "string" },
    },
    required: ["action"],
  },
};

const LOCAL_WORKTREE_TOOLS = [
  {
    name: "worktree_list",
    description: "List the repository's main checkout and all linked Git worktrees (path, branch, dirty_count).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "worktree_create",
    description: "Create a managed isolated Git worktree for this repository on a new or existing branch and switch UI panels to it. Prefer this over raw git worktree add.",
    inputSchema: {
      type: "object",
      properties: {
        branch: { type: "string", description: "Git branch name for the worktree." },
        base_branch: { type: "string", description: "Optional base branch to branch from." },
        name: { type: "string", description: "Optional short folder slug." },
        create_branch: { type: "boolean", description: "Create the branch if missing (default true)." },
        switch: { type: "boolean", description: "Switch active UI checkout to the new worktree (default true)." },
      },
      required: ["branch"],
    },
  },
  {
    name: "worktree_switch",
    description: "Switch the active UI checkout to an existing worktree path, or '' for main.",
    inputSchema: {
      type: "object",
      properties: {
        worktree_path: { type: "string", description: "Worktree path from worktree_list, or '' for main." },
      },
      required: ["worktree_path"],
    },
  },
  {
    name: "worktree_remove",
    description: "Remove a linked Git worktree (cannot remove main).",
    inputSchema: {
      type: "object",
      properties: {
        worktree_path: { type: "string", description: "Exact path of the linked worktree to remove." },
        force: { type: "boolean", description: "Force removal even if dirty (default false)." },
      },
      required: ["worktree_path"],
    },
  },
];

function gitRun(cwd, args) {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function listLocalWorktrees(cwd) {
  const top = gitRun(cwd, ["rev-parse", "--show-toplevel"]).trim();
  try { gitRun(top, ["worktree", "prune"]); } catch {}
  const raw = gitRun(top, ["worktree", "list", "--porcelain"]);
  const entries = [];
  let cur = {};
  const flush = () => {
    if (cur.worktree) {
      const wtPath = path.resolve(cur.worktree);
      const ref = cur.branch || "";
      const branch = ref ? ref.replace(/^refs\\/heads\\//, "") : "Detached HEAD";
      let dirty = 0;
      try {
        dirty = gitRun(wtPath, ["status", "--porcelain=v1", "--untracked-files=all"]).split(/\\r?\\n/).filter((l) => l.trim()).length;
      } catch {}
      entries.push({
        path: wtPath.replace(/\\\\/g, "/"),
        name: path.basename(wtPath) || branch,
        branch,
        head: String(cur.HEAD || "").slice(0, 7),
        is_main: entries.length === 0,
        dirty_count: dirty,
      });
    }
    cur = {};
  };
  for (const line of raw.split(/\\r?\\n/)) {
    if (!line.trim()) { flush(); continue; }
    const idx = line.indexOf(" ");
    if (idx === -1) cur[line.trim()] = true;
    else cur[line.slice(0, idx)] = line.slice(idx + 1).trim();
  }
  flush();
  return { mainPath: entries[0] ? entries[0].path : top.replace(/\\\\/g, "/"), worktrees: entries };
}

function handleLocalWorktreeTool(name, args) {
  try {
    const cwd = process.cwd();
    if (name === "worktree_list") {
      const listed = listLocalWorktrees(cwd);
      return { status: "ok", repository_path: listed.mainPath, worktrees: listed.worktrees };
    }
    if (name === "worktree_create") {
      const branch = String(args.branch || "").trim();
      if (!branch || branch.startsWith("-") || branch.includes("..") || /[\\x00-\\x1f\\x7f\\s~^:?*[\\]\\\\]/.test(branch)) return { error: "Invalid branch name." };
      const base = String(args.base_branch || "").trim();
      if (base && (base.startsWith("-") || base.includes("..") || /[\\x00-\\x1f\\x7f\\s~^:?*[\\]\\\\]/.test(base))) return { error: "Invalid base_branch." };
      const createNew = args.create_branch !== false;
      const listed = listLocalWorktrees(cwd);
      const mainAbs = path.resolve(listed.mainPath);
      const slug = (String(args.name || branch).trim().replace(/\\//g, "-").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").toLowerCase().slice(0, 60)) || "worktree";
      const hash8 = crypto.createHash("sha1").update(listed.mainPath).digest("hex").slice(0, 8);
      const ns = (path.basename(mainAbs).replace(/[^A-Za-z0-9._-]+/g, "-").toLowerCase().slice(0, 40) || "repo") + "-" + hash8;
      const baseDir = path.join(path.dirname(mainAbs), ".neuronrunner-worktrees", ns);
      let target = path.join(baseDir, slug);
      let suffix = 2;
      while (!args.name && fs.existsSync(target) && suffix < 100) target = path.join(baseDir, slug + "-" + suffix++);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const locals = new Set(gitRun(mainAbs, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean));
      const remotes = new Set(gitRun(mainAbs, ["for-each-ref", "--format=%(refname:short)", "refs/remotes"]).split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean));
      let cmd;
      if (locals.has(branch)) {
        cmd = ["worktree", "add", target, branch];
      } else if (!createNew && remotes.has("origin/" + branch)) {
        cmd = ["worktree", "add", "--track", "-b", branch, target, "origin/" + branch];
      } else if (!createNew) {
        return { error: "Branch not found. Set create_branch=true to create a new branch." };
      } else {
        cmd = base ? ["worktree", "add", "-b", branch, target, base] : ["worktree", "add", "-b", branch, target];
      }
      gitRun(mainAbs, cmd);
      const after = listLocalWorktrees(mainAbs);
      const norm = target.replace(/\\\\/g, "/");
      const created = after.worktrees.find((w) => w.path === norm);
      return {
        status: "ok",
        switched: args.switch !== false,
        worktree_path: norm,
        worktree_name: (created && created.name) || slug,
        branch: (created && created.branch) || branch,
        active_worktree_path: args.switch !== false ? norm : "",
        worktrees: after.worktrees,
      };
    }
    if (name === "worktree_switch") {
      const wtPath = String(args.worktree_path || "").trim().replace(/\\/+$/, "");
      const listed = listLocalWorktrees(cwd);
      if (!wtPath || wtPath === listed.mainPath) {
        return { status: "ok", worktree_path: "", worktree_name: "", branch: (listed.worktrees[0] && listed.worktrees[0].branch) || "", is_main: true, active_worktree_path: "" };
      }
      const match = listed.worktrees.find((w) => w.path.replace(/\\/+$/, "") === wtPath);
      if (!match) return { error: "Worktree not found for this repository." };
      return { status: "ok", worktree_path: match.path, worktree_name: match.name, branch: match.branch, is_main: match.is_main, active_worktree_path: match.is_main ? "" : match.path };
    }
    if (name === "worktree_remove") {
      const wtPath = String(args.worktree_path || "").trim().replace(/\\/+$/, "");
      const listed = listLocalWorktrees(cwd);
      const match = listed.worktrees.find((w) => w.path.replace(/\\/+$/, "") === wtPath);
      if (!match) return { error: "Worktree not found for this repository." };
      if (match.is_main) return { error: "Cannot remove main checkout." };
      const cmd = args.force ? ["worktree", "remove", "--force", match.path] : ["worktree", "remove", match.path];
      gitRun(path.resolve(listed.mainPath), cmd);
      const after = listLocalWorktrees(path.resolve(listed.mainPath));
      return { status: "ok", removed_worktree_path: match.path, active_worktree_path: "", worktrees: after.worktrees };
    }
  } catch (err) {
    return { error: (err && err.stderr ? String(err.stderr).trim() : "") || (err && err.message ? err.message : String(err)) };
  }
  return null;
}

function loadConfig() {
  let url = (process.env.NR_MCP_BRIDGE_URL || "").trim();
  let token = (process.env.NR_MCP_BRIDGE_TOKEN || "").trim();
  let browserUrl = (process.env.NR_LOCAL_BROWSER_URL || "").trim();
  let browserToken = (process.env.NR_LOCAL_BROWSER_TOKEN || "").trim();
  const idx = process.argv.indexOf("--config");
  if (idx >= 0 && process.argv[idx + 1]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[idx + 1], "utf8"));
      if (parsed && typeof parsed.url === "string" && parsed.url.trim()) url = parsed.url.trim();
      if (parsed && typeof parsed.token === "string" && parsed.token.trim()) token = parsed.token.trim();
      if (parsed && typeof parsed.browserUrl === "string" && parsed.browserUrl.trim()) browserUrl = parsed.browserUrl.trim();
      if (parsed && typeof parsed.browserToken === "string" && parsed.browserToken.trim()) browserToken = parsed.browserToken.trim();
    } catch {}
  }
  return { url, token, browserUrl, browserToken };
}

const CFG = loadConfig();

async function localBrowserCall(args) {
  if (!CFG.browserUrl || !CFG.browserToken) return { error: "Local embedded browser is not available." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const resp = await fetch(CFG.browserUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + CFG.browserToken,
      },
      body: JSON.stringify({ action: args && args.action, arguments: args || {} }),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) return { error: "Local browser HTTP " + resp.status + ": " + text.slice(0, 400) };
    return text ? JSON.parse(text) : {};
  } catch (err) {
    return { error: "Local browser request failed: " + (err && err.message ? err.message : String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

async function bridgeCall(payload) {
  if (!CFG.url || !CFG.token) return { error: "NeuronRunner MCP bridge is not configured." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  try {
    const resp = await fetch(CFG.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + CFG.token,
        "User-Agent": "NeuronRunner-Local-MCP/1.0",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) return { error: "Bridge HTTP " + resp.status + ": " + text.slice(0, 500) };
    return text ? JSON.parse(text) : {};
  } catch (err) {
    return { error: "Bridge request failed: " + (err && err.message ? err.message : String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

function writeMessage(msg, framed) {
  const raw = Buffer.from(JSON.stringify(msg), "utf8");
  if (framed) {
    process.stdout.write(Buffer.from("Content-Length: " + raw.length + "\\r\\n\\r\\n", "ascii"));
    process.stdout.write(raw);
  } else {
    process.stdout.write(Buffer.concat([raw, Buffer.from("\\n", "utf8")]));
  }
}

async function handle(msg) {
  const method = msg && msg.method;
  const id = msg && msg.id;
  const params = (msg && msg.params && typeof msg.params === "object") ? msg.params : {};
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "neuronrunner", version: "1.0.0" },
      },
    };
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") {
    let remoteTools = [];
    if (CFG.url && CFG.token) {
      const data = await bridgeCall({ action: "list" });
      remoteTools = (data && Array.isArray(data.tools))
        ? data.tools.filter((t) => t && t.name !== "browser")
        : [];
    }
    const localTools = CFG.browserUrl && CFG.browserToken
      ? [LOCAL_BROWSER_TOOL, ...LOCAL_WORKTREE_TOOLS]
      : [...LOCAL_WORKTREE_TOOLS];
    const seen = new Set(remoteTools.map((t) => t && t.name));
    const tools = [...remoteTools, ...localTools.filter((t) => !seen.has(t.name))];
    return { jsonrpc: "2.0", id, result: { tools } };
  }
  if (method === "tools/call") {
    const name = String(params.name || "").trim();
    const args = (params.arguments && typeof params.arguments === "object") ? params.arguments : {};
    let result;
    if (name === "browser" && CFG.browserUrl && CFG.browserToken) {
      result = await localBrowserCall(args);
    } else if (name === "worktree_list" || name === "worktree_create" || name === "worktree_switch" || name === "worktree_remove") {
      result = handleLocalWorktreeTool(name, args);
    } else {
      const data = await bridgeCall({ action: "call", name, arguments: args });
      result = (data && Object.prototype.hasOwnProperty.call(data, "result")) ? data.result : data;
    }
    const isError = Boolean(result && typeof result === "object" && result.error);
    const content = [];
    let imageBlock = null;
    if (result && typeof result === "object" && typeof result.image_url === "string" && result.image_url.startsWith("data:") && result.image_url.includes(";base64,")) {
      const parts = result.image_url.split(";base64,");
      const mimeType = parts[0].slice(5) || "image/png";
      const b64 = parts[1] || "";
      if (b64) {
        imageBlock = { type: "image", data: b64, mimeType };
        const copy = { ...result };
        delete copy.image_url;
        result = copy;
      }
    }
    content.push({ type: "text", text: JSON.stringify(result) });
    if (imageBlock) content.push(imageBlock);
    return {
      jsonrpc: "2.0",
      id,
      result: {
        content,
        isError,
      },
    };
  }
  if (id === undefined || id === null) return null;
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } };
}

let buffer = Buffer.alloc(0);
let chain = Promise.resolve();

function processBuffer() {
  while (buffer.length > 0) {
    const startTrimmed = buffer.toString("ascii", 0, Math.min(buffer.length, 64)).replace(/^(?:\\r?\\n)+/, "");
    if (!startTrimmed) {
      buffer = Buffer.alloc(0);
      return;
    }
    const trimmedOffset = buffer.toString("ascii", 0, Math.min(buffer.length, 64)).length - startTrimmed.length;
    if (trimmedOffset > 0) {
      buffer = buffer.slice(trimmedOffset);
    }
    if (/^[a-z0-9-]+:\\s*/i.test(startTrimmed) && !startTrimmed.startsWith("{") && !startTrimmed.startsWith("[")) {
      const sepIdx = buffer.indexOf("\\r\\n\\r\\n");
      if (sepIdx === -1) return;
      const header = buffer.slice(0, sepIdx).toString("ascii");
      const match = /(?:^|\\r\\n)content-length:\\s*(\\d+)/i.exec(header);
      if (!match) {
        buffer = buffer.slice(sepIdx + 4);
        continue;
      }
      const len = Number(match[1]);
      const bodyStart = sepIdx + 4;
      if (buffer.length < bodyStart + len) return;
      const body = buffer.slice(bodyStart, bodyStart + len).toString("utf8");
      buffer = buffer.slice(bodyStart + len);
      try {
        const msg = JSON.parse(body);
        chain = chain.then(async () => {
          const reply = await handle(msg);
          if (reply !== null) writeMessage(reply, true);
        }).catch(() => {});
      } catch {}
    } else {
      const nlIdx = buffer.indexOf("\\n");
      if (nlIdx === -1) return;
      const line = buffer.slice(0, nlIdx).toString("utf8").trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        chain = chain.then(async () => {
          const reply = await handle(msg);
          if (reply !== null) writeMessage(reply, false);
        }).catch(() => {});
      } catch {}
    }
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
  processBuffer();
});
process.stdin.resume();
`;

export const DOCKER_MCP_BRIDGE_SCRIPT = `#!/usr/bin/env python3
"""Stdio MCP server bridging NeuronRunner tools into a Local Docker container."""
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

PROTOCOL_VERSION = "2024-11-05"

DOCKER_LOCAL_COMPUTER_TOOLS = [
    {
        "name": "desktop",
        "description": (
            "Control the live Linux desktop (DISPLAY :1, with virtual audio sink nr_speaker) inside this Docker container. "
            "Starts the desktop automatically if not running. Supports screenshot, click, double_click, right_click, "
            "move_mouse, drag, scroll, press, write, launch, wait, screen_size, resize, start_recording, stop_recording. "
            "Mouse actions glide visibly and smoothly on screen by default, and visual actions return a screenshot."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "screenshot", "click", "double_click", "right_click",
                        "move_mouse", "drag", "scroll", "press", "write",
                        "launch", "wait", "screen_size", "resize",
                        "start_recording", "stop_recording",
                    ],
                },
                "x": {"type": "integer"},
                "y": {"type": "integer"},
                "to_x": {"type": "integer"},
                "to_y": {"type": "integer"},
                "width": {"type": "integer"},
                "height": {"type": "integer"},
                "button": {"type": "string", "enum": ["left", "middle", "right"], "default": "left"},
                "count": {"type": "integer", "minimum": 1, "maximum": 3, "default": 1},
                "direction": {"type": "string", "enum": ["up", "down", "left", "right"], "default": "down"},
                "amount": {"type": "integer", "minimum": 1, "maximum": 100, "default": 3},
                "key": {"type": "string"},
                "keys": {"type": "array", "items": {"type": "string"}},
                "text": {"type": "string"},
                "press_enter": {"type": "boolean", "default": False},
                "command": {"type": "string"},
                "path": {"type": "string"},
                "fps": {"type": "integer", "minimum": 1, "maximum": 60, "default": 30},
                "wait_ms": {"type": "integer", "minimum": 50, "maximum": 15000},
                "include_screenshot": {"type": "boolean", "default": True},
                "animate": {"type": "boolean", "default": True},
            },
            "required": ["action"],
        },
    },
    {
        "name": "browser",
        "description": (
            "Control the built-in Playwright browser inside this Docker container (runs visibly in Chrome on DISPLAY :1 with a smooth visible mouse cursor). "
            "Actions: navigate (url), back, snapshot, find, click, hover, move_mouse, scroll, type, fill_form, select_option, "
            "press_key, wait, screenshot, console, network, network_request, evaluate, tabs, close, resize, upload, handle_dialog, drag, drop, emulate_media."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "navigate", "back", "snapshot", "find", "click", "hover", "move_mouse", "scroll",
                        "type", "fill_form", "select_option", "press_key", "wait", "screenshot",
                        "console", "network", "network_request", "evaluate", "tabs", "close",
                        "resize", "upload", "handle_dialog", "drag", "drop", "emulate_media",
                    ],
                },
                "url": {"type": "string"},
                "target": {"type": "string"},
                "element": {"type": "string"},
                "text": {"type": "string"},
                "textGone": {"type": "string"},
                "regex": {"type": "string"},
                "fields": {"type": "array", "items": {"type": "object"}},
                "key": {"type": "string"},
                "values": {"type": "array", "items": {"type": "string"}},
                "time": {"type": "number"},
                "filename": {"type": "string"},
                "function": {"type": "string"},
                "index": {"type": "number"},
                "part": {"type": "string"},
                "tab_action": {"type": "string", "enum": ["list", "new", "close", "select"]},
                "width": {"type": "number"},
                "height": {"type": "number"},
                "x": {"type": "integer"},
                "y": {"type": "integer"},
                "direction": {"type": "string", "enum": ["up", "down", "left", "right"], "default": "down"},
                "amount": {"type": "integer", "minimum": 1, "maximum": 100, "default": 5},
                "animate": {"type": "boolean", "default": True},
                "fullPage": {"type": "boolean"},
                "scale": {"type": "string"},
                "type": {"type": "string"},
                "depth": {"type": "number"},
                "boxes": {"type": "boolean"},
                "static": {"type": "boolean"},
                "filter": {"type": "string"},
                "all": {"type": "boolean"},
                "level": {"type": "string"},
                "paths": {"type": "array", "items": {"type": "string"}},
                "accept": {"type": "boolean"},
                "promptText": {"type": "string"},
                "doubleClick": {"type": "boolean"},
                "button": {"type": "string"},
                "modifiers": {"type": "array", "items": {"type": "string"}},
                "submit": {"type": "boolean"},
                "slowly": {"type": "boolean"},
                "startTarget": {"type": "string"},
                "startElement": {"type": "string"},
                "endTarget": {"type": "string"},
                "endElement": {"type": "string"},
                "data": {"type": "object"},
                "colorScheme": {"type": "string"},
                "reducedMotion": {"type": "string"},
                "forcedColors": {"type": "string"},
                "contrast": {"type": "string"},
                "media": {"type": "string"},
            },
            "required": ["action"],
        },
    },
]

_BROWSER_ACTION_TOOL = {
    "navigate": "browser_navigate", "back": "browser_navigate_back", "snapshot": "browser_snapshot",
    "find": "browser_find", "click": "browser_click", "hover": "browser_hover",
    "move_mouse": "browser_move_mouse", "scroll": "browser_scroll", "type": "browser_type",
    "fill_form": "browser_fill_form", "select_option": "browser_select_option", "press_key": "browser_press_key",
    "wait": "browser_wait_for", "screenshot": "browser_take_screenshot", "console": "browser_console_messages",
    "network": "browser_network_requests", "network_request": "browser_network_request",
    "evaluate": "browser_evaluate", "tabs": "browser_tabs", "close": "browser_close",
    "resize": "browser_resize", "upload": "browser_file_upload", "handle_dialog": "browser_handle_dialog",
    "drag": "browser_drag", "drop": "browser_drop", "emulate_media": "browser_emulate_media",
}

def _find_guest_script(filename):
    for base in ("/tmp/nr-guest-tools", "/var/lib/neuronrunner"):
        cand = os.path.join(base, filename)
        if os.path.isfile(cand):
            return cand
    return None

def _handle_docker_desktop_tool(args):
    import contextlib, importlib.util
    path = _find_guest_script("file_tools.py")
    if not path:
        return {"error": "Desktop tool helper (file_tools.py) is not available in this container."}
    spec = importlib.util.spec_from_file_location("nr_docker_file_tools", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if not os.environ.get("WORKSPACE_ROOT"):
        os.environ["WORKSPACE_ROOT"] = os.getcwd() or "/workspace"
    with contextlib.redirect_stdout(sys.stderr):
        return mod.desktop_control(**(args or {}))

def _handle_docker_browser_tool(args):
    action = str((args or {}).get("action") or "").strip()
    tool_name = _BROWSER_ACTION_TOOL.get(action)
    if not tool_name:
        return {"error": f"Unknown browser action: {action or '(missing)'}"}
    if not os.path.exists("/tmp/.X11-unix/X1"):
        for sup in ("/usr/local/bin/neuronrunner-desktop.py", "/usr/local/bin/start-desktop.sh"):
            if os.path.isfile(sup):
                cmd = [sys.executable, sup, "--ensure"] if sup.endswith(".py") else [sup]
                subprocess.run(cmd, capture_output=True, timeout=25, check=False)
                break
        import time as _time
        _deadline = _time.monotonic() + 10.0
        while not os.path.exists("/tmp/.X11-unix/X1") and _time.monotonic() < _deadline:
            _time.sleep(0.2)
    parts = []
    for fname in ("cdp_cursor_bridge.py", "playwright_guest.py", "stdio_guest.py"):
        fpath = _find_guest_script(fname)
        if not fpath:
            return {"error": f"Browser helper {fname} is missing in this container."}
        with open(fpath, "r", encoding="utf-8") as fh:
            parts.append(fh.read())
    payload = {k: v for k, v in (args or {}).items() if k not in ("action", "tab_action") and v is not None}
    if action == "tabs" and (args or {}).get("tab_action"):
        payload["action"] = args["tab_action"]
    if action == "scroll":
        payload.setdefault("direction", "down")
        payload.setdefault("amount", 5)
    elif action == "console":
        payload.setdefault("level", "info")
    elif action == "network":
        payload.setdefault("static", False)
    elif action == "screenshot":
        payload.setdefault("scale", "css")
    req = {
        "command": "npx -y @playwright/mcp@0.0.82",
        "env": {},
        "timeout": 60,
        "startup_timeout": 120,
        "tool_name": tool_name,
        "arguments": payload,
    }
    if action == "screenshot":
        req["structured_images"] = True
    proc = subprocess.run(
        [sys.executable, "-I", "-u", "-c", "\\n".join(parts), json.dumps(req)],
        capture_output=True, text=True, timeout=185,
    )
    if proc.returncode != 0:
        return {"error": (proc.stderr or proc.stdout or "Browser tool failed")[:1000]}
    try:
        parsed = json.loads(proc.stdout.strip())
    except Exception:
        return {"error": "Browser helper returned invalid JSON."}
    if parsed.get("error"):
        return {"error": parsed["error"]}
    res = parsed.get("result")
    if isinstance(res, dict) and res.get("image_url"):
        return {"status": "ok", "action": action, "result": res.get("text", ""), "image_url": res["image_url"], "mime": res.get("mime", "image/png")}
    return {"status": "ok", "action": action, "result": res}

DOCKER_WORKTREE_TOOLS = [
    {
        "name": "worktree_list",
        "description": "List the repository's main checkout and all linked Git worktrees inside this container.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "worktree_create",
        "description": "Create a managed isolated Git worktree under /workspace/.worktrees for this project and switch UI panels to it. Prefer this over raw git worktree add.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "branch": {"type": "string", "description": "Git branch name for the worktree."},
                "base_branch": {"type": "string", "description": "Optional base branch."},
                "name": {"type": "string", "description": "Optional short folder slug."},
                "create_branch": {"type": "boolean", "description": "Create the branch if missing (default true)."},
                "switch": {"type": "boolean", "description": "Switch UI panels to the new worktree (default true)."},
            },
            "required": ["branch"],
        },
    },
    {
        "name": "worktree_switch",
        "description": "Switch the active UI checkout to an existing worktree path, or '' for main.",
        "inputSchema": {
            "type": "object",
            "properties": {"worktree_path": {"type": "string"}},
            "required": ["worktree_path"],
        },
    },
    {
        "name": "worktree_remove",
        "description": "Remove a linked Git worktree (cannot remove main).",
        "inputSchema": {
            "type": "object",
            "properties": {"worktree_path": {"type": "string"}, "force": {"type": "boolean"}},
            "required": ["worktree_path"],
        },
    },
]

def _git(cwd, *args):
    res = subprocess.run(["git", "-c", "core.quotepath=false", *args], cwd=cwd, capture_output=True, text=True, timeout=60, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    if res.returncode != 0:
        raise RuntimeError((res.stderr or res.stdout or "git command failed").strip())
    return res.stdout

def _list_docker_worktrees(cwd):
    top = _git(cwd, "rev-parse", "--show-toplevel").strip()
    try:
        _git(top, "worktree", "prune")
    except Exception:
        pass
    raw = _git(top, "worktree", "list", "--porcelain")
    entries = []
    cur = {}
    def flush():
        nonlocal cur
        if cur.get("worktree"):
            wt = cur["worktree"]
            ref = cur.get("branch") or ""
            branch = ref.removeprefix("refs/heads/") if ref else "Detached HEAD"
            dirty = 0
            try:
                dirty = sum(1 for ln in _git(wt, "status", "--porcelain=v1", "--untracked-files=all").splitlines() if ln.strip())
            except Exception:
                pass
            entries.append({
                "path": wt,
                "name": os.path.basename(wt) or branch,
                "branch": branch,
                "head": str(cur.get("HEAD") or "")[:7],
                "is_main": len(entries) == 0,
                "dirty_count": dirty,
            })
        cur = {}
    for ln in raw.splitlines():
        if not ln.strip():
            flush()
            continue
        k, sep, v = ln.partition(" ")
        cur[k] = v.strip() if sep else True
    flush()
    return (entries[0]["path"] if entries else top), entries

def _handle_docker_worktree_tool(name, args):
    try:
        cwd = os.getcwd()
        if name == "worktree_list":
            main_path, wts = _list_docker_worktrees(cwd)
            return {"status": "ok", "repository_path": main_path, "worktrees": wts}
        if name == "worktree_create":
            branch = str(args.get("branch") or "").strip()
            if not branch or branch.startswith("-") or ".." in branch or re.search(r"[\\x00-\\x1f\\x7f\\s~^:?*[\\]\\\\]", branch):
                return {"error": "Invalid branch name."}
            base = str(args.get("base_branch") or "").strip()
            if base and (base.startswith("-") or ".." in base or re.search(r"[\\x00-\\x1f\\x7f\\s~^:?*[\\]\\\\]", base)):
                return {"error": "Invalid base_branch."}
            create_new = args.get("create_branch", True) is not False
            main_path, wts = _list_docker_worktrees(cwd)
            slug = re.sub(r"[^A-Za-z0-9._-]+", "-", str(args.get("name") or branch).strip().replace("/", "-")).strip(".-").lower()[:60] or "worktree"
            h8 = hashlib.sha1(main_path.encode()).hexdigest()[:8]
            ns = (re.sub(r"[^A-Za-z0-9._-]+", "-", os.path.basename(main_path)).strip(".-").lower()[:40] or "repo") + "-" + h8
            target = f"/workspace/.worktrees/{ns}/{slug}"
            existing = {w["path"] for w in wts}
            if not args.get("name"):
                i = 2
                while (target in existing or os.path.exists(target)) and i < 100:
                    target = f"/workspace/.worktrees/{ns}/{slug}-{i}"
                    i += 1
            os.makedirs(os.path.dirname(target), exist_ok=True)
            locals_set = {ln.strip() for ln in _git(main_path, "for-each-ref", "--format=%(refname:short)", "refs/heads").splitlines() if ln.strip()}
            remotes_set = {ln.strip() for ln in _git(main_path, "for-each-ref", "--format=%(refname:short)", "refs/remotes").splitlines() if ln.strip()}
            if branch in locals_set:
                _git(main_path, "worktree", "add", target, branch)
            elif not create_new and f"origin/{branch}" in remotes_set:
                _git(main_path, "worktree", "add", "--track", "-b", branch, target, f"origin/{branch}")
            elif not create_new:
                return {"error": "Branch not found. Set create_branch=true to create a new branch."}
            elif base:
                _git(main_path, "worktree", "add", "-b", branch, target, base)
            else:
                _git(main_path, "worktree", "add", "-b", branch, target)
            _, after = _list_docker_worktrees(main_path)
            created = next((w for w in after if w["path"] == target), None)
            switched = args.get("switch", True) is not False
            return {
                "status": "ok",
                "switched": switched,
                "worktree_path": target,
                "worktree_name": (created or {}).get("name") or slug,
                "branch": (created or {}).get("branch") or branch,
                "active_worktree_path": target if switched else "",
                "worktrees": after,
            }
        if name == "worktree_switch":
            wt_path = str(args.get("worktree_path") or "").strip().rstrip("/")
            main_path, wts = _list_docker_worktrees(cwd)
            if not wt_path or wt_path == main_path:
                return {"status": "ok", "worktree_path": "", "worktree_name": "", "branch": (wts[0]["branch"] if wts else ""), "is_main": True, "active_worktree_path": ""}
            match = next((w for w in wts if w["path"].rstrip("/") == wt_path), None)
            if not match:
                return {"error": "Worktree not found for this repository."}
            return {"status": "ok", "worktree_path": match["path"], "worktree_name": match["name"], "branch": match["branch"], "is_main": match["is_main"], "active_worktree_path": "" if match["is_main"] else match["path"]}
        if name == "worktree_remove":
            wt_path = str(args.get("worktree_path") or "").strip().rstrip("/")
            main_path, wts = _list_docker_worktrees(cwd)
            match = next((w for w in wts if w["path"].rstrip("/") == wt_path), None)
            if not match:
                return {"error": "Worktree not found for this repository."}
            if match["is_main"]:
                return {"error": "Cannot remove main checkout."}
            if args.get("force"):
                _git(main_path, "worktree", "remove", "--force", match["path"])
            else:
                _git(main_path, "worktree", "remove", match["path"])
            _, after = _list_docker_worktrees(main_path)
            return {"status": "ok", "removed_worktree_path": match["path"], "active_worktree_path": "", "worktrees": after}
    except Exception as exc:
        return {"error": str(exc)}
    return None

def _load_config():
    url = (os.environ.get("NR_MCP_BRIDGE_URL") or "").strip()
    token = (os.environ.get("NR_MCP_BRIDGE_TOKEN") or "").strip()
    if "--config" in sys.argv:
        idx = sys.argv.index("--config")
        if idx + 1 < len(sys.argv):
            try:
                with open(sys.argv[idx + 1], "r", encoding="utf-8") as fh:
                    parsed = json.load(fh)
                if isinstance(parsed, dict):
                    if isinstance(parsed.get("url"), str) and parsed["url"].strip():
                        url = parsed["url"].strip()
                    if isinstance(parsed.get("token"), str) and parsed["token"].strip():
                        token = parsed["token"].strip()
            except Exception:
                pass
    return url, token

BRIDGE_URL, BRIDGE_TOKEN = _load_config()

def _bridge_call(payload):
    if not BRIDGE_URL or not BRIDGE_TOKEN:
        return {"error": "NeuronRunner MCP bridge is not configured."}
    req = urllib.request.Request(
        BRIDGE_URL,
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {BRIDGE_TOKEN}",
            "User-Agent": "NeuronRunner-Local-Docker-MCP/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            detail = exc.read().decode("utf-8", "replace")
        except Exception:
            detail = str(exc)
        return {"error": f"Bridge HTTP {exc.code}: {detail[:500]}"}
    except Exception as exc:
        return {"error": f"Bridge request failed: {exc}"}

def _write_message(msg, framed=False):
    raw = json.dumps(msg, ensure_ascii=False).encode("utf-8")
    if framed:
        sys.stdout.buffer.write(f"Content-Length: {len(raw)}\\r\\n\\r\\n".encode("ascii") + raw)
    else:
        sys.stdout.buffer.write(raw + b"\\n")
    sys.stdout.buffer.flush()

def _read_message():
    line = sys.stdin.buffer.readline()
    if not line:
        return None, False
    stripped = line.strip()
    if not stripped:
        return {}, False
    if stripped.lower().startswith(b"content-length:"):
        length = int(stripped.split(b":", 1)[1].strip())
        while True:
            hdr = sys.stdin.buffer.readline()
            if not hdr or hdr in (b"\\r\\n", b"\\n"):
                break
        body = sys.stdin.buffer.read(length)
        return json.loads(body.decode("utf-8")), True
    return json.loads(stripped.decode("utf-8")), False

def _handle(msg):
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params") or {}
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": params.get("protocolVersion") or PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "neuronrunner", "version": "1.0.0"},
            },
        }
    if method in ("notifications/initialized", "notifications/cancelled"):
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}
    if method == "tools/list":
        remote_tools = []
        if BRIDGE_URL and BRIDGE_TOKEN:
            data = _bridge_call({"action": "list"})
            if isinstance(data, dict) and isinstance(data.get("tools"), list):
                remote_tools = [t for t in data["tools"] if isinstance(t, dict) and t.get("name") not in ("desktop", "browser")]
        local_tools = [*DOCKER_LOCAL_COMPUTER_TOOLS, *DOCKER_WORKTREE_TOOLS]
        seen = {t.get("name") for t in remote_tools if isinstance(t, dict)}
        tools = [*remote_tools, *[t for t in local_tools if t["name"] not in seen]]
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": tools}}
    if method == "tools/call":
        name = str(params.get("name") or "").strip()
        arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        if name == "desktop":
            result = _handle_docker_desktop_tool(arguments)
        elif name == "browser":
            result = _handle_docker_browser_tool(arguments)
        elif name in ("worktree_list", "worktree_create", "worktree_switch", "worktree_remove"):
            result = _handle_docker_worktree_tool(name, arguments)
        else:
            data = _bridge_call({"action": "call", "name": name, "arguments": arguments})
            result = data.get("result") if isinstance(data, dict) and "result" in data else data
        is_error = bool(isinstance(result, dict) and result.get("error"))
        content = []
        image_block = None
        if isinstance(result, dict):
            image_url = result.get("image_url")
            if isinstance(image_url, str) and image_url.startswith("data:") and ";base64," in image_url:
                header, b64_data = image_url.split(";base64,", 1)
                if b64_data:
                    image_block = {"type": "image", "data": b64_data, "mimeType": header[5:] or "image/png"}
                    result = {k: v for k, v in result.items() if k != "image_url"}
        content.append({"type": "text", "text": json.dumps(result, ensure_ascii=False)})
        if image_block is not None:
            content.append(image_block)
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "content": content,
                "isError": is_error,
            },
        }
    if msg_id is None:
        return None
    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}

def main():
    while True:
        try:
            msg, framed = _read_message()
        except Exception:
            continue
        if msg is None:
            break
        if not msg:
            continue
        reply = _handle(msg)
        if reply is not None:
            _write_message(reply, framed=framed)

if __name__ == "__main__":
    main()
`;

export function resolveBridgeUrlForTarget(apiUrl: string, targetKind: LocalAgentTarget["kind"]): string {
  const normalized = apiUrl.trim().replace(/\/+$/, "");
  const full = `${normalized}/tools/byos-mcp/`;
  if (targetKind !== "docker") return full;
  try {
    const parsed = new URL(full);
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      parsed.hostname = "host.docker.internal";
      return parsed.toString();
    }
  } catch {
    // Keep original URL if unparseable
  }
  return full;
}

export function normalizeLocalToolName(name: string): string {
  const trimmed = String(name || "").trim();
  const lower = trimmed.toLowerCase();
  for (const prefix of [
    "mcp__neuronrunner__",
    "neuronrunner__",
    "mcp_neuronrunner_",
    "neuronrunner_",
    "neuronrunner:",
    "neuronrunner/",
  ]) {
    if (lower.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  return trimmed;
}

export function parseCliStreamLine(line: string, provider: string, onUsage?: (tokens: number) => void): ParsedCliLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, any>;
      const tokens = contextTokens(provider, obj);
      if (tokens) onUsage?.(tokens);
      const ids = provider === "antigravity"
        ? [obj.conversation_id, obj.conversationId, obj.init?.conversation_id, obj.result?.conversation_id,
           obj.step_update?.conversation_id, obj.init?.session_id, obj.result?.session_id, obj.sessionId, obj.session_id]
        : [obj.thread_id, obj.session_id, obj.sessionID, obj.conversation_id, obj.part?.sessionID, obj.part?.session_id];
      const sessionId = ids.find(id => typeof id === "string" && SESSION_ID.test(id));
      if (provider === "codex" || provider === "antigravity") {
        const result = obj.event === "result" ? obj.result : undefined;
        const failed = obj.type === "turn.failed" || obj.type === "error" || obj.event === "error" ||
          result?.error || /^(error|failed|cancelled|canceled)$/i.test(result?.status);
        if (failed) {
          const error = obj.error ?? result?.error;
          const message = error?.message || error?.data?.message || (typeof error === "string" && error) ||
            obj.message || result?.message || result?.response || `${provider} CLI failed`;
          return { failure: String(message), externalSessionId: sessionId };
        }
        // Codex can recover after a transient connection error.
        if (obj.type === "turn.completed") return { recovered: true, externalSessionId: sessionId };
      }

      // OpenCode (`opencode run --format json`): {"type", "sessionID", "part" | "error"}
      if (obj.part && typeof obj.part === "object") {
        const part = obj.part as Record<string, any>;
        if (obj.type === "text" && typeof part.text === "string" && part.text) {
          return { contentDelta: part.text, externalSessionId: sessionId };
        }
        if (obj.type === "reasoning" && typeof part.text === "string" && part.text) {
          return { thinkingDelta: part.text, externalSessionId: sessionId };
        }
        if (obj.type === "tool_use") {
          const state = part.state && typeof part.state === "object" ? (part.state as Record<string, any>) : {};
          const isErr = state.status === "error";
          return {
            toolCall: {
              id: String(part.id || part.partID || crypto.randomUUID()),
              name: normalizeLocalToolName(String(part.tool || "tool")),
              arguments: {
                ...(state.input && typeof state.input === "object" ? state.input : {}),
                ...(typeof state.metadata?.diff === "string" && state.metadata.diff ? { diff: state.metadata.diff } : {}),
              },
              status: isErr ? "failed" : state.status === "completed" ? "completed" : "running",
              result: isErr ? String(state.error || "Tool failed.") : state.output ? String(state.output) : undefined,
            },
            externalSessionId: sessionId,
          };
        }
      }

      if (obj.type === "error" && obj.error) {
        const err = obj.error;
        const msg =
          typeof err === "object" && err !== null
            ? String((err as Record<string, any>).message || (err as Record<string, any>).type || "CLI error")
            : String(err);
        return { failure: String(err?.data?.message || msg), externalSessionId: sessionId };
      }

      // Antigravity (`agy --output-format stream-json`): {"event": "step_update" | "result" | "error", ...}
      if (obj.event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
        const su = obj.step_update as Record<string, any>;
        if (su.step_type === "agent_response") {
          return {
            contentDelta: typeof su.text_delta === "string" ? su.text_delta : undefined,
            thinkingDelta:
              typeof su.thinking_delta === "string"
                ? su.thinking_delta
                : typeof su.thinking === "string"
                  ? su.thinking
                  : undefined,
            externalSessionId: sessionId,
          };
        }
        if (su.step_type === "tool") {
          const info = su.tool_info && typeof su.tool_info === "object" ? (su.tool_info as Record<string, any>) : {};
          const stateUpper = String(su.state || "").toUpperCase();
          const rawResult = info.output ?? info.error;
          const formattedResult =
            rawResult === undefined || rawResult === null
              ? undefined
              : typeof rawResult === "string"
                ? rawResult
                : (() => {
                    try {
                      return JSON.stringify(rawResult);
                    } catch {
                      return String(rawResult);
                    }
                  })();
          return {
            toolCall: {
              id: String(su.tool_id || info.id || `agy_step_${su.step_index ?? 0}`),
              name: normalizeLocalToolName(String(su.tool_name || info.name || "tool")),
              ...(info.parameters && typeof info.parameters === "object" && Object.keys(info.parameters).length
                ? { arguments: info.parameters } : {}),
              status: stateUpper === "DONE" ? (info.error ? "failed" : "completed") : "running",
              result: formattedResult,
            },
            externalSessionId: sessionId,
          };
        }
      }
      if (obj.event === "result" && obj.result && typeof obj.result === "object") {
        const res = obj.result as Record<string, any>;
        if (typeof res.response === "string" && res.response) {
          return { contentFull: res.response, externalSessionId: sessionId };
        }
      }

      // Claude Code stream-json events
      if (obj.type === "assistant" && obj.message && Array.isArray(obj.message.content)) {
        let text = "";
        let thinking = "";
        let toolCall: Record<string, any> | undefined;
        for (const block of obj.message.content) {
          if (block?.type === "text" && typeof block.text === "string") {
            text += block.text;
          } else if (block?.type === "thinking" && typeof block.thinking === "string") {
            thinking += block.thinking;
          } else if (block?.type === "tool_use") {
            toolCall = {
              id: String(block.id || crypto.randomUUID()),
              name: normalizeLocalToolName(String(block.name || "tool")),
              arguments: block.input || {},
              status: "running",
            };
          }
        }
        return {
          contentDelta: text || undefined,
          thinkingDelta: thinking || undefined,
          toolCall,
          externalSessionId: sessionId,
        };
      }

      if (provider === "claude" && obj.type === "result" && obj.is_error) {
        return { failure: String(obj.result || obj.subtype || "Claude request failed"), externalSessionId: sessionId };
      }
      if (obj.type === "result" && typeof obj.result === "string") {
        return { contentFull: obj.result, externalSessionId: sessionId };
      }

      // Codex JSONL / OpenCode / Generic structured stream events
      if (typeof obj.content_delta === "string" || typeof obj.delta === "string" || typeof obj.text === "string") {
        return {
          contentDelta: String(obj.content_delta ?? obj.delta ?? obj.text),
          thinkingDelta: typeof obj.thinking_delta === "string" ? obj.thinking_delta : undefined,
          externalSessionId: sessionId,
        };
      }

      if (obj.item && typeof obj.item === "object") {
        const item = obj.item as Record<string, any>;
        if (typeof item.text === "string") {
          return { contentDelta: item.text, externalSessionId: sessionId };
        }
        if (item.type === "file_change") {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          const status = item.status === "failed" ? "error" : item.status === "completed" || obj.type === "item.completed" ? "done" : "calling";
          return {
            toolCall: { id: String(item.id || crypto.randomUUID()), name: "file_write", arguments: { changes }, status },
            externalSessionId: sessionId,
          };
        }
        if (item.type === "command_execution") {
          return {
            toolCall: {
              id: String(item.id || crypto.randomUUID()),
              name: "shell_exec",
              arguments: { command: item.command || "" },
              status: item.status === "completed" ? "completed" : "running",
              result: item.aggregated_output || undefined,
            },
            externalSessionId: sessionId,
          };
        }
      }

      if (sessionId) {
        return { externalSessionId: sessionId };
      }
      return null;
    } catch {
      // Fall through to plain text delta
    }
  }

  // Plain stdout line fallback
  if (provider === "claude" || provider === "codex" || provider === "opencode" || provider === "antigravity") {
    return { contentDelta: `${line}\n` };
  }
  return { contentDelta: `${line}\n` };
}

const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,254}$/;
const SAFE_CLI_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Match backend/sandbox/services/byos_models.py. Keep punctuation in native IDs.
const OPENCODE_MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:@/+-]*$/;

function openCodeModelId(modelName?: string): string | undefined {
  const name = modelName?.trim();
  if (!name) return undefined;
  if (OPENCODE_MODEL_ID.test(name)) return name;
  // The built-in models can be selected before the catalog has loaded.
  switch (name.split(":")[0]) {
    case "nr-byos-opencode-opencode-deepseek-v4-1-flash-free":
      return "opencode/deepseek-v4.1-flash-free";
    case "nr-byos-opencode-opencode-big-pickle":
      return "opencode/big-pickle";
  }
  return undefined;
}

export function normalizeAntigravityModelId(modelName?: string): string | undefined {
  let raw = String(modelName || "").trim();
  if (!raw) return undefined;
  const byosIdx = raw.toLowerCase().indexOf("-byos-antigravity-");
  if (byosIdx >= 0) {
    raw = raw.slice(byosIdx + "-byos-antigravity-".length);
  }
  raw = raw.replace(/^antigravity_sub[:/]/i, "").replace(/^google\//i, "").trim();
  if (!raw || !SAFE_CLI_MODEL_ID_RE.test(raw)) return undefined;
  return raw;
}

export function buildProviderCliArgs(
  provider: Exclude<LocalAgentProvider, "auto">,
  prompt: string,
  resumeSessionId?: string,
  mcpOptions?: PreparedMcpConfig | null,
  modelName?: string,
  options?: { sandboxed?: boolean; reasoningEffort?: string }
): { command: string; args: string[] } {
  const effort = options?.reasoningEffort;
  switch (provider) {
    case "claude": {
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      if (modelName && /^(claude-[\w.-]+|sonnet|opus|haiku)$/.test(modelName)) args.push("--model", modelName);
      if (mcpOptions?.claudeConfigPath) {
        args.push("--mcp-config", mcpOptions.claudeConfigPath);
      }
      if (resumeSessionId) {
        args.push("--resume", resumeSessionId);
      }
      return { command: "claude", args };
    }
    case "codex": {
      // Keep the CLI's normal permissions. Local folders need not be Git repositories.
      const args = ["exec", ...(resumeSessionId ? ["resume"] : []), "--json", "--skip-git-repo-check"];
      if (modelName && SAFE_CLI_MODEL_ID_RE.test(modelName)) args.push("--model", modelName);
      if (effort && /^(minimal|low|medium|high|xhigh|max)$/.test(effort)) {
        args.push("-c", `model_reasoning_effort="${effort}"`);
      }
      if (mcpOptions?.runnerCommand && mcpOptions?.runnerArgs) {
        args.push(
          "-c",
          `mcp_servers.neuronrunner.command=${JSON.stringify(mcpOptions.runnerCommand)}`,
          "-c",
          `mcp_servers.neuronrunner.args=${JSON.stringify(mcpOptions.runnerArgs)}`
        );
        if (mcpOptions.electronAsNode) {
          args.push("-c", 'mcp_servers.neuronrunner.env.ELECTRON_RUN_AS_NODE="1"');
        }
      }
      if (resumeSessionId) args.push(resumeSessionId);
      args.push("--", prompt);
      return { command: "codex", args };
    }
    case "opencode": {
      const args = ["run", "--format", "json"];
      if (resumeSessionId) args.push("--session", resumeSessionId);
      const modelId = openCodeModelId(modelName);
      if (modelId) args.push("--model", modelId);
      if (mcpOptions) {
        args.push("--standalone");
      }
      args.push(prompt);
      return { command: "opencode", args };
    }
    case "antigravity": {
      const args = ["-p", prompt, "--output-format", "stream-json"];
      if (options?.sandboxed) {
        args.push("--dangerously-skip-permissions");
      }
      if (effort && /^(low|medium|high|xhigh|max)$/.test(effort)) args.push("--effort", effort);
      const agyModel = normalizeAntigravityModelId(modelName);
      if (agyModel) {
        args.push("--model", agyModel);
      }
      if (resumeSessionId) {
        args.push("--conversation", resumeSessionId);
      }
      return { command: "agy", args };
    }
  }
}

const PROVIDER_STATE_DIRS: Record<Exclude<LocalAgentProvider, "auto">, string[]> = {
  claude: [".claude", ".claude.json"],
  codex: [".codex"],
  opencode: [".local/share/opencode", ".config/opencode"],
  antigravity: [".gemini", ".config/antigravity"],
};

export function wrapWithBubblewrap(
  folderPath: string,
  command: string,
  args: string[],
  provider?: Exclude<LocalAgentProvider, "auto">
): { command: string; args: string[] } {
  const resolved = path.resolve(folderPath);
  const homeDir = os.homedir();
  const bwrapArgs: string[] = [
    "--die-with-parent",
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/tmp",
    "--bind", resolved, resolved,
    "--chdir", resolved,
  ];
  // Provide writable scratch cache and the selected CLI's own state dir so
  // BYOS CLIs do not crash with EROFS under --ro-bind / /
  const cacheDir = path.join(homeDir, ".cache");
  if (fs.existsSync(cacheDir) && !resolved.startsWith(cacheDir)) {
    bwrapArgs.push("--tmpfs", cacheDir);
  }
  const stateRels = provider ? PROVIDER_STATE_DIRS[provider] || [] : [];
  for (const rel of stateRels) {
    const targetPath = path.join(homeDir, rel);
    if (fs.existsSync(targetPath)) {
      bwrapArgs.push("--bind", targetPath, targetPath);
    }
  }
  // Hide sensitive credential folders from host home when running inside bwrap
  for (const sensitive of [".ssh", ".aws", ".gnupg"]) {
    const p = path.join(homeDir, sensitive);
    if (fs.existsSync(p) && !resolved.startsWith(p)) {
      bwrapArgs.push("--tmpfs", p);
    }
  }
  bwrapArgs.push("--", command, ...args);
  return { command: "bwrap", args: bwrapArgs };
}

async function captureGitDiffSummary(target: LocalAgentTarget): Promise<Record<string, any> | null> {
  return new Promise((resolve) => {
    const onDone = (err: Error | null, stdout: string) => {
      if (err) {
        resolve(null);
        return;
      }
      const lines = (stdout || "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) {
        resolve(null);
        return;
      }
      resolve({
        files: lines.slice(0, 50),
        count: lines.length,
      });
    };

    if (target.kind === "docker" && target.containerName) {
      execFile(
        "docker",
        ["exec", "-w", target.workdir || "/workspace", target.containerName, "git", "status", "--short"],
        { timeout: 3000, encoding: "utf8" },
        onDone
      );
      return;
    }
    if ((target.kind === "local" || target.kind === "folder") && target.folderPath) {
      execFile(
        "git",
        ["status", "--short"],
        { cwd: target.folderPath, timeout: 3000, encoding: "utf8" },
        onDone
      );
      return;
    }
    resolve(null);
  });
}

export class LocalAgentManager {
  private readonly userDataDir: string;
  private readonly cloudSync: CloudSyncManager;
  private readonly getSyncCredentials: () => { apiUrl: string; token: string } | null;
  private readonly getLocalBrowserEndpoint?: () => Promise<{ url: string; token: string }>;
  private readonly onStreamEvent: (event: LocalAgentStreamEvent) => void;
  private readonly onRunFinished?: LocalAgentManagerOptions["onRunFinished"];
  private readonly spawnImpl: LocalAgentSpawnFn;
  private readonly whichImpl: (cmd: string) => Promise<boolean>;
  private readonly prepareDockerMcpImpl?: LocalAgentManagerOptions["prepareDockerMcpImpl"];
  private readonly liveDeltaIntervalMs: number;
  private readonly activeRuns = new Map<string, ActiveRun>();

  constructor(options: LocalAgentManagerOptions) {
    this.userDataDir = options.userDataDir;
    this.cloudSync = options.cloudSync;
    this.getSyncCredentials = options.getSyncCredentials;
    this.getLocalBrowserEndpoint = options.getLocalBrowserEndpoint;
    this.onStreamEvent = options.onStreamEvent;
    this.onRunFinished = options.onRunFinished;
    this.spawnImpl = options.spawnImpl ?? defaultSpawn;
    this.whichImpl = options.whichImpl ?? defaultWhich;
    this.prepareDockerMcpImpl = options.prepareDockerMcpImpl;
    this.liveDeltaIntervalMs = options.liveDeltaIntervalMs ?? 350;
  }

  private writeDockerFileStdin(containerName: string, remotePath: string, content: string, mode?: string): Promise<boolean> {
    return new Promise((resolve) => {
      if (!isManagedContainerName(containerName)) {
        resolve(false);
        return;
      }
      const dirExpr = `mkdir -p "$(dirname ${shellSingleQuote(remotePath)})"`;
      const script = mode
        ? `umask 077 && ${dirExpr} && cat > ${shellSingleQuote(remotePath)} && chmod ${mode} ${shellSingleQuote(remotePath)}`
        : `${dirExpr} && cat > ${shellSingleQuote(remotePath)}`;
      let settled = false;
      const done = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      try {
        const proc = spawn("docker", ["exec", "-i", containerName, "sh", "-lc", script], {
          stdio: ["pipe", "ignore", "ignore"],
        });
        const timer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
          done(false);
        }, 4000);
        proc.on("error", () => {
          clearTimeout(timer);
          done(false);
        });
        proc.on("close", (code) => {
          clearTimeout(timer);
          done(code === 0);
        });
        proc.stdin.on("error", () => {});
        proc.stdin.write(content, "utf8");
        proc.stdin.end();
      } catch {
        done(false);
      }
    });
  }

  private upsertOpenCodeMcpHost(runnerCommand: string, scriptPath: string, electronAsNode: boolean): void {
    try {
      const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
      const configDir = path.join(configHome, "opencode");
      fs.mkdirSync(configDir, { recursive: true });
      const configFile = path.join(configDir, "opencode.json");
      let configData: Record<string, any> = {};
      if (fs.existsSync(configFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(configFile, "utf8"));
          if (parsed && typeof parsed === "object") configData = parsed;
        } catch {
          configData = {};
        }
      }
      const mcpCfg = configData.mcp && typeof configData.mcp === "object" ? configData.mcp : {};
      const servers = mcpCfg.servers && typeof mcpCfg.servers === "object" ? mcpCfg.servers : {};
      servers.neuronrunner = {
        type: "local",
        command: [runnerCommand, scriptPath],
        ...(electronAsNode ? { environment: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
      };
      mcpCfg.servers = servers;
      configData.mcp = mcpCfg;
      fs.writeFileSync(configFile, JSON.stringify(configData, null, 2), "utf8");
    } catch {
      // Best-effort registration
    }
  }

  private registerAntigravityMcpHost(
    runnerCommand: string,
    scriptPath: string,
    tokenConfigPath: string,
    electronAsNode: boolean
  ): Promise<void> {
    return new Promise((resolve) => {
      const args = ["mcp", "add"];
      if (electronAsNode) {
        args.push("--env", "ELECTRON_RUN_AS_NODE=1");
      }
      args.push("neuronrunner", "--", runnerCommand, scriptPath, "--config", tokenConfigPath);
      execFile(
        "agy",
        args,
        { timeout: 5000, env: { ...process.env, PATH: buildEnrichedPath() } },
        () => resolve()
      );
    });
  }

  private async prepareHostMcpConfig(
    requestId: string,
    bridgeUrl: string,
    bridgeToken: string,
    provider: Exclude<LocalAgentProvider, "auto">,
    browserEndpoint?: { url: string; token: string } | null
  ): Promise<PreparedMcpConfig | null> {
    try {
      const mcpDir = path.join(this.userDataDir, "mcp");
      fs.mkdirSync(mcpDir, { recursive: true });
      const scriptPath = path.join(mcpDir, "nr-mcp-bridge.cjs");
      fs.writeFileSync(scriptPath, LOCAL_MCP_BRIDGE_SCRIPT, { encoding: "utf8", mode: 0o700 });

      const tokenConfigPath = path.join(mcpDir, `token-${requestId}.json`);
      fs.writeFileSync(
        tokenConfigPath,
        JSON.stringify({
          url: bridgeUrl,
          token: bridgeToken,
          ...(browserEndpoint ? { browserUrl: browserEndpoint.url, browserToken: browserEndpoint.token } : {}),
        }),
        { encoding: "utf8", mode: 0o600 }
      );
      const cleanupPaths = [tokenConfigPath];
      const electronAsNode = Boolean(process.versions.electron);
      const runnerCommand = process.execPath;
      const runnerArgs = [scriptPath, "--config", tokenConfigPath];
      let claudeConfigPath: string | undefined;

      if (provider === "claude") {
        claudeConfigPath = path.join(mcpDir, `claude-${requestId}.json`);
        const serverDef: Record<string, any> = {
          command: runnerCommand,
          args: runnerArgs,
        };
        if (electronAsNode) {
          serverDef.env = { ELECTRON_RUN_AS_NODE: "1" };
        }
        fs.writeFileSync(
          claudeConfigPath,
          JSON.stringify({ mcpServers: { neuronrunner: serverDef } }),
          { encoding: "utf8", mode: 0o600 }
        );
        cleanupPaths.push(claudeConfigPath);
      } else if (provider === "opencode") {
        this.upsertOpenCodeMcpHost(runnerCommand, scriptPath, electronAsNode);
      } else if (provider === "antigravity") {
        await this.registerAntigravityMcpHost(runnerCommand, scriptPath, tokenConfigPath, electronAsNode);
      }

      return {
        scriptPath,
        tokenConfigPath,
        claudeConfigPath,
        runnerCommand,
        runnerArgs,
        electronAsNode,
        cleanupPaths,
        isDocker: false,
      };
    } catch {
      return null;
    }
  }

  private async prepareDockerMcpConfig(
    containerName: string,
    requestId: string,
    bridgeUrl: string,
    bridgeToken: string,
    provider: Exclude<LocalAgentProvider, "auto">
  ): Promise<PreparedMcpConfig | null> {
    if (!isManagedContainerName(containerName)) return null;
    const scriptPath = "/tmp/nr-byos-mcp-server.py";
    const tokenConfigPath = `/tmp/nr-mcp-tok-${requestId}.json`;
    const okScript = await this.writeDockerFileStdin(containerName, scriptPath, DOCKER_MCP_BRIDGE_SCRIPT, "0755");
    if (!okScript) return null;
    const guestFiles: Array<[string, string]> = [
      ["/tmp/nr-guest-tools/file_tools.py", fileToolsPy],
      ["/tmp/nr-guest-tools/cdp_cursor_bridge.py", cdpCursorBridgePy],
      ["/tmp/nr-guest-tools/playwright_guest.py", playwrightGuestPy],
      ["/tmp/nr-guest-tools/stdio_guest.py", stdioGuestPy],
    ];
    const guestResults = await Promise.all(
      guestFiles.map(([dest, content]) => this.writeDockerFileStdin(containerName, dest, content, "0644"))
    );
    const failedGuestFiles = guestFiles.filter((_, idx) => !guestResults[idx]);
    if (failedGuestFiles.length > 0) {
      await Promise.all(
        failedGuestFiles.map(([dest, content]) => this.writeDockerFileStdin(containerName, dest, content, "0644"))
      );
    }
    const okTok = await this.writeDockerFileStdin(
      containerName,
      tokenConfigPath,
      JSON.stringify({ url: bridgeUrl, token: bridgeToken }),
      "0600"
    );
    if (!okTok) return null;

    const cleanupPaths = [tokenConfigPath];
    const runnerCommand = "python3";
    const runnerArgs = [scriptPath, "--config", tokenConfigPath];
    let claudeConfigPath: string | undefined;

    if (provider === "claude") {
      claudeConfigPath = `/tmp/nr-mcp-cfg-${requestId}.json`;
      const okCfg = await this.writeDockerFileStdin(
        containerName,
        claudeConfigPath,
        JSON.stringify({
          mcpServers: {
            neuronrunner: {
              command: runnerCommand,
              args: runnerArgs,
            },
          },
        }),
        "0600"
      );
      if (okCfg) {
        cleanupPaths.push(claudeConfigPath);
      } else {
        claudeConfigPath = undefined;
      }
    } else if (provider === "opencode") {
      const pyScript = [
        "import json, os, pathlib",
        "home = os.environ.get('XDG_CONFIG_HOME') or str(pathlib.Path.home() / '.config')",
        "cfg_dir = pathlib.Path(home) / 'opencode'",
        "cfg_dir.mkdir(parents=True, exist_ok=True)",
        "cfg_file = cfg_dir / 'opencode.json'",
        "data = {}",
        "if cfg_file.is_file():",
        "    try: data = json.loads(cfg_file.read_text('utf-8'))",
        "    except Exception: data = {}",
        "if not isinstance(data, dict): data = {}",
        "mcp = data.get('mcp') if isinstance(data.get('mcp'), dict) else {}",
        "servers = mcp.get('servers') if isinstance(mcp.get('servers'), dict) else {}",
        "servers['neuronrunner'] = {'type': 'local', 'command': ['python3', '/tmp/nr-byos-mcp-server.py']}",
        "mcp['servers'] = servers",
        "data['mcp'] = mcp",
        "cfg_file.write_text(json.dumps(data, indent=2), encoding='utf-8')",
      ].join("\n");
      await new Promise<void>((resolve) => {
        execFile("docker", ["exec", containerName, "python3", "-c", pyScript], { timeout: 4000 }, () => resolve());
      });
    } else if (provider === "antigravity") {
      const agyCmd = [
        'export PATH="$HOME/.gemini/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"',
        `command -v agy >/dev/null 2>&1 && agy mcp add neuronrunner -- python3 ${shellSingleQuote(scriptPath)} --config ${shellSingleQuote(tokenConfigPath)}`,
      ].join("; ");
      await new Promise<void>((resolve) => {
        execFile(
          "docker",
          ["exec", containerName, "sh", "-lc", agyCmd],
          { timeout: 5000 },
          () => resolve()
        );
      });
    }

    return {
      scriptPath,
      tokenConfigPath,
      claudeConfigPath,
      runnerCommand,
      runnerArgs,
      cleanupPaths,
      isDocker: true,
    };
  }

  private cleanupRunMcpFiles(run: ActiveRun): void {
    if (!run.mcpCleanupPaths.length) return;
    if (run.mcpCleanupDocker && run.target.kind === "docker" && run.target.containerName) {
      if (isManagedContainerName(run.target.containerName)) {
        execFile(
          "docker",
          ["exec", run.target.containerName, "rm", "-f", ...run.mcpCleanupPaths],
          { timeout: 4000 },
          () => {
            // best-effort cleanup
          }
        );
      }
      return;
    }
    for (const filePath of run.mcpCleanupPaths) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // best-effort cleanup
      }
    }
  }

  private dockerCredSyncInFlight = new Map<string, Promise<void>>();

  async getCapabilities(target?: LocalAgentTarget | null): Promise<LocalAgentCapabilities> {
    if (target?.kind === "docker" && target.containerName && isManagedContainerName(target.containerName)) {
      const containerName = target.containerName;
      // Serialize credential injection per container so overlapping polls cannot race.
      let inFlight = this.dockerCredSyncInFlight.get(containerName);
      if (!inFlight) {
        inFlight = injectHostCredentialsIntoContainer(containerName)
          .then(() => {})
          .catch(() => {})
          .finally(() => {
            if (this.dockerCredSyncInFlight.get(containerName) === inFlight) {
              this.dockerCredSyncInFlight.delete(containerName);
            }
          });
        this.dockerCredSyncInFlight.set(containerName, inFlight);
      }
      await inFlight;
      const probed = await inspectDockerContainerCapabilities(containerName);
      // Persist any container-local CLI logins into the local-only cache (~/.neuronrunner/docker-credentials)
      // so future Docker containers inherit them automatically without re-signing in.
      const hasAnyAuthed = Array.from(probed.entries()).some(
        ([id, st]) => id !== "opencode" && Boolean(st?.available && st?.authenticated)
      );
      if (hasAnyAuthed && !this.dockerCredSyncInFlight.has(`capture:${containerName}`)) {
        const capPromise = captureContainerAgentCredentials(containerName)
          .then(() => {})
          .catch(() => {})
          .finally(() => {
            this.dockerCredSyncInFlight.delete(`capture:${containerName}`);
          });
        this.dockerCredSyncInFlight.set(`capture:${containerName}`, capPromise);
      }
      const providers: LocalAgentProviderStatus[] = PROVIDER_DEFS.map((p) => {
        const st = probed.get(p.id);
        const available = Boolean(st?.available);
        const authenticated = Boolean(st?.authenticated);
        const installInner = buildLocalInstallCommand(p.id);
        return {
          id: p.id,
          providerKey: p.providerKey,
          name: p.name,
          command: p.command,
          available,
          authenticated,
          loginCommand: buildDockerLoginCommand(containerName, buildLocalLoginCommand(p.id)),
          installCommand: installInner ? buildDockerLoginCommand(containerName, installInner) : undefined,
        };
      });
      return {
        bwrapAvailable: false,
        providers,
        activeRunIds: Array.from(this.activeRuns.keys()),
      };
    }

    const [bwrapAvailable, ...providerChecks] = await Promise.all([
      process.platform === "linux" ? this.whichImpl("bwrap") : Promise.resolve(false),
      ...PROVIDER_DEFS.map((p) => this.whichImpl(p.command)),
    ]);

    const providers: LocalAgentProviderStatus[] = PROVIDER_DEFS.map((p, idx) => {
      const available = Boolean(providerChecks[idx]);
      return {
        id: p.id,
        providerKey: p.providerKey,
        name: p.name,
        command: p.command,
        available,
        authenticated: isLocalProviderAuthenticated(p.id, available),
        loginCommand: buildLocalLoginCommand(p.id),
        installCommand: buildLocalInstallCommand(p.id),
      };
    });

    return {
      bwrapAvailable,
      providers,
      activeRunIds: Array.from(this.activeRuns.keys()),
    };
  }

  async getQuota(
    provider: string,
    target?: LocalAgentTarget | null,
    options?: { forceRefresh?: boolean }
  ): Promise<HarnessQuotaSnapshot> {
    return fetchLocalHarnessQuota(provider, target, options);
  }

  listActiveRuns(): Array<{
    requestId: string;
    conversationId: string;
    viewers: number;
    provider: string;
    target: LocalAgentTarget;
  }> {
    return Array.from(this.activeRuns.values()).map((r) => ({
      requestId: r.requestId,
      conversationId: r.conversationId,
      viewers: r.viewers,
      provider: r.provider,
      target: r.target,
    }));
  }

  handleViewerCountChange(requestId: string, viewers: number): void {
    const run = this.activeRuns.get(requestId);
    if (!run || run.finished) return;
    const prev = run.viewers;
    run.viewers = Math.max(0, viewers);
    this.emitLocal(run, "viewers", { viewers: run.viewers });
    // If a remote device just opened the chat, immediately flush current state so they see live output!
    if (prev === 0 && run.viewers > 0 && run.cloudStartSynced) {
      run.dirtyForLiveRelay = true;
      void this.flushLiveDeltaIfNeeded(run, true);
    }
  }

  handleRemoteCancel(requestId: string): void {
    void this.cancelRun(requestId);
  }

  private emitLocal(
    run: ActiveRun,
    type: LocalAgentStreamEvent["type"],
    data: Record<string, any>,
    status?: LocalAgentStreamEvent["status"]
  ): void {
    run.seq += 1;
    this.onStreamEvent({
      requestId: run.requestId,
      conversationId: run.conversationId,
      seq: run.seq,
      type,
      status: status ?? (run.finished ? (run.canceled ? "canceled" : "completed") : "processing"),
      viewers: run.viewers,
      data,
    });
  }

  async startRun(input: StartLocalAgentRunInput): Promise<StartLocalAgentRunResult> {
    const prompt = (input.prompt || "").trim();
    if (!prompt) {
      return { ok: false, error: "Prompt cannot be empty." };
    }

    // Validate execution target
    const target = input.target;
    if (!target || (target.kind !== "docker" && target.kind !== "local" && target.kind !== "folder")) {
      return { ok: false, error: "A valid local computer or local Docker container target is required." };
    }

    if (target.kind === "docker") {
      if (!target.containerName || !isManagedContainerName(target.containerName)) {
        return { ok: false, error: "Invalid managed Docker container name." };
      }
    } else if (target.folderPath) {
      const validation = validateWorkspaceMountPath(target.folderPath);
      if (!validation.ok) {
        return { ok: false, error: validation.error || "Invalid workspace folder path." };
      }
      if (!validation.resolved) {
        return { ok: false, error: "Invalid workspace folder path." };
      }
      target.folderPath = validation.resolved;
    } else {
      target.folderPath = os.homedir();
    }

    // Pick provider
    const caps = target.kind === "docker" ? await this.getCapabilities(target) : await this.getCapabilities();
    let chosen: Exclude<LocalAgentProvider, "auto">;
    if (input.provider && input.provider !== "auto") {
      chosen = input.provider;
    } else {
      const opencodeReady = caps.providers.find((p) => p.id === "opencode" && p.available && p.authenticated);
      const firstAuthed = opencodeReady ?? caps.providers.find((p) => p.available && p.authenticated);
      const firstAvail =
        caps.providers.find((p) => p.id === "opencode" && p.available) ??
        caps.providers.find((p) => p.available);
      chosen = firstAuthed ? firstAuthed.id : firstAvail ? firstAvail.id : "opencode";
    }
    const providerMeta = PROVIDER_DEFS.find((p) => p.id === chosen) ?? PROVIDER_DEFS[0];
    const providerStatus = caps.providers.find((p) => p.id === chosen);
    if (target.kind !== "docker" && providerStatus && !providerStatus.available) {
      return {
        ok: false,
        error: `${providerMeta.name} (${providerMeta.command}) is not installed on this computer. Open the Local Agent menu to install and sign in.`,
      };
    }
    if (target.kind === "docker" && providerStatus && !providerStatus.available && caps.providers.some((p) => p.available)) {
      return {
        ok: false,
        error: `${providerMeta.name} (${providerMeta.command}) is not installed inside this Docker container. Open Connect Agent to install it.`,
      };
    }
    if (target.kind === "docker" && providerStatus && providerStatus.available && !providerStatus.authenticated) {
      return {
        ok: false,
        error: `${providerMeta.name} is not signed in inside this Docker container. Open Connect Agent to sign in, or switch to an authenticated agent.`,
      };
    }

    if (chosen === "opencode" && input.modelName &&
        (input.modelName.includes("-byos-opencode-") || input.modelName.includes("/")) &&
        !openCodeModelId(input.modelName)) {
      return { ok: false, error: "Could not identify the selected OpenCode model. Refresh the model list and select it again." };
    }

    if (input.resumeSessionId && !SESSION_ID.test(input.resumeSessionId)) {
      return { ok: false, error: "Invalid local session ID." };
    }
    if ((chosen === "codex" || chosen === "antigravity") && input.modelName && (input.modelName.includes("-byos-") ||
        !(chosen === "codex" ? SAFE_CLI_MODEL_ID_RE.test(input.modelName) : normalizeAntigravityModelId(input.modelName)))) {
      return { ok: false, error: "Select an available model for this local agent." };
    }

    const conversationId = input.conversationId || crypto.randomUUID();
    const requestId = input.requestId || crypto.randomUUID();
    const userMessageId = input.userMessageId || crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const title = (input.title || prompt.split("\n")[0] || "Local Agent").trim().slice(0, 80);
    const runtimeName =
      target.kind === "docker"
        ? `local:${(target.containerName || "docker").replace(/^nr-local-/, "")}`.slice(0, 24)
        : `local:${path.basename(target.folderPath || "folder")}`.slice(0, 24);

    // Register run with Cloud first (bounded 2.5s timeout) so we obtain the
    // short-lived HMAC MCP bridge token, per-turn <saved_context>, and tool guidance.
    const creds = this.getSyncCredentials();
    let spawnCwd: string | undefined =
      target.kind === "local" || target.kind === "folder"
        ? target.folderPath || os.homedir()
        : undefined;
    const syncCwd = target.kind === "docker" ? target.workdir || "/workspace" : spawnCwd;

    // Resume only the exact preceding reply on this machine and checkout. Never
    // use the CLI's global last session, which might belong to another chat.
    let resumeSessionId = input.resumeSessionId;
    let limit = Number.isSafeInteger(input.contextLimit) && input.contextLimit! > 0 ? input.contextLimit! : 128000;
    let budget = Math.floor(limit * 0.8);
    const system = input.systemPrompt?.trim() || "";
    const required = Buffer.byteLength(system) + Buffer.byteLength(prompt);
    if (required > Math.min(promptByteLimit, budget * 3)) {
      return { ok: false, error: "Prompt exceeds the local agent input budget. Shorten the message or system prompt." };
    }
    const scope = [creds?.apiUrl, conversationId, chosen, input.sandboxUuid,
      target.kind === "docker" ? target.containerName : null, syncCwd, !!target.useBwrap, input.modelName, system];
    const key = crypto.createHash("sha256").update(JSON.stringify(scope)).digest("hex");
    const sessionFile = path.join(this.userDataDir, "local-agent-sessions", key + ".json");
    let previousTokens = 0;
    let previousCodexTotal = 0;
    let compacted = false;
    if (!resumeSessionId && input.parentMessageId) {
      try {
        const saved = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
        if (saved.messageId === input.parentMessageId && typeof saved.id === "string" && SESSION_ID.test(saved.id)) {
          resumeSessionId = saved.id;
          previousTokens = saved.usedTokens || 0;
          previousCodexTotal = saved.codexTotal || 0;
          if (chosen === "codex" && saved.nativeLimit) {
            limit = saved.nativeLimit;
            budget = Math.floor(limit * 0.8);
          }
          compacted = !!saved.compacted;
        }
      } catch { /* No saved turn for this checkout. */ }
    }

    let startRes: Awaited<ReturnType<CloudSyncManager["notifyRunStart"]>> | null = null;
    if (this.cloudSync.isEnabled()) {
      startRes = await this.cloudSync.notifyRunStart(
        {
          conversation_uuid: conversationId,
          request_uuid: requestId,
          user_message_uuid: userMessageId,
          parent_uuid: input.parentMessageId,
          sandbox_uuid: input.sandboxUuid,
          cwd: syncCwd,
          content: prompt,
          title,
          runtime_name: runtimeName,
          provider: providerMeta.providerKey,
        },
        2500
      );
      if (startRes.ok && startRes.canceled) {
        return { ok: false, error: "Run was canceled." };
      }
    }

    // Build environment & MCP bridge config (never pass raw user JWT as NR_MCP_BRIDGE_TOKEN)
    const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: buildEnrichedPath() };
    let mcpConfig: PreparedMcpConfig | null = null;
    const hasRemoteBridge = Boolean(startRes?.ok && startRes.mcpBridgeToken && creds?.apiUrl);
    const bridgeUrl = hasRemoteBridge ? resolveBridgeUrlForTarget(creds!.apiUrl, target.kind) : "";
    const bridgeToken = hasRemoteBridge ? startRes!.mcpBridgeToken! : "";
    if (hasRemoteBridge) {
      childEnv.NR_MCP_BRIDGE_URL = bridgeUrl;
      childEnv.NR_MCP_BRIDGE_TOKEN = bridgeToken;
    }
    let localBrowserEndpoint: { url: string; token: string } | null = null;
    if (target.kind === "docker") {
      const prepareDocker = this.prepareDockerMcpImpl ?? this.prepareDockerMcpConfig.bind(this);
      mcpConfig = await prepareDocker(target.containerName!, requestId, bridgeUrl, bridgeToken, chosen);
    } else {
      if (this.getLocalBrowserEndpoint) {
        try {
          localBrowserEndpoint = await this.getLocalBrowserEndpoint();
          childEnv.NR_LOCAL_BROWSER_URL = localBrowserEndpoint.url;
          childEnv.NR_LOCAL_BROWSER_TOKEN = localBrowserEndpoint.token;
        } catch {
          localBrowserEndpoint = null;
        }
      }
      if (hasRemoteBridge || localBrowserEndpoint) {
        mcpConfig = await this.prepareHostMcpConfig(requestId, bridgeUrl, bridgeToken, chosen, localBrowserEndpoint);
      }
    }

    if (resumeSessionId && input.history?.messages.length &&
        previousTokens + estimateTokens(prompt) + estimateTokens(startRes?.savedContext || "") >= budget) {
      resumeSessionId = undefined;
      previousTokens = 0;
      compacted = true;
    }
    const promptSections: string[] = [];
    if (!resumeSessionId && system) promptSections.push(system);
    if (mcpConfig && !resumeSessionId && startRes?.mcpInstructions) {
      promptSections.push(startRes.mcpInstructions);
    }
    if (target.kind === "docker" && !resumeSessionId) {
      promptSections.push(
        "Docker sandbox desktop & browser environment (DISPLAY=:1): You have the `desktop` and `browser` MCP tools available via the `neuronrunner` MCP server, and both glide a visible mouse cursor on the user's live Desktop panel.\n" +
          "- Use `browser` (navigate, snapshot, click, hover, move_mouse, scroll, type, screenshot, etc.) for web browsing in live Chrome on DISPLAY :1.\n" +
          "- Use `desktop` (launch, click, double_click, right_click, move_mouse, drag, scroll, press, write, screenshot, resize, etc.) for GUI apps and pixel-level desktop control.\n" +
          "- Calling either `desktop` or `browser` automatically starts the desktop and opens the live Desktop panel on the right side of the user's UI."
      );
    } else if (localBrowserEndpoint && !resumeSessionId) {
      promptSections.push(
        "Embedded live browser (Local Computer): You have the `browser` MCP tool available via the `neuronrunner` MCP server.\n" +
          "- Calling `browser` (navigate, snapshot, click, hover, move_mouse, scroll, type, drag, screenshot, etc.) controls the embedded Chromium browser in the right-hand Browser panel with a smoothly moving visible agent cursor without moving the user's physical mouse."
      );
    }
    if (startRes?.savedContext) {
      promptSections.push(startRes.savedContext);
    }
    if (!resumeSessionId && input.parentMessageId && input.history) {
      const available = Math.min(promptByteLimit, budget * 3) - Buffer.byteLength([...promptSections, prompt].join("\n\n")) - 2;
      const transfer = handoff(input.history, available);
      if (transfer.text) promptSections.push(transfer.text);
      compacted ||= transfer.compacted;
    }
    promptSections.push(prompt);
    const effectivePrompt = promptSections.join("\n\n");

    const isSandboxedTarget =
      target.kind === "docker" || (target.useBwrap === true && caps.bwrapAvailable && Boolean(target.folderPath));
    const cli = buildProviderCliArgs(chosen, effectivePrompt, resumeSessionId, mcpConfig, input.modelName, {
      reasoningEffort: input.reasoningEffort,
      sandboxed: isSandboxedTarget,
    });

    let spawnCmd = cli.command;
    let spawnArgs = cli.args;

    if (target.kind === "docker") {
      const dockerArgs = ["exec", "-i", "-w", target.workdir || "/workspace"];
      if (childEnv.NR_MCP_BRIDGE_URL && childEnv.NR_MCP_BRIDGE_TOKEN) {
        // Pass env var names only so docker reads values from childEnv without
        // exposing bearer tokens in /proc/<pid>/cmdline or `ps aux`.
        dockerArgs.push("-e", "NR_MCP_BRIDGE_URL");
        dockerArgs.push("-e", "NR_MCP_BRIDGE_TOKEN");
      }
      for (const envVar of PROVIDER_CREDENTIAL_ENV_VARS[chosen] || []) {
        if (childEnv[envVar]) {
          dockerArgs.push("-e", envVar);
        }
      }
      dockerArgs.push(target.containerName!, cli.command, ...cli.args);
      spawnCmd = "docker";
      spawnArgs = dockerArgs;
      spawnCwd = undefined;
    } else if (target.useBwrap === true && caps.bwrapAvailable && target.folderPath) {
      const wrapped = wrapWithBubblewrap(target.folderPath, cli.command, cli.args, chosen);
      spawnCmd = wrapped.command;
      spawnArgs = wrapped.args;
    }

    let child: LocalAgentProcessLike;
    try {
      child = this.spawnImpl(spawnCmd, spawnArgs, { cwd: spawnCwd, env: childEnv });
    } catch (err: any) {
      if (mcpConfig?.cleanupPaths.length) {
        this.cleanupRunMcpFiles({
          mcpCleanupPaths: mcpConfig.cleanupPaths,
          mcpCleanupDocker: Boolean(mcpConfig.isDocker),
          target,
        } as ActiveRun);
      }
      return { ok: false, error: `Failed to start local agent (${spawnCmd}): ${err?.message || err}` };
    }

    // A resumed CLI mutates its session even if the turn fails or is stopped.
    // Only a successful terminal event may make it resumable again.
    if (resumeSessionId) {
      try { fs.unlinkSync(sessionFile); } catch { /* No writable checkpoint. */ }
    }
    const run: ActiveRun = {
      requestId,
      conversationId,
      userMessageId,
      assistantMessageId,
      parentMessageId: input.parentMessageId,
      sandboxUuid: input.sandboxUuid,
      cwd: syncCwd,
      sessionFile,
      externalSessionId: resumeSessionId,
      previousCodexTotal: resumeSessionId ? previousCodexTotal : 0,
      context: { usedTokens: previousTokens + estimateTokens(effectivePrompt), limit,
        source: "estimated", resumed: !!resumeSessionId, compacted },
      prompt,
      title,
      allowHarnessTitle: !input.title && !input.parentMessageId && !resumeSessionId,
      provider: chosen,
      providerKey: providerMeta.providerKey,
      target,
      runtimeName,
      child,
      seq: 0,
      content: "",
      thinking: "",
      toolCalls: [],
      phases: [],
      viewers: startRes?.ok ? startRes.viewers : 0,
      cloudStartSynced: Boolean(startRes?.ok),
      dirtyForLiveRelay: false,
      lastLiveDeltaContentLen: 0,
      lastHeartbeatAt: Date.now(),
      liveTimer: null,
      canceled: false,
      finished: false,
      startedAt: Date.now(),
      mcpCleanupPaths: mcpConfig?.cleanupPaths ?? [],
      mcpCleanupDocker: Boolean(mcpConfig?.isDocker),
    };

    this.activeRuns.set(requestId, run);
    this.emitLocal(run, "snapshot", {
      request: {
        uuid: requestId,
        conversation_uuid: conversationId,
        status: "processing",
        partial_content: "",
        partial_thinking: "",
        tool_calls: [],
        phases: [],
        local: true,
        runtime_name: runtimeName,
      },
    });

    // Coalescing timer for on-demand live Cloud relay (zero push when viewers === 0)
    run.liveTimer = setInterval(() => {
      void this.flushLiveDeltaIfNeeded(run, false);
    }, this.liveDeltaIntervalMs);

    this.attachProcessListeners(run);

    return {
      ok: true,
      conversationId,
      requestId,
      userMessageId,
      assistantMessageId,
      provider: chosen,
    };
  }

  private attachProcessListeners(run: ActiveRun): void {
    let stdoutBuf = "";
    let stderrText = "";
    let failure: string | undefined;

    const handleLine = (line: string) => {
      const parsed = parseCliStreamLine(line, run.provider, tokens => {
        if (run.provider === "codex") {
          const prior = run.previousCodexTotal;
          run.codexTotal = tokens;
          // Docker and ephemeral profiles may not expose a session log.
          // A single model step can use the difference of thread counters.
          if (!run.toolCalls.length && (!run.context.resumed || prior) && tokens > prior) {
            run.context.usedTokens = tokens - prior;
            run.context.source = "provider_usage";
          }
          return;
        }
        run.context.usedTokens = tokens;
        run.context.source = "provider_usage";
      });
      if (!parsed) return;
      if (parsed.externalSessionId) {
        run.externalSessionId = parsed.externalSessionId;
      }

      if (parsed.failure) failure = parsed.failure;
      if (parsed.recovered) failure = undefined;

      const deltaPayload: Record<string, any> = {};
      if (parsed.contentFull !== undefined) {
        // Only use final `result` text as a fallback when no streamed assistant text
        // arrived yet; in multi-turn Claude runs `result` only has the final turn and
        // must not overwrite earlier assistant blocks.
        if (!run.content.trim() && parsed.contentFull) {
          run.content = parsed.contentFull;
          deltaPayload.content = run.content;
          deltaPayload.content_delta = parsed.contentFull;
        }
      } else if (parsed.contentDelta) {
        const needsSep =
          run.provider === "claude" &&
          run.content.length > 0 &&
          !run.content.endsWith("\n") &&
          !parsed.contentDelta.startsWith("\n");
        const chunkText = needsSep ? `\n\n${parsed.contentDelta}` : parsed.contentDelta;
        run.content += chunkText;
        deltaPayload.content = run.content;
        deltaPayload.content_delta = chunkText;
      }

      if (parsed.thinkingDelta) {
        run.thinking += parsed.thinkingDelta;
        deltaPayload.thinking = run.thinking;
        deltaPayload.thinking_delta = parsed.thinkingDelta;
      }

      if (parsed.toolCall) {
        const idx = run.toolCalls.findIndex((t) => t.id === parsed.toolCall!.id);
        if (idx >= 0) {
          const previous = run.toolCalls[idx];
          const update = parsed.toolCall;
          // Completion events may contain only the path, without the original edits.
          run.toolCalls[idx] = {
            ...previous, ...update,
            ...(previous.arguments && typeof previous.arguments === "object" && update.arguments && typeof update.arguments === "object"
              ? { arguments: { ...previous.arguments, ...update.arguments } } : {}),
          };
        } else {
          run.toolCalls.push(parsed.toolCall);
        }
        deltaPayload.tool_calls = [...run.toolCalls];
        // The renderer's `applyRequestStreamDelta` only merges text/thinking/tool_outputs;
        // tool call additions & status updates are applied via `snapshot` (`mergeRequestUpdateMessage`).
        run.dirtyForLiveRelay = true;
        this.emitLocal(run, "snapshot", {
          request: {
            uuid: run.requestId,
            conversation_uuid: run.conversationId,
            status: "processing",
            partial_content: run.content,
            partial_thinking: run.thinking,
            tool_calls: [...run.toolCalls],
            phases: [...run.phases],
            local: true,
            runtime_name: run.runtimeName,
          },
        });
      }

      if (Object.keys(deltaPayload).length > 0) {
        run.dirtyForLiveRelay = true;
        this.emitLocal(run, "delta", deltaPayload);
      }
    };

    run.child.stdout?.on("data", (chunk: Buffer | string) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        handleLine(line);
      }
    });

    run.child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrText += chunk.toString();
      if (stderrText.length > 8192) {
        stderrText = stderrText.slice(-8192);
      }
    });

    run.child.on("error", (err: Error) => {
      void this.finalizeRun(run, "failed", err.message || "Failed to execute local agent CLI");
    });

    run.child.on("close", (code: number | null) => {
      if (stdoutBuf.trim()) {
        handleLine(stdoutBuf);
        stdoutBuf = "";
      }
      if (run.canceled) {
        void this.finalizeRun(run, "canceled", "Canceled by user");
      } else if (failure) {
        void this.finalizeRun(run, "failed", failure);
      } else if (code === 0) {
        void this.finalizeRun(run, "completed");
      } else {
        const errMsg = stderrText.trim() || `Local agent exited with code ${code}`;
        void this.finalizeRun(run, "failed", errMsg);
      }
    });
  }

  private async flushLiveDeltaIfNeeded(run: ActiveRun, force: boolean): Promise<void> {
    if (run.finished || !run.cloudStartSynced || !this.cloudSync.isEnabled()) return;
    const now = Date.now();
    // On-demand relay: stream batched deltas immediately when viewers > 0, and always send a 10s
    // heartbeat (even while a viewer is watching an idle/waiting tool) so cloud never times out.
    const heartbeatDue = now - run.lastHeartbeatAt >= 10_000;
    const sendLiveState = force || (run.viewers > 0 && run.dirtyForLiveRelay);
    if (!sendLiveState && !heartbeatDue) {
      return;
    }

    run.lastHeartbeatAt = now;
    const contentDelta = sendLiveState ? run.content.slice(run.lastLiveDeltaContentLen) : "";
    if (sendLiveState) {
      run.lastLiveDeltaContentLen = run.content.length;
      run.dirtyForLiveRelay = false;
    }

    const payload: {
      request_uuid: string;
      content?: string;
      content_delta?: string;
      thinking?: string;
      tool_calls?: unknown[];
      phases?: unknown[];
    } = {
      request_uuid: run.requestId,
    };

    if (sendLiveState) {
      payload.content = run.content;
      if (contentDelta) payload.content_delta = contentDelta;
      if (run.thinking) payload.thinking = run.thinking;
      if (run.toolCalls.length > 0) payload.tool_calls = run.toolCalls;
      if (run.phases.length > 0) payload.phases = run.phases;
    }

    const res = await this.cloudSync.pushLiveDelta(payload);
    if (res.ok) {
      if (res.viewers !== run.viewers) {
        run.viewers = res.viewers;
        this.emitLocal(run, "viewers", { viewers: run.viewers });
      }
      if (res.canceled && !run.finished) {
        void this.cancelRun(run.requestId);
      }
    }
  }

  private async finalizeRun(
    run: ActiveRun,
    status: "completed" | "failed" | "canceled",
    errorMessage?: string
  ): Promise<void> {
    if (run.finished) return;
    run.finished = true;
    if (run.liveTimer) {
      clearInterval(run.liveTimer);
      run.liveTimer = null;
    }
    this.activeRuns.delete(run.requestId);
    this.cleanupRunMcpFiles(run);

    const fileDiff = status === "completed" ? await captureGitDiffSummary(run.target) : null;
    const finalContent = run.content.trim();
    const step = run.codexTotal && run.externalSessionId && run.target.kind !== "docker"
      ? await codexLastStep(run.externalSessionId, run.codexTotal, process.env.CODEX_HOME || path.join(os.homedir(), ".codex"))
      : undefined;
    if (step) {
      run.context.usedTokens = step.used;
      run.context.limit = step.limit ?? run.context.limit;
      run.context.source = "provider_usage";
    }
    if (run.context.source === "estimated") {
      run.context.usedTokens += estimateTokens(finalContent + run.thinking + JSON.stringify(run.toolCalls));
    }
    if (run.sessionFile && status === "completed" && run.externalSessionId) {
      try {
        fs.mkdirSync(path.dirname(run.sessionFile), { recursive: true, mode: 0o700 });
        fs.writeFileSync(run.sessionFile, JSON.stringify({
          id: run.externalSessionId, messageId: run.assistantMessageId,
          codexTotal: run.codexTotal, nativeLimit: step?.limit, usedTokens: run.context.usedTokens, compacted: run.context.compacted,
        }), { mode: 0o600 });
      } catch { /* A read-only profile must not prevent delivering the reply. */ }
    }
    const providerSession = run.externalSessionId
      ? {
          provider: run.providerKey,
          external_session_id: run.externalSessionId,
          cwd: run.target.kind === "local" || run.target.kind === "folder" ? run.target.folderPath || "" : run.target.workdir || "/workspace",
          cli_binary: run.provider,
        }
      : undefined;

    const provisionalTitle = run.title;
    if (status === "completed" && run.allowHarnessTitle && run.externalSessionId) {
      const native = await harnessTitle(run.provider, run.externalSessionId, run.target, buildEnrichedPath()).catch(() => "");
      if (native && native.length <= 80 && !/[\r\n]/.test(native)) run.title = native;
    }
    const renamed = run.title !== provisionalTitle;

    // Guaranteed durable Cloud Sync via persistent Outbox — enqueue & give flush a bounded head-start
    // before emitting the local terminal event so post-terminal fetchConversation sees the finished run.
    if (run.cloudStartSynced) {
      this.cloudSync.enqueueRunFinish(run.conversationId, run.requestId, {
        request_uuid: run.requestId,
        assistant_message_uuid: run.assistantMessageId,
        status,
        content: finalContent,
        thinking: run.thinking || null,
        phases: run.phases.length > 0 ? run.phases : null,
        tool_calls: run.toolCalls.length > 0 ? run.toolCalls : null,
        file_diff: fileDiff,
        error_message: errorMessage || null,
        title: run.title,
        provisional_title: renamed ? provisionalTitle : undefined,
        provider_session: providerSession,
      });
      await Promise.race([
        this.cloudSync.flush().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 1200)),
      ]);
    } else {
      // Started offline — enqueue full idempotent conversation sync so nothing is lost
      const messages: Array<Record<string, unknown>> = [
        {
          uuid: run.userMessageId,
          role: "user",
          parent_uuid: run.parentMessageId || null,
          content: run.prompt,
        },
      ];
      if (finalContent || run.thinking || run.toolCalls.length > 0) {
        messages.push({
          uuid: run.assistantMessageId,
          role: "assistant",
          parent_uuid: run.userMessageId,
          content: finalContent,
          thinking: run.thinking || null,
          phases: run.phases.length > 0 ? run.phases : null,
          tool_calls: run.toolCalls.length > 0 ? run.toolCalls : null,
          file_diff: fileDiff,
        });
      }
      this.cloudSync.enqueueConversationSync(
        run.conversationId,
        {
          conversation_uuid: run.conversationId,
          title: run.title,
          runtime_name: run.runtimeName,
          sandbox_uuid: run.sandboxUuid,
          cwd: run.cwd,
          messages,
          provider_session: providerSession,
        },
        run.requestId
      );
    }

    this.emitLocal(
      run,
      "terminal",
      {
        status,
        error_message: errorMessage || null,
        request: {
          uuid: run.requestId,
          conversation_uuid: run.conversationId,
          status,
          partial_content: finalContent,
          partial_thinking: run.thinking || null,
          tool_calls: run.toolCalls,
          phases: run.phases,
          file_diff: fileDiff,
          error_message: errorMessage || null,
          duration_seconds: Math.max(0, (Date.now() - run.startedAt) / 1000),
          local: true,
          localContext: run.context,
          harnessTitle: renamed ? run.title : undefined,
          provisionalTitle: renamed ? provisionalTitle : undefined,
          runtime_name: run.runtimeName,
        },
        assistant_message_uuid: run.assistantMessageId,
      },
      status
    );

    this.onRunFinished?.({
      conversationId: run.conversationId,
      requestId: run.requestId,
      status,
      title: run.title,
    });
  }

  async cancelRun(requestId: string): Promise<{ ok: boolean; error?: string }> {
    const run = this.activeRuns.get(requestId);
    if (!run || run.finished) {
      return { ok: false, error: "Active local run not found." };
    }
    run.canceled = true;
    try {
      run.child.kill("SIGTERM");
      setTimeout(() => {
        if (!run.finished) {
          try {
            run.child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 2000);
    } catch {
      // ignore
    }
    return { ok: true };
  }

  async stopAll(): Promise<void> {
    const ids = Array.from(this.activeRuns.keys());
    await Promise.allSettled(ids.map((id) => this.cancelRun(id)));
  }
}
