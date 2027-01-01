import { terminalOutputText } from "@/components/chat/terminal-output";
import { hasToolResult, serializeToolResult, toolResultStatus } from "@/components/chat/tool-status";
import type { Message, ThinkingPhase, ToolCallInfo } from "@/stores/chat";

export interface NormalizeToolCallsOptions {
  defaultPendingStatus?: "calling" | "error";
}

function hasNonEmptyArgs(args: string | Record<string, unknown> | undefined): boolean {
  if (!args) return false;
  if (typeof args === "object") return Object.keys(args).length > 0;
  const trimmed = args.trim();
  return trimmed.length > 0 && trimmed !== "{}";
}

// A provider may finish a tool with just its path or status. Preserve the
// edit payload from the same call, including when arguments were serialized.
export function mergeToolArguments(previous: ToolCallInfo, next: ToolCallInfo): ToolCallInfo["arguments"] {
  if (!hasNonEmptyArgs(next.arguments)) return previous.arguments ?? next.arguments;
  if (!hasNonEmptyArgs(previous.arguments) || previous.arguments === next.arguments ||
      !/edit|patch|write|replace|file_change/i.test(next.name || previous.name)) return next.arguments;
  try {
    const before = typeof previous.arguments === "string" ? JSON.parse(previous.arguments) : previous.arguments;
    const after = typeof next.arguments === "string" ? JSON.parse(next.arguments) : next.arguments;
    if (before && after && typeof before === "object" && typeof after === "object" &&
        !Array.isArray(before) && !Array.isArray(after)) {
      const merged = { ...before, ...after };
      return typeof next.arguments === "string" ? JSON.stringify(merged) : merged;
    }
  } catch {
    // Raw patches and partial JSON are valid stream inputs.
  }
  return next.arguments;
}

