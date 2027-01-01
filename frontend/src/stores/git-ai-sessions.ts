"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { env } from "@/lib/env";
import { authedAxios, workspaceHeaders } from "@/lib/axios";
import frontendExtension from "@cloud";
import { subscribeToRequest, type RequestStreamSubscription } from "@/lib/request-stream";
import { applyRequestStreamDelta, mergeRequestUpdateMessage } from "@/components/chat/normalize-tool-calls";
import { formatToolName } from "@/components/chat/tool-status";
import type { Message } from "@/stores/chat";
import i18n from "@/i18n";

export type AIStudioMode =
  | "issue-solve"
  | "issue-review"
  | "pr-fix"
  | "pr-review"
  | "pr-fix-ci";

export type AISessionStatus =
  | "preparing"
  | "generating"
  | "completed"
  | "error"
  | "canceled";

export interface GitAIThreadToolStep {
  id: string;
  name: string;
  label: string;
  status: "calling" | "completed" | "error";
}

export interface GitAIThreadMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  toolSteps?: GitAIThreadToolStep[];
  streaming?: boolean;
  error?: string | null;
}

export interface GitAISession {
  key: string;
  kind: "pr" | "issue";
  repoKey: string;
  number: number;
  title?: string;
  mode: AIStudioMode;
  /** Whether the bottom status bar is shown for this session (dismissed once the user closes it). */
  barVisible: boolean;
  conversationId: string | null;
  activeRequestId: string | null;
  projectUuid?: string;
  branch?: string;
  userPromptLabel?: string;
  status: AISessionStatus;
  agentLabel?: string;
  modelName?: string;
  modelLabel?: string;
  /** What the agent is doing right now (current tool / phase), for the status bar & live thread. */
  phaseLabel?: string | null;
  /** Final answer of the latest assistant turn. */
  summary?: string | null;
  errorMessage?: string | null;
  /** Full multi-turn conversation shown inline inside the PR/Issue AI Thread. */
  messages?: GitAIThreadMessage[];
  /** Total elapsed wall-clock duration (ms) of the latest/completed run. */
  durationMs?: number | null;
  /** Token metrics fetched from /conversations/:id/context/ after completion. */
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedInputTokens?: number | null;
  totalTokens?: number | null;
  startedAt: number;
  updatedAt: number;
}

export interface LaunchGitAISessionParams {
  kind: "pr" | "issue";
  repoKey: string;
  number: number;
  title?: string;
  mode: AIStudioMode;
  /** Project (sandbox) the agent runs in. */
  projectUuid: string;
  prompt: string;
  /** Clean short label shown for the initial user turn inside the inline AI Thread. */
  displayPrompt?: string;
  model: string;
  agentLabel?: string;
  modelLabel?: string;
  /** Branch the agent works on, in its own worktree. */
  branch?: string;
  branchCreate?: boolean;
  branchFetch?: boolean;
  /** Called once the backend has created the (hidden) conversation. */
  onConversation?: (conversationId: string) => void;
}

export function buildGitAISessionKey(
  kind: "pr" | "issue",
  repoKey: string,
  number: number
): string {
  return `${kind}:${repoKey}:${number}`;
}

export function isGitAISessionActiveStatus(status?: AISessionStatus | null): boolean {
  return status === "preparing" || status === "generating";
}

export function isGitAIReviewMode(mode?: AIStudioMode | null): boolean {
  return mode === "issue-review" || mode === "pr-review";
}

function defaultDisplayPrompt(mode: AIStudioMode, number: number): string {
  switch (mode) {
    case "pr-review":
      return `Review Pull Request #${number}`;
    case "pr-fix":
      return `Fix feedback and issues on Pull Request #${number}`;
    case "pr-fix-ci":
      return `Investigate and fix failing CI checks on Pull Request #${number}`;
    case "issue-review":
      return `Analyze Issue #${number}`;
    case "issue-solve":
      return `Solve Issue #${number}`;
  }
}

function makeMsgId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// Live realtime subscriptions owned by this JS runtime. After a reload they are gone and
// `useSyncGitAISessions` reconciles the persisted "generating" sessions with the backend instead.
const activeRunners = new Map<string, RequestStreamSubscription>();
// Monotonic generation token per session key to invalidate stale in-flight launches/cancellations.
let nextLaunchToken = 1;
const sessionGeneration = new Map<string, number>();
// Sessions whose request is still being created (key -> generation token).
const pendingLaunches = new Map<string, number>();

