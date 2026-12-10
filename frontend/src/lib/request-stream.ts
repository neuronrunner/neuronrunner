import type { RequestStreamPayload } from "@/components/chat/normalize-tool-calls";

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
