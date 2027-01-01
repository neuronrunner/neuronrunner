import type { RequestStreamPayload } from "@/components/chat/normalize-tool-calls";
import type {
  LocalAgentProvider,
  LocalAgentStreamEvent,
  LocalAgentTarget,
  LocalComputerProject,
} from "./desktop-bridge-types";

export const LOCAL_AGENT_TARGET_STORAGE_KEY = "nr_desktop_local_target";
export const LOCAL_AGENT_TARGET_CHANGED_EVENT = "nr-desktop:local-target-changed";
export const LOCAL_PROJECTS_STORAGE_KEY = "nr_desktop_local_projects";
export const LOCAL_PROJECTS_CHANGED_EVENT = "nr-desktop:local-projects-changed";

export function getLocalComputerProjects(): LocalComputerProject[] {
  if (typeof window === "undefined" || !window.nrDesktop?.isDesktop) return [];
  try {
    const raw = window.localStorage?.getItem(LOCAL_PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LocalComputerProject =>
        Boolean(item && typeof item.path === "string" && item.path.trim()),
    );
  } catch {
    return [];
  }
}

export function addLocalComputerProject(folderPath: string): LocalComputerProject {
  const cleaned = folderPath.trim();
  const name = cleaned.split(/[\\/]/).filter(Boolean).pop() || cleaned;
  const existing = getLocalComputerProjects();
  const found = existing.find((item) => item.path === cleaned);
  if (found) return found;
  const created: LocalComputerProject = { id: cleaned, name, path: cleaned };
  try {
    window.localStorage?.setItem(
      LOCAL_PROJECTS_STORAGE_KEY,
      JSON.stringify([created, ...existing]),
    );
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(LOCAL_PROJECTS_CHANGED_EVENT));
  return created;
}

