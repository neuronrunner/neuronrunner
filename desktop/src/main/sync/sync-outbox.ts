import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CloudSyncStatus } from "../../shared/bridge-types";

export interface SyncOutboxItem {
  id: string;
  endpoint: "/conversations/sync/" | "/conversations/sync/finish/";
  conversationId: string;
  requestId?: string;
  payload: Record<string, unknown>;
  attempts: number;
  nextRetryAt: number;
  lastError?: string;
  createdAt: string;
}

interface PersistedSyncState {
  enabled: boolean;
  lastSyncedAt?: string;
  lastError?: string;
  queue: SyncOutboxItem[];
  syncedConversations: Record<string, { syncedAt: string; lastRequestId?: string }>;
}

export interface CloudSyncCredentials {
  apiUrl: string;
  token: string;
}

export interface CloudSyncManagerOptions {
  userDataDir: string;
  getCredentials: () => CloudSyncCredentials | null;
  onStatusChanged?: (status: CloudSyncStatus) => void;
  onViewerCountChange?: (requestId: string, viewers: number) => void;
  onRemoteCancel?: (requestId: string) => void;
  fetchImpl?: typeof fetch;
  webSocketFactory?: (url: string) => any;
}

const MAX_OUTBOX_ITEMS = 250;
const BASE_RETRY_MS = 2000;
const MAX_RETRY_MS = 60_000;

function toWsUrl(apiUrl: string): string {
  return apiUrl.replace(/^http/i, "ws").replace(/\/+$/, "") + "/ws/desktop-link/";
}