function bumpSessionGeneration(key: string): number {
  const token = ++nextLaunchToken;
  sessionGeneration.set(key, token);
  return token;
}

export function isGitAISessionRunnerActive(key: string): boolean {
  return activeRunners.has(key) || pendingLaunches.has(key);
}

interface GitAISessionsState {
  sessions: Record<string, GitAISession>;
  setSession: (session: GitAISession) => void;
  updateSession: (key: string, patch: Partial<GitAISession>) => void;
  upsertThreadMessage: (key: string, message: GitAIThreadMessage) => void;
  setBarVisible: (key: string, visible: boolean) => void;
  removeSession: (key: string) => void;
}

const useGitAISessionsStore = create<GitAISessionsState>()(
  persist(
    (set) => ({
      sessions: {},
      setSession: (session) =>
        set((state) => ({
          sessions: {
            ...state.sessions,
            [session.key]: session,
          },
        })),
      updateSession: (key, patch) =>
        set((state) => {
          const existing = state.sessions[key];
          if (!existing) return state;
          return {
            sessions: {
              ...state.sessions,
              [key]: {
                ...existing,
                ...patch,
                updatedAt: Date.now(),
              },
            },
          };
        }),
      upsertThreadMessage: (key, message) =>
        set((state) => {
          const existing = state.sessions[key];
          if (!existing) return state;
          const prev = existing.messages || [];
          const idx = prev.findIndex((m) => m.id === message.id);
          const nextMessages =
            idx === -1
              ? [...prev, message]
              : [...prev.slice(0, idx), { ...prev[idx], ...message }, ...prev.slice(idx + 1)];
          return {
            sessions: {
              ...state.sessions,
              [key]: {
                ...existing,
                messages: nextMessages,
                updatedAt: Date.now(),
              },
            },
          };
        }),
      setBarVisible: (key, visible) =>
        set((state) => {
          const existing = state.sessions[key];
          if (!existing || existing.barVisible === visible) return state;
          return {
            sessions: {
              ...state.sessions,
              [key]: { ...existing, barVisible: visible, updatedAt: Date.now() },
            },
          };
        }),
      removeSession: (key) => {
        bumpSessionGeneration(key);
        activeRunners.get(key)?.close();
        activeRunners.delete(key);
        pendingLaunches.delete(key);
        set((state) => {
          if (!state.sessions[key]) return state;
          const next = { ...state.sessions };
          delete next[key];
          return { sessions: next };
        });
      },
    }),
    {
      name: "git-ai-sessions-storage",
      version: 3,
      migrate: (persistedState: any, version) => {
        if (!persistedState || version < 2) return { sessions: {} };
        const sessions = persistedState.sessions || {};
        const upgraded: Record<string, GitAISession> = {};
        for (const [k, s] of Object.entries<any>(sessions)) {
          if (!s || typeof s !== "object") continue;
          const msgs: GitAIThreadMessage[] = Array.isArray(s.messages)
            ? s.messages
            : s.summary
              ? [
                  {
                    id: `${k}-u0`,
                    role: "user",
                    content: s.userPromptLabel || defaultDisplayPrompt(s.mode || "pr-review", s.number || 0),
                    createdAt: s.startedAt || Date.now(),
                  },
                  {
                    id: `${k}-a0`,
                    role: "assistant",
                    content: s.summary,
                    createdAt: s.updatedAt || Date.now(),
                  },
                ]
              : [];
          upgraded[k] = { ...s, messages: msgs };
        }
        return { sessions: upgraded };
      },
      storage: createJSONStorage(() =>
        typeof window !== "undefined"
          ? window.localStorage
          : {
              getItem: () => null,
              setItem: () => {},
              removeItem: () => {},
            }
      ),
      partialize: (state) => {
        const entries = Object.entries(state.sessions || {});
        entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        const trimmed = entries.slice(0, 40).map(([k, s]) => [
          k,
          {
            ...s,
            // Persist at most the 24 most recent messages per thread to keep localStorage lean.
            messages: (s.messages || []).slice(-24).map((m) => ({
              ...m,
              streaming: false,
            })),
          },
        ]);
        return { sessions: Object.fromEntries(trimmed) };
      },
    }
  )
);

function summarizeToolArg(args: unknown): string {
  try {
    const parsed = typeof args === "string" ? JSON.parse(args) : args;
    if (!parsed || typeof parsed !== "object") return "";
    const obj = parsed as Record<string, unknown>;
    const target = obj.path || obj.file_path || obj.command || obj.cmd || obj.query || obj.pattern;
    if (typeof target === "string" && target.trim()) {
      const clean = target.trim().split("\n")[0];
      return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
    }
  } catch {
    // ignore
  }
  return "";
}

