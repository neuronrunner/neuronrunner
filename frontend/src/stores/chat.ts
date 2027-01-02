import type { LocalAgentStreamEvent, LocalContextUsage, StartLocalAgentRunInput } from "@/lib/desktop-bridge-types";
import { env } from "@/lib/env";
import { workspaceHeaders, notifyInsufficientBalanceIfNeeded } from "@/lib/axios";
import {
  getActiveLocalAgentProvider,
  getActiveLocalAgentTarget,
  inferLocalAgentProviderFromModel,
  subscribeToLocalAgentRun,
  subscribeToRequest,
  type RequestStreamSubscription,
} from "@/lib/request-stream";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import useSidebarStore from "./sidebar";
import useSandboxProjectsStore from "./sandbox-projects";
import { getWorktreeProjectKey, useChatBranchStore } from "@/stores/chat-branch";
import { useRepositoryChanges } from "@/hooks/use-repository-status";
import useWorkspaceTabsStore from "./workspace-tabs";
import frontendExtension from "@cloud";
import { DEFAULT_CHAT_MODEL, DEFAULT_PLATFORM_MODELS } from "@/lib/default-models";
import useModelStore from "./search-models";
import useRecentModelsStore from "./recent-models";
import {
  extractModelKey,
  getModelReasoningSpec,
  isReasoningTier,
  resolveModelReasoningTier,
  type ReasoningMode,
  type ReasoningTier,
} from "@/lib/reasoning";
import { toaster } from "@/components/ui/toaster";
import { formatToolName } from "@/components/chat/tool-status";
import {
  extractBrowserTriggerUrl,
  extractWorktreeSyncEvent,
  getToolCallTriggerKey,
  isDesktopTriggerToolCall,
  isLiveBrowserTriggerToolCall,
} from "@/lib/agent-panel-triggers";
import {
  applyRequestStreamDelta,
  mergeRequestUpdateMessage,
  normalizeToolCalls,
  mergeToolArguments,
} from "@/components/chat/normalize-tool-calls";
import i18n from "@/i18n";

const fileToDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

const findKnownModelRecord = (modelIdentifier?: string) => {
  const key = extractModelKey(modelIdentifier).toLowerCase();
  if (!key) return undefined;
  const recentModels = useRecentModelsStore.getState?.().recentModels || [];
  const searchModels = useModelStore.getState?.().models || [];
  return (
    recentModels.find((m: any) => extractModelKey(m?.name).toLowerCase() === key) ||
    searchModels.find((m) => extractModelKey(m?.name).toLowerCase() === key) ||
    DEFAULT_PLATFORM_MODELS.find((m) => extractModelKey(m?.name).toLowerCase() === key)
  );
};

// Workspace slugs lose punctuation and may be truncated. Recent models and
// older caches may lack the native ID, so consult the full catalog first.
async function resolveLocalModel(name: string, token: string, signal: AbortSignal) {
  const key = extractModelKey(name);
  const record = useModelStore.getState().models.find(m => m.name === key);
  const provider = record?.provider_name === "opencode_sub" || key.includes("-byos-opencode-") ? "opencode"
    : record?.provider_name === "antigravity_sub" || key.includes("-byos-antigravity-") ? "antigravity"
    : record?.provider_name === "anthropic_sub" || key.includes("-byos-claude-") ? "claude"
    : record?.provider_name === "openai_sub" || /-byos-(gpt|codex)-/.test(key) ? "codex"
    : undefined;
  if (!provider) return { name, provider };
  if (record?.external_model_id) return { name: record.external_model_id, provider };
  if (key.startsWith("nr-byos-opencode-")) return { name: key, provider };
  const response = await fetch(`${env.API_URL}/models/${encodeURIComponent(key)}/?fields=external_model_id`, {
    headers: { ...workspaceHeaders(), Authorization: `Bearer ${token}` },
    signal,
  });
  const externalId = response.ok && (await response.json()).external_model_id;
  if (!externalId) {
    throw new Error(i18n.t(provider === "opencode" ? "chat:store.openCodeModelMissing" : "chat:store.localModelMissing"));
  }
  return { name: externalId as string, provider };
}

// Follow only the selected parent chain. Exclude hidden reasoning and raw tool
// results, and bound IPC even when a conversation contains large pasted files.
export function localHistory(messages: Message[], parent?: string): NonNullable<StartLocalAgentRunInput["history"]> {
  const byId = new Map(messages.map(message => [message.uuid, message]));
  const chain: Message[] = [];
  while (parent) {
    const message = byId.get(parent);
    if (!message) break;
    byId.delete(parent);
    if (message.type !== "error" && message.content &&
        (message.role === "user" || message.role === "assistant")) chain.push(message);
    parent = message.parent || undefined;
  }
  const result: NonNullable<StartLocalAgentRunInput["history"]> = { messages: [], compacted: !!parent };
  let available = 128 * 1024;
  for (let i = 0; i < chain.length; i++) {
    const { role, content } = chain[i];
    const root = i === chain.length - 1;
    const limit = root ? available : available - 8192;
    if (limit < 64 || (!root && i >= 255)) {
      result.compacted = true;
      continue;
    }
    let text = content;
    if (text.length > limit) {
      result.compacted = true;
      const half = Math.floor((limit - 5) / 2);
      text = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, "") + " […] " +
        text.slice(-half).replace(/^[\uDC00-\uDFFF]/, "");
    }
    available -= text.length;
    if (role === "user" || role === "assistant") result.messages.push({ role, content: text });
  }
  result.messages.reverse();
  return result;
}

// Cache counters only. A restored measurement belongs to one exact reply.
type LocalMeasurement = { uuid: string; model: string; usage: LocalContextUsage };
const measurementKey = "nr-local-context-v1";
function recentMeasurements(): LocalMeasurement[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(measurementKey) || "[]");
    return Array.isArray(parsed) ? parsed.filter(item => typeof item?.uuid === "string" &&
      typeof item.model === "string" && Number.isSafeInteger(item.usage?.limit) && item.usage.limit > 0 &&
      Number.isSafeInteger(item.usage.usedTokens) && item.usage.usedTokens >= 0) : [];
  } catch { return []; }
}

function rememberMeasurement(item: LocalMeasurement) {
  try {
    const recent = recentMeasurements().filter(previous => previous.uuid !== item.uuid);
    localStorage.setItem(measurementKey, JSON.stringify([item, ...recent.slice(0, 99)]));
  } catch { /* Optional when browser storage is unavailable. */ }
}

const INITIAL_DEFAULT_MODEL = DEFAULT_CHAT_MODEL;
const INITIAL_DEFAULT_REASONING_SPEC = getModelReasoningSpec(
  DEFAULT_PLATFORM_MODELS.find((m) => m.name === INITIAL_DEFAULT_MODEL) ?? {
    name: INITIAL_DEFAULT_MODEL,
    is_reasoning: false,  // the OpenCode default has no reasoning effort
  },
  DEFAULT_PLATFORM_MODELS
);

const isModelVisionCapable = (modelIdentifier?: string): boolean => {
  if (!modelIdentifier) return false;
  const norm = extractModelKey(modelIdentifier).toLowerCase();
  const def = findKnownModelRecord(norm);
  if (def && typeof def.supports_vision === "boolean") return def.supports_vision;
  return /gpt-4|gpt-5|gpt-6|claude|gemini|grok|step-5|vision|vl|multimodal/i.test(norm);
};

const resolveModelDisplayName = (modelIdentifier?: string): string | undefined => {
  if (!modelIdentifier) return undefined;
  const norm = extractModelKey(modelIdentifier).toLowerCase();
  const storeMatch = useModelStore
    .getState()
    .models.find((m) => m.name === modelIdentifier || extractModelKey(m.name).toLowerCase() === norm);
  if (storeMatch?.display_name) {
    return storeMatch.display_name.replace(/\s*\(BYOS\)\s*$/i, "").trim();
  }
  const def = findKnownModelRecord(norm);
  return def?.display_name;
};

export type Role = "user" | "assistant" | "system";

export interface ImageData {
  uuid: string;
  image_uuid?: string;
  image_url: string;
  prompt: string;
  negative_prompt: string;
  width: number;
  height: number;
  seed: number | null;
  model?: string;
  tag?: string;
  created_at: string;
  shared?: boolean;
}

export interface AttachmentData {
  uuid?: string;
  original_name: string;
  content_type?: string | null;
  file_size: number;
  created_at?: string;
  download_url?: string;
  local_file?: File;
}

export interface Message {
  localContext?: LocalContextUsage;
  role: Role;
  content: string;
  thinking?: string;
  thinkingSummary?: string;
  thinkingTokens?: { input: number; output: number };
  totalDurationMs?: number;
  thinkingSegments?: string[];
  phases?: ThinkingPhase[];
  uuid?: string;
  /** Stable client-side render key preserved when a temporary UUID is replaced by a server UUID. */
  clientKey?: string;
  /** A local or canceled reply may be visible before the server persists it. */
  pendingHistorySync?: boolean;
  request_uuid?: string | null;
  parent?: string | null;
  created_at?: string;
  title?: string;
  type?: "text" | "image" | "error";
  model?: string;
  modelDisplayName?: string;
  tag?: string;
  images?: ImageData[];
  attachments?: AttachmentData[];
  tool_calls?: ToolCallInfo[];
  error?: string;
  file_diff?: FileDiffData;
  /**
   * Artifacts produced by the agent's `sandbox_generate` tool — image/video/
   * audio/code files stored in R2 and rendered inline below the message text.
   */
  content_blocks?: SandboxContentBlock[];
  /** Last streamed text chunk delta. */
  lastChunk?: string;
  /** Transient per-chunk deltas while streaming; cleared when the stream ends. */
  streamChunks?: string[];
}

export interface FileChangeItem {
  path: string;
  status: "modified" | "added" | "deleted";
  additions: number;
  deletions: number;
  diff?: string;
}

export interface FileDiffData {
  has_changes: boolean;
  files: FileChangeItem[];
  total_additions: number;
  total_deletions: number;
  raw_diff?: string;
  head_commit?: string;
  undone?: boolean;
}

export interface SandboxContentBlock {
  content_url: string;
  mime?: string;
  return_type?: "image" | "video" | "audio" | "code" | "text";
  size_bytes?: number;
  /** Optional execution_id (SandboxExecution.uuid) for cost telemetry surfacing. */
  execution_id?: string;
  /** Cost snapshot surfaced on the message (USD). */
  cost_usd?: string;
  /** Original tool call from where this content came. */
  title?: string;
}

export interface ThinkingPhase {
  type: "thinking" | "thinking_done" | "tool_call" | "tool_result" | "content";
  label: string;
  toolName?: string;
  toolCallId?: string;
  round?: number;
  chunk?: string;
  streaming?: boolean;
  durationMs?: number;
}

export interface ToolCallInfo {
  id: string;
  name: string;
  title?: string;
  arguments: string | Record<string, unknown>;
  result?: string;
  output?: string;
  status: "calling" | "done" | "error";
  durationMs?: number;
}