export function normalizeToolCall(
  tc: any,
  options: NormalizeToolCallsOptions = {},
  fallbackIndex = 0
): ToolCallInfo {
  const defaultPendingStatus = options.defaultPendingStatus ?? "calling";
  const name = tc?.function?.name || tc?.name || "";
  const id = tc?.id || tc?.toolCallId || `tc_${fallbackIndex}_${name || "tool"}`;
  const rawArgs = tc?.function?.arguments ?? tc?.arguments;
  const argumentsValue =
    rawArgs === undefined || rawArgs === null || rawArgs === "" ? "{}" : rawArgs;
  const result = serializeToolResult(tc?.result);
  const output = terminalOutputText(tc?.output) || undefined;
  const durationMs =
    typeof tc?.durationMs === "number"
      ? tc.durationMs
      : typeof tc?.duration_ms === "number"
        ? tc.duration_ms
        : undefined;
  const rawStatus = typeof tc?.status === "string" ? tc.status.toLowerCase() : "";
  const status = hasToolResult(tc?.result)
    ? toolResultStatus(tc.result)
    : rawStatus === "error" || rawStatus === "failed"
      ? "error"
      : rawStatus === "done" || rawStatus === "completed"
        ? "done"
        : rawStatus === "calling" || rawStatus === "running"
          ? "calling"
          : defaultPendingStatus;

  return {
    ...tc,
    id,
    name,
    title: tc?.title || tc?.function_title,
    arguments: argumentsValue,
    result,
    output,
    status,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

export function normalizeToolCalls(
  toolCalls: any[] | undefined | null,
  options: NormalizeToolCallsOptions = {}
): ToolCallInfo[] {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls.map((tc, index) => normalizeToolCall(tc, options, index));
}

export interface RequestUpdatePayload {
  partial_content?: string | null;
  partial_thinking?: string | null;
  parent_uuid?: string | null;
  phases?: ThinkingPhase[] | null;
  tool_calls?: any[] | null;
}

/**
 * Merge a WebSocket `request_update` payload into the active `currentMessage`
 * without losing nested `function.arguments` or regressing ahead of newer
 * polled/streamed state.
 */
export function mergeRequestUpdateMessage(
  prev: Message | null | undefined,
  requestData: RequestUpdatePayload
): Message {
  const partialContent = requestData.partial_content ?? "";
  const partialThinking = requestData.partial_thinking ?? "";
  const incomingPhases = Array.isArray(requestData.phases) ? requestData.phases : [];
  const incomingToolCalls = normalizeToolCalls(requestData.tool_calls, {
    defaultPendingStatus: "calling",
  });

  const prevToolCalls = prev?.tool_calls ?? [];
  const prevById = new Map(prevToolCalls.map((tc) => [tc.id, tc]));

  let resolvedToolCalls: ToolCallInfo[] | undefined;
  if (incomingToolCalls.length >= prevToolCalls.length && incomingToolCalls.length > 0) {
    resolvedToolCalls = incomingToolCalls.map((tc) => {
      const existing = prevById.get(tc.id);
      if (!existing) return tc;
      return {
        ...tc,
        name: tc.name || existing.name,
        title: tc.title || existing.title,
        arguments: mergeToolArguments(existing, tc),
        result: tc.result !== undefined ? tc.result : existing.result,
        output: tc.output !== undefined ? tc.output : existing.output,
        durationMs: tc.durationMs !== undefined ? tc.durationMs : existing.durationMs,
      };
    });
  } else {
    resolvedToolCalls = prevToolCalls.length > 0 ? prevToolCalls : undefined;
  }

  const prevPhases = prev?.phases ?? [];
  const mergedIncomingPhases = incomingPhases.map((phase, idx) => {
    if (phase.durationMs !== undefined) return phase;
    const prevMatch = phase.toolCallId
      ? prevPhases.find((p) => p.toolCallId === phase.toolCallId && p.durationMs !== undefined)
      : prevPhases[idx];
    return prevMatch?.durationMs !== undefined
      ? { ...phase, durationMs: prevMatch.durationMs }
      : phase;
  });
  const resolvedPhases =
    mergedIncomingPhases.length >= prevPhases.length && mergedIncomingPhases.length > 0
      ? mergedIncomingPhases
      : prevPhases.length > 0
        ? prevPhases
        : undefined;

  const prevContent = prev?.content ?? "";
  const prevThinking = prev?.thinking ?? "";

  return {
    ...(prev || {
      role: "assistant",
      parent: requestData.parent_uuid ?? null,
      created_at: new Date().toISOString(),
      type: "text",
    }),
    content: prevContent.length > partialContent.length ? prevContent : partialContent,
    thinking:
      (prevThinking.length > partialThinking.length ? prevThinking : partialThinking) ||
      undefined,
    phases: resolvedPhases,
    tool_calls: resolvedToolCalls,
  };
}

export interface RequestStreamPayload {
  status?: string;
  model_type?: string;
  parent_uuid?: string | null;
  content_delta?: string;
  content_offset?: number;
  content_replace?: string;
  thinking_delta?: string;
  thinking_offset?: number;
  thinking_replace?: string;
  tool_outputs?: Array<{ id: string; text: string; offset?: number }>;
}

/**
 * Apply an incremental WebSocket `request_stream` delta onto `currentMessage`
 * using byte/character offsets so reconnect snapshots and live deltas never
 * duplicate or drop characters. Returns `needsSync: true` if a gap is detected.
 */
export function applyRequestStreamDelta(
  prev: Message | null | undefined,
  stream: RequestStreamPayload
): { message: Message; needsSync: boolean } {
  const base: Message = prev || {
    role: "assistant",
    content: "",
    parent: stream.parent_uuid ?? null,
    created_at: new Date().toISOString(),
    type: "text",
  };

  let nextContent = base.content ?? "";
  let nextThinking = base.thinking ?? "";
  let nextPhases = base.phases ? [...base.phases] : [];
  let nextToolCalls = base.tool_calls ? [...base.tool_calls] : undefined;
  let needsSync = false;

  const appendToPhase = (phaseType: "thinking" | "content", text: string) => {
    if (!text) return;
    if (phaseType === "content") {
      for (let i = nextPhases.length - 1; i >= 0; i--) {
        if (nextPhases[i].type === "thinking" && nextPhases[i].streaming) {
          nextPhases[i] = { ...nextPhases[i], streaming: false };
        }
      }
    }
    const last = nextPhases[nextPhases.length - 1];
    if (last && last.type === phaseType) {
      nextPhases[nextPhases.length - 1] = {
        ...last,
        chunk: `${last.chunk ?? ""}${text}`,
        streaming: true,
      };
    } else {
      nextPhases.push({
        type: phaseType,
        label: phaseType === "thinking" ? "Thinking…" : "",
        chunk: text,
        streaming: true,
      });
    }
  };

  const replacePhase = (phaseType: "thinking" | "content", text: string) => {
    if (phaseType === "content") {
      for (let i = nextPhases.length - 1; i >= 0; i--) {
        if (nextPhases[i].type === "thinking" && nextPhases[i].streaming) {
          nextPhases[i] = { ...nextPhases[i], streaming: false };
        }
      }
    }
    for (let i = nextPhases.length - 1; i >= 0; i--) {
      if (nextPhases[i].type === phaseType) {
        if (text) {
          nextPhases[i] = {
            ...nextPhases[i],
            chunk: text,
            streaming: true,
          };
        } else {
          nextPhases.splice(i, 1);
        }
        return;
      }
    }
    if (text) {
      nextPhases.push({
        type: phaseType,
        label: phaseType === "thinking" ? "Thinking…" : "",
        chunk: text,
        streaming: true,
      });
    }
  };

  if (typeof stream.thinking_replace === "string") {
    nextThinking = stream.thinking_replace;
    replacePhase("thinking", nextThinking);
  } else if (typeof stream.thinking_delta === "string" && stream.thinking_delta.length > 0) {
    const prevLen = nextThinking.length;
    const offset = typeof stream.thinking_offset === "number" ? stream.thinking_offset : prevLen;
    if (offset > prevLen) {
      needsSync = true;
    } else {
      const overlap = prevLen - offset;
      const tail = overlap > 0 ? stream.thinking_delta.slice(overlap) : stream.thinking_delta;
      if (tail.length > 0) {
        nextThinking += tail;
        appendToPhase("thinking", tail);
      }
    }
  }

  if (typeof stream.content_replace === "string") {
    nextContent = stream.content_replace;
    replacePhase("content", nextContent);
  } else if (typeof stream.content_delta === "string" && stream.content_delta.length > 0) {
    const prevLen = nextContent.length;
    const offset = typeof stream.content_offset === "number" ? stream.content_offset : prevLen;
    if (offset > prevLen) {
      needsSync = true;
    } else {
      const overlap = prevLen - offset;
      const tail = overlap > 0 ? stream.content_delta.slice(overlap) : stream.content_delta;
      if (tail.length > 0) {
        nextContent += tail;
        appendToPhase("content", tail);
      }
    }
  }

  if (Array.isArray(stream.tool_outputs) && stream.tool_outputs.length > 0) {
    if (!nextToolCalls || nextToolCalls.length === 0) {
      needsSync = true;
    } else {
      for (const item of stream.tool_outputs) {
        const idx = nextToolCalls.findIndex((tc) => tc.id === item.id);
        if (idx < 0) {
          needsSync = true;
          continue;
        }
        const tc = nextToolCalls[idx];
        const prevOut = tc.output ?? "";
        const offset = typeof item.offset === "number" ? item.offset : prevOut.length;
        if (offset > prevOut.length) {
          needsSync = true;
          continue;
        }
        const overlap = prevOut.length - offset;
        const tail = overlap > 0 ? item.text.slice(overlap) : item.text;
        if (tail.length > 0) {
          nextToolCalls[idx] = {
            ...tc,
            output: (prevOut + tail).slice(-65536),
          };
        }
      }
    }
  }

  return {
    message: {
      ...base,
      content: nextContent,
      thinking: nextThinking || undefined,
      phases: nextPhases.length > 0 ? nextPhases : base.phases,
      tool_calls: nextToolCalls,
    },
    needsSync,
  };
}