function extractToolSteps(message: Message | null): GitAIThreadToolStep[] {
  if (!message?.tool_calls?.length) return [];
  return message.tool_calls.slice(-16).map((tc, idx) => {
    const arg = summarizeToolArg(tc.arguments);
    const title = tc.title || formatToolName(tc.name);
    const status: GitAIThreadToolStep["status"] =
      tc.status === "error" ? "error" : tc.status === "calling" ? "calling" : "completed";
    return {
      id: tc.id || `tool-${idx}-${tc.name}`,
      name: tc.name,
      label: arg ? `${title} · ${arg}` : title,
      status,
    };
  });
}

function phaseLabelOf(message: Message | null): string | null {
  if (!message) return null;
  const calling = message.tool_calls?.find((tc) => tc.status === "calling");
  if (calling) {
    const arg = summarizeToolArg(calling.arguments);
    return `${calling.title || formatToolName(calling.name)}${arg ? ` · ${arg}` : ""}`;
  }
  const phases = message.phases || [];
  for (let i = phases.length - 1; i >= 0; i--) {
    if (phases[i].streaming && phases[i].label) return phases[i].label as string;
  }
  return null;
}

function authToken(): string | null {
  return typeof window !== "undefined" ? localStorage.getItem("token") : null;
}

async function cancelConversationQuietly(conversationId: string): Promise<void> {
  const token = authToken();
  if (!conversationId || !token) return;
  try {
    await fetch(`${env.API_URL || ""}/conversations/${conversationId}/cancel/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...workspaceHeaders(),
      },
      body: JSON.stringify({}),
    });
  } catch {
    // non-fatal
  }
}

/**
 * Starts a background agent run for an issue or pull request.
 *
 * The run talks to the chat request API directly (`hidden: true`) so the main chat sidebar
 * stays clean, while streaming live tool steps and responses straight into the PR/Issue
 * inline AI Thread so the user can follow up in-place.
 */
export async function launchGitAISession(params: LaunchGitAISessionParams): Promise<void> {
  const key = buildGitAISessionKey(params.kind, params.repoKey, params.number);
  const myToken = bumpSessionGeneration(key);
  activeRunners.get(key)?.close();
  activeRunners.delete(key);

  const now = Date.now();
  const displayPrompt = (params.displayPrompt || defaultDisplayPrompt(params.mode, params.number)).trim();
  const assistantMsgId = makeMsgId("a");
  const store = useGitAISessionsStore.getState();

  store.setSession({
    key,
    kind: params.kind,
    repoKey: params.repoKey,
    number: params.number,
    title: params.title,
    mode: params.mode,
    barVisible: true,
    conversationId: null,
    activeRequestId: null,
    projectUuid: params.projectUuid,
    branch: params.branch,
    userPromptLabel: displayPrompt,
    status: "preparing",
    agentLabel: params.agentLabel,
    modelName: params.model,
    modelLabel: params.modelLabel,
    phaseLabel: null,
    summary: null,
    errorMessage: null,
    durationMs: null,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    totalTokens: null,
    messages: [
      { id: assistantMsgId, role: "assistant", content: "", createdAt: now, streaming: true, toolSteps: [] },
    ],
    startedAt: now,
    updatedAt: now,
  });

  const token = authToken();
  if (!token) {
    const errText = i18n.t("chat:store.unauthorized");
    store.upsertThreadMessage(key, {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      createdAt: now,
      streaming: false,
      error: errText,
    });
    store.updateSession(key, { status: "error", errorMessage: errText });
    return;
  }

  pendingLaunches.set(key, myToken);
  let created: { conversation_id?: string; request_id?: string };
  try {
    const selectedVmUuid = frontendExtension.runtimeBridge.getSelectedRuntimeUuid();
    const resp = await fetch(`${env.API_URL}/chat/requests/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...workspaceHeaders(),
      },
      body: JSON.stringify({
        hidden: true,
        stateful: true,
        chat_mode: "code",
        model: params.model,
        project_uuid: params.projectUuid,
        input: params.prompt,
        messages: [{ role: "user", content: params.prompt }],
        ...(params.branch
          ? { branch: params.branch, branch_create: Boolean(params.branchCreate), branch_fetch: Boolean(params.branchFetch) }
          : {}),
        ...(selectedVmUuid ? { vm_uuid: selectedVmUuid } : {}),
      }),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(
        body?.error?.message || body?.detail || body?.message || i18n.t("chat:store.sendMessageFailed")
      );
    }
    created = body;
  } catch (err: any) {
    if (sessionGeneration.get(key) !== myToken) return;
    const errText = err?.message || i18n.t("git:aiStudio.agentError");
    useGitAISessionsStore.getState().upsertThreadMessage(key, {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      createdAt: now,
      streaming: false,
      error: errText,
    });
    useGitAISessionsStore.getState().updateSession(key, {
      status: "error",
      errorMessage: errText,
    });
    return;
  } finally {
    if (pendingLaunches.get(key) === myToken) {
      pendingLaunches.delete(key);
    }
  }

  if (sessionGeneration.get(key) !== myToken) {
    if (created?.conversation_id) {
      void cancelConversationQuietly(created.conversation_id);
    }
    return;
  }

  const latest = useGitAISessionsStore.getState().sessions[key];
  if (!latest) {
    if (created?.conversation_id) {
      void cancelConversationQuietly(created.conversation_id);
    }
    return;
  }
  if (!created.request_id || !created.conversation_id) {
    const errText = i18n.t("chat:store.conversationCreationFailed");
    useGitAISessionsStore.getState().upsertThreadMessage(key, {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      createdAt: now,
      streaming: false,
      error: errText,
    });
    useGitAISessionsStore.getState().updateSession(key, {
      status: "error",
      errorMessage: errText,
    });
    return;
  }
  useGitAISessionsStore.getState().updateSession(key, {
    conversationId: created.conversation_id,
    activeRequestId: created.request_id,
    status: latest.status === "canceled" ? "canceled" : "generating",
  });
  params.onConversation?.(created.conversation_id);

  if (latest.status === "canceled") {
    void cancelGitAISession(key);
    return;
  }
  watchGitAISession(key, created.request_id, assistantMsgId);
}