export class CloudSyncManager {
  private readonly storePath: string;
  private readonly getCredentials: () => CloudSyncCredentials | null;
  private readonly onStatusChanged?: (status: CloudSyncStatus) => void;
  private readonly onViewerCountChange?: (requestId: string, viewers: number) => void;
  private readonly onRemoteCancel?: (requestId: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly webSocketFactory?: (url: string) => any;

  private state: PersistedSyncState;
  private flushPromise: Promise<CloudSyncStatus> | null = null;
  private flushAgain = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private controlWs: any = null;
  private controlConnected = false;
  private controlReconnectTimer: NodeJS.Timeout | null = null;
  private controlPingTimer: NodeJS.Timeout | null = null;
  private controlAttempts = 0;
  private disposed = false;

  constructor(options: CloudSyncManagerOptions) {
    this.storePath = path.join(options.userDataDir, "cloud-sync-outbox.json");
    this.getCredentials = options.getCredentials;
    this.onStatusChanged = options.onStatusChanged;
    this.onViewerCountChange = options.onViewerCountChange;
    this.onRemoteCancel = options.onRemoteCancel;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.webSocketFactory = options.webSocketFactory;
    this.state = this.loadState();
  }

  private loadState(): PersistedSyncState {
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as Partial<PersistedSyncState>;
        return {
          enabled: parsed.enabled !== false,
          lastSyncedAt: parsed.lastSyncedAt,
          lastError: parsed.lastError,
          queue: Array.isArray(parsed.queue) ? parsed.queue.slice(-MAX_OUTBOX_ITEMS) : [],
          syncedConversations: parsed.syncedConversations || {},
        };
      }
    } catch {
      // Ignore corrupt file; reinitialize cleanly
    }
    return {
      enabled: true,
      queue: [],
      syncedConversations: {},
    };
  }

  private saveState(): void {
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(this.storePath, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    } catch {
      // Best-effort persistence
    }
  }

  getStatus(): CloudSyncStatus {
    const creds = this.getCredentials();
    return {
      enabled: this.state.enabled,
      connected: Boolean(creds && this.state.enabled && !this.state.lastError),
      controlLinkConnected: this.controlConnected,
      pendingCount: this.state.queue.length,
      lastSyncedAt: this.state.lastSyncedAt,
      lastError: this.state.lastError,
      syncedConversations: { ...this.state.syncedConversations },
    };
  }

  private emitStatus(): void {
    this.onStatusChanged?.(this.getStatus());
  }

  setEnabled(enabled: boolean): CloudSyncStatus {
    this.state.enabled = Boolean(enabled);
    if (!this.state.enabled) {
      this.disconnectControlLink();
    } else {
      this.state.lastError = undefined;
      this.ensureControlLink();
      void this.flush();
    }
    this.saveState();
    this.emitStatus();
    return this.getStatus();
  }

  isEnabled(): boolean {
    return this.state.enabled;
  }

  private async postJson(
    endpoint: string,
    payload: Record<string, unknown>,
    timeoutMs = 10_000
  ): Promise<{ ok: boolean; status?: number; data?: any; error?: string }> {
    if (!this.state.enabled) {
      return { ok: false, error: "Cloud sync is disabled" };
    }
    const creds = this.getCredentials();
    if (!creds || !creds.apiUrl || !creds.token) {
      return { ok: false, error: "Not authenticated for Cloud sync" };
    }

    const url = `${creds.apiUrl.replace(/\/+$/, "")}${endpoint}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creds.token}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await resp.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { raw: text };
      }
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          data: parsed,
          error: parsed?.error || parsed?.detail || `HTTP ${resp.status}`,
        };
      }
      return { ok: true, status: resp.status, data: parsed };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Network error" };
    } finally {
      clearTimeout(timer);
    }
  }

  async notifyRunStart(
    payload: {
      conversation_uuid: string;
      request_uuid: string;
      user_message_uuid: string;
      parent_uuid?: string;
      sandbox_uuid?: string;
      cwd?: string;
      content: string;
      title?: string;
      runtime_name?: string;
      provider?: string;
    },
    timeoutMs = 2500
  ): Promise<{
    ok: boolean;
    viewers: number;
    canceled: boolean;
    mcpBridgeToken?: string;
    savedContext?: string;
    memoryAllowed?: boolean;
    mcpInstructions?: string;
    error?: string;
  }> {
    if (!this.state.enabled) {
      return { ok: false, viewers: 0, canceled: false, error: "Cloud sync disabled" };
    }
    this.ensureControlLink();
    const res = await this.postJson("/conversations/sync/start/", payload, timeoutMs);
    if (!res.ok) {
      return { ok: false, viewers: 0, canceled: false, error: res.error };
    }
    const mcpBridgeToken =
      typeof res.data?.mcp_bridge_token === "string" && res.data.mcp_bridge_token.trim()
        ? res.data.mcp_bridge_token.trim()
        : undefined;
    const savedContext =
      typeof res.data?.saved_context === "string" && res.data.saved_context
        ? res.data.saved_context
        : undefined;
    const mcpInstructions =
      typeof res.data?.mcp_instructions === "string" && res.data.mcp_instructions.trim()
        ? res.data.mcp_instructions.trim()
        : undefined;
    const memoryAllowed =
      typeof res.data?.memory_allowed === "boolean" ? res.data.memory_allowed : undefined;
    return {
      ok: true,
      viewers: Number(res.data?.viewers ?? 0),
      canceled: Boolean(res.data?.canceled),
      mcpBridgeToken,
      savedContext,
      memoryAllowed,
      mcpInstructions,
    };
  }

  async pushLiveDelta(payload: {
    request_uuid: string;
    content?: string;
    content_delta?: string;
    thinking?: string;
    tool_calls?: unknown[];
    phases?: unknown[];
    title?: string;
  }): Promise<{ ok: boolean; viewers: number; canceled: boolean }> {
    if (!this.state.enabled) {
      return { ok: false, viewers: 0, canceled: false };
    }
    const res = await this.postJson("/conversations/sync/delta/", payload, 5000);
    if (!res.ok) {
      return { ok: false, viewers: 0, canceled: false };
    }
    return {
      ok: true,
      viewers: Number(res.data?.viewers ?? 0),
      canceled: Boolean(res.data?.canceled),
    };
  }

  enqueueConversationSync(conversationId: string, payload: Record<string, unknown>, requestId?: string): void {
    this.enqueue("/conversations/sync/", conversationId, payload, requestId);
  }

  enqueueRunFinish(conversationId: string, requestId: string, payload: Record<string, unknown>): void {
    this.enqueue("/conversations/sync/finish/", conversationId, payload, requestId);
  }

  private enqueue(
    endpoint: "/conversations/sync/" | "/conversations/sync/finish/",
    conversationId: string,
    payload: Record<string, unknown>,
    requestId?: string
  ): void {
    const item: SyncOutboxItem = {
      id: crypto.randomUUID(),
      endpoint,
      conversationId,
      requestId,
      payload,
      attempts: 0,
      nextRetryAt: 0,
      createdAt: new Date().toISOString(),
    };
    this.state.queue.push(item);
    if (this.state.queue.length > MAX_OUTBOX_ITEMS) {
      this.state.queue = this.state.queue.slice(-MAX_OUTBOX_ITEMS);
    }
    this.saveState();
    this.emitStatus();
    if (this.state.enabled) {
      void this.flush();
    }
  }

  async flush(): Promise<CloudSyncStatus> {
    if (this.disposed || !this.state.enabled) {
      return this.getStatus();
    }
    if (this.flushPromise) {
      this.flushAgain = true;
      return this.flushPromise;
    }
    if (this.state.queue.length === 0) {
      return this.getStatus();
    }
    const creds = this.getCredentials();
    if (!creds || !creds.token) {
      return this.getStatus();
    }

    this.flushPromise = (async () => {
      try {
        do {
          this.flushAgain = false;
          const now = Date.now();
          const remaining: SyncOutboxItem[] = [];
          const blockedConversations = new Set<string>();
          let nextEarliestRetry = Number.POSITIVE_INFINITY;

          for (let i = 0; i < this.state.queue.length; i += 1) {
            const item = this.state.queue[i];
            if (blockedConversations.has(item.conversationId)) {
              remaining.push(item);
              continue;
            }
            if (item.nextRetryAt > now) {
              remaining.push(item);
              blockedConversations.add(item.conversationId);
              nextEarliestRetry = Math.min(nextEarliestRetry, item.nextRetryAt);
              continue;
            }

            const res = await this.postJson(item.endpoint, item.payload, 10_000);
            if (res.ok) {
              const syncedAt = new Date().toISOString();
              this.state.lastSyncedAt = syncedAt;
              this.state.lastError = undefined;
              this.state.syncedConversations[item.conversationId] = {
                syncedAt,
                lastRequestId: item.requestId,
              };
              continue;
            }

            // Permanent client error (400/403/404): drop so it does not poison the outbox forever
            if (res.status && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429) {
              this.state.lastError = res.error;
              continue;
            }

            item.attempts += 1;
            item.lastError = res.error;
            const delayMs = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * Math.pow(2, Math.min(item.attempts - 1, 5)));
            item.nextRetryAt = Date.now() + delayMs;
            this.state.lastError = res.error;
            remaining.push(item);
            blockedConversations.add(item.conversationId);
            nextEarliestRetry = Math.min(nextEarliestRetry, item.nextRetryAt);

            // An item-level HTTP 500 should preserve per-conversation FIFO without
            // head-of-line blocking unrelated conversations behind it. Network
            // outages / auth / rate-limit / gateway errors still pause the batch.
            if (res.status === 500) {
              continue;
            }
            for (let j = i + 1; j < this.state.queue.length; j += 1) {
              remaining.push(this.state.queue[j]);
            }
            break;
          }

          this.state.queue = remaining;
          this.saveState();
          this.emitStatus();

          if (remaining.length > 0 && Number.isFinite(nextEarliestRetry)) {
            const waitMs = Math.max(500, nextEarliestRetry - Date.now());
            this.scheduleRetry(waitMs);
          }
        } while (
          !this.disposed &&
          this.state.enabled &&
          this.flushAgain &&
          this.state.queue.some((it) => it.nextRetryAt <= Date.now())
        );
      } finally {
        this.flushPromise = null;
        this.flushAgain = false;
      }
      return this.getStatus();
    })();
    return this.flushPromise;
  }

  private scheduleRetry(delayMs: number): void {
    if (this.disposed) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delayMs);
  }

  ensureControlLink(): void {
    if (this.disposed || !this.state.enabled || this.controlWs) return;
    const creds = this.getCredentials();
    if (!creds || !creds.apiUrl || !creds.token) return;

    const WSImpl = this.webSocketFactory
      ? null
      : (globalThis as unknown as { WebSocket?: new (url: string) => any }).WebSocket;
    if (!this.webSocketFactory && !WSImpl) return;

    try {
      const wsUrl = toWsUrl(creds.apiUrl);
      const ws = this.webSocketFactory ? this.webSocketFactory(wsUrl) : new WSImpl!(wsUrl);
      this.controlWs = ws;

      const onOpen = () => {
        try {
          ws.send(JSON.stringify({ type: "auth", token: creds.token }));
        } catch {
          // Ignore send errors on closing socket
        }
      };

      const onMessage = (ev: { data?: any }) => {
        try {
          const raw = typeof ev?.data === "string" ? ev.data : String(ev?.data || "");
          const msg = JSON.parse(raw);
          if (msg.type === "ready") {
            this.controlConnected = true;
            this.controlAttempts = 0;
            this.state.lastError = undefined;
            this.startControlPing();
            this.emitStatus();
            void this.flush();
          } else if (msg.type === "viewer_count" && typeof msg.request_uuid === "string") {
            this.onViewerCountChange?.(msg.request_uuid, Math.max(0, Number(msg.viewers || 0)));
          } else if (msg.type === "cancel_request" && typeof msg.request_uuid === "string") {
            this.onRemoteCancel?.(msg.request_uuid);
          }
        } catch {
          // Ignore malformed control frames
        }
      };

      const onClose = () => {
        if (this.controlWs === ws) {
          this.controlWs = null;
        }
        const wasConnected = this.controlConnected;
        this.controlConnected = false;
        this.stopControlPing();
        if (wasConnected) {
          this.emitStatus();
        }
        if (!this.disposed && this.state.enabled) {
          this.controlAttempts += 1;
          const backoff = Math.min(30_000, 1500 * Math.pow(2, Math.min(this.controlAttempts - 1, 4)));
          this.controlReconnectTimer = setTimeout(() => {
            this.controlReconnectTimer = null;
            this.ensureControlLink();
          }, backoff);
        }
      };

      if (typeof ws.addEventListener === "function") {
        ws.addEventListener("open", onOpen);
        ws.addEventListener("message", onMessage);
        ws.addEventListener("close", onClose);
        ws.addEventListener("error", () => {
          try {
            ws.close();
          } catch {
            // ignore
          }
        });
      } else if (typeof ws.on === "function") {
        ws.on("open", onOpen);
        ws.on("message", (data: any) => onMessage({ data: data?.toString?.() ?? data }));
        ws.on("close", onClose);
        ws.on("error", () => {
          try {
            ws.close();
          } catch {
            // ignore
          }
        });
      }
    } catch {
      this.controlWs = null;
    }
  }

  private startControlPing(): void {
    this.stopControlPing();
    this.controlPingTimer = setInterval(() => {
      if (this.controlWs && this.controlConnected) {
        try {
          this.controlWs.send(JSON.stringify({ type: "ping" }));
        } catch {
          // ignore
        }
      }
    }, 25_000);
  }

  private stopControlPing(): void {
    if (this.controlPingTimer) {
      clearInterval(this.controlPingTimer);
      this.controlPingTimer = null;
    }
  }

  disconnectControlLink(): void {
    if (this.controlReconnectTimer) {
      clearTimeout(this.controlReconnectTimer);
      this.controlReconnectTimer = null;
    }
    this.stopControlPing();
    if (this.controlWs) {
      try {
        this.controlWs.close();
      } catch {
        // ignore
      }
      this.controlWs = null;
    }
    if (this.controlConnected) {
      this.controlConnected = false;
      this.emitStatus();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.disconnectControlLink();
  }
}
