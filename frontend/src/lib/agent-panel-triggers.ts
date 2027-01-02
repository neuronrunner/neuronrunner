import { parsePreviewAddress } from "@/lib/browser-preview";

const NEURONRUNNER_MCP_PREFIXES = [
  "mcp__neuronrunner__",
  "mcp__neuronrunner-desktop__",
  "neuronrunner__",
  "neuronrunner-desktop__",
  "mcp_neuronrunner_",
  "mcp_neuronrunner-desktop_",
  "neuronrunner_",
  "neuronrunner-desktop_",
  "neuronrunner:",
  "neuronrunner/",
] as const;

export function normalizeWorkspaceToolName(rawName?: string | null): string {
  let raw = String(rawName || "").trim();
  if (!raw) return "";
  if (raw.startsWith("default_api:")) {
    raw = raw.slice("default_api:".length);
  }
  for (const prefix of NEURONRUNNER_MCP_PREFIXES) {
    if (raw.startsWith(prefix)) {
      return raw.slice(prefix.length);
    }
  }
  return raw;
}

export interface ToolCallTriggerCandidate {
  id?: string;
  name?: string;
  function_name?: string;
  function?: { name?: string; arguments?: unknown };
  arguments?: unknown;
  args?: unknown;
  input?: unknown;
  status?: string;
}

function getRawToolName(tc: ToolCallTriggerCandidate | null | undefined): string {
  if (!tc || typeof tc !== "object") return "";
  return String(tc.name || tc.function_name || tc.function?.name || "").trim();
}