interface ActiveRequestPayload {
  uuid: string;
  status?: string;
  parent_uuid?: string | null;
  model_type?: "text" | "image" | null;
  created_at?: string;
  partial_content?: string | null;
  partial_thinking?: string | null;
  phases?: ThinkingPhase[];
  tool_calls?: any[];
}

export interface ConversationCacheEntry {
  messages: Message[];
  currentMessage: Message | null;
  activeRequestId: string | null;
  activeRequestParentId: string | null;
  activeRequestModelType: "text" | "image" | null;
  isStreaming: boolean;
  selectedMessage: Message | null;
  updatedAt: number;
  abortController?: AbortController | null;
  error?: string | null;
}

interface ChatState {
  conversationId: string | null;
  conversationCache: Record<string, ConversationCacheEntry>;
  generatingConversations: Record<string, boolean>;
  messages: Message[];
  selectedMessage: Message | null;
  currentMessage: Message | null;
  isLoading: boolean;
  isStreaming: boolean;
  isActivelyGenerating: boolean;
  error: string | null;
  selectedModel: string;
  selectedModelType: string;
  selectedModelIsReasoning: boolean;
  selectedModelReasoningMode: ReasoningMode;
  selectedModelReasoningTiers: ReasoningTier[];
  selectedModelDefaultReasoningEffort: ReasoningTier;
  useModelStartingLoading: boolean;
  abortController: AbortController | null;
  activeRequestId: string | null;
  activeRequestParentId: string | null;
  activeRequestModelType: "text" | "image" | null;
  toolTimeouts: Record<string, NodeJS.Timeout>;
  newConversationResolver: ((id: string) => void) | null;
  skipFetchConversationId: string | null;

  // Chat mode
  chatMode: "chat" | "code";
  setChatMode: (mode: "chat" | "code") => void;
  draftPrompt: string | null;
  setDraftPrompt: (prompt: string | null) => void;

  // LLM Settings
  temperature: number;
  topP: number;
  systemPrompt: string;
  reasoningLevel: ReasoningTier;
  reasoningLevelByModel: Record<string, ReasoningTier>;
  setWebSearch: (value: boolean) => void;
  webSearch: boolean;

  setConversationId: (id: string | null) => void;
  setConversationGenerating: (uuid: string, isGenerating: boolean) => void;
  switchConversation: (uuid: string | null) => void;
  setMessages: (messages: Message[]) => void;
  setSelectedMessage: (message: Message | null) => void;
  setCurrentMessage: (m: Message | null) => void;
  clearError: () => void;
  setSelectedModel: (model: string) => void;
  setSelectedModelType: (modelType: string) => void;
  setSelectedModelIsReasoning: (isReasoning: boolean) => void;
  setTemperature: (value: number) => void;
  setTopP: (value: number) => void;
  setSystemPrompt: (value: string) => void;
  setReasoningLevel: (value: ReasoningTier) => void;
  fetchModelDetails: (modelName: string) => Promise<void>;
  undoSandboxChanges: (sandboxUuid: string, messageUuid?: string) => Promise<{ ok: boolean; error?: string }>;
  undoMessage: (messageUuid: string, conversationId?: string) => Promise<{ ok: boolean; error?: string }>;

  fetchConversation: (id: string, options?: { silent?: boolean; completedController?: AbortController; finishedRequestId?: string }) => Promise<void>;
  sendMessage: (content: string, parentMessageId?: string, model?: string, conversationId?: string | null, files?: File[]) => Promise<string | null>;
  cancelGeneration: () => Promise<boolean>;
  stopStreaming: () => void;
  reset: () => void;
}

// ── Tool call helpers (archived - backend now handles tool execution) ──

/**
 * Whether the server is still running a request after its SSE stream broke.
 *
 * Generation runs in a server-side worker that outlives the browser's connection, so a dropped stream
 * (network blip, proxy timeout, sleeping laptop) does not mean the agent stopped. Retries for a while in
 * case the network itself is still down; returns false only when the server says the request is over
 * (or can never be reached).
 */
const isRequestStillRunning = async (requestId: string, token: string): Promise<boolean> => {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    try {
      const res = await fetch(`${env.API_URL}/requests/${requestId}/`, {
        headers: { Authorization: `Bearer ${token}`, ...workspaceHeaders() },
      });
      if (!res.ok) {
        if (res.status >= 500) continue;
        return false;
      }
      const data = await res.json();
      const status = data?.request?.status;
      return status === "pending" || status === "processing";
    } catch {
      // Still offline: try again.
    }
  }
  return false;
};

const conversationFetches = new Map<string, AbortController>();

