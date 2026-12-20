import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import type { CreatePortForwardInput, PortForwardRule } from "../../shared/bridge-types";
import { HOST_REGEX, type SSHManager } from "../ssh/ssh-manager";

export const RESERVED_LOCAL_PORTS = new Set<number>([22, 80, 443, 5901, 6080, 41937]);

interface ActiveForwardHandle {
  rule: PortForwardRule;
  httpServer?: http.Server;
  sshProcess?: ChildProcess;
}

export async function isPortAvailable(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, "127.0.0.1");
  });
}

export async function findAvailablePort(startPort: number): Promise<number> {
  for (let p = Math.max(1024, startPort); p < 65535; p += 1) {
    if (RESERVED_LOCAL_PORTS.has(p)) continue;
    if (await isPortAvailable(p)) return p;
  }
  throw new Error("No available local port found.");
}

export function buildProxyTargetPath(target: URL, incomingUrl: URL): string {
  const basePath = target.pathname.replace(/\/+$/, "");
  const pathname =
    basePath && incomingUrl.pathname === "/"
      ? target.pathname
      : `${basePath}${incomingUrl.pathname}`;

  const mergedParams = new URLSearchParams(target.search);
  incomingUrl.searchParams.forEach((value, key) => {
    mergedParams.append(key, value);
  });
  const searchStr = mergedParams.toString();
  return searchStr ? `${pathname}?${searchStr}` : pathname;
}

export class PortForwardManager {
  private readonly handles = new Map<string, ActiveForwardHandle>();
  private onChangeCallback?: (rules: PortForwardRule[]) => void;

  constructor(
    private readonly sshManager: SSHManager,
    onChange?: (rules: PortForwardRule[]) => void
  ) {
    this.onChangeCallback = onChange;
  }

  setOnChange(cb: (rules: PortForwardRule[]) => void): void {
    this.onChangeCallback = cb;
  }

  private emitChanged(): void {
    if (this.onChangeCallback) {
      this.onChangeCallback(this.list());
    }
  }

  list(): PortForwardRule[] {
    return Array.from(this.handles.values()).map((h) => ({ ...h.rule }));
  }

  activeCount(): number {
    let count = 0;
    for (const h of this.handles.values()) {
      if (h.rule.status === "active") count += 1;
    }
    return count;
  }

  async create(
    input: CreatePortForwardInput
  ): Promise<{ ok: boolean; rule?: PortForwardRule; suggestedPort?: number; error?: string }> {
    const localPort = Number(input.localPort);
    if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) {
      return { ok: false, error: "Local port must be between 1024 and 65535." };
    }
    if (RESERVED_LOCAL_PORTS.has(localPort)) {
      const suggestedPort = await findAvailablePort(localPort + 1);
      return {
        ok: false,
        suggestedPort,
        error: `Port ${localPort} is reserved. Try port ${suggestedPort} instead.`,
      };
    }

    const available = await isPortAvailable(localPort);
    if (!available) {
      const suggestedPort = await findAvailablePort(localPort + 1);
      return {
        ok: false,
        suggestedPort,
        error: `Local port ${localPort} is already in use. Suggested port: ${suggestedPort}.`,
      };
    }

    const normalizedRemoteHost = input.remoteHost?.trim() || "127.0.0.1";

