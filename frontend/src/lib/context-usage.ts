export type ContextBreakdownKey =
  | "system"
  | "tools"
  | "user_messages"
  | "assistant_messages"
  | "tool_activity"
  | "attachments"
  | "session_overhead"
  | "draft";

export interface ContextBreakdownItem {
  key: ContextBreakdownKey;
  tokens: number;
  count: number;
}

export interface LastRequestUsage {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  last_context_tokens?: number | null;
  model_name: string | null;
  provider: string;
  created_at: string;
}

export interface ContextSyncStatus {
  mode: "resume" | "delta" | "fresh" | "api";
  delta_turns: number;
  synced_providers: Array<{ provider: string; updated_at: string }>;
  handoff_byte_limit: number | null;
}

export interface ConversationContextResponse {
  conversation_id: string | null;
  model: {
    name: string;
    display_name: string;
    provider: string;
    is_byos: boolean;
    context_length: number;
  };
  context_limit: number;
  used_tokens: number;
  remaining_tokens: number;
  used_percent: number;
  remaining_percent: number;
  source: "provider_usage" | "estimated";
  last_request_usage: LastRequestUsage | null;
  breakdown: ContextBreakdownItem[];
  sync: ContextSyncStatus;
  compacted?: boolean;
}

export type ContextRingTone = "healthy" | "warning" | "critical";

export interface ComputedContextSnapshot extends ConversationContextResponse {
  draft_tokens: number;
  ring_tone: ContextRingTone;
}

export interface ClientMessageLike {
  role: string;
  content?: string;
  tool_calls?: Array<{
    name?: string;
    arguments?: unknown;
    result?: unknown;
    output?: unknown;
  }>;
  attachments?: Array<{
    file_size?: number;
    content_type?: string | null;
    original_name?: string;
  }>;
}

export interface StagedFileLike {
  size?: number;
  type?: string;
  name?: string;
}

export const DEFAULT_CONTEXT_LIMIT = 128_000;

