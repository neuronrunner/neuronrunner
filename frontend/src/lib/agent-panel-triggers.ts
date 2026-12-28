import { parsePreviewAddress } from "@/lib/browser-preview";

const NEURONRUNNER_MCP_PREFIXES = [
  "mcp__neuronrunner__",
  "neuronrunner__",
  "mcp_neuronrunner_",
  "neuronrunner_",
  "neuronrunner:",
  "neuronrunner/",
] as const;

export function normalizeWorkspaceToolName(rawName?: string | null): string {
  const raw = String(rawName || "").trim();
  if (!raw) return "";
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

export function isDesktopTriggerToolCall(tc: ToolCallTriggerCandidate | null | undefined): boolean {
  const normalized = normalizeWorkspaceToolName(getRawToolName(tc)).toLowerCase();
  return normalized === "desktop";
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