export function removeLocalComputerProject(folderPath: string): void {
  const existing = getLocalComputerProjects();
  const next = existing.filter((item) => item.path !== folderPath);
  try {
    window.localStorage?.setItem(LOCAL_PROJECTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  const active = getActiveLocalAgentTarget();
  if (active && (active.kind === "local" || active.kind === "folder") && active.folderPath === folderPath) {
    setActiveLocalAgentTarget({
      kind: "local",
      label: "This Computer",
      folderPath: next[0]?.path,
    });
  }
  window.dispatchEvent(new CustomEvent(LOCAL_PROJECTS_CHANGED_EVENT));
}

export function getActiveLocalAgentTarget(): LocalAgentTarget | null {
  if (typeof window === "undefined" || !window.nrDesktop?.isDesktop) return null;
  try {
    const raw = window.localStorage?.getItem(LOCAL_AGENT_TARGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalAgentTarget>;
    if (parsed.kind === "docker" && parsed.containerName) {
      return {
        kind: "docker",
        containerName: parsed.containerName,
        label: parsed.label || parsed.containerName,
        workdir: parsed.workdir || "/workspace",
      };
    }
    if (parsed.kind === "local" || (parsed.kind === "folder" && parsed.folderPath)) {
      return {
        kind: "local",
        folderPath: parsed.folderPath || undefined,
        label: parsed.label || "This Computer",
      };
    }
  } catch {
    // Ignore corrupt local target entry
  }
  return null;
}

export function setActiveLocalAgentTarget(target: LocalAgentTarget | null): void {
  if (typeof window === "undefined") return;
  const previous = getActiveLocalAgentTarget();
  try {
    if (!target) {
      window.localStorage?.removeItem(LOCAL_AGENT_TARGET_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(LOCAL_AGENT_TARGET_STORAGE_KEY, JSON.stringify(target));
    }
  } catch {
    // Ignore storage errors
  }
  const switchedToNewDocker =
    target?.kind === "docker" &&
    (previous?.kind !== "docker" || previous.containerName !== target.containerName);
  if (switchedToNewDocker) {
    // OpenCode works out of the box inside Docker containers (free models, no sign-in needed).
    setActiveLocalAgentProvider("opencode");
  }
  window.dispatchEvent(new CustomEvent(LOCAL_AGENT_TARGET_CHANGED_EVENT, { detail: target }));
}

const LOCAL_AGENT_PROVIDER_STORAGE_KEY = "nr_desktop_local_agent_provider";
export const LOCAL_AGENT_PROVIDER_CHANGED_EVENT = "nr-desktop:local-agent-provider-changed";
export type ActiveLocalAgentSelection = Exclude<LocalAgentProvider, "auto"> | "neuron";

export function getActiveLocalAgentProvider(): ActiveLocalAgentSelection | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage?.getItem(LOCAL_AGENT_PROVIDER_STORAGE_KEY);
    if (
      raw === "claude" ||
      raw === "codex" ||
      raw === "opencode" ||
      raw === "antigravity" ||
      raw === "neuron"
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setActiveLocalAgentProvider(provider: ActiveLocalAgentSelection | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!provider) {
      window.localStorage?.removeItem(LOCAL_AGENT_PROVIDER_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(LOCAL_AGENT_PROVIDER_STORAGE_KEY, provider);
    }
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(LOCAL_AGENT_PROVIDER_CHANGED_EVENT, { detail: provider }));
}

export function inferLocalAgentProviderFromModel(modelName?: string | null): LocalAgentProvider {
  const m = (modelName || "").toLowerCase();
  if (m.includes("claude") || m.includes("anthropic")) return "claude";
  if (m.includes("codex") || m.includes("openai") || m.includes("gpt-") || /\bo[134]\b/.test(m)) return "codex";
  if (m.includes("opencode")) return "opencode";
  if (m.includes("antigravity") || m.includes("gemini")) return "antigravity";
  return "auto";
}

export type TerminalRequestStatus = "completed" | "failed" | "canceled";

export interface RequestStreamEvent {
  seq: number;
  type: "delta" | "snapshot" | "title" | string;
  data: Record<string, any>;
}

export interface SubscribeToRequestOptions {
  requestId: string;
  token: string;
  apiUrl: string;
  headers?: Record<string, string>;
  onSnapshot: (requestPayload: any) => void;
  onDelta: (deltaPayload: RequestStreamPayload) => boolean | void;
  onTitle?: (title: string, conversationId?: string) => void;
  onTerminal: (status: TerminalRequestStatus, requestPayload: any) => void;
}

export interface RequestStreamSubscription {
  close: () => void;
  requestSync: () => void;
}

const TERMINAL_STATUSES = new Set<string>(["completed", "failed", "canceled"]);
const HTTP_FALLBACK_DELAY_MS = 3000;
const HTTP_FALLBACK_INTERVAL_MS = 3000;
const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 5000;

export function buildRequestWebSocketUrl(apiUrl: string, requestId: string): string {
  const baseUrl = apiUrl || (typeof window !== "undefined" ? window.location.origin : "");
  const wsBase = baseUrl.replace(/^http/, "ws").replace(/\/api\/?$/, "");
  return `${wsBase}/ws/chat/request/${requestId}/`;
}

/**
 * Unified realtime client for a Chat Request.
 *
 * Connects over WebSocket with sequence-numbered (`after_seq`) resume so
 * initial generation, page refreshes, and multi-tab viewers all run the exact
 * same code path. When WebSocket is connected, zero HTTP polling happens.
 * Only if WebSocket is unavailable/disconnected does a lightweight `after_seq`
 * HTTP fallback activate, stopping immediately once WebSocket reconnects.
 */
export function subscribeToRequest(options: SubscribeToRequestOptions): RequestStreamSubscription {
  const {
    requestId,
    token,
    apiUrl,
    headers,
    onSnapshot,
    onDelta,
    onTitle,
    onTerminal,
  } = options;

  let closed = false;
  let terminated = false;
  let ws: WebSocket | null = null;
  let wsConnected = false;
  let lastSeq = 0;
  let reconnectDelayMs = INITIAL_RECONNECT_MS;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackStartTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
  let fallbackInFlight = false;
  let lastSyncRequestedAt = 0;

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (fallbackStartTimer) {
      clearTimeout(fallbackStartTimer);
      fallbackStartTimer = null;
    }
    if (fallbackPollTimer) {
      clearInterval(fallbackPollTimer);
      fallbackPollTimer = null;
    }
  };

  const stopHttpFallback = () => {
    if (fallbackStartTimer) {
      clearTimeout(fallbackStartTimer);
      fallbackStartTimer = null;
    }
    if (fallbackPollTimer) {
      clearInterval(fallbackPollTimer);
      fallbackPollTimer = null;
    }
  };

  const finalize = (status: TerminalRequestStatus, reqPayload: any) => {
    if (terminated || closed) return;
    terminated = true;
    clearTimers();
    if (ws) {
      try {
        ws.close();
      } catch {}
      ws = null;
    }
    if (
      (status === "completed" || status === "failed") &&
      typeof window !== "undefined" &&
      window.nrDesktop?.isDesktop &&
      (typeof document === "undefined" || document.visibilityState !== "visible" || !document.hasFocus())
    ) {
      void window.nrDesktop.notifications
        .send({
          title: status === "completed" ? "Agent finished" : "Agent task failed",
          body:
            typeof reqPayload?.title === "string" && reqPayload.title
              ? reqPayload.title
              : status === "completed"
                ? "Your Neuron Runner agent has finished its turn."
                : "An agent run encountered an error.",
        })
        .catch(() => {});
    }
    onTerminal(status, reqPayload);
  };

  const requestSync = () => {
    if (closed || terminated) return;
    const now = Date.now();
    if (now - lastSyncRequestedAt < 250) return;
    lastSyncRequestedAt = now;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "sync" }));
      } catch {}
    }
  };

  const handleRequestUpdate = (reqPayload: any, seq?: number) => {
    if (closed || terminated || !reqPayload) return;
    if (typeof seq === "number" && seq > lastSeq) {
      lastSeq = seq;
    }
    const status = reqPayload.status;
    if (typeof status === "string" && TERMINAL_STATUSES.has(status)) {
      finalize(status as TerminalRequestStatus, reqPayload);
      return;
    }
    onSnapshot(reqPayload);
  };

  const handleEvent = (ev: RequestStreamEvent) => {
    if (closed || terminated || !ev) return;
    if (typeof ev.seq === "number") {
      if (ev.seq <= lastSeq) {
        return;
      }
      if (lastSeq > 0 && ev.seq > lastSeq + 1) {
        requestSync();
      }
      lastSeq = ev.seq;
    }

    const data = ev.data || {};
    if (ev.type === "snapshot") {
      const status = data.status;
      if (typeof status === "string" && TERMINAL_STATUSES.has(status)) {
        finalize(status as TerminalRequestStatus, data);
        return;
      }
      onSnapshot(data);
    } else if (ev.type === "delta") {
      const needsSync = onDelta(data as RequestStreamPayload);
      if (needsSync === true) {
        requestSync();
      }
    } else if (ev.type === "title") {
      if (typeof data.title === "string" && data.title && onTitle) {
        onTitle(data.title, typeof data.conversation_id === "string" ? data.conversation_id : undefined);
      }
    }
  };

  const pollEventsHttp = async () => {
    if (closed || terminated || wsConnected || fallbackInFlight) return;
    fallbackInFlight = true;
    try {
      const url = `${apiUrl}/requests/${requestId}/events/?after_seq=${lastSeq}`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(headers || {}),
        },
      });
      if (!res.ok || closed || terminated) return;
      const body = await res.json();
      if (closed || terminated) return;

      if (body.request && (body.has_gap || lastSeq === 0 || TERMINAL_STATUSES.has(body.status))) {
        handleRequestUpdate(body.request, typeof body.latest_seq === "number" ? body.latest_seq : undefined);
      }
      if (!terminated && Array.isArray(body.events)) {
        for (const ev of body.events) {
          handleEvent(ev);
          if (terminated || closed) break;
        }
      }
    } catch {
      // Transient network error; next interval will retry.
    } finally {
      fallbackInFlight = false;
    }
  };

  const scheduleHttpFallback = () => {
    if (closed || terminated || wsConnected || fallbackStartTimer || fallbackPollTimer) return;
    fallbackStartTimer = setTimeout(() => {
      fallbackStartTimer = null;
      if (closed || terminated || wsConnected) return;
      void pollEventsHttp();
      fallbackPollTimer = setInterval(() => {
        void pollEventsHttp();
      }, HTTP_FALLBACK_INTERVAL_MS);
    }, HTTP_FALLBACK_DELAY_MS);
  };

  const connect = () => {
    if (closed || terminated) return;
    try {
      const wsUrl = buildRequestWebSocketUrl(apiUrl, requestId);
      const socket = new WebSocket(wsUrl);
      ws = socket;

      socket.onopen = () => {
        if (closed || terminated || ws !== socket) {
          try { socket.close(); } catch {}
          return;
        }
        wsConnected = true;
        reconnectDelayMs = INITIAL_RECONNECT_MS;
        stopHttpFallback();
        const authPayload: Record<string, any> = { type: "auth", token };
        if (lastSeq > 0) {
          authPayload.after_seq = lastSeq;
        }
        socket.send(JSON.stringify(authPayload));
      };

      socket.onmessage = (event) => {
        if (closed || terminated || ws !== socket) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "request_event" && msg.event) {
            handleEvent(msg.event);
          } else if (msg.type === "request_update" && msg.request) {
            handleRequestUpdate(msg.request, msg.seq);
          } else if (msg.type === "request_stream" && msg.stream) {
            const needsSync = onDelta(msg.stream as RequestStreamPayload);
            if (needsSync === true) {
              requestSync();
            }
          }
        } catch {}
      };

      socket.onerror = () => {
        // onclose handles reconnect + fallback
      };

      socket.onclose = () => {
        if (ws === socket) {
          ws = null;
        }
        wsConnected = false;
        if (closed || terminated) return;
        scheduleHttpFallback();
        const delay = reconnectDelayMs;
        reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_MS);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delay);
      };
    } catch {
      wsConnected = false;
      scheduleHttpFallback();
    }
  };

  connect();
  scheduleHttpFallback();

  return {
    close: () => {
      if (closed) return;
      closed = true;
      clearTimers();
      if (ws) {
        try {
          ws.close();
        } catch {}
        ws = null;
      }
    },
    requestSync,
  };
}