export function estimateClientTokens(text: string | null | undefined): number {
  if (!text) return 0;
  const s = String(text);
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

export function estimateStagedFileTokens(files: StagedFileLike[] | null | undefined): number {
  if (!files || files.length === 0) return 0;
  let total = 0;
  for (const file of files) {
    const type = (file?.type || "").toLowerCase();
    const name = (file?.name || "").toLowerCase();
    const isImage = type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
    if (isImage) {
      total += 1024;
    } else {
      const sizeBytes = Math.max(0, Number(file?.size || 0));
      total += Math.min(6000, Math.max(64, Math.floor(sizeBytes / 4)));
    }
  }
  return total;
}

export function getContextRingTone(remainingPercent: number): ContextRingTone {
  if (remainingPercent <= 15) return "critical";
  if (remainingPercent <= 35) return "warning";
  return "healthy";
}

export function formatCompactTokens(tokens: number): string {
  const value = Math.max(0, Math.round(Number(tokens) || 0));
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${m >= 10 ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (value >= 10_000) {
    return `${Math.round(value / 1_000)}k`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  return String(value);
}

export function formatContextPercent(percent: number): string {
  const pct = Number(percent);
  if (!Number.isFinite(pct) || pct <= 0) return "0";
  if (pct >= 100) return "100";
  if (pct < 1) return "<1";
  if (pct > 99) return ">99";
  return String(Math.round(pct));
}

export function estimateLocalContextUsage(params: {
  conversationId: string | null;
  modelName: string;
  modelDisplayName?: string;
  provider?: string;
  isByos?: boolean;
  contextLength?: number | null;
  systemPrompt?: string;
  messages: ClientMessageLike[];
}): ConversationContextResponse {
  const contextLimit =
    params.contextLength && params.contextLength > 0
      ? Math.round(params.contextLength)
      : DEFAULT_CONTEXT_LIMIT;
  const isByos = Boolean(params.isByos);

  const systemBaseTokens = isByos ? 450 : 1400;
  const systemTokens = systemBaseTokens + estimateClientTokens(params.systemPrompt);

  let userTokens = 0;
  let userCount = 0;
  let assistantTokens = 0;
  let assistantCount = 0;
  let toolActivityTokens = 0;
  let toolCallCount = 0;
  let attachmentTokens = 0;
  let attachmentCount = 0;

  const messages = params.messages || [];
  const assistantIndices: number[] = [];
  messages.forEach((m, idx) => {
    if (m.role === "assistant") assistantIndices.push(idx);
  });
  const recentAssistant = new Set(assistantIndices.slice(-4));

  messages.forEach((msg, idx) => {
    if (msg.role === "user") {
      userCount += 1;
      userTokens += 4 + estimateClientTokens(msg.content);
      for (const att of msg.attachments || []) {
        attachmentCount += 1;
        const ctype = (att.content_type || "").toLowerCase();
        if (ctype.startsWith("image/")) {
          attachmentTokens += 1024;
        } else {
          const sizeBytes = Math.max(0, Number(att.file_size || 0));
          attachmentTokens += Math.min(6000, Math.max(64, Math.floor(sizeBytes / 4)));
        }
      }
    } else if (msg.role === "assistant") {
      assistantCount += 1;
      assistantTokens += 4 + estimateClientTokens(msg.content);
      const calls = msg.tool_calls || [];
      if (calls.length > 0) {
        toolCallCount += calls.length;
        const maxChars = recentAssistant.has(idx) ? 8000 : 1200;
        let rawChars = 0;
        for (const tc of calls) {
          const argStr =
            typeof tc.arguments === "string"
              ? tc.arguments
              : JSON.stringify(tc.arguments || {});
          const resStr =
            typeof tc.result === "string"
              ? tc.result
              : JSON.stringify(tc.result ?? tc.output ?? "");
          rawChars += Math.min(250, argStr.length) + Math.min(400, resStr.length) + 40;
        }
        toolActivityTokens += Math.ceil(Math.min(maxChars, rawChars) / 4);
      }
    }
  });

  const usedTokens =
    systemTokens + userTokens + assistantTokens + toolActivityTokens + attachmentTokens;
  const remainingTokens = Math.max(0, contextLimit - usedTokens);
  const usedPercent =
    contextLimit > 0 ? Math.min(100, Number(((usedTokens / contextLimit) * 100).toFixed(2))) : 0;
  const remainingPercent = Math.max(0, Number((100 - usedPercent).toFixed(2)));

  return {
    conversation_id: params.conversationId,
    model: {
      name: params.modelName,
      display_name: params.modelDisplayName || params.modelName,
      provider: params.provider || "",
      is_byos: isByos,
      context_length: contextLimit,
    },
    context_limit: contextLimit,
    used_tokens: usedTokens,
    remaining_tokens: remainingTokens,
    used_percent: usedPercent,
    remaining_percent: remainingPercent,
    source: "estimated",
    last_request_usage: null,
    breakdown: [
      { key: "system", tokens: systemTokens, count: 1 },
      { key: "tools", tokens: 0, count: 0 },
      { key: "user_messages", tokens: userTokens, count: userCount },
      { key: "assistant_messages", tokens: assistantTokens, count: assistantCount },
      { key: "tool_activity", tokens: toolActivityTokens, count: toolCallCount },
      { key: "attachments", tokens: attachmentTokens, count: attachmentCount },
      { key: "session_overhead", tokens: 0, count: 0 },
    ],
    sync: {
      mode: isByos ? "fresh" : "api",
      delta_turns: 0,
      synced_providers: [],
      handoff_byte_limit: null,
    },
  };
}

export function mergeDraftIntoContext(
  base: ConversationContextResponse,
  draftText: string,
  stagedFiles: StagedFileLike[] = []
): ComputedContextSnapshot {
  const textTokens = estimateClientTokens(draftText);
  const fileTokens = estimateStagedFileTokens(stagedFiles);
  const draftTokens = textTokens + fileTokens;
  const draftCount = (textTokens > 0 ? 1 : 0) + stagedFiles.length;

  const contextLimit = Math.max(1, base.context_limit || DEFAULT_CONTEXT_LIMIT);
  const usedTokens = Math.max(0, (base.used_tokens || 0) + draftTokens);
  const remainingTokens = Math.max(0, contextLimit - usedTokens);
  const usedPercent = Math.min(100, Number(((usedTokens / contextLimit) * 100).toFixed(2)));
  const remainingPercent = Math.max(0, Number((100 - usedPercent).toFixed(2)));

  const breakdown: ContextBreakdownItem[] = [
    ...(base.breakdown || []),
    ...(draftTokens > 0 ? [{ key: "draft" as const, tokens: draftTokens, count: draftCount }] : []),
  ];

  return {
    ...base,
    context_limit: contextLimit,
    used_tokens: usedTokens,
    remaining_tokens: remainingTokens,
    used_percent: usedPercent,
    remaining_percent: remainingPercent,
    breakdown,
    draft_tokens: draftTokens,
    ring_tone: getContextRingTone(remainingPercent),
  };
}


export function applyLocalUsage(base: ConversationContextResponse, usage: import("./desktop-bridge-types").LocalContextUsage): ConversationContextResponse {
  const used = usage.usedTokens;
  const percent = Math.min(100, (used / usage.limit) * 100);
  return {
    ...base,
    model: { ...base.model, context_length: usage.limit },
    context_limit: usage.limit,
    used_tokens: used,
    remaining_tokens: Math.max(0, usage.limit - used),
    used_percent: percent,
    remaining_percent: 100 - percent,
    source: usage.source,
    compacted: usage.compacted,
    breakdown: [{ key: "session_overhead", tokens: used, count: 1 }],
    sync: { ...base.sync, mode: usage.resumed ? "resume" : "fresh" },
  };
}