function parseToolArgs(tc: ToolCallTriggerCandidate | null | undefined): Record<string, unknown> {
  if (!tc || typeof tc !== "object") return {};
  const raw = tc.arguments ?? tc.args ?? tc.input ?? tc.function?.arguments;
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

const SHELL_TOOL_NAMES = new Set([
  "shell_exec",
  "run_command",
  "bash",
  "sh",
  "command_execution",
  "execute_command",
  "terminal",
]);

const DESKTOP_BROWSER_EXECUTABLES = new Set([
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome",
  "firefox",
]);

const DESKTOP_DISPLAY_GUI_EXECUTABLES = new Set([
  "xfce4-terminal",
  "thunar",
  "mousepad",
  "xdotool",
]);

const NON_GUI_BROWSER_FLAGS_RE =
  /(?:^|\s)(?:--headless(?:=\S+)?|--dump-dom|--print-to-pdf(?:=\S+)?|--screenshot(?:=\S+)?|--version|-v|--help|-h)(?=\s|$)/i;

function extractShellCommandString(args: Record<string, unknown>): string {
  for (const key of ["command", "CommandLine", "cmd", "script"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

function tokenizeSimpleShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(segment)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}

function isSegmentDesktopGuiLaunch(segment: string, hasDisplayOneContext: boolean, depth = 0): boolean {
  if (depth > 3) return false;
  const trimmed = segment.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;

  const tokens = tokenizeSimpleShellSegment(trimmed);
  if (tokens.length === 0) return false;

  let hasDisplayOne = hasDisplayOneContext || /(?:^|\s)DISPLAY=(?:"|')?:1(?:\.0)?(?:"|')?(?=\s|$)/.test(trimmed);
  let idx = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      if (/^DISPLAY=:1(?:\.0)?$/.test(tok)) hasDisplayOne = true;
      idx += 1;
      continue;
    }
    const base = tok.split("/").pop()?.toLowerCase() || "";
    if (base === "env" || base === "nohup" || base === "setsid" || base === "sudo" || base === "dbus-run-session") {
      idx += 1;
      while (idx < tokens.length && tokens[idx].startsWith("-")) {
        if (tokens[idx] === "--") {
          idx += 1;
          break;
        }
        idx += 1;
      }
      continue;
    }
    if (base === "timeout") {
      idx += 1;
      while (idx < tokens.length && tokens[idx].startsWith("-")) idx += 1;
      if (idx < tokens.length) idx += 1; // duration
      continue;
    }
    if (base === "bash" || base === "sh" || base === "zsh") {
      // Unwrap inline `bash -lc "..."` / `sh -c "..."` commands.
      let flagIdx = idx + 1;
      while (flagIdx < tokens.length && tokens[flagIdx].startsWith("-")) {
        if (/^-[a-z]*c[a-z]*$/i.test(tokens[flagIdx]) && flagIdx + 1 < tokens.length) {
          return isShellDesktopGuiLaunch(tokens[flagIdx + 1], hasDisplayOne, depth + 1);
        }
        flagIdx += 1;
      }
      return false;
    }
    if (base === "python" || base === "python3") {
      const rest = tokens.slice(idx + 1);
      const scriptIdx = rest.findIndex((t) => !t.startsWith("-"));
      if (scriptIdx >= 0) {
        const scriptBase = rest[scriptIdx].split("/").pop()?.toLowerCase() || "";
        if (scriptBase === "neuronrunner-desktop.py" || scriptBase === "neuronrunner_desktop.py") {
          const scriptArgs = rest.slice(scriptIdx + 1);
          return scriptArgs.includes("--ensure") || scriptArgs.includes("--run");
        }
      }
      return false;
    }
    break;
  }

  if (idx >= tokens.length) return false;
  const execBase = tokens[idx].split("/").pop()?.toLowerCase() || "";
  const restStr = tokens.slice(idx + 1).join(" ");

  if (execBase === "start-desktop.sh") {
    return true;
  }
  if (execBase === "neuronrunner-desktop.py" || execBase === "neuronrunner_desktop.py") {
    return /(?:^|\s)(?:--ensure|--run)(?=\s|$)/.test(restStr);
  }
  if (DESKTOP_BROWSER_EXECUTABLES.has(execBase)) {
    return !NON_GUI_BROWSER_FLAGS_RE.test(restStr);
  }
  if (DESKTOP_DISPLAY_GUI_EXECUTABLES.has(execBase)) {
    if (execBase === "xdotool") {
      return /(?:^|\s)(?:mousemove|click|mousedown|mouseup|key|type|windowactivate|windowfocus)(?=\s|$)/i.test(restStr);
    }
    return hasDisplayOne;
  }
  return false;
}

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        current += ch + command[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    const next = command[i + 1];
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim()) segments.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "|") {
      if (current.trim()) segments.push(current);
      current = "";
      continue;
    }
    if (ch === "&") {
      const prev = i > 0 ? command[i - 1] : "";
      // Preserve redirections like 2>&1 and &>/dev/null; split trailing/backgrounding `&`.
      if (prev !== ">" && next !== ">") {
        if (current.trim()) segments.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current);
  return segments;
}

export function isShellDesktopGuiLaunch(command: string, hasDisplayOneContext = false, depth = 0): boolean {
  if (!command || typeof command !== "string") return false;
  const globalDisplayOne =
    hasDisplayOneContext || /(?:^|\s|;)export\s+DISPLAY=(?:"|')?:1(?:\.0)?(?:"|')?(?=\s|;|$)/.test(command);
  const segments = splitShellSegments(command);
  for (const seg of segments) {
    if (isSegmentDesktopGuiLaunch(seg, globalDisplayOne, depth)) {
      return true;
    }
  }
  return false;
}

export function isDesktopTriggerToolCall(tc: ToolCallTriggerCandidate | null | undefined): boolean {
  const normalized = normalizeWorkspaceToolName(getRawToolName(tc)).toLowerCase();
  if (normalized === "desktop") return true;

  if (normalized === "call_mcp_tool" || normalized === "use_mcp_tool") {
    const args = parseToolArgs(tc);
    const wrappedServer = String(args.server_name ?? args.server ?? "").trim().toLowerCase();
    const wrappedTool = normalizeWorkspaceToolName(String(args.tool_name ?? args.tool ?? "")).toLowerCase();
    if (
      wrappedTool === "desktop" &&
      (!wrappedServer || wrappedServer === "neuronrunner" || wrappedServer === "neuronrunner-desktop")
    ) {
      return true;
    }
  }

  if (SHELL_TOOL_NAMES.has(normalized)) {
    const args = parseToolArgs(tc);
    const cmd = extractShellCommandString(args);
    if (cmd && isShellDesktopGuiLaunch(cmd)) {
      return true;
    }
  }

  return false;
}

export function isLiveBrowserTriggerToolCall(tc: ToolCallTriggerCandidate | null | undefined): boolean {
  const normalized = normalizeWorkspaceToolName(getRawToolName(tc)).toLowerCase();
  if (!normalized) return false;
  if (normalized === "browser") return true;
  if (
    normalized.startsWith("browser_") ||
    normalized.includes("__browser_")
  ) {
    return true;
  }
  if (normalized === "call_mcp_tool" || normalized === "use_mcp_tool") {
    const args = parseToolArgs(tc);
    const wrappedTool = normalizeWorkspaceToolName(String(args.tool_name ?? args.tool ?? "")).toLowerCase();
    if (wrappedTool === "browser" || wrappedTool.startsWith("browser_")) {
      return true;
    }
  }
  return false;
}

/**
 * Returns a validated navigable URL/address when an agent calls the built-in
 * `browser` tool (action="navigate") or Playwright/MCP `browser_navigate` / `browser_open`.
 * Returns null for non-navigation actions or invalid/unsafe URLs.
 */
export function extractBrowserTriggerUrl(
  tc: ToolCallTriggerCandidate | null | undefined,
): string | null {
  const normalized = normalizeWorkspaceToolName(getRawToolName(tc)).toLowerCase();
  if (!normalized) return null;

  const isBuiltinBrowser = normalized === "browser";
  const isNavigateTool =
    normalized === "browser_navigate" ||
    normalized === "browser_open" ||
    normalized.endsWith("__browser_navigate") ||
    normalized.endsWith("__browser_open");

  if (!isBuiltinBrowser && !isNavigateTool) return null;

  const args = parseToolArgs(tc);
  if (isBuiltinBrowser) {
    const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
    if (action && action !== "navigate" && action !== "open") {
      return null;
    }
  }

  let candidate = "";
  if (typeof args.url === "string" && args.url.trim()) {
    candidate = args.url.trim();
  } else if (typeof args.address === "string" && args.address.trim()) {
    candidate = args.address.trim();
  } else if (typeof args.port === "number" && Number.isInteger(args.port) && args.port > 0) {
    candidate = `http://localhost:${args.port}`;
  } else if (typeof args.port === "string" && /^\d+$/.test(args.port.trim())) {
    candidate = `http://localhost:${args.port.trim()}`;
  }

  if (!candidate) return null;

  try {
    const parsed = parsePreviewAddress(candidate);
    return parsed.kind === "workspace"
      ? `http://localhost:${parsed.port}${parsed.path}`
      : parsed.url;
  } catch {
    return null;
  }
}

export function getToolCallTriggerKey(
  tc: ToolCallTriggerCandidate | null | undefined,
  fallbackIndex: number,
  extra = "",
): string {
  const id = typeof tc?.id === "string" && tc.id.trim() ? tc.id.trim() : `idx-${fallbackIndex}`;
  return extra ? `${id}:${extra}` : id;
}

export interface WorktreeToolSyncEvent {
  action: "set" | "clear" | "removed";
  projectUuid?: string;
  path?: string;
  name?: string;
  branch?: string;
  removedPath?: string;
}

function parseToolResultObject(tc: any): Record<string, unknown> | null {
  if (!tc || typeof tc !== "object") return null;
  const raw = tc.result ?? tc.output ?? tc.response;
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    // Handle MCP result wrapper { content: [{ type: "text", text: "{...}" }] }
    const content = (raw as any).content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && typeof block.text === "string") {
          try {
            const inner = JSON.parse(block.text);
            if (inner && typeof inner === "object" && !Array.isArray(inner)) return inner as Record<string, unknown>;
          } catch {
            // ignore
          }
        }
      }
    }
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function extractWorktreeSyncEvent(
  tc: ToolCallTriggerCandidate | null | undefined,
): WorktreeToolSyncEvent | null {
  const normalized = normalizeWorkspaceToolName(getRawToolName(tc)).toLowerCase();
  if (
    normalized !== "worktree_create" &&
    normalized !== "worktree_switch" &&
    normalized !== "worktree_remove"
  ) {
    return null;
  }
  const parsed = parseToolResultObject(tc);
  if (!parsed || parsed.status !== "ok") return null;
  const projectUuid = typeof parsed.project_uuid === "string" && parsed.project_uuid.trim()
    ? parsed.project_uuid.trim()
    : undefined;

  if (normalized === "worktree_remove") {
    const removedPath = typeof parsed.removed_worktree_path === "string" ? parsed.removed_worktree_path.trim() : "";
    return { action: "removed", projectUuid, removedPath };
  }

  if (normalized === "worktree_create" && parsed.switched === false) {
    return null;
  }

  const wtPath = typeof parsed.worktree_path === "string" ? parsed.worktree_path.trim() : "";
  const isMain = parsed.is_main === true || !wtPath;
  if (isMain) {
    return { action: "clear", projectUuid };
  }
  const name =
    (typeof parsed.worktree_name === "string" && parsed.worktree_name.trim()) ||
    wtPath.split("/").filter(Boolean).pop() ||
    "worktree";
  const branch =
    (typeof parsed.branch === "string" && parsed.branch.trim()) || name;
  return { action: "set", projectUuid, path: wtPath, name, branch };
}
