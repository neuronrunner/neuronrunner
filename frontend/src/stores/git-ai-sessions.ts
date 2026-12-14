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
  status: AISessionStatus;
  agentLabel?: string;
  modelName?: string;
  modelLabel?: string;
  /** What the agent is doing right now (current tool / phase), for the status bar. */
  phaseLabel?: string | null;
  /** Final answer of the agent, shown in the status bar once the run finishes. */
  summary?: string | null;
  errorMessage?: string | null;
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

// Live realtime subscriptions owned by this JS runtime. After a reload they are gone and
// `useSyncGitAISessions` reconciles the persisted "generating" sessions with the backend instead.
const activeRunners = new Map<string, RequestStreamSubscription>();
// Sessions whose request is still being created (no request id yet).
const pendingLaunches = new Set<string>();

export function isGitAISessionRunnerActive(key: string): boolean {
  return activeRunners.has(key) || pendingLaunches.has(key);
}

interface GitAISessionsState {
  sessions: Record<string, GitAISession>;
  setSession: (session: GitAISession) => void;
  updateSession: (key: string, patch: Partial<GitAISession>) => void;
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
      removeSession: (key) =>
        set((state) => {
          if (!state.sessions[key]) return state;
          const next = { ...state.sessions };
          delete next[key];
          return { sessions: next };
        }),
    }),
    {
      name: "git-ai-sessions-storage",
      version: 2,
      // v1 sessions belonged to the removed inline studio; start clean.
      migrate: () => ({ sessions: {} }),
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
        // Keep at most the 50 most recent sessions in localStorage.
        const entries = Object.entries(state.sessions || {});
        if (entries.length <= 50) return { sessions: state.sessions };
        entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        return { sessions: Object.fromEntries(entries.slice(0, 50)) };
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

/**
 * Starts a background agent run for an issue or pull request.
 *
 * The run talks to the chat request API directly instead of going through the chat store, so the
 * visible chat, its tabs and the sidebar history are left alone; the conversation is created
 * `hidden` on the server. Progress is mirrored into the session for the status bar.
 */
export async function launchGitAISession(params: LaunchGitAISessionParams): Promise<void> {
  const key = buildGitAISessionKey(params.kind, params.repoKey, params.number);
  activeRunners.get(key)?.close();
  activeRunners.delete(key);

  const now = Date.now();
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
    status: "preparing",
    agentLabel: params.agentLabel,
    modelName: params.model,
    modelLabel: params.modelLabel,
    phaseLabel: null,
    summary: null,
    errorMessage: null,
    startedAt: now,
    updatedAt: now,
  });

  const token = authToken();
  if (!token) {
    store.updateSession(key, { status: "error", errorMessage: i18n.t("chat:store.unauthorized") });
    return;
  }

  pendingLaunches.add(key);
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
    useGitAISessionsStore.getState().updateSession(key, {
      status: "error",
      errorMessage: err?.message || i18n.t("git:aiStudio.agentError"),
    });
    return;
  } finally {
    pendingLaunches.delete(key);
  }

  const latest = useGitAISessionsStore.getState().sessions[key];
  if (!created.request_id || !created.conversation_id) {
    useGitAISessionsStore.getState().updateSession(key, {
      status: "error",
      errorMessage: i18n.t("chat:store.conversationCreationFailed"),
    });
    return;
  }
  useGitAISessionsStore.getState().updateSession(key, {
    conversationId: created.conversation_id,
    activeRequestId: created.request_id,
    status: latest?.status === "canceled" ? "canceled" : "generating",
  });
  params.onConversation?.(created.conversation_id);

  if (latest?.status === "canceled") {
    void cancelGitAISession(key);
    return;
  }
  watchGitAISession(key, created.request_id);
}