export interface SubscribeToLocalAgentOptions {
  requestId: string;
  bufferedEvents?: LocalAgentStreamEvent[];
  onSnapshot: (requestPayload: any) => void;
  onDelta: (deltaPayload: RequestStreamPayload) => boolean | void;
  onTitle?: (title: string, conversationId?: string) => void;
  onViewers?: (viewers: number) => void;
  onTerminal: (status: TerminalRequestStatus, requestPayload: any) => void;
}

/**
 * Mirrors `subscribeToRequest` for Desktop Local Agent runs executed locally
 * inside a Docker container or host folder, consuming zero Cloud streaming load
 * while preserving the exact same React UI callbacks.
 */
export function subscribeToLocalAgentRun(
  options: SubscribeToLocalAgentOptions
): RequestStreamSubscription {
  const bridge =
    typeof window !== "undefined" && window.nrDesktop?.isDesktop ? window.nrDesktop : null;
  if (!bridge?.events?.onLocalAgentStream) {
    return { close: () => {}, requestSync: () => {} };
  }

  let closed = false;
  let terminated = false;
  let lastSeq = 0;
  let off: () => void = () => {};

  const dispatch = (ev: LocalAgentStreamEvent) => {
    if (closed || terminated || ev.requestId !== options.requestId) return;
    if (typeof ev.seq === "number") {
      if (ev.seq <= lastSeq) return;
      lastSeq = ev.seq;
    }

    if (typeof ev.viewers === "number") {
      options.onViewers?.(ev.viewers);
    }

    if (ev.type === "snapshot" && ev.data?.request) {
      options.onSnapshot(ev.data.request);
    } else if (ev.type === "delta") {
      options.onDelta(ev.data as RequestStreamPayload);
    } else if (ev.type === "title" && typeof ev.data?.title === "string") {
      options.onTitle?.(ev.data.title, ev.conversationId);
    } else if (ev.type === "viewers" && typeof ev.data?.viewers === "number") {
      options.onViewers?.(ev.data.viewers);
    } else if (ev.type === "terminal") {
      terminated = true;
      off();
      const status = (ev.status || ev.data?.status || "completed") as TerminalRequestStatus;
      const basePayload = ev.data?.request || { uuid: ev.requestId, status };
      const assistantUuid = ev.data?.assistant_message_uuid ?? basePayload?.assistant_message_uuid;
      options.onTerminal(
        status,
        assistantUuid ? { ...basePayload, assistant_message_uuid: assistantUuid } : basePayload
      );
    }
  };

  off = bridge.events.onLocalAgentStream(dispatch);

  if (options.bufferedEvents && options.bufferedEvents.length > 0) {
    for (const ev of options.bufferedEvents) {
      dispatch(ev);
      if (closed || terminated) break;
    }
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      off();
    },
    requestSync: () => {},
  };
}
