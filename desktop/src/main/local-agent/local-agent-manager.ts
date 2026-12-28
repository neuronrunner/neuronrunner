import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import type {
  LocalAgentCapabilities,
  LocalAgentProvider,
  LocalAgentProviderStatus,
  LocalAgentStreamEvent,
  LocalAgentTarget,
  StartLocalAgentRunInput,
  StartLocalAgentRunResult,
} from "../../shared/bridge-types";
import { isManagedContainerName, validateWorkspaceMountPath } from "../local-runtime/docker-runtime";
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
      if (
        hasNonEmptyFile(path.join(homeDir, ".claude", ".credentials.json")) ||
        hasNonEmptyFile(path.join(homeDir, ".claude", "credentials.json"))
      ) {
        return true;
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
      return `${pathExport}; (command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash) && agy -p "Say OK" --output-format text`;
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

const DOCKER_CAPABILITIES_PROBE_SCRIPT = [
  'export PATH="$HOME/.opencode/bin:$HOME/.gemini/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"',
  'has_file() { [ -f "$1" ] && [ -s "$1" ]; }',
  'c_avail=0; c_auth=0; if command -v claude >/dev/null 2>&1; then c_avail=1; if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] || [ -n "$ANTHROPIC_API_KEY" ] || [ -n "$ANTHROPIC_AUTH_TOKEN" ] || has_file "$HOME/.claude/.credentials.json" || has_file "$HOME/.claude/credentials.json" || has_file "/root/.claude/.credentials.json"; then c_auth=1; fi; fi; echo "claude:$c_avail:$c_auth"',
  'x_avail=0; x_auth=0; if command -v codex >/dev/null 2>&1; then x_avail=1; if [ -n "$OPENAI_API_KEY" ] || has_file "$HOME/.codex/auth.json" || has_file "/root/.codex/auth.json"; then x_auth=1; fi; fi; echo "codex:$x_avail:$x_auth"',
  'o_avail=0; if command -v opencode >/dev/null 2>&1; then o_avail=1; fi; echo "opencode:$o_avail:$o_avail"',
  'a_avail=0; a_auth=0; if command -v agy >/dev/null 2>&1; then a_avail=1; if [ -n "$GEMINI_API_KEY" ] || [ -n "$GOOGLE_API_KEY" ] || has_file "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" || has_file "$HOME/.config/antigravity/credential-user-scope" || has_file "$HOME/.gemini/oauth_creds.json" || has_file "/root/.gemini/antigravity-cli/antigravity-oauth-token" || has_file "/root/.config/antigravity/credential-user-scope" || has_file "/root/.gemini/oauth_creds.json"; then a_auth=1; fi; fi; echo "antigravity:$a_avail:$a_auth"',
].join("\n");

function inspectDockerContainerCapabilities(
  containerName: string
): Promise<Map<Exclude<LocalAgentProvider, "auto">, { available: boolean; authenticated: boolean }>> {
  return new Promise((resolve) => {
    if (!isManagedContainerName(containerName)) {
      resolve(new Map());
      return;
    }
    execFile(
      "docker",
      ["exec", containerName, "sh", "-lc", DOCKER_CAPABILITIES_PROBE_SCRIPT],
      { timeout: 5000, encoding: "utf8" },
      (err, stdout) => {
        if (err) {
          resolve(new Map());
          return;
        }
        resolve(parseDockerCapabilitiesOutput(stdout || ""));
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
const fs = require("node:fs");
const PROTOCOL_VERSION = "2024-11-05";

function loadConfig() {
  let url = (process.env.NR_MCP_BRIDGE_URL || "").trim();
  let token = (process.env.NR_MCP_BRIDGE_TOKEN || "").trim();
  const idx = process.argv.indexOf("--config");
  if (idx >= 0 && process.argv[idx + 1]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[idx + 1], "utf8"));
      if (parsed && typeof parsed.url === "string" && parsed.url.trim()) url = parsed.url.trim();
      if (parsed && typeof parsed.token === "string" && parsed.token.trim()) token = parsed.token.trim();
    } catch {}
  }
  return { url, token };
}

const CFG = loadConfig();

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
    const data = await bridgeCall({ action: "list" });
    const tools = (data && Array.isArray(data.tools)) ? data.tools : [];
    return { jsonrpc: "2.0", id, result: { tools } };
  }
  if (method === "tools/call") {
    const name = String(params.name || "").trim();
    const args = (params.arguments && typeof params.arguments === "object") ? params.arguments : {};
    const data = await bridgeCall({ action: "call", name, arguments: args });
    const result = (data && Object.prototype.hasOwnProperty.call(data, "result")) ? data.result : data;
    const isError = Boolean(result && typeof result === "object" && result.error);
    return {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(result) }],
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
import json
import os
import sys
import urllib.error
import urllib.request

PROTOCOL_VERSION = "2024-11-05"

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
        data = _bridge_call({"action": "list"})
        tools = data.get("tools") if isinstance(data, dict) else []
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": tools or []}}
    if method == "tools/call":
        name = str(params.get("name") or "").strip()
        arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        data = _bridge_call({"action": "call", "name": name, "arguments": arguments})
        result = data.get("result") if isinstance(data, dict) and "result" in data else data
        is_error = bool(isinstance(result, dict) and result.get("error"))
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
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

export function parseCliStreamLine(line: string, provider: string): ParsedCliLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, any>;
      const sessionId =
        typeof obj.session_id === "string"
          ? obj.session_id
          : typeof obj.sessionID === "string"
            ? obj.sessionID
            : typeof obj.thread_id === "string"
              ? obj.thread_id
              : typeof obj.conversation_id === "string"
                ? obj.conversation_id
                : undefined;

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
        return { contentDelta: `\n[Error] ${msg}\n`, externalSessionId: sessionId };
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
          return {
            toolCall: {
              id: String(su.tool_id || info.id || `agy_step_${su.step_index ?? 0}`),
              name: normalizeLocalToolName(String(su.tool_name || info.name || "tool")),
              ...(info.parameters && typeof info.parameters === "object" && Object.keys(info.parameters).length
                ? { arguments: info.parameters } : {}),
              status: stateUpper === "DONE" ? (info.error ? "failed" : "completed") : "running",
              result: info.output || info.error ? String(info.output || info.error) : undefined,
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

export function buildProviderCliArgs(
  provider: Exclude<LocalAgentProvider, "auto">,
  prompt: string,
  resumeSessionId?: string,
  mcpOptions?: PreparedMcpConfig | null
): { command: string; args: string[] } {
  switch (provider) {
    case "claude": {
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      if (mcpOptions?.claudeConfigPath) {
        args.push("--mcp-config", mcpOptions.claudeConfigPath);
      }
      if (resumeSessionId) {
        args.push("--resume", resumeSessionId);
      }
      return { command: "claude", args };
    }
    case "codex": {
      const args = ["exec", "--json"];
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
      args.push(prompt);
      return { command: "codex", args };
    }
    case "opencode": {
      const args = ["run", "--format", "json"];
      if (mcpOptions) {
        args.push("--standalone");
      }
      args.push(prompt);
      return { command: "opencode", args };
    }
    case "antigravity": {
      const args = ["-p", prompt];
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
      const script = mode
        ? `umask 077 && cat > ${shellSingleQuote(remotePath)} && chmod ${mode} ${shellSingleQuote(remotePath)}`
        : `cat > ${shellSingleQuote(remotePath)}`;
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

  private registerAntigravityMcpHost(runnerCommand: string, scriptPath: string, electronAsNode: boolean): Promise<void> {
    return new Promise((resolve) => {
      const args = ["mcp", "add"];
      if (electronAsNode) {
        args.push("--env", "ELECTRON_RUN_AS_NODE=1");
      }
      args.push("neuronrunner", runnerCommand, scriptPath);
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
    provider: Exclude<LocalAgentProvider, "auto">
  ): Promise<PreparedMcpConfig | null> {
    try {
      const mcpDir = path.join(this.userDataDir, "mcp");
      fs.mkdirSync(mcpDir, { recursive: true });
      const scriptPath = path.join(mcpDir, "nr-mcp-bridge.cjs");
      fs.writeFileSync(scriptPath, LOCAL_MCP_BRIDGE_SCRIPT, { encoding: "utf8", mode: 0o700 });

      const tokenConfigPath = path.join(mcpDir, `token-${requestId}.json`);
      fs.writeFileSync(
        tokenConfigPath,
        JSON.stringify({ url: bridgeUrl, token: bridgeToken }),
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
        await this.registerAntigravityMcpHost(runnerCommand, scriptPath, electronAsNode);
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
        `command -v agy >/dev/null 2>&1 && agy mcp add neuronrunner python3 ${shellSingleQuote(scriptPath)}`,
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

  async getCapabilities(target?: LocalAgentTarget | null): Promise<LocalAgentCapabilities> {
    if (target?.kind === "docker" && target.containerName && isManagedContainerName(target.containerName)) {
      const containerName = target.containerName;
      const probed = await inspectDockerContainerCapabilities(containerName);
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
      const firstAuthed = caps.providers.find((p) => p.available && p.authenticated);
      const firstAvail = caps.providers.find((p) => p.available);
      chosen = firstAuthed ? firstAuthed.id : firstAvail ? firstAvail.id : "claude";
    }
    const providerMeta = PROVIDER_DEFS.find((p) => p.id === chosen) ?? PROVIDER_DEFS[0];
    const providerStatus = caps.providers.find((p) => p.id === chosen);
    if (target.kind !== "docker" && providerStatus && !providerStatus.available) {
      return {
        ok: false,
        error: `${providerMeta.name} (${providerMeta.command}) is not installed on this computer. Open the Local Agent menu to install and sign in.`,
      };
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
    if (startRes?.ok && startRes.mcpBridgeToken && creds?.apiUrl) {
      const bridgeUrl = resolveBridgeUrlForTarget(creds.apiUrl, target.kind);
      childEnv.NR_MCP_BRIDGE_URL = bridgeUrl;
      childEnv.NR_MCP_BRIDGE_TOKEN = startRes.mcpBridgeToken;
      if (target.kind === "docker") {
        const prepareDocker = this.prepareDockerMcpImpl ?? this.prepareDockerMcpConfig.bind(this);
        mcpConfig = await prepareDocker(target.containerName!, requestId, bridgeUrl, startRes.mcpBridgeToken, chosen);
      } else {
        mcpConfig = await this.prepareHostMcpConfig(requestId, bridgeUrl, startRes.mcpBridgeToken, chosen);
      }
    }

    const promptSections: string[] = [];
    if (mcpConfig && !input.resumeSessionId && startRes?.mcpInstructions) {
      promptSections.push(startRes.mcpInstructions);
    }
    if (startRes?.savedContext) {
      promptSections.push(startRes.savedContext);
    }
    promptSections.push(prompt);
    const effectivePrompt = promptSections.join("\n\n");

    const cli = buildProviderCliArgs(chosen, effectivePrompt, input.resumeSessionId, mcpConfig);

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

    const run: ActiveRun = {
      requestId,
      conversationId,
      userMessageId,
      assistantMessageId,
      parentMessageId: input.parentMessageId,
      sandboxUuid: input.sandboxUuid,
      cwd: spawnCwd,
      prompt,
      title,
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

    const handleLine = (line: string) => {
      const parsed = parseCliStreamLine(line, run.provider);
      if (!parsed) return;
      if (parsed.externalSessionId) {
        run.externalSessionId = parsed.externalSessionId;
      }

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
    const providerSession = run.externalSessionId
      ? {
          provider: run.providerKey,
          external_session_id: run.externalSessionId,
          cwd: run.target.kind === "local" || run.target.kind === "folder" ? run.target.folderPath || "" : run.target.workdir || "/workspace",
          cli_binary: run.provider,
        }
      : undefined;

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
          runtime_name: run.runtimeName,
        },
        assistant_message_uuid: run.assistantMessageId,
      },
      status
    );

    // Guaranteed durable Cloud Sync via persistent Outbox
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
        provider_session: providerSession,
      });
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