    if (input.source === "http-proxy") {
      if (!input.targetUrl) {
        return { ok: false, error: "Target URL is required for HTTP port forwarding." };
      }
      let parsed: URL;
      try {
        parsed = new URL(input.targetUrl);
      } catch {
        return { ok: false, error: "Target URL is invalid." };
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "Target URL must use http:// or https://." };
      }
    } else if (input.source === "ssh-tunnel") {
      if (!input.sshServerId) {
        return { ok: false, error: "An SSH server must be selected for SSH tunnel forwarding." };
      }
      if (!this.sshManager.getById(input.sshServerId)) {
        return { ok: false, error: "Selected SSH server does not exist." };
      }
      if (!HOST_REGEX.test(normalizedRemoteHost)) {
        return { ok: false, error: "Remote host is invalid." };
      }
      const remotePort = Number(input.remotePort);
      if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
        return { ok: false, error: "Remote port must be between 1 and 65535." };
      }
    } else {
      return { ok: false, error: "Unsupported port forward source." };
    }

    const rule: PortForwardRule = {
      id: `pf_${crypto.randomBytes(6).toString("hex")}`,
      label: input.label.trim() || `localhost:${localPort}`,
      source: input.source,
      localPort,
      targetUrl: input.targetUrl?.trim(),
      authHeader: input.authHeader?.trim(),
      sshServerId: input.sshServerId,
      remoteHost: normalizedRemoteHost,
      remotePort: input.remotePort ? Number(input.remotePort) : undefined,
      status: "stopped",
      connections: 0,
      createdAt: new Date().toISOString(),
    };

    const handle: ActiveForwardHandle = { rule };
    this.handles.set(rule.id, handle);

    const startRes = await this.start(rule.id);
    if (!startRes.ok) {
      return { ok: false, rule: { ...handle.rule }, error: startRes.error };
    }
    return { ok: true, rule: { ...handle.rule } };
  }

  async start(id: string): Promise<{ ok: boolean; rule?: PortForwardRule; error?: string }> {
    const handle = this.handles.get(id);
    if (!handle) return { ok: false, error: "Port forward rule not found." };
    if (handle.rule.status === "active") return { ok: true, rule: { ...handle.rule } };

    if (handle.rule.source === "http-proxy") {
      return this.startHttpProxy(handle);
    }
    return this.startSSHTunnel(handle);
  }

  private async startHttpProxy(
    handle: ActiveForwardHandle
  ): Promise<{ ok: boolean; rule?: PortForwardRule; error?: string }> {
    const target = new URL(handle.rule.targetUrl!);
    const isHttps = target.protocol === "https:";
    const targetPort = Number(target.port || (isHttps ? 443 : 80));
    const transport = isHttps ? https : http;

    const server = http.createServer((clientReq, clientRes) => {
      handle.rule.connections += 1;
      let incomingUrl: URL;
      try {
        incomingUrl = new URL(clientReq.url || "/", `http://127.0.0.1:${handle.rule.localPort}`);
      } catch {
        clientRes.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        clientRes.end("Bad Request");
        return;
      }
      const proxyPath = buildProxyTargetPath(target, incomingUrl);

      const headers: http.OutgoingHttpHeaders = {
        ...clientReq.headers,
        host: target.host,
      };
      if (handle.rule.authHeader && !headers.authorization) {
        headers.authorization = handle.rule.authHeader;
      }

      const proxyReq = transport.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: proxyPath,
          method: clientReq.method,
          headers,
        },
        (proxyRes) => {
          clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(clientRes);
        }
      );

      proxyReq.on("error", (err) => {
        if (!clientRes.headersSent) {
          clientRes.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        }
        clientRes.end(`Neuron Runner Port Forward Proxy Error: ${err.message}`);
      });

      clientReq.pipe(proxyReq);
    });

    // Support WebSocket / Vite HMR / Next.js HMR upgrades
    server.on("upgrade", (clientReq, clientSocket, head) => {
      handle.rule.connections += 1;
      let incomingUrl: URL;
      try {
        incomingUrl = new URL(clientReq.url || "/", `http://127.0.0.1:${handle.rule.localPort}`);
      } catch {
        clientSocket.destroy();
        return;
      }
      const proxyPath = buildProxyTargetPath(target, incomingUrl);

      const upstreamSocket = isHttps
        ? tls.connect({
            host: target.hostname,
            port: targetPort,
            servername: target.hostname,
          })
        : net.connect({
            host: target.hostname,
            port: targetPort,
          });

      const cleanupBoth = () => {
        if (!clientSocket.destroyed) clientSocket.destroy();
        if (!upstreamSocket.destroyed) upstreamSocket.destroy();
      };

      upstreamSocket.on("error", cleanupBoth);
      clientSocket.on("error", cleanupBoth);

      const onConnected = () => {
        const headerLines: string[] = [`${clientReq.method || "GET"} ${proxyPath} HTTP/1.1`];
        let hasAuth = false;
        const rawHeaders = clientReq.rawHeaders || [];
        for (let i = 0; i < rawHeaders.length; i += 2) {
          const name = rawHeaders[i];
          const value = rawHeaders[i + 1];
          const lower = name.toLowerCase();
          if (lower === "host") {
            headerLines.push(`Host: ${target.host}`);
            continue;
          }
          if (lower === "authorization") {
            hasAuth = true;
          }
          headerLines.push(`${name}: ${value}`);
        }
        if (handle.rule.authHeader && !hasAuth) {
          headerLines.push(`Authorization: ${handle.rule.authHeader}`);
        }
        headerLines.push("", "");
        upstreamSocket.write(headerLines.join("\r\n"));
        if (head && head.length > 0) {
          upstreamSocket.write(head);
        }
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      };

      if (isHttps) {
        upstreamSocket.once("secureConnect", onConnected);
      } else {
        upstreamSocket.once("connect", onConnected);
      }
    });

    return new Promise((resolve) => {
      server.once("error", (err) => {
        handle.rule.status = "error";
        handle.rule.error = err.message;
        this.emitChanged();
        resolve({ ok: false, rule: { ...handle.rule }, error: err.message });
      });

      server.listen(handle.rule.localPort, "127.0.0.1", () => {
        server.removeAllListeners("error");
        handle.httpServer = server;
        handle.rule.status = "active";
        handle.rule.error = undefined;
        this.emitChanged();
        resolve({ ok: true, rule: { ...handle.rule } });
      });
    });
  }

  private async startSSHTunnel(
    handle: ActiveForwardHandle
  ): Promise<{ ok: boolean; rule?: PortForwardRule; error?: string }> {
    const server = this.sshManager.getById(handle.rule.sshServerId || "");
    if (!server) {
      handle.rule.status = "error";
      handle.rule.error = "SSH server not found.";
      this.emitChanged();
      return { ok: false, rule: { ...handle.rule }, error: handle.rule.error };
    }

    const remoteHost = (handle.rule.remoteHost || "127.0.0.1").trim();
    if (!HOST_REGEX.test(remoteHost)) {
      handle.rule.status = "error";
      handle.rule.error = "Remote host is invalid.";
      this.emitChanged();
      return { ok: false, rule: { ...handle.rule }, error: handle.rule.error };
    }

    const remotePort = handle.rule.remotePort!;
    const args = [
      ...this.sshManager.buildBaseSSHArgs(server),
      "-N",
      "-o",
      "ExitOnForwardFailure=yes",
      "-L",
      `127.0.0.1:${handle.rule.localPort}:${remoteHost}:${remotePort}`,
      "--",
      `${server.username}@${server.host}`,
    ];

    const child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"] });
    handle.sshProcess = child;

    return new Promise((resolve) => {
      let settled = false;
      let stderrBuf = "";

      const readyTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        handle.rule.status = "active";
        handle.rule.error = undefined;
        this.emitChanged();
        resolve({ ok: true, rule: { ...handle.rule } });
      }, 1200);

      child.stderr.on("data", (chunk) => {
        stderrBuf += String(chunk);
      });

      child.on("error", (err) => {
        clearTimeout(readyTimer);
        handle.rule.status = "error";
        handle.rule.error = err.message;
        handle.sshProcess = undefined;
        this.emitChanged();
        if (!settled) {
          settled = true;
          resolve({ ok: false, rule: { ...handle.rule }, error: err.message });
        }
      });

      child.on("close", (code) => {
        clearTimeout(readyTimer);
        handle.sshProcess = undefined;
        if (handle.rule.status !== "stopped") {
          handle.rule.status = "error";
          handle.rule.error = stderrBuf.trim() || `SSH tunnel exited with code ${code ?? 1}`;
          this.emitChanged();
        }
        if (!settled) {
          settled = true;
          resolve({ ok: false, rule: { ...handle.rule }, error: handle.rule.error });
        }
      });
    });
  }

  async stop(id: string): Promise<{ ok: boolean; error?: string }> {
    const handle = this.handles.get(id);
    if (!handle) return { ok: false, error: "Port forward rule not found." };

    handle.rule.status = "stopped";
    handle.rule.error = undefined;

    if (handle.httpServer) {
      const srv = handle.httpServer;
      handle.httpServer = undefined;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    if (handle.sshProcess) {
      const proc = handle.sshProcess;
      handle.sshProcess = undefined;
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore already-exited process
      }
    }

    this.emitChanged();
    return { ok: true };
  }

  async remove(id: string): Promise<{ ok: boolean; error?: string }> {
    await this.stop(id);
    this.handles.delete(id);
    this.emitChanged();
    return { ok: true };
  }

  async stopAll(): Promise<void> {
    const ids = Array.from(this.handles.keys());
    await Promise.all(ids.map((id) => this.stop(id)));
  }
}