/**
 * Continues an existing PR/Issue AI Thread inside the same backend conversation + worktree.
 */
export async function sendGitAISessionFollowUp(
  key: string,
  userMessage: string,
  options?: { projectUuid?: string; displayMessage?: string }
): Promise<boolean> {
  const clean = userMessage.trim();
  if (!clean) return false;

  const store = useGitAISessionsStore.getState();
  const session = store.sessions[key];
  if (!session || !session.conversationId || isGitAISessionActiveStatus(session.status)) {
    return false;
  }

  const token = authToken();
  if (!token) {
    store.updateSession(key, { status: "error", errorMessage: i18n.t("chat:store.unauthorized") });
    return false;
  }

  const myToken = bumpSessionGeneration(key);
  const targetConvId = session.conversationId;
  const now = Date.now();
  const userMsgId = makeMsgId("u");
  const assistantMsgId = makeMsgId("a");
  const projectUuid = options?.projectUuid || session.projectUuid;

  store.upsertThreadMessage(key, {
    id: userMsgId,
    role: "user",
    content: (options?.displayMessage || clean).trim(),
    createdAt: now,
  });
  store.upsertThreadMessage(key, {
    id: assistantMsgId,
    role: "assistant",
    content: "",
    createdAt: now,
    streaming: true,
    toolSteps: [],
  });
  store.updateSession(key, {
    status: "preparing",
    barVisible: true,
    errorMessage: null,
    phaseLabel: null,
    durationMs: null,
    startedAt: now,
  });

  pendingLaunches.set(key, myToken);
  let created: { conversation_id?: string; request_id?: string };
  try {
    const selectedVmUuid = frontendExtension.runtimeBridge.getSelectedRuntimeUuid();
    const resp = await fetch(`${env.API_URL}/chat/requests/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...workspaceHeaders(),
      },
      body: JSON.stringify({
        conversation_id: targetConvId,
        hidden: true,
        stateful: true,
        chat_mode: "code",
        ...(session.modelName ? { model: session.modelName } : {}),
        ...(projectUuid ? { project_uuid: projectUuid } : {}),
        input: clean,
        messages: [{ role: "user", content: clean }],
        ...(selectedVmUuid ? { vm_uuid: selectedVmUuid } : {}),
      }),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(
        body?.error?.message || body?.detail || body?.message || i18n.t("chat:store.sendMessageFailed")
      );
    }
    created = body;
  } catch (err: any) {
    if (sessionGeneration.get(key) !== myToken) return false;
    const errText = err?.message || i18n.t("git:aiStudio.agentError");
    useGitAISessionsStore.getState().upsertThreadMessage(key, {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      createdAt: now,
      streaming: false,
      error: errText,
    });
    useGitAISessionsStore.getState().updateSession(key, {
      status: "error",
      errorMessage: errText,
    });
    return false;
  } finally {
    if (pendingLaunches.get(key) === myToken) {
      pendingLaunches.delete(key);
    }
  }

  if (sessionGeneration.get(key) !== myToken) {
    void cancelConversationQuietly(created?.conversation_id || targetConvId);
    return false;
  }

  if (!created.request_id) {
    const errText = i18n.t("chat:store.sendMessageFailed");
    useGitAISessionsStore.getState().upsertThreadMessage(key, {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      createdAt: now,
      streaming: false,
      error: errText,
    });
    useGitAISessionsStore.getState().updateSession(key, {
      status: "error",
      errorMessage: errText,
    });
    return false;
  }

  const latest = useGitAISessionsStore.getState().sessions[key];
  if (!latest || latest.conversationId !== targetConvId) {
    void cancelConversationQuietly(targetConvId);
    return false;
  }
  useGitAISessionsStore.getState().updateSession(key, {
    activeRequestId: created.request_id,
    status: latest.status === "canceled" ? "canceled" : "generating",
  });

  if (latest.status === "canceled") {
    void cancelGitAISession(key);
    return false;
  }

  watchGitAISession(key, created.request_id, assistantMsgId);
  return true;
}

/** Mirrors a running request into its session and live thread message until it finishes. */
function watchGitAISession(key: string, requestId: string, assistantMsgId?: string) {
  const token = authToken();
  if (!token || activeRunners.has(key)) return;

  const existing = useGitAISessionsStore.getState().sessions[key];
  const existingMsgs = existing?.messages || [];
  const lastStreaming = [...existingMsgs].reverse().find((m) => m.role === "assistant" && m.streaming);
  const tailMsg = existingMsgs.length > 0 ? existingMsgs[existingMsgs.length - 1] : null;
  const reusableTail =
    !lastStreaming && tailMsg && tailMsg.role === "assistant" && !tailMsg.content.trim()
      ? tailMsg
      : null;
  const targetMsgId = assistantMsgId || lastStreaming?.id || reusableTail?.id || makeMsgId("a");
  const msgCreatedAt = lastStreaming?.createdAt || reusableTail?.createdAt || Date.now();

  let working: Message | null = null;
  let lastFlush = 0;
  let closed = false;
  let pendingFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingFlush = () => {
    if (pendingFlushTimer !== null) {
      clearTimeout(pendingFlushTimer);
      pendingFlushTimer = null;
    }
  };

  const flush = (force = false) => {
    if (closed) return;
    const now = Date.now();
    const elapsed = now - lastFlush;
    if (!force && elapsed < 140) {
      if (pendingFlushTimer === null) {
        pendingFlushTimer = setTimeout(() => {
          pendingFlushTimer = null;
          flush(true);
        }, Math.max(16, 140 - elapsed));
      }
      return;
    }
    clearPendingFlush();
    lastFlush = now;
    const label = phaseLabelOf(working);
    const content = working?.content || "";
    const toolSteps = extractToolSteps(working);
    const store = useGitAISessionsStore.getState();
    store.upsertThreadMessage(key, {
      id: targetMsgId,
      role: "assistant",
      content,
      createdAt: msgCreatedAt,
      toolSteps,
      streaming: true,
    });
    store.updateSession(key, { phaseLabel: label });
  };

  let wrappedSubscription: RequestStreamSubscription | null = null;

  const subscription = subscribeToRequest({
    requestId,
    token,
    apiUrl: env.API_URL,
    headers: workspaceHeaders(),
    onSnapshot: (data) => {
      working = mergeRequestUpdateMessage(working, data);
      flush(true);
    },
    onDelta: (delta) => {
      const res = applyRequestStreamDelta(working, delta);
      working = res.message;
      flush();
      return res.needsSync;
    },
    onTerminal: (status, data) => {
      closed = true;
      clearPendingFlush();
      subscription.close();
      if (wrappedSubscription && activeRunners.get(key) === wrappedSubscription) {
        activeRunners.delete(key);
      }
      if (data) working = mergeRequestUpdateMessage(working, data);
      const store = useGitAISessionsStore.getState();
      const session = store.sessions[key];
      if (!session || session.activeRequestId !== requestId || session.status === "canceled") return;
      const summary = (working?.content || "").trim() || null;
      const toolSteps = extractToolSteps(working);
      const elapsedMs = Math.max(0, Date.now() - (session.startedAt || msgCreatedAt));
      const finalDurationMs =
        typeof (data as any)?.duration_ms === "number"
          ? (data as any).duration_ms
          : typeof (data as any)?.duration_seconds === "number"
            ? Math.round((data as any).duration_seconds * 1000)
            : elapsedMs;
      if (status === "completed") {
        store.upsertThreadMessage(key, {
          id: targetMsgId,
          role: "assistant",
          content: summary || "",
          createdAt: msgCreatedAt,
          toolSteps,
          streaming: false,
          error: null,
        });
        store.updateSession(key, {
          status: "completed",
          activeRequestId: null,
          phaseLabel: null,
          summary,
          errorMessage: null,
          durationMs: finalDurationMs,
        });
        void refreshGitAISessionUsage(key);
      } else if (status === "failed") {
        const errText = data?.error_message || data?.error || i18n.t("git:aiStudio.agentError");
        store.upsertThreadMessage(key, {
          id: targetMsgId,
          role: "assistant",
          content: summary || "",
          createdAt: msgCreatedAt,
          toolSteps,
          streaming: false,
          error: errText,
        });
        store.updateSession(key, {
          status: "error",
          activeRequestId: null,
          phaseLabel: null,
          summary,
          errorMessage: errText,
          durationMs: finalDurationMs,
        });
      } else {
        store.upsertThreadMessage(key, {
          id: targetMsgId,
          role: "assistant",
          content: summary || "",
          createdAt: msgCreatedAt,
          toolSteps,
          streaming: false,
        });
        store.updateSession(key, {
          status: "canceled",
          activeRequestId: null,
          phaseLabel: null,
          durationMs: finalDurationMs,
        });
      }
    },
  });

  const runner: RequestStreamSubscription = {
    close: () => {
      closed = true;
      clearPendingFlush();
      subscription.close();
    },
    requestSync: () => subscription.requestSync(),
  };
  wrappedSubscription = runner;
  if (!closed) {
    activeRunners.set(key, runner);
  }
}

export async function cancelGitAISession(key: string): Promise<void> {
  bumpSessionGeneration(key);
  pendingLaunches.delete(key);
  const store = useGitAISessionsStore.getState();
  const session = store.sessions[key];
  if (!session) return;

  activeRunners.get(key)?.close();
  activeRunners.delete(key);
  const updatedMessages = (session.messages || []).map((m) =>
    m.streaming ? { ...m, streaming: false } : m
  );
  store.updateSession(key, {
    status: "canceled",
    activeRequestId: null,
    phaseLabel: null,
    messages: updatedMessages,
  });

  if (!session.conversationId) return;
  await cancelConversationQuietly(session.conversationId);
}

export async function refreshGitAISessionUsage(key: string): Promise<void> {
  const session = useGitAISessionsStore.getState().sessions[key];
  const targetConvId = session?.conversationId;
  if (!targetConvId) return;
  try {
    const params: Record<string, string> = {};
    if (session.modelName) params.model = session.modelName;
    const { data } = await authedAxios.get<{
      used_tokens?: number;
      last_request_usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cached_input_tokens?: number;
      } | null;
    }>(`${env.API_URL || ""}/conversations/${targetConvId}/context/`, { params });

    const latest = useGitAISessionsStore.getState().sessions[key];
    if (!latest || latest.conversationId !== targetConvId) return;

    const reqUsage = data?.last_request_usage;
    const inputTokens = typeof reqUsage?.input_tokens === "number" ? reqUsage.input_tokens : null;
    const outputTokens = typeof reqUsage?.output_tokens === "number" ? reqUsage.output_tokens : null;
    const cachedInputTokens =
      typeof reqUsage?.cached_input_tokens === "number" ? reqUsage.cached_input_tokens : null;
    const summed =
      inputTokens !== null || outputTokens !== null
        ? (inputTokens || 0) + (outputTokens || 0)
        : null;
    const totalTokens =
      summed && summed > 0
        ? summed
        : typeof data?.used_tokens === "number" && data.used_tokens > 0
          ? data.used_tokens
          : null;

    if (totalTokens !== null) {
      useGitAISessionsStore.getState().updateSession(key, {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        totalTokens,
      });
    }
  } catch {
    // non-fatal
  }
}

interface RawConversationMessage {
  uuid?: string;
  role?: string;
  content?: string;
  created_at?: string;
  duration_ms?: number;
  duration_seconds?: number;
  error?: string | null;
}

function hydrateConversationMessages(
  key: string,
  rawMsgs: RawConversationMessage[],
  existingMessages: GitAIThreadMessage[] | undefined,
  fallbackStartedAt: number,
  fallbackDurationMs: number | null | undefined
): { messages: GitAIThreadMessage[]; durationMs: number | null } {
  const existing = existingMessages || [];
  const existingById = new Map<string, GitAIThreadMessage>();
  const existingAssistants: GitAIThreadMessage[] = [];
  for (const m of existing) {
    existingById.set(m.id, m);
    if (m.role === "assistant") existingAssistants.push(m);
  }

  let skippedInitialUser = false;
  let assistantOrdinal = 0;
  let hydratedDurationMs: number | null = fallbackDurationMs ?? null;
  const hydrated: GitAIThreadMessage[] = [];

  for (let idx = 0; idx < rawMsgs.length; idx += 1) {
    const m = rawMsgs[idx];
    if (m.role !== "user" && m.role !== "assistant") continue;
    if (m.role === "user" && !skippedInitialUser) {
      skippedInitialUser = true;
      continue;
    }
    const msgId = m.uuid || `${key}-h-${idx}`;
    let preservedSteps = existingById.get(msgId)?.toolSteps;
    if (m.role === "assistant") {
      if (!preservedSteps?.length && existingAssistants[assistantOrdinal]?.toolSteps?.length) {
        preservedSteps = existingAssistants[assistantOrdinal].toolSteps;
      }
      assistantOrdinal += 1;
      if (typeof m.duration_ms === "number" && m.duration_ms > 0) {
        hydratedDurationMs = m.duration_ms;
      } else if (typeof m.duration_seconds === "number" && m.duration_seconds > 0) {
        hydratedDurationMs = Math.round(m.duration_seconds * 1000);
      }
    }
    hydrated.push({
      id: msgId,
      role: m.role === "user" ? "user" : "assistant",
      content: (m.content || "").trim(),
      createdAt: m.created_at ? Date.parse(m.created_at) || fallbackStartedAt : fallbackStartedAt,
      ...(preservedSteps?.length ? { toolSteps: preservedSteps } : {}),
      error: m.error || null,
      streaming: false,
    });
  }

  return { messages: hydrated, durationMs: hydratedDurationMs };
}

const hydratingConvIds = new Set<string>();

/**
 * Loads the persisted backend messages for an existing PR/Issue AI Thread
 * (e.g. after a page reload or returning to the PR on another device).
 */
export async function hydrateGitAISessionHistory(key: string): Promise<void> {
  const session = useGitAISessionsStore.getState().sessions[key];
  const targetConvId = session?.conversationId;
  if (!targetConvId || isGitAISessionRunnerActive(key)) return;
  if (hydratingConvIds.has(targetConvId)) return;

  hydratingConvIds.add(targetConvId);
  try {
    const { data } = await authedAxios.get<{
      conversation?: {
        active_request?: { uuid?: string; status?: string } | null;
        messages?: RawConversationMessage[];
      };
    }>(`${env.API_URL || ""}/conversations/${targetConvId}/`);
    const conv = data?.conversation;
    if (!conv) return;

    const latest = useGitAISessionsStore.getState().sessions[key];
    if (!latest || latest.conversationId !== targetConvId || isGitAISessionRunnerActive(key)) return;

    const rawMsgs = (conv.messages || []).filter((m) => m.role === "user" || m.role === "assistant");
    if (rawMsgs.length > 0) {
      const { messages: hydrated, durationMs: hydratedDurationMs } = hydrateConversationMessages(
        key,
        rawMsgs,
        latest.messages,
        latest.startedAt,
        latest.durationMs
      );
      const lastAssistant = [...hydrated].reverse().find((m) => m.role === "assistant");
      useGitAISessionsStore.getState().updateSession(key, {
        messages: hydrated,
        summary: lastAssistant?.content || latest.summary,
        ...(hydratedDurationMs ? { durationMs: hydratedDurationMs } : {}),
      });
    }
    void refreshGitAISessionUsage(key);

    const activeReq = conv.active_request;
    if (activeReq && (activeReq.status === "pending" || activeReq.status === "processing")) {
      const requestId = activeReq.uuid || latest.activeRequestId;
      useGitAISessionsStore.getState().updateSession(key, {
        status: "generating",
        activeRequestId: requestId,
      });
      if (requestId) watchGitAISession(key, requestId);
    }
  } catch {
    // non-fatal
  } finally {
    hydratingConvIds.delete(targetConvId);
  }
}

const reconcilingConvIds = new Set<string>();

export async function reconcileGitAISessions(repoKey?: string): Promise<void> {
  const { sessions, updateSession } = useGitAISessionsStore.getState();
  const candidates = Object.values(sessions).filter((s) => {
    if (repoKey && s.repoKey !== repoKey) return false;
    if (!isGitAISessionActiveStatus(s.status)) return false;
    if (isGitAISessionRunnerActive(s.key)) return false;
    return true;
  });

  await Promise.all(
    candidates.map(async (session) => {
      const targetConvId = session.conversationId;
      if (!targetConvId) {
        updateSession(session.key, { status: "canceled", activeRequestId: null });
        return;
      }
      if (reconcilingConvIds.has(targetConvId)) return;
      reconcilingConvIds.add(targetConvId);
      try {
        const { data } = await authedAxios.get<{
          conversation?: {
            active_request?: {
              uuid?: string;
              status?: string;
            } | null;
            messages?: RawConversationMessage[];
          };
        }>(`${env.API_URL || ""}/conversations/${targetConvId}/`);
        const latestSession = useGitAISessionsStore.getState().sessions[session.key];
        if (
          !latestSession ||
          latestSession.conversationId !== targetConvId ||
          !isGitAISessionActiveStatus(latestSession.status)
        ) {
          return;
        }

        const conv = data?.conversation;
        if (!conv) {
          updateSession(session.key, {
            status: "error",
            activeRequestId: null,
            errorMessage: i18n.t("git:aiStudio.agentError"),
          });
          return;
        }

        const activeReq = conv.active_request;
        if (activeReq && (activeReq.status === "pending" || activeReq.status === "processing")) {
          const requestId = activeReq.uuid || latestSession.activeRequestId;
          updateSession(session.key, { status: "generating", activeRequestId: requestId });
          if (requestId) watchGitAISession(session.key, requestId);
          return;
        }

        const rawMsgs = (conv.messages || []).filter((m) => m.role === "user" || m.role === "assistant");
        const { messages: hydrated, durationMs: hydratedDurationMs } = hydrateConversationMessages(
          session.key,
          rawMsgs,
          latestSession.messages,
          latestSession.startedAt,
          latestSession.durationMs
        );
        const lastAssistant = [...hydrated].reverse().find((m) => m.role === "assistant");
        if (lastAssistant?.error) {
          updateSession(session.key, {
            status: "error",
            activeRequestId: null,
            errorMessage: lastAssistant.error,
            messages: hydrated.length ? hydrated : latestSession.messages,
            ...(hydratedDurationMs ? { durationMs: hydratedDurationMs } : {}),
          });
        } else if (lastAssistant) {
          updateSession(session.key, {
            status: "completed",
            activeRequestId: null,
            phaseLabel: null,
            summary: lastAssistant.content?.trim() || null,
            errorMessage: null,
            messages: hydrated,
            ...(hydratedDurationMs ? { durationMs: hydratedDurationMs } : {}),
          });
          void refreshGitAISessionUsage(session.key);
        } else {
          updateSession(session.key, {
            status: "canceled",
            activeRequestId: null,
          });
        }
      } catch (err: any) {
        const latestSession = useGitAISessionsStore.getState().sessions[session.key];
        if (err?.response?.status === 404 && latestSession?.conversationId === targetConvId) {
          updateSession(session.key, {
            status: "canceled",
            activeRequestId: null,
          });
        }
      } finally {
        reconcilingConvIds.delete(targetConvId);
      }
    })
  );
}

export function useSyncGitAISessions(repoKey?: string) {
  const hasRemoteActiveSessions = useGitAISessionsStore((state) =>
    Object.values(state.sessions).some(
      (s) =>
        (!repoKey || s.repoKey === repoKey) &&
        isGitAISessionActiveStatus(s.status) &&
        !isGitAISessionRunnerActive(s.key)
    )
  );

  useEffect(() => {
    if (!hasRemoteActiveSessions) return;
    void reconcileGitAISessions(repoKey);
    const id = window.setInterval(() => {
      void reconcileGitAISessions(repoKey);
    }, 3000);
    return () => window.clearInterval(id);
  }, [repoKey, hasRemoteActiveSessions]);
}

export default useGitAISessionsStore;