/** Mirrors a running request into its session until it finishes. */
function watchGitAISession(key: string, requestId: string) {
  const token = authToken();
  if (!token || activeRunners.has(key)) return;

  let working: Message | null = null;
  let lastLabel: string | null = null;
  let lastFlush = 0;

  const flush = (force = false) => {
    const label = phaseLabelOf(working);
    const now = Date.now();
    if (!force && (label === lastLabel || now - lastFlush < 400)) return;
    lastLabel = label;
    lastFlush = now;
    useGitAISessionsStore.getState().updateSession(key, { phaseLabel: label });
  };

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
      subscription.close();
      if (activeRunners.get(key) === subscription) activeRunners.delete(key);
      if (data) working = mergeRequestUpdateMessage(working, data);
      const session = useGitAISessionsStore.getState().sessions[key];
      if (!session || session.activeRequestId !== requestId || session.status === "canceled") return;
      const summary = (working?.content || "").trim() || null;
      if (status === "completed") {
        useGitAISessionsStore.getState().updateSession(key, {
          status: "completed",
          activeRequestId: null,
          phaseLabel: null,
          summary,
          errorMessage: null,
        });
      } else if (status === "failed") {
        useGitAISessionsStore.getState().updateSession(key, {
          status: "error",
          activeRequestId: null,
          phaseLabel: null,
          summary,
          errorMessage: data?.error_message || data?.error || i18n.t("git:aiStudio.agentError"),
        });
      } else {
        useGitAISessionsStore.getState().updateSession(key, {
          status: "canceled",
          activeRequestId: null,
          phaseLabel: null,
        });
      }
    },
  });
  activeRunners.set(key, subscription);
}

export async function cancelGitAISession(key: string): Promise<void> {
  const session = useGitAISessionsStore.getState().sessions[key];
  if (!session) return;

  activeRunners.get(key)?.close();
  activeRunners.delete(key);
  useGitAISessionsStore.getState().updateSession(key, {
    status: "canceled",
    activeRequestId: null,
    phaseLabel: null,
  });

  const token = authToken();
  if (!session.conversationId || !token) return;
  try {
    await fetch(`${env.API_URL || ""}/conversations/${session.conversationId}/cancel/`, {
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
      if (!session.conversationId) {
        // Interrupted before backend created a conversation
        updateSession(session.key, { status: "canceled", activeRequestId: null });
        return;
      }
      if (reconcilingConvIds.has(session.conversationId)) return;
      reconcilingConvIds.add(session.conversationId);
      try {
        const { data } = await authedAxios.get<{
          conversation?: {
            active_request?: {
              uuid?: string;
              status?: string;
            } | null;
            messages?: Array<{
              role?: string;
              content?: string;
              error?: string | null;
            }>;
          };
        }>(`${env.API_URL || ""}/conversations/${session.conversationId}/`);
        const conv = data?.conversation;
        if (!conv) {
          updateSession(session.key, {
            status: "error",
            activeRequestId: null,
            errorMessage: i18n.t("git:aiStudio.agentError"),
          });
          return;
        }

        const latestSession = useGitAISessionsStore.getState().sessions[session.key];
        if (!latestSession || !isGitAISessionActiveStatus(latestSession.status)) return;

        const activeReq = conv.active_request;
        if (activeReq && (activeReq.status === "pending" || activeReq.status === "processing")) {
          const requestId = activeReq.uuid || latestSession.activeRequestId;
          updateSession(session.key, { status: "generating", activeRequestId: requestId });
          // Back after a reload: follow the run live again.
          if (requestId) watchGitAISession(session.key, requestId);
          return;
        }

        const msgs = conv.messages || [];
        const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
        if (lastAssistant?.error) {
          updateSession(session.key, {
            status: "error",
            activeRequestId: null,
            errorMessage: lastAssistant.error,
          });
        } else if (lastAssistant) {
          updateSession(session.key, {
            status: "completed",
            activeRequestId: null,
            phaseLabel: null,
            summary: lastAssistant.content?.trim() || null,
            errorMessage: null,
          });
        } else {
          updateSession(session.key, {
            status: "canceled",
            activeRequestId: null,
          });
        }
      } catch (err: any) {
        if (err?.response?.status === 404) {
          updateSession(session.key, {
            status: "canceled",
            activeRequestId: null,
          });
        }
      } finally {
        reconcilingConvIds.delete(session.conversationId);
      }
    })
  );
}

export function useSyncGitAISessions(repoKey?: string) {
  const sessions = useGitAISessionsStore((state) => state.sessions);

  const hasRemoteActiveSessions = Object.values(sessions).some(
    (s) =>
      (!repoKey || s.repoKey === repoKey) &&
      isGitAISessionActiveStatus(s.status) &&
      !isGitAISessionRunnerActive(s.key)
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