const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      conversationId: null,
      conversationCache: {},
      generatingConversations: {},
      messages: [],
      selectedMessage: null,
      currentMessage: null,
      isLoading: false,
      isStreaming: false,
      isActivelyGenerating: false,
      error: null,
      selectedModel: INITIAL_DEFAULT_MODEL,
      selectedModelType: "text",
      selectedModelIsReasoning: INITIAL_DEFAULT_REASONING_SPEC.isReasoning,
      selectedModelReasoningMode: INITIAL_DEFAULT_REASONING_SPEC.mode,
      selectedModelReasoningTiers: INITIAL_DEFAULT_REASONING_SPEC.tiers,
      selectedModelDefaultReasoningEffort: INITIAL_DEFAULT_REASONING_SPEC.defaultTier,
      useModelStartingLoading: false,
      abortController: null,
      activeRequestId: null,
      activeRequestParentId: null,
      activeRequestModelType: null,
      toolTimeouts: {},
      newConversationResolver: null,
      skipFetchConversationId: null,
      draftPrompt: null,
      setDraftPrompt: (prompt) => set({ draftPrompt: prompt }),

      setConversationGenerating: (uuid: string, isGenerating: boolean) => {
        if (!uuid) return;
        set((state) => {
          const prev = state.generatingConversations || {};
          if (prev[uuid] === isGenerating) return state;
          return {
            generatingConversations: {
              ...prev,
              [uuid]: isGenerating,
            },
            ...(!isGenerating && state.conversationCache[uuid] ? {
              conversationCache: {
                ...state.conversationCache,
                [uuid]: { ...state.conversationCache[uuid], isStreaming: false },
              },
            } : {}),
          };
        });
      },

      switchConversation: (targetUuid) => {
        const state = get();
        const currentId = state.conversationId;
        if (targetUuid === currentId) return;

        const conversationCache = { ...state.conversationCache };
        if (currentId) {
          conversationCache[currentId] = {
            messages: state.messages,
            currentMessage: state.currentMessage,
            activeRequestId: state.activeRequestId,
            activeRequestParentId: state.activeRequestParentId,
            activeRequestModelType: state.activeRequestModelType,
            isStreaming: state.isStreaming,
            selectedMessage: state.selectedMessage,
            abortController: state.abortController,
            error: state.error,
            updatedAt: Date.now(),
          };
        }

        const cached = targetUuid ? conversationCache[targetUuid] : undefined;
        const abortController = cached?.abortController ?? null;
        set({
          conversationCache,
          conversationId: targetUuid,
          messages: cached?.messages ?? [],
          currentMessage: cached?.currentMessage ?? null,
          activeRequestId: cached?.activeRequestId ?? null,
          activeRequestParentId: cached?.activeRequestParentId ?? null,
          activeRequestModelType: cached?.activeRequestModelType ?? null,
          isStreaming: Boolean(cached?.isStreaming || (targetUuid && state.generatingConversations[targetUuid])),
          isActivelyGenerating: Boolean(abortController),
          abortController,
          selectedMessage: cached?.selectedMessage ?? null,
          error: cached?.error ?? null,
          useModelStartingLoading: false,
          isLoading: Boolean(targetUuid && !cached),
        });
      },

      // LLM Settings defaults
      temperature: 0.7,
      topP: 0.9,
      systemPrompt: "",
      reasoningLevel: INITIAL_DEFAULT_REASONING_SPEC.defaultTier,
      reasoningLevelByModel: {
        [INITIAL_DEFAULT_MODEL]: INITIAL_DEFAULT_REASONING_SPEC.defaultTier,
      },
      webSearch: false,
      chatMode: "chat" as "chat" | "code",

      setConversationId: (id) => get().switchConversation(id),
      setMessages: (messages) => set({ messages }),
      setSelectedMessage: (message) => set({ selectedMessage: message }),
      setCurrentMessage: (m) => set(state => {
        if (!m) return { currentMessage: null };
        return {
          currentMessage: {
            ...m,
            phases: m.phases !== undefined ? m.phases : state.currentMessage?.phases,
            thinkingSegments: m.thinkingSegments !== undefined ? m.thinkingSegments : state.currentMessage?.thinkingSegments,
            tool_calls: m.tool_calls !== undefined ? m.tool_calls : state.currentMessage?.tool_calls,
          }
        };
      }),
      clearError: () => set({ error: null }),
      setSelectedModel: (model) => {
        let cleanedModel = model;
        let explicitTier: string | undefined;
        if (typeof cleanedModel === "string" && cleanedModel.includes(":")) {
          const parts = cleanedModel.split(":");
          if (parts.length === 2 && parts[0] === parts[1]) {
            cleanedModel = parts[0];
          } else if (parts.length === 2) {
            cleanedModel = parts[0];
            if (isReasoningTier(parts[1])) {
              explicitTier = parts[1];
            }
          }
        }
        const modelKey = extractModelKey(cleanedModel);
        const knownModel = findKnownModelRecord(modelKey || cleanedModel);
        const spec = getModelReasoningSpec(
          knownModel ?? { name: modelKey || cleanedModel },
          DEFAULT_PLATFORM_MODELS
        );
        const savedPreferred = explicitTier ?? get().reasoningLevelByModel?.[modelKey];
        const nextTier = spec.isReasoning ? resolveModelReasoningTier(spec, savedPreferred) : "none";
        const nextSelected = modelKey || cleanedModel;

        set((state) => ({
          selectedModel: nextSelected,
          selectedModelType: knownModel?.model_type || state.selectedModelType || "text",
          selectedModelIsReasoning: spec.isReasoning,
          selectedModelReasoningMode: spec.mode,
          selectedModelReasoningTiers: spec.tiers,
          selectedModelDefaultReasoningEffort: spec.defaultTier,
          reasoningLevel: nextTier,
          ...(spec.isReasoning && modelKey
            ? {
                reasoningLevelByModel: {
                  ...(state.reasoningLevelByModel || {}),
                  [modelKey]: nextTier,
                },
              }
            : {}),
        }));
      },
      setSelectedModelType: (modelType) => set({ selectedModelType: modelType }),
      setSelectedModelIsReasoning: (isReasoning) => set({ selectedModelIsReasoning: isReasoning }),
      setTemperature: (value) => set({ temperature: value }),
      setTopP: (value) => set({ topP: value }),
      setSystemPrompt: (value) => set({ systemPrompt: value }),
      setReasoningLevel: (value) =>
        set((state) => {
          const modelKey = extractModelKey(state.selectedModel);
          const knownModel = findKnownModelRecord(modelKey);
          const spec = state.selectedModelIsReasoning
            ? getModelReasoningSpec(
                {
                  ...knownModel,
                  name: modelKey,
                  is_reasoning: state.selectedModelIsReasoning,
                  ...(state.selectedModelReasoningTiers.length > 0
                    ? {
                        reasoning_mode: state.selectedModelReasoningMode,
                        reasoning_tiers: state.selectedModelReasoningTiers,
                        default_reasoning_effort: state.selectedModelDefaultReasoningEffort,
                      }
                    : {}),
                },
                DEFAULT_PLATFORM_MODELS
              )
            : null;
          const resolved =
            spec && spec.isReasoning ? resolveModelReasoningTier(spec, value) : value;
          return {
            reasoningLevel: resolved,
            ...(modelKey && resolved
              ? {
                  reasoningLevelByModel: {
                    ...(state.reasoningLevelByModel || {}),
                    [modelKey]: resolved,
                  },
                }
              : {}),
          };
        }),
      setWebSearch: (value) => set({ webSearch: value }),
      setChatMode: (mode) => set({ chatMode: mode }),

      undoSandboxChanges: async (sandboxUuid: string, messageUuid?: string): Promise<{ ok: boolean; error?: string }> => {
        const token = localStorage.getItem("token");
        if (!token) return { ok: false, error: i18n.t("chat:store.unauthorized") };

        try {
          const res = await fetch(`${env.API_URL}/sandboxes/${sandboxUuid}/git/undo/`, {
            method: "POST",
            headers: {
              ...workspaceHeaders(),
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({}),
          });
          const data = await res.json();
          if (!res.ok) {
            return { ok: false, error: data?.error || i18n.t("chat:store.undoChangesFailed") };
          }

          set(state => {
            const updateMsg = (m: Message) => {
              if (messageUuid && m.uuid === messageUuid && m.file_diff) {
                return { ...m, file_diff: { ...m.file_diff, undone: true } };
              }
              if (!messageUuid && m.file_diff && !m.file_diff.undone) {
                return { ...m, file_diff: { ...m.file_diff, undone: true } };
              }
              return m;
            };

            const updatedMessages = state.messages.map(updateMsg);
            const currentConvId = state.conversationId;
            const updatedCache = { ...state.conversationCache };
            if (currentConvId && updatedCache[currentConvId]) {
              updatedCache[currentConvId] = {
                ...updatedCache[currentConvId],
                messages: updatedCache[currentConvId].messages.map(updateMsg),
              };
            }

            return {
              messages: updatedMessages,
              conversationCache: updatedCache,
            };
          });

          // Refresh files in sandbox projects store
          try {
            const sandboxStore = useSandboxProjectsStore.getState();
            sandboxStore.fetchFiles(sandboxUuid);
          } catch {}

          return { ok: true };
        } catch (e: any) {
          return { ok: false, error: e?.message || i18n.t("chat:store.undoChangesFailed") };
        }
      },

      undoMessage: async (messageUuid: string, targetConvId?: string): Promise<{ ok: boolean; error?: string }> => {
        const token = localStorage.getItem("token");
        const convId = targetConvId || get().conversationId;
        if (!token || !convId) return { ok: false, error: i18n.t("chat:store.unauthorizedOrMissingConversation") };

        const currentMessages = get().messages;
        const targetMessage = currentMessages.find((m) => m.uuid === messageUuid);
        if (!targetMessage) {
          return { ok: false, error: i18n.t("chat:store.messageNotFound") };
        }

        // Immediately restore the prompt so the user doesn't lose their input
        if (targetMessage.content) {
          get().setDraftPrompt(targetMessage.content);
        }

        try {
          const res = await fetch(`${env.API_URL}/conversations/${convId}/messages/${messageUuid}/undo/`, {
            method: "POST",
            headers: {
              ...workspaceHeaders(),
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ revert_workspace: true }),
          });

          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            return { ok: false, error: data?.error || i18n.t("chat:store.undoMessageFailed") };
          }

          const deletedUuids = new Set<string>(data?.deleted_uuids || []);
          deletedUuids.add(messageUuid);

          set((state) => {
            const filterFn = (m: Message) => {
              if (deletedUuids.has(m.uuid || "")) return false;
              if (targetMessage.created_at && m.created_at && new Date(m.created_at) >= new Date(targetMessage.created_at)) {
                return false;
              }
              return true;
            };

            const nextMessages = state.messages.filter(filterFn);
            const nextCache = { ...state.conversationCache };
            if (convId && nextCache[convId]) {
              nextCache[convId] = {
                ...nextCache[convId],
                messages: (nextCache[convId].messages || []).filter(filterFn),
                updatedAt: Date.now(),
              };
            }

            return {
              messages: nextMessages,
              conversationCache: nextCache,
              currentMessage: null,
            };
          });

          // Refresh files in sandbox projects store if an active sandbox exists
          try {
            const currentSandbox = useSandboxProjectsStore.getState().currentSandbox;
            if (currentSandbox?.uuid) {
              useSandboxProjectsStore.getState().fetchFiles(currentSandbox.uuid);
            }
          } catch {}

          return { ok: true };
        } catch (e: any) {
          return { ok: false, error: e?.message || i18n.t("chat:store.undoMessageFailed") };
        }
      },

      fetchModelDetails: async (modelName: string) => {
        const parts = modelName.split(':');
        const isDuplicate = parts.length === 2 && parts[0] === parts[1];
        const modelNameOnly = isDuplicate ? parts[0] : (parts[0] || modelName);
        const tagName = isDuplicate ? undefined : parts[1];
        const modelKey = extractModelKey(modelNameOnly);
        const initialSelectedKey = extractModelKey(get().selectedModel);

        const applySpec = (sourceModel: any, fallbackType = "text") => {
          const currentSelectedKey = extractModelKey(get().selectedModel);
          if (
            currentSelectedKey &&
            currentSelectedKey !== initialSelectedKey &&
            currentSelectedKey !== modelKey
          ) {
            return;
          }
          const spec = getModelReasoningSpec(sourceModel, DEFAULT_PLATFORM_MODELS);
          const state = get();
          const preferred =
            (tagName && isReasoningTier(tagName) ? tagName : undefined) ??
            state.reasoningLevelByModel?.[modelKey] ??
            (currentSelectedKey === modelKey ? state.reasoningLevel : undefined);
          const nextTier = spec.isReasoning ? resolveModelReasoningTier(spec, preferred) : "none";

          set((prev) => ({
            selectedModelType: sourceModel?.model_type || fallbackType || "text",
            selectedModelIsReasoning: spec.isReasoning,
            selectedModelReasoningMode: spec.mode,
            selectedModelReasoningTiers: spec.tiers,
            selectedModelDefaultReasoningEffort: spec.defaultTier,
            ...(currentSelectedKey === modelKey || currentSelectedKey === initialSelectedKey
              ? { reasoningLevel: nextTier }
              : {}),
            ...(spec.isReasoning && modelKey
              ? {
                  reasoningLevelByModel: {
                    ...(prev.reasoningLevelByModel || {}),
                    [modelKey]: nextTier,
                  },
                }
              : {}),
          }));
        };

        try {
          const modelResponse = await fetch(`${env.API_URL}/models/${modelNameOnly}/`);
          if (modelResponse.ok) {
            const data = await modelResponse.json();
            applySpec(data, data.model_type || "text");
            return;
          }

          const known = findKnownModelRecord(modelKey);
          if (known) {
            applySpec(known, known.model_type || "text");
          } else {
            set({
              selectedModelType: "text",
              selectedModelIsReasoning: false,
              selectedModelReasoningMode: "none",
              selectedModelReasoningTiers: [],
              selectedModelDefaultReasoningEffort: "none",
            });
          }
        } catch (error) {
          console.error("Error fetching model details:", error);
          const known = findKnownModelRecord(modelKey);
          if (known) {
            applySpec(known, known.model_type || "text");
          } else {
            set({
              selectedModelType: "text",
              selectedModelIsReasoning: false,
              selectedModelReasoningMode: "none",
              selectedModelReasoningTiers: [],
              selectedModelDefaultReasoningEffort: "none",
            });
          }
        }
      },
      fetchConversation: async (id: string, options?: { silent?: boolean; completedController?: AbortController; finishedRequestId?: string }) => {
        conversationFetches.get(id)?.abort();
        const controller = new AbortController();
        conversationFetches.set(id, controller);
        if (get().conversationId === id) {
          const isSilent = options?.silent || get().messages.length > 0;
          set({ isLoading: !isSilent, error: null });
        }

        try {
          const res = await fetch(`${env.API_URL}/conversations/${id}/`, {
            headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
            signal: controller.signal,
          });

          if (!res.ok) {
            throw new Error(i18n.t("chat:store.fetchConversationFailed", { status: res.status }));
          }

          const data = await res.json();
          if (controller.signal.aborted) return;
          const convWorktreePath = typeof data?.conversation?.worktree_path === "string" ? data.conversation.worktree_path.trim() : "";
          const activeProj = useSandboxProjectsStore.getState().currentSandbox;
          if (get().conversationId === id && activeProj?.uuid) {
            const branchStore = useChatBranchStore.getState();
            if (convWorktreePath) {
              const wtName = convWorktreePath.split("/").pop() || "worktree";
              branchStore?.setActiveWorktree?.(activeProj.uuid, {
                path: convWorktreePath,
                name: wtName,
                branch: wtName,
                isMain: false,
              });
            } else if (!options?.silent) {
              branchStore?.setActiveWorktree?.(activeProj.uuid, null);
            }
          }
          const measurements = new Map(recentMeasurements().map(item => [item.uuid, item]));
          const existingClientKeys = new Map<string, string>();
          const cached = get().conversationCache[id];
          const isCurrent = get().conversationId === id;
          const existingMessages = isCurrent ? get().messages : cached?.messages ?? [];
          for (const existing of existingMessages) {
            if (existing.uuid && existing.clientKey) {
              existingClientKeys.set(existing.uuid, existing.clientKey);
            }
          }
          const messages: Message[] = (data?.conversation.messages ?? []).map((m: any) => {
                      // Build phases from tool_calls and thinking
                      const phases: ThinkingPhase[] = [];
                      if (m.phases && m.phases.length > 0) {
                        // Filter out leading whitespace-only content phases that precede thinking
                        const rawPhases = m.phases.filter((p: any, idx: number) => {
                          if (p.type === 'content' && !(p.chunk || '').trim()) {
                            const hasUpcomingThinking = m.phases.slice(idx + 1).some((later: any) => later.type === 'thinking');
                            if (hasUpcomingThinking) return false;
                          }
                          return true;
                        });
                        // Use pre-saved phases from backend, dedup tool_call+tool_result pairs
                        for (const p of rawPhases) {
                          const prev = phases[phases.length - 1];
                          if (prev && prev.toolCallId && prev.toolCallId === p.toolCallId && prev.type === 'tool_call' && p.type === 'tool_result') {
                            phases[phases.length - 1] = { ...p };
                          } else {
                            phases.push({ ...p });
                          }
                        }
                      } else if (m.thinking_segments && m.thinking_segments.length > 0) {
                        let toolIdx = 0;
                        const toolCalls = m.tool_calls || [];
                        for (let i = 0; i < m.thinking_segments.length; i++) {
                          phases.push({ type: "thinking", label: i18n.t("chat:store.thinking") });
                          // Each thinking round except the last gets one tool (typical pattern)
                          if (i < m.thinking_segments.length - 1 && toolIdx < toolCalls.length) {
                            const tc = toolCalls[toolIdx];
                            const name = tc.function?.name || tc.name || "";
                            phases.push({ type: "tool_call", label: formatToolName(name), toolName: name });
                            phases.push({ type: "tool_result", label: `${formatToolName(name)} - Done`, toolName: name });

                            toolIdx++;
                          }
                        }
                        // Any remaining tool calls that don't fit the heuristic
                        while (toolIdx < toolCalls.length) {
                          const tc = toolCalls[toolIdx];
                          const name = tc.function?.name || tc.name || "";
                          phases.push({ type: "tool_result", label: `${formatToolName(name)} - Done`, toolName: name });
                          toolIdx++;
                        }
                      } else if (m.thinking) {
                        phases.push({ type: "thinking", label: i18n.t("chat:store.thinking") });
                        if (m.tool_calls && m.tool_calls.length > 0) {
                          for (const tc of m.tool_calls) {
                            const name = tc.function?.name || tc.name || "";
                            const label = tc.result ? `${formatToolName(name)} - Done` : `${formatToolName(name)}`;
                            phases.push({ type: tc.result ? "tool_result" : "tool_call", label, toolName: name });
                          }
                        }
                      }
                      // Also handle case of tool calls without thinking
                      else if (!m.thinking && !m.thinking_segments && m.tool_calls && m.tool_calls.length > 0) {
                        for (const tc of m.tool_calls) {
                          const name = tc.function?.name || tc.name || "";
                          const label = tc.result ? `${formatToolName(name)} - Done` : `${formatToolName(name)}`;
                          phases.push({ type: tc.result ? "tool_result" : "tool_call", label, toolName: name });
                        }
                      }
                      if (m.content && phases.length > 0 && !phases.some((p: ThinkingPhase) => p.type === 'thinking_done')) {
                        phases.push({ type: "thinking_done", label: i18n.t("chat:store.done") });
                      }

                      const prevExisting = existingMessages.find((em) => m.uuid && em.uuid === m.uuid);
                      const normalizedModel = m.model
                        ? (m.model.includes(":") && m.model.split(":")[0] === m.model.split(":")[1] ? m.model.split(":")[0] : m.model)
                        : undefined;
                      const measurement = measurements.get(m.uuid);
                      const resolvedModel = measurement?.model || normalizedModel || prevExisting?.model;

                      return {
                        role: m.role,
                        content: m.content,
                        thinking: m.thinking ?? undefined,
                        thinkingSummary: m.thinking_summary ?? undefined,
                        thinkingSegments: m.thinking_segments ?? undefined,
                        uuid: m.uuid,
                        clientKey: m.uuid ? existingClientKeys.get(m.uuid) : undefined,
                        request_uuid: m.request_uuid,
                        parent: m.parent_uuid || m.parent,
                        created_at: m.created_at,
                        type: m.type || "text",
                        model: resolvedModel,
                        localContext: prevExisting?.localContext ?? measurement?.usage,
                        modelDisplayName: m.model_display_name ?? resolveModelDisplayName(resolvedModel) ?? prevExisting?.modelDisplayName,
                        totalDurationMs: typeof m.duration_ms === "number" ? m.duration_ms : (typeof m.duration_seconds === "number" ? Math.round(m.duration_seconds * 1000) : prevExisting?.totalDurationMs),
                        tag: (m.tag && m.tag !== m.model) ? m.tag : undefined,
                        error: m.error ?? undefined,
                        file_diff: m.file_diff ?? undefined,
                        tool_calls: m.tool_calls
                          ? normalizeToolCalls(m.tool_calls, { defaultPendingStatus: "error" })
                          : undefined,
                        phases: phases.length > 0 ? phases : undefined,
                        images: (m.images || []).map((img: any) => ({
                          uuid: img.uuid || img.image_uuid,
                          image_uuid: img.image_uuid || img.uuid,
                          image_url: img.image_url || img.url || img.image || "",
                          prompt: img.prompt || "",
                          negative_prompt: img.negative_prompt || "",
                          width: img.width || 512,
                          height: img.height || 512,
                          seed: img.seed != null ? img.seed : null,
                          model: img.model ? (img.model.includes(":") && img.model.split(":")[0] === img.model.split(":")[1] ? img.model.split(":")[0] : img.model) : undefined,
                          tag: (img.tag && img.tag !== img.model) ? img.tag : undefined,
                          created_at: img.created_at || "",
                          shared: img.shared || false,
                        })),
                        attachments: (m.attachments || []).map((attachment: any) => ({
                          uuid: attachment.uuid,
                          original_name: attachment.original_name,
                          content_type: attachment.content_type ?? null,
                          file_size: Number(attachment.file_size || 0),
                          created_at: attachment.created_at,
                          download_url: attachment.download_url,
                        })),
                      };
                    });

          // A local run can finish before either message reaches the server. Reconcile
          // both sides by identity, always using this conversation's own cache.
          const pendingReplies = existingMessages.filter(m => m.pendingHistorySync);
          if (pendingReplies.length) {
            const byId = new Map(existingMessages.map(m => [m.uuid, m]));
            const fetchedIds = new Set(messages.map(m => m.uuid));
            const savedReplies = messages.filter(m => m.role === "assistant");
            const savedRequests = new Set(savedReplies.map(m => m.request_uuid));
            const savedParents = new Set(savedReplies.map(m => m.parent));
            for (const reply of pendingReplies) {
              const parent = reply.parent ? byId.get(reply.parent) : undefined;
              if (parent?.role === "user" && !fetchedIds.has(parent.uuid)) {
                messages.push(parent);
                fetchedIds.add(parent.uuid);
              }
              if (fetchedIds.has(reply.uuid) || (reply.request_uuid && savedRequests.has(reply.request_uuid))) continue;
              if (reply.parent ? savedParents.has(reply.parent) : messages.at(-1)?.role === "assistant") continue;
              messages.push(reply);
            }
          }

          const latestMessage = messages[messages.length - 1];
          const activeRequest = data?.conversation?.active_request as ActiveRequestPayload | null;
          const isAlreadyFinished = Boolean(activeRequest?.uuid && (
            activeRequest.uuid === options?.finishedRequestId ||
            messages.some(m => m.role === "assistant" && m.request_uuid === activeRequest.uuid)
          ));
          const hasActiveRequest = Boolean(
            activeRequest &&
              !isAlreadyFinished &&
              (activeRequest.status === "pending" || activeRequest.status === "processing")
          );
          const activeModelType: "text" | "image" = activeRequest?.model_type === "image" ? "image" : "text";
          const activeParentId = activeRequest?.parent_uuid ?? latestMessage?.uuid ?? null;
          const partialContent = activeRequest?.partial_content ?? "";
          const partialThinking = activeRequest?.partial_thinking ?? "";
          const partialPhases = activeRequest?.phases ?? [];
          const partialToolCalls = normalizeToolCalls(activeRequest?.tool_calls, {
            defaultPendingStatus: "calling",
          });
          if (hasActiveRequest && get().conversationId === id) {
            try {
              const currentLocalTarget =
                typeof getActiveLocalAgentTarget === "function" ? getActiveLocalAgentTarget() : null;
              const supportsDesktopPanel =
                !currentLocalTarget || currentLocalTarget.kind === "docker";
              const tabsStore = useWorkspaceTabsStore.getState();
              if (
                supportsDesktopPanel &&
                partialToolCalls.some(
                  (tc) => (isDesktopTriggerToolCall(tc) || isLiveBrowserTriggerToolCall(tc)) && tc.status === "calling",
                )
              ) {
                const desktopTab = tabsStore.splitTabs.find((t) => t.type === "desktop");
                if (!tabsStore.isSplit || tabsStore.activeSplitTabId !== desktopTab?.id) {
                  tabsStore.openDesktopTab();
                }
              } else if (!supportsDesktopPanel) {
                const hasEmbeddedLocalBrowser =
                  typeof window !== "undefined" && Boolean((window as any).nrDesktop?.localBrowser);
                for (const tc of partialToolCalls) {
                  if (tc.status !== "calling") continue;
                  if (isLiveBrowserTriggerToolCall(tc) && typeof tabsStore.openBrowserTab === "function") {
                    // Local Computer embedded browser navigates via LocalBrowserManager directly;
                    // open the Browser tab without queueing a duplicate pendingBrowserNavigation.
                    if (hasEmbeddedLocalBrowser) {
                      tabsStore.openBrowserTab();
                    } else {
                      const browserUrl = extractBrowserTriggerUrl(tc);
                      tabsStore.openBrowserTab(browserUrl || undefined);
                    }
                    break;
                  }
                  const browserUrl = extractBrowserTriggerUrl(tc);
                  if (browserUrl && typeof tabsStore.openBrowserTab === "function") {
                    tabsStore.openBrowserTab(browserUrl);
                    break;
                  }
                }
              }
            } catch {}
          }

          // A persisted failure for this exact request ends a stale local stream.
          // Older failures must not interrupt a retry that is still being created.
          const failedCurrentRequest = !hasActiveRequest && get().conversationId === id && Boolean(
            get().activeRequestId && messages.some(message =>
              message.request_uuid === get().activeRequestId && message.error
            )
          );
          if (failedCurrentRequest) {
            get().abortController?.abort();
            set({ isActivelyGenerating: false });
          }

          const localController = isCurrent ? get().abortController : cached?.abortController;
          const locallyGenerating = Boolean(localController && !localController.signal.aborted);
          if (locallyGenerating && localController !== options?.completedController) {
            if (isCurrent) set({ isLoading: false });
            return;
          }
          get().setConversationGenerating(id, hasActiveRequest);

          const existingCurrent = isCurrent ? get().currentMessage : cached?.currentMessage;
          const prevCurrentPhases = existingCurrent?.phases || [];
          const mergedPartialPhases = partialPhases.map((phase, idx) => {
            if (phase.durationMs !== undefined) return phase;
            const prevMatch = phase.toolCallId
              ? prevCurrentPhases.find((p) => p.toolCallId === phase.toolCallId && p.durationMs !== undefined)
              : prevCurrentPhases[idx];
            return prevMatch?.durationMs !== undefined ? { ...phase, durationMs: prevMatch.durationMs } : phase;
          });
          const prevCurrentToolCalls = existingCurrent?.tool_calls || [];
          const prevToolById = new Map(prevCurrentToolCalls.map((tc) => [tc.id, tc]));
          const mergedPartialToolCalls = partialToolCalls.map((tc) => {
            const prevTc = prevToolById.get(tc.id);
            if (!prevTc) return tc;
            return {
              ...tc,
              arguments: mergeToolArguments(prevTc, tc),
              durationMs: tc.durationMs !== undefined ? tc.durationMs : prevTc.durationMs,
            };
          });

          const resolvedCurrentMessage: Message | null = hasActiveRequest
            ? {
                role: "assistant" as Role,
                content: (existingCurrent?.content && (existingCurrent?.content?.length ?? 0) > partialContent.length)
                  ? (existingCurrent?.content ?? "")
                  : partialContent,
                thinking: (existingCurrent?.thinking && (existingCurrent?.thinking?.length ?? 0) > partialThinking.length)
                  ? (existingCurrent?.thinking ?? "")
                  : (partialThinking || undefined),
                phases: mergedPartialPhases.length > 0
                  ? mergedPartialPhases
                  : (existingCurrent?.phases || undefined),
                tool_calls: mergedPartialToolCalls.length > 0
                  ? mergedPartialToolCalls
                  : (existingCurrent?.tool_calls || undefined),
                parent: activeParentId,
                created_at: activeRequest?.created_at,
                type: (activeModelType === "image" ? "image" : "text") as "text" | "image",
              }
            : null;

          const conversation = {
            messages,
            currentMessage: resolvedCurrentMessage,
            activeRequestId: hasActiveRequest ? activeRequest?.uuid ?? null : null,
            activeRequestParentId: hasActiveRequest ? activeParentId : null,
            activeRequestModelType: hasActiveRequest ? activeModelType : null,
            isStreaming: hasActiveRequest,
            selectedMessage: latestMessage,
            abortController: null,
          };

          if (data?.conversation?.title) {
            useSidebarStore.getState().setConversationTitle(id, data.conversation.title, { insertIfMissing: false });
          }

          set(state => ({
            conversationCache: { ...state.conversationCache, [id]: { ...conversation, updatedAt: Date.now() } },
            ...(state.conversationId === id ? {
              ...conversation,
              isActivelyGenerating: false,
              isLoading: false,
              useModelStartingLoading: hasActiveRequest && activeModelType === "text" && !partialContent && !partialThinking && !partialPhases.length && !partialToolCalls.length,
            } : {}),
          }));
        } catch (e: any) {
          if (!controller.signal.aborted && get().conversationId === id && !get().abortController) {
            set({
              isLoading: false,
              error: e?.message || i18n.t("chat:store.fetchConversationError"),
            });
          }
        } finally {
          if (conversationFetches.get(id) === controller) conversationFetches.delete(id);
        }
      },

      sendMessage: async (content: string, parentMessageId?: string, model?: string, conversationId?: string | null, files?: File[]): Promise<string | null> => {
        const token = localStorage.getItem("token");
        if (!token) {
          set({ error: i18n.t("chat:store.unauthorized") });
          return null;
        }
        const trimmed = content.trim();
        const hasFiles = Boolean(files && files.length > 0);
        if (!trimmed && !hasFiles && !parentMessageId) {
          return null;
        }

        const rawModelToUse = model ?? get().selectedModel ?? DEFAULT_CHAT_MODEL;
        const modelToUse = (rawModelToUse.includes(":") && rawModelToUse.split(":")[0] === rawModelToUse.split(":")[1])
          ? rawModelToUse.split(":")[0]
          : rawModelToUse;
        const currentConversationId = conversationId === undefined ? get().conversationId : conversationId;
        const desktopBridge =
          typeof window !== "undefined" && (window as any).nrDesktop?.isDesktop
            ? (window as any).nrDesktop
            : null;
        const activeLocalTarget =
          desktopBridge?.localAgent && typeof getActiveLocalAgentTarget === "function"
            ? getActiveLocalAgentTarget()
            : null;
        const sandboxState = useSandboxProjectsStore.getState();
        const dockerProjectPath = activeLocalTarget?.kind === "docker"
          ? `docker://${activeLocalTarget.containerName}${activeLocalTarget.workdir}`
          : null;
        const currentLocal = sandboxState.currentSandbox?.runtime_kind === "local" ? sandboxState.currentSandbox : null;
        const matchedLocalSandbox = activeLocalTarget && activeLocalTarget.kind !== "docker"
          ? (!activeLocalTarget.folderPath || currentLocal?.filesystem_path === activeLocalTarget.folderPath
              ? currentLocal
              : sandboxState.sandboxes.find(s =>
                  s.runtime_kind === "local" && s.filesystem_path === activeLocalTarget.folderPath) || null)
          : dockerProjectPath && currentLocal?.filesystem_path === dockerProjectPath ? currentLocal : null;
        const activeCloudProjectId =
          sandboxState.currentSandbox?.runtime_kind === "local"
            ? sandboxState.workspaceSandbox?.uuid
            : sandboxState.currentSandbox?.uuid || sandboxState.workspaceSandbox?.uuid;
        const activeProjectId = activeLocalTarget ? matchedLocalSandbox?.uuid : activeCloudProjectId;
        // A worktree or branch picked before this chat existed becomes the chat's checkout with its first message.
        const branchState = useChatBranchStore.getState();
        const activeWorktree = !activeLocalTarget && activeProjectId ? branchState?.activeByProject?.[activeProjectId] || null : null;
        const chosenBranch = branchState?.pending;
        const branchForRequest = !activeLocalTarget && chosenBranch && chosenBranch.project === activeProjectId ? chosenBranch : null;
        const linkToActiveProject = (conversationUuid?: string | null) => {
          if (activeProjectId && conversationUuid) {
            useSandboxProjectsStore
              .getState()
              .linkConversationToSandbox(activeProjectId, conversationUuid);
          }
        };
        const initialState = get();
        const active = initialState.conversationId === currentConversationId;
        const priorStream = active
          ? initialState.abortController
          : currentConversationId ? initialState.conversationCache[currentConversationId]?.abortController : null;
        if (priorStream && !priorStream.signal.aborted) return null;
        if (currentConversationId) conversationFetches.get(currentConversationId)?.abort();

        const streamController = new AbortController();
        const originMessages = active
          ? initialState.messages
          : currentConversationId ? initialState.conversationCache[currentConversationId]?.messages ?? [] : [];
        let tempId = `temp-${Date.now()}-${crypto.randomUUID()}`;
        let actualTrimmed = trimmed;
        let actualFiles = files;
        let actualParentId = parentMessageId;
        let targetConv = currentConversationId || tempId;
        const isVisible = (state: ChatState) => state.conversationId === targetConv ||
          (state.conversationId === null && state.abortController === streamController);

        if (!trimmed && !hasFiles && (parentMessageId?.startsWith("temp-") || parentMessageId?.startsWith("failed-"))) {
          const failedMsg = originMessages.find((m) => m.uuid === parentMessageId);
          if (failedMsg && failedMsg.role === "user") {
            tempId = parentMessageId;
            actualTrimmed = failedMsg.content || "";
            if (failedMsg.attachments?.length) {
              const attachStr = `Attachments: ${failedMsg.attachments.map((a: any) => a.original_name).join(', ')}`;
              actualTrimmed = actualTrimmed.replace(attachStr, '').trim();
              actualFiles = failedMsg.attachments.map((a: any) => a.local_file).filter(Boolean);
            }
            actualParentId = failedMsg.parent ?? undefined;
          }
        }

        let returnedUserMessageId = tempId;
        let returnedRequestId: string | null = null;
        let returnedTitle: string | null = null;
        const actualHasFiles = Boolean(actualFiles && actualFiles.length > 0);
        const attachmentLines = (actualFiles || []).map((file) => {
          const isImg = file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(file.name);
          return `[Attached ${isImg ? "Image" : "File"}: /workspace/.uploads/${file.name}]`;
        });
        const attachmentLine = attachmentLines.join('\n');
        const provisionalContent = [actualTrimmed, attachmentLine].filter(Boolean).join('\n\n');
        const provisionalUser: Message = {
          role: "user",
          content: provisionalContent,
          uuid: tempId,
          clientKey: tempId,
          parent: actualParentId,
          created_at: new Date().toISOString(),
          attachments: (actualFiles || []).map((file) => ({
            original_name: file.name,
            content_type: file.type || null,
            file_size: file.size,
            local_file: file,
          })),
        };

        const selectedLocalProviderEarly = getActiveLocalAgentProvider();
        const willRunViaLocalAgent = Boolean(
          activeLocalTarget && desktopBridge?.localAgent && selectedLocalProviderEarly !== "neuron",
        );

        // Upload attached files to sandbox VM at /workspace/.uploads/ when running on Cloud backend
        if (!willRunViaLocalAgent && actualHasFiles && actualFiles && activeProjectId) {
          const targetSandbox = activeProjectId;
          void Promise.all(
            actualFiles.map(async (file) => {
              try {
                await useSandboxProjectsStore.getState().uploadFile(
                  targetSandbox,
                  file,
                  `/workspace/.uploads/${file.name}`,
                  { refresh: false }
                );
              } catch (uploadErr) {
                console.warn(`[chat] Failed to upload ${file.name} to /workspace/.uploads/:`, uploadErr);
              }
            })
          ).then(() => {
            void useSandboxProjectsStore.getState().fetchFiles(targetSandbox);
          });
        }

        const initialEntry = {
          messages: (actualTrimmed || actualHasFiles) ? [...originMessages, provisionalUser] : originMessages,
          selectedMessage: provisionalUser,
          currentMessage: null,
          isStreaming: true,
          abortController: streamController,
          activeRequestId: null,
          activeRequestParentId: null,
          activeRequestModelType: null,
          error: null,
        };

        set(state => ({
          conversationCache: { ...state.conversationCache, [targetConv]: { ...initialEntry, updatedAt: Date.now() } },
          ...(active ? {
            ...initialEntry,
            isActivelyGenerating: true,
            useModelStartingLoading: false,
            isLoading: false,
            toolTimeouts: {},
          } : {}),
        }));
        get().setConversationGenerating(targetConv, true);

        const updateTurn = (update: (entry: ConversationCacheEntry) => Partial<ConversationCacheEntry>) => {
          set(state => {
            const entry = state.conversationCache[targetConv];
            if (entry?.abortController !== streamController) return state;
            const visible = isVisible(state);
            const changes = update(entry);
            const nextEntry = { ...entry, ...changes, updatedAt: Date.now() };
            return {
              conversationCache: { ...state.conversationCache, [targetConv]: nextEntry },
              ...(visible ? {
                ...changes,
                isActivelyGenerating: Boolean(nextEntry.abortController),
                useModelStartingLoading: false,
              } : {}),
            };
          });
        };

        const finishTurn = (message?: Message, error: string | null = null) => {
          if (get().conversationCache[targetConv]?.abortController !== streamController) return false;
          updateTurn(entry => {
            const alreadyPresent = message && entry.messages.some(existing =>
              existing.uuid === message.uuid ||
              (message.type !== "error" && existing.role === "assistant" && existing.parent === message.parent)
            );
            return {
              messages: message && !alreadyPresent ? [...entry.messages, message] : entry.messages,
              selectedMessage: message && !alreadyPresent ? message : entry.selectedMessage,
              currentMessage: null,
              isStreaming: false,
              abortController: null,
              activeRequestId: null,
              activeRequestParentId: null,
              activeRequestModelType: null,
              error,
            };
          });
          get().setConversationGenerating(targetConv, false);
          return true;
        };

        if (currentConversationId && (actualTrimmed || actualHasFiles)) {
          useSidebarStore.getState().moveConversationToTop(currentConversationId);
        }

        let workingMessage: Message = {
          role: "assistant",
          content: "",
          thinking: "",
          parent: tempId,
          created_at: new Date().toISOString(),
          type: "text",
          phases: [],
          thinkingSegments: [],
          tool_calls: [],
        };
        let isLocalAgentRun = false;
        let cleanupEarlyLocalListener: (() => void) | null = null;
        const streamStartTime = Date.now();
        let flushRaf: number | null = null;
        const cancelPendingFlush = () => {
          if (flushRaf !== null) {
            if (typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(flushRaf);
            }
            flushRaf = null;
          }
        };

        try {
          const {
            selectedModel,
            selectedModelIsReasoning,
            selectedModelReasoningMode,
            selectedModelReasoningTiers,
            selectedModelDefaultReasoningEffort,
            temperature,
            topP,
            systemPrompt,
            reasoningLevel,
            chatMode,
          } = get();

          const isUsingSelectedModel = extractModelKey(modelToUse) === extractModelKey(selectedModel);
          const knownTargetModel = findKnownModelRecord(modelToUse);
          const targetModelSpec = isUsingSelectedModel
            ? getModelReasoningSpec(
                {
                  ...knownTargetModel,
                  name: modelToUse,
                  is_reasoning: selectedModelIsReasoning,
                  ...(selectedModelReasoningTiers.length > 0
                    ? {
                        reasoning_mode: selectedModelReasoningMode,
                        reasoning_tiers: selectedModelReasoningTiers,
                        default_reasoning_effort: selectedModelDefaultReasoningEffort,
                      }
                    : {}),
                },
                DEFAULT_PLATFORM_MODELS
              )
            : getModelReasoningSpec(knownTargetModel ?? { name: modelToUse }, DEFAULT_PLATFORM_MODELS);

          const resolvedReasoningLevel = targetModelSpec.isReasoning
            ? resolveModelReasoningTier(targetModelSpec, reasoningLevel)
            : undefined;

          let parentIdToUse = actualParentId;
          if (parentIdToUse?.startsWith("virtual-failed-")) {
            const virtualMsg = originMessages.find((m) => m.uuid === parentIdToUse);
            parentIdToUse = virtualMsg?.parent || undefined;
          }

          const selectedVmUuid = frontendExtension.runtimeBridge.getSelectedRuntimeUuid();

          let userMessagePayloadContent: any = provisionalContent;
          const imageFiles = (actualFiles || []).filter(
            (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)
          );
          const hasVisionCapability = isModelVisionCapable(modelToUse);

          if (imageFiles.length > 0 && hasVisionCapability) {
            try {
              const parts: any[] = [{ type: "text", text: provisionalContent }];
              for (const img of imageFiles) {
                const dataUrl = await fileToDataUrl(img);
                parts.push({
                  type: "image_url",
                  image_url: { url: dataUrl, detail: "auto" }
                });
              }
              userMessagePayloadContent = parts;
            } catch (err) {
              console.warn("[chat] Could not convert image to data URL:", err);
            }
          } else if (imageFiles.length > 0 && !hasVisionCapability) {
            toaster.create({
              title: i18n.t("chat:store.imageSavedTitle"),
              description: i18n.t("chat:store.imageSavedDescription", { model: modelToUse }),
              type: "info",
            });
          }

          const payload: any = {
            parent_message_id: parentIdToUse,
            project_uuid: activeProjectId,
            ...(activeWorktree && !activeWorktree.isMain ? { worktree_path: activeWorktree.path } : {}),
            ...(branchForRequest ? { branch: branchForRequest.branch, branch_create: branchForRequest.create } : {}),
            model: modelToUse,
            conversation: currentConversationId || undefined,
            input: actualTrimmed,
            messages: [{ role: "user", content: userMessagePayloadContent }],
            temperature,
            top_p: topP,
            system_prompt: systemPrompt || undefined,
            chat_mode: chatMode,
            ...(targetModelSpec.isReasoning && resolvedReasoningLevel
              ? { reasoning_level: resolvedReasoningLevel }
              : {}),
            ...(selectedVmUuid ? { vm_uuid: selectedVmUuid } : {}),
          };

          let lastFlushTime = 0;
          const FLUSH_INTERVAL_MS = 35;

          const flushWorkingMessage = (force = false) => {
            cancelPendingFlush();
            const now = Date.now();
            const applyStateUpdate = () => updateTurn(() => ({
              currentMessage: { ...workingMessage },
              isStreaming: true,
            }));

            if (!force && now - lastFlushTime < FLUSH_INTERVAL_MS) {
              if (typeof requestAnimationFrame === 'function') {
                flushRaf = requestAnimationFrame(() => {
                  flushRaf = null;
                  lastFlushTime = Date.now();
                  applyStateUpdate();
                });
              }
              return;
            }
            lastFlushTime = now;
            applyStateUpdate();
          };

          const openedPanelTriggerKeys = new Set<string>();
          const supportsDesktopPanel = !activeLocalTarget || activeLocalTarget.kind === "docker";
          const processAgentPanelTriggers = (toolCalls: unknown) => {
            if (!isVisible(get()) || !Array.isArray(toolCalls)) return;
            try {
              const tabsStore = useWorkspaceTabsStore.getState();
              for (let i = 0; i < toolCalls.length; i++) {
                const tc = toolCalls[i] as any;
                if (!tc || typeof tc !== "object") continue;

                if (supportsDesktopPanel && (isDesktopTriggerToolCall(tc) || isLiveBrowserTriggerToolCall(tc))) {
                  const key = `desktop:${getToolCallTriggerKey(tc, i)}`;
                  if (!openedPanelTriggerKeys.has(key)) {
                    openedPanelTriggerKeys.add(key);
                    const desktopTab = tabsStore.splitTabs.find((t) => t.type === "desktop");
                    if (!tabsStore.isSplit || tabsStore.activeSplitTabId !== desktopTab?.id) {
                      tabsStore.openDesktopTab();
                    }
                  }
                } else if (!supportsDesktopPanel) {
                  const hasEmbeddedLocalBrowser =
                    typeof window !== "undefined" && Boolean((window as any).nrDesktop?.localBrowser);
                  if (isLiveBrowserTriggerToolCall(tc) && typeof tabsStore.openBrowserTab === "function") {
                    const browserUrl = extractBrowserTriggerUrl(tc);
                    const key = `browser-live:${getToolCallTriggerKey(tc, i)}`;
                    if (!openedPanelTriggerKeys.has(key)) {
                      openedPanelTriggerKeys.add(key);
                      tabsStore.openBrowserTab(hasEmbeddedLocalBrowser ? undefined : (browserUrl || undefined));
                    }
                  } else {
                    const browserUrl = extractBrowserTriggerUrl(tc);
                    if (browserUrl && typeof tabsStore.openBrowserTab === "function") {
                      const key = `browser:${getToolCallTriggerKey(tc, i)}:${browserUrl}`;
                      if (!openedPanelTriggerKeys.has(key)) {
                        openedPanelTriggerKeys.add(key);
                        tabsStore.openBrowserTab(browserUrl);
                      }
                    }
                  }
                }

                const wtEvent = extractWorktreeSyncEvent(tc);
                if (wtEvent) {
                  const wtKey = `worktree:${getToolCallTriggerKey(tc, i)}:${wtEvent.action}:${wtEvent.path || wtEvent.removedPath || "main"}`;
                  if (!openedPanelTriggerKeys.has(wtKey)) {
                    openedPanelTriggerKeys.add(wtKey);
                    const targetKey =
                      wtEvent.projectUuid ||
                      getWorktreeProjectKey({
                        localTarget: activeLocalTarget,
                        projectUuid: activeProjectId,
                      });
                    if (targetKey) {
                      const branchStore = useChatBranchStore.getState();
                      if (wtEvent.action === "set" && wtEvent.path) {
                        branchStore.setActiveWorktree(targetKey, {
                          path: wtEvent.path,
                          name: wtEvent.name || wtEvent.path.split("/").pop() || "worktree",
                          branch: wtEvent.branch || wtEvent.name || "worktree",
                          isMain: false,
                        });
                      } else if (wtEvent.action === "clear") {
                        branchStore.setActiveWorktree(targetKey, null);
                      } else if (
                        wtEvent.action === "removed" &&
                        branchStore.activeByProject[targetKey]?.path === wtEvent.removedPath
                      ) {
                        branchStore.setActiveWorktree(targetKey, null);
                      }
                      const wsUuidForGit = useSandboxProjectsStore.getState().workspaceSandbox?.uuid;
                      const repoScope = activeLocalTarget ? "__local__" : (wsUuidForGit || activeProjectId || "");
                      const rawWtPath = wtEvent.path || wtEvent.removedPath || "";
                      const normalizedWtKeyPath =
                        activeLocalTarget?.kind === "docker" && activeLocalTarget.containerName && rawWtPath && !rawWtPath.startsWith("docker://")
                          ? `docker://${activeLocalTarget.containerName}${rawWtPath.startsWith("/") ? rawWtPath : `/${rawWtPath}`}`
                          : rawWtPath;
                      useRepositoryChanges.getState().changed(`${repoScope}:${normalizedWtKeyPath}`);
                    }
                  }
                }
              }
            } catch {}
          };

          updateTurn(() => ({ currentMessage: { ...workingMessage } }));

          let acceptedConvId: string;
          let acceptedReqId: string;
          let acceptedUserMsgId: string | null = null;
          const earlyLocalEvents: LocalAgentStreamEvent[] = [];

          const selectedLocalProvider = getActiveLocalAgentProvider();
          if (activeLocalTarget && desktopBridge?.localAgent && selectedLocalProvider !== "neuron") {
            isLocalAgentRun = true;
            const localWtKey = getWorktreeProjectKey({
              localTarget: activeLocalTarget,
              projectUuid: matchedLocalSandbox?.uuid || activeProjectId,
            });
            const localWt = localWtKey ? useChatBranchStore.getState().activeByProject[localWtKey] || null : null;
            const effectiveLocalTarget =
              localWt && !localWt.isMain
                ? activeLocalTarget.kind === "docker"
                  ? { ...activeLocalTarget, workdir: localWt.path }
                  : { ...activeLocalTarget, folderPath: localWt.path }
                : activeLocalTarget;
            if (!desktopBridge.events?.onLocalAgentStream) {
              throw new Error(i18n.t("chat:store.localStreamUnavailable"));
            }
            const localModel = await resolveLocalModel(modelToUse, token, streamController.signal);
            if (selectedLocalProvider && localModel.provider && selectedLocalProvider !== localModel.provider) {
              throw new Error(i18n.t("chat:store.localModelMissing"));
            }
            const preGeneratedReqId = crypto.randomUUID();
            cleanupEarlyLocalListener = desktopBridge.events.onLocalAgentStream((ev: LocalAgentStreamEvent) => {
              if (ev.requestId === preGeneratedReqId) earlyLocalEvents.push(ev);
            });
            const localStart = await desktopBridge.localAgent.startRun({
              conversationId: currentConversationId || undefined,
              requestId: preGeneratedReqId,
              parentMessageId: parentIdToUse,
              history: localHistory(originMessages, parentIdToUse),
              contextLimit: useModelStore.getState().models.find(m => m.name === extractModelKey(modelToUse))?.context_length
                ?? knownTargetModel?.context_length ?? undefined,
              systemPrompt,
              sandboxUuid: matchedLocalSandbox?.uuid,
              prompt: provisionalContent,
              provider: selectedLocalProvider || localModel.provider || "auto",
              modelName: localModel.name,
              reasoningEffort: resolvedReasoningLevel,
              target: effectiveLocalTarget,
            });
            if (!localStart?.ok || !localStart.requestId || !localStart.conversationId) {
              cleanupEarlyLocalListener?.();
              cleanupEarlyLocalListener = null;
              throw new Error(localStart?.error || i18n.t("chat:store.sendMessageFailed"));
            }
            acceptedConvId = localStart.conversationId;
            acceptedReqId = localStart.requestId;
            acceptedUserMsgId = localStart.userMessageId || null;
          } else {
            // When running Cloud BYOK ("neuron") while a Local/Docker target is active, don't bind a local-only project_uuid to the Cloud request
            if (activeLocalTarget && matchedLocalSandbox?.runtime_kind === "local" && payload.project_uuid === matchedLocalSandbox.uuid) {
              delete payload.project_uuid;
            }
            payload.stateful = true;
            const reqHeaders: Record<string, string> = {
              "Content-Type": "application/json",
              ...workspaceHeaders(),
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            };

            const createResp = await fetch(`${env.API_URL}/chat/requests/`, {
              method: "POST",
              headers: reqHeaders,
              body: JSON.stringify(payload),
              signal: streamController.signal,
            });

            const createBody = await createResp.json().catch(() => ({}));
            if (!createResp.ok) {
              const errMsg =
                createBody?.error?.message ||
                createBody?.detail ||
                createBody?.message ||
                i18n.t("chat:store.sendMessageFailed");
              const apiErr: any = new Error(errMsg);
              apiErr.status = createResp.status;
              apiErr.error = createBody?.error || createBody;
              throw apiErr;
            }

            acceptedConvId = createBody.conversation_id || currentConversationId || targetConv;
            acceptedReqId = createBody.request_id;
            acceptedUserMsgId = createBody.user_message_uuid || null;

            if (!acceptedReqId || !acceptedConvId) {
              throw new Error(i18n.t("chat:store.conversationCreationFailed"));
            }
          }

          if (branchForRequest && useChatBranchStore.getState().pending === branchForRequest) {
            useChatBranchStore.getState().setPending(null);
          }

          if (targetConv !== acceptedConvId) {
            const oldId = targetConv;
            const visible = isVisible(get());
            const entry = get().conversationCache[oldId];
            get().setConversationGenerating(oldId, false);
            targetConv = acceptedConvId;
            set(state => {
              const conversationCache = { ...state.conversationCache };
              delete conversationCache[oldId];
              if (entry) conversationCache[acceptedConvId] = entry;
              return {
                conversationCache,
                ...(visible ? { conversationId: acceptedConvId, skipFetchConversationId: acceptedConvId } : {}),
              };
            });
            linkToActiveProject(acceptedConvId);
            const sidebar = useSidebarStore.getState();
            const previewTitle = actualTrimmed.slice(0, 40) || i18n.t("chat:store.newConversation");
            if (!sidebar.conversations.some(c => c.uuid === acceptedConvId)) {
              sidebar.setConversationTitle(acceptedConvId, previewTitle);
            }
            if (visible) {
              try {
                useWorkspaceTabsStore.getState().openChatTab(acceptedConvId, previewTitle);
              } catch {}
              const resolver = get().newConversationResolver;
              if (resolver) {
                resolver(acceptedConvId);
                set({ newConversationResolver: null });
              }
            }
          }

          returnedRequestId = acceptedReqId;
          returnedUserMessageId = acceptedUserMsgId || tempId;
          workingMessage = {
            ...workingMessage,
            parent: returnedUserMessageId,
            created_at: new Date().toISOString(),
          };
          const replaceProvisionalId = (message: Message): Message =>
            acceptedUserMsgId && message.uuid === tempId
              ? { ...message, uuid: acceptedUserMsgId, clientKey: message.clientKey ?? message.uuid }
              : message;
          updateTurn(entry => ({
            messages: entry.messages.map(replaceProvisionalId),
            selectedMessage: entry.selectedMessage ? replaceProvisionalId(entry.selectedMessage) : null,
            currentMessage: { ...workingMessage },
            activeRequestId: acceptedReqId,
            activeRequestParentId: acceptedUserMsgId,
            activeRequestModelType: "text",
          }));
          get().setConversationGenerating(acceptedConvId, true);

          const streamResult = await new Promise<{ status: "completed" | "failed" | "canceled"; payload: any }>((resolve, reject) => {
            let settled = false;
            let subscription: RequestStreamSubscription | undefined;
            const cleanupAbort = () => {
              streamController.signal.removeEventListener("abort", onAbort);
            };
            const onAbort = () => {
              if (settled) return;
              settled = true;
              subscription?.close();
              cleanupAbort();
              const abortErr: any = new Error("Generation canceled by user.");
              abortErr.name = "AbortError";
              reject(abortErr);
            };
            if (streamController.signal.aborted) {
              if (isLocalAgentRun) void desktopBridge.localAgent.cancelRun(acceptedReqId).catch(() => {});
              onAbort();
              return;
            }
            streamController.signal.addEventListener("abort", onAbort);

            const handleSnapshot = (requestData: any) => {
              if (settled) return;
              workingMessage = mergeRequestUpdateMessage(workingMessage, requestData);
              processAgentPanelTriggers(requestData?.tool_calls);
              processAgentPanelTriggers(workingMessage.tool_calls);
              flushWorkingMessage(true);
            };
            const handleDelta = (deltaData: any) => {
              if (settled) return false;
              const res = applyRequestStreamDelta(workingMessage, deltaData);
              workingMessage = res.message;
              processAgentPanelTriggers(workingMessage.tool_calls);
              flushWorkingMessage(false);
              return res.needsSync;
            };
            const handleTitle = (title: string, convId?: string) => {
              returnedTitle = title;
              useSidebarStore.getState().setConversationTitle(convId || acceptedConvId, title);
            };
            const handleTerminal = (status: "completed" | "failed" | "canceled", requestData: any) => {
              if (settled) return;
              settled = true;
              cleanupAbort();
              subscription?.close();
              if (requestData && (requestData.partial_content || requestData.partial_thinking || requestData.tool_calls?.length || requestData.phases?.length)) {
                workingMessage = mergeRequestUpdateMessage(workingMessage, requestData);
                flushWorkingMessage(true);
              }
              resolve({ status, payload: requestData });
            };

            const callbacks = {
              onSnapshot: handleSnapshot,
              onDelta: handleDelta,
              onTitle: handleTitle,
              onTerminal: handleTerminal,
            };
            if (isLocalAgentRun) {
              cleanupEarlyLocalListener?.();
              cleanupEarlyLocalListener = null;
            }
            subscription = isLocalAgentRun
              ? subscribeToLocalAgentRun({
                  ...callbacks,
                  requestId: acceptedReqId,
                  bufferedEvents: earlyLocalEvents,
                })
              : subscribeToRequest({
                  ...callbacks,
                  requestId: acceptedReqId,
                  token: token || "",
                  apiUrl: env.API_URL,
                  headers: workspaceHeaders(),
                });
          });

          cancelPendingFlush();

          if (streamResult.status === "failed") {
            const errMsg =
              streamResult.payload?.error_message ||
              streamResult.payload?.error ||
              i18n.t("chat:store.streamingError");
            throw new Error(errMsg);
          }

          if (streamResult.status === "canceled") {
            const abortErr: any = new Error("Generation canceled by user.");
            abortErr.name = "AbortError";
            throw abortErr;
          }

          if (isLocalAgentRun) {
            const hasLocalAssistantResult = Boolean(
              workingMessage.content?.trim() ||
                workingMessage.thinking?.trim() ||
                workingMessage.tool_calls?.length ||
                workingMessage.phases?.length
            );
            if (!hasLocalAssistantResult) throw new Error(i18n.t("chat:store.localEmptyResponse"));
            const finalizedToolCalls = workingMessage.tool_calls?.map((tc) =>
              tc.status === "calling" ? { ...tc, status: "done" as const } : tc
            );
            const { harnessTitle, provisionalTitle } = streamResult.payload ?? {};
            if (harnessTitle) {
              const sidebar = useSidebarStore.getState();
              const existing = sidebar.conversations.find(c => c.uuid === acceptedConvId)
                ?? sidebar.generalConversations.find(c => c.uuid === acceptedConvId)
                ?? Object.values(sidebar.projectConversations).flat().find(c => c.uuid === acceptedConvId);
              if (!existing?.title || existing.title === provisionalTitle || existing.title === "New Chat") {
                sidebar.setConversationTitle(acceptedConvId, harnessTitle);
              }
            }
            if (streamResult.payload?.localContext && streamResult.payload.assistant_message_uuid) {
              rememberMeasurement({ uuid: streamResult.payload.assistant_message_uuid, model: modelToUse,
                usage: streamResult.payload.localContext });
            }
            finishTurn({
              ...workingMessage,
              localContext: streamResult.payload?.localContext,
              uuid: streamResult.payload?.assistant_message_uuid || `local-${acceptedReqId}`,
              request_uuid: acceptedReqId,
              pendingHistorySync: true,
              created_at: new Date().toISOString(),
              totalDurationMs: Date.now() - streamStartTime,
              phases: workingMessage.phases?.map((phase) => ({ ...phase, streaming: false })),
              tool_calls: finalizedToolCalls,
              model: modelToUse,
            });
            void get().fetchConversation(acceptedConvId, {
              silent: true,
              finishedRequestId: acceptedReqId,
            });
          } else {
            await get().fetchConversation(acceptedConvId, {
              silent: true,
              completedController: streamController,
              finishedRequestId: acceptedReqId,
            });
            finishTurn();
          }

          if (returnedTitle) {
            useSidebarStore.getState().setConversationTitle(acceptedConvId, returnedTitle);
          }
          linkToActiveProject(acceptedConvId);
          return acceptedConvId;
        } catch (e: any) {
          const resolver = get().newConversationResolver;
          if (resolver && isVisible(get())) {
            resolver("");
            set({ newConversationResolver: null });
          }
          cancelPendingFlush();

          const errorMessage = e?.error?.message || e?.message || i18n.t("chat:store.sendMessageFailed");
          const isCancelAbort = e?.name === "AbortError" || e?.name === "APIUserAbortError" || errorMessage === "Generation canceled by user.";
          if (!isCancelAbort) {
            notifyInsufficientBalanceIfNeeded?.(e, errorMessage);
          }
          if (!isLocalAgentRun && !isCancelAbort && returnedRequestId && await isRequestStillRunning(returnedRequestId, token)) {
            // The server keeps running after a dropped stream. Reattach to that request.
            if (finishTurn() && !streamController.signal.aborted) {
              await get().fetchConversation(targetConv, { silent: true });
            }
            return targetConv;
          }

          const hasPartial = workingMessage.content?.trim() || workingMessage.thinking?.trim() ||
            workingMessage.tool_calls?.length || workingMessage.phases?.length;
          const result: Message | undefined = hasPartial ? {
            ...workingMessage,
            uuid: returnedRequestId || `partial-${tempId}`,
            created_at: new Date().toISOString(),
            totalDurationMs: Date.now() - streamStartTime,
            phases: workingMessage.phases?.map(phase => ({ ...phase, streaming: false })),
            model: modelToUse,
            error: isCancelAbort ? undefined : errorMessage,
          } : isCancelAbort ? undefined : {
            uuid: `error-${tempId}`,
            role: "assistant",
            content: errorMessage,
            parent: returnedUserMessageId,
            created_at: new Date().toISOString(),
            type: "error",
          };
          finishTurn(result, isCancelAbort ? null : errorMessage);
          return isCancelAbort ? targetConv : null;
        } finally {
          cleanupEarlyLocalListener?.();
          cleanupEarlyLocalListener = null;
          if (targetConv.startsWith("temp-")) {
            set(state => {
              const conversationCache = { ...state.conversationCache };
              delete conversationCache[targetConv];
              return { conversationCache };
            });
          }
          if (activeProjectId) {
            void useSandboxProjectsStore.getState().fetchFiles(activeProjectId);
          }
        }
      },

      cancelGeneration: async () => {
         const token = localStorage.getItem("token");
        const { activeRequestId, abortController, conversationId, currentMessage } = get();

        if (abortController) {
          abortController.abort();
        }

        if (conversationId) {
          get().setConversationGenerating(conversationId, false);
        }

        const currentMsg = currentMessage || get().currentMessage;
        const hasPartial = currentMsg && (
          Boolean(currentMsg.content?.trim()) ||
          Boolean(currentMsg.thinking?.trim()) ||
          Boolean(currentMsg.tool_calls?.length) ||
          Boolean(currentMsg.phases?.length) ||
          Boolean(currentMsg.images?.length)
        );

        let nextMessages = get().messages;
        let finalMsg: Message | null = null;
        if (hasPartial && currentMsg) {
          finalMsg = {
            ...currentMsg,
            uuid: currentMsg.uuid || activeRequestId || `msg_${Date.now()}`,
            request_uuid: activeRequestId || currentMsg.request_uuid,
            pendingHistorySync: true,
            role: "assistant",
            type: currentMsg.type || "text",
            created_at: currentMsg.created_at || new Date().toISOString(),
          };
          if (!nextMessages.some(m => m.uuid === finalMsg!.uuid || (m.role === "assistant" && m.parent === finalMsg!.parent))) {
            nextMessages = [...nextMessages, finalMsg];
          }
        }

        const targetConv = conversationId;
        const nextCache = targetConv ? {
          ...get().conversationCache,
          [targetConv]: {
            ...get().conversationCache[targetConv],
            messages: nextMessages,
            currentMessage: null,
            isStreaming: false,
            abortController: null,
            activeRequestId: null,
            activeRequestParentId: null,
            activeRequestModelType: null,
            updatedAt: Date.now(),
          }
        } : get().conversationCache;

        set({
          messages: nextMessages,
          conversationCache: nextCache,
          selectedMessage: finalMsg || get().selectedMessage,
          isStreaming: false,
          isActivelyGenerating: false,
          currentMessage: null,
          useModelStartingLoading: false,
          abortController: null,
          activeRequestId: null,
          activeRequestParentId: null,
          activeRequestModelType: null,
          toolTimeouts: {},
        });

        const cancelPayload = currentMsg ? {
          content: currentMsg.content || undefined,
          thinking: currentMsg.thinking || undefined,
          tool_calls: currentMsg.tool_calls?.length ? currentMsg.tool_calls : undefined,
          phases: currentMsg.phases?.length ? currentMsg.phases : undefined,
        } : {};

        const cancelPromises: Promise<any>[] = [];
        const desktopBridge =
          typeof window !== "undefined" && (window as any).nrDesktop?.isDesktop
            ? (window as any).nrDesktop
            : null;
        if (activeRequestId && desktopBridge?.localAgent?.cancelRun) {
          cancelPromises.push(
            desktopBridge.localAgent.cancelRun(activeRequestId).catch(() => {})
          );
        }
        if (activeRequestId && token) {
          cancelPromises.push(
            fetch(`${env.API_URL}/requests/${activeRequestId}/cancel/`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
                ...workspaceHeaders(),
              },
              body: JSON.stringify(cancelPayload),
            }).catch((error) => {
              console.error("Failed to cancel generation by request ID:", error);
            })
          );
        }

        if (conversationId && token) {
          cancelPromises.push(
            fetch(`${env.API_URL}/conversations/${conversationId}/cancel/`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
                ...workspaceHeaders(),
              },
              body: JSON.stringify(cancelPayload),
            }).catch((error) => {
              console.error("Failed to cancel generation by conversation ID:", error);
            })
          );
        }

        if (cancelPromises.length > 0) {
          await Promise.allSettled(cancelPromises);
        }

        if (conversationId) {
          try {
            await get().fetchConversation(conversationId);
          } catch (error) {
            console.error("Failed to refresh conversation after cancel:", error);
          }
        }

        return true;
      },
      stopStreaming: () => {
        const { abortController, conversationId, currentMessage } = get();
        if (conversationId) {
          get().setConversationGenerating(conversationId, false);
        }
        if (abortController) {
          abortController.abort();
        }

        const currentMsg = currentMessage || get().currentMessage;
        const hasPartial = currentMsg && (
          Boolean(currentMsg.content?.trim()) ||
          Boolean(currentMsg.thinking?.trim()) ||
          Boolean(currentMsg.tool_calls?.length) ||
          Boolean(currentMsg.phases?.length) ||
          Boolean(currentMsg.images?.length)
        );

        let nextMessages = get().messages;
        let finalMsg: Message | null = null;
        if (hasPartial && currentMsg) {
          finalMsg = {
            ...currentMsg,
            uuid: currentMsg.uuid || `msg_${Date.now()}`,
            role: "assistant",
            type: currentMsg.type || "text",
            created_at: currentMsg.created_at || new Date().toISOString(),
          };
          if (!nextMessages.some(m => m.uuid === finalMsg!.uuid || (m.role === "assistant" && m.parent === finalMsg!.parent))) {
            nextMessages = [...nextMessages, finalMsg];
          }
        }

        const targetConv = conversationId;
        const nextCache = targetConv ? {
          ...get().conversationCache,
          [targetConv]: {
            ...get().conversationCache[targetConv],
            messages: nextMessages,
            currentMessage: null,
            isStreaming: false,
            abortController: null,
            activeRequestId: null,
            activeRequestParentId: null,
            activeRequestModelType: null,
            updatedAt: Date.now(),
          }
        } : get().conversationCache;

        set({
          messages: nextMessages,
          conversationCache: nextCache,
          selectedMessage: finalMsg || get().selectedMessage,
          isStreaming: false,
          isActivelyGenerating: false,
          currentMessage: null,
          useModelStartingLoading: false,
          abortController: null,
          activeRequestId: null,
          activeRequestParentId: null,
          activeRequestModelType: null,
          toolTimeouts: {},
        });
      },
      reset: () => {
        useChatBranchStore.getState().setPending(null);
        const state = get();
        let updatedCache = state.conversationCache;
        if (state.conversationId && state.messages.length > 0) {
          updatedCache = {
            ...updatedCache,
            [state.conversationId]: {
              messages: state.messages,
              currentMessage: state.currentMessage,
              activeRequestId: state.activeRequestId,
              activeRequestParentId: state.activeRequestParentId,
              activeRequestModelType: state.activeRequestModelType,
              isStreaming: state.isStreaming,
              selectedMessage: state.selectedMessage,
              abortController: state.abortController,
              error: state.error,
              updatedAt: Date.now(),
            }
          };
        }
        set({
          conversationCache: updatedCache,
          conversationId: null,
          messages: [],
          selectedMessage: null,
          currentMessage: null,
          isLoading: false,
          isStreaming: false,
          isActivelyGenerating: false,
          error: null,
          useModelStartingLoading: false,
          abortController: null,
          activeRequestId: null,
          activeRequestParentId: null,
          activeRequestModelType: null,
          toolTimeouts: {},
        });
      }
    }),
    {
      name: "chat-store",
      storage: createJSONStorage(() =>
        typeof window !== "undefined"
          ? window.localStorage
          : {
              getItem: () => null,
              setItem: () => {},
              removeItem: () => {},
            }
      ),
      partialize: (state) => ({
        selectedModel: state.selectedModel,
        selectedModelType: state.selectedModelType,
        selectedModelIsReasoning: state.selectedModelIsReasoning,
        selectedModelReasoningMode: state.selectedModelReasoningMode,
        selectedModelReasoningTiers: state.selectedModelReasoningTiers,
        selectedModelDefaultReasoningEffort: state.selectedModelDefaultReasoningEffort,
        temperature: state.temperature,
        topP: state.topP,
        systemPrompt: state.systemPrompt,
        reasoningLevel: state.reasoningLevel,
        reasoningLevelByModel: state.reasoningLevelByModel,
        chatMode: state.chatMode,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          let targetModel = state.selectedModel;
          // Old defaults (platform models no workspace key covers) move to the OpenCode default.
          if (
            targetModel === "llama3.3" ||
            !targetModel ||
            targetModel === "deepseek-v4.1-flash" ||
            targetModel === "deepseek-v4.1-flash-1017"
          ) {
            targetModel = INITIAL_DEFAULT_MODEL;
          } else if (targetModel && targetModel.includes(":")) {
            const parts = targetModel.split(":");
            if (parts.length === 2 && parts[0] === parts[1]) {
              targetModel = parts[0];
            }
          }
          const key = extractModelKey(targetModel);
          if (key && state.reasoningLevel && !state.reasoningLevelByModel?.[key]) {
            state.reasoningLevelByModel = {
              ...(state.reasoningLevelByModel || {}),
              [key]: state.reasoningLevel,
            };
          }
          state.setSelectedModel(targetModel);
        }
      },
    }
  )
);

export default useChatStore;
