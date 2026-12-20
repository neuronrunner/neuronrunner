import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { ServerProfile } from "../shared/bridge-types";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export interface StaticServerOptions {
  rendererDir: string;
  preferredPort?: number;
  getActiveProfile: () => ServerProfile;
}

/**
 * Serves the bundled React/Vite frontend on 127.0.0.1 so BrowserRouter, CORS,
 * Monaco workers, WebSockets and window.location.origin work identically to web,
 * while dynamically injecting `/config.js` from the active desktop ServerProfile.
 */
export class LoopbackStaticServer {
  private server: http.Server | null = null;
  private boundPort = 0;

  constructor(private readonly options: StaticServerOptions) {}

  get origin(): string {
    return this.boundPort ? `http://127.0.0.1:${this.boundPort}` : "";
  }

  get port(): number {
    return this.boundPort;
  }

  async start(): Promise<string> {
    if (this.server) return this.origin;

    const preferredPort = this.options.preferredPort ?? 41937;
    const tryListen = (port: number) =>
      new Promise<http.Server>((resolve, reject) => {
        const srv = http.createServer((req, res) => this.handleRequest(req, res));
        srv.once("error", reject);
        srv.listen(port, "127.0.0.1", () => {
          srv.removeAllListeners("error");
          resolve(srv);
        });
      });

    try {
      this.server = await tryListen(preferredPort);
    } catch {
      this.server = await tryListen(0);
    }

    const addr = this.server.address() as AddressInfo;
    this.boundPort = addr.port;
    return this.origin;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = 0;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private renderRuntimeConfigJs(): string {
    const profile = this.options.getActiveProfile();
    const configPayload = {
      API_URL: profile.apiUrl,
      GOOGLE_CLIENT_ID: profile.googleClientId || "",
      TURNSTILE_SITE_KEY: profile.turnstileSiteKey || "",
      DESKTOP_MODE: true,
      DESKTOP_PROFILE_ID: profile.id,
      DESKTOP_PROFILE_KIND: profile.kind,
    };
    return `window.__NR_CONFIG__ = ${JSON.stringify(configPayload)};\n`;
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    let pathname: string;
    try {
      const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
      pathname = decodeURIComponent(parsedUrl.pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (pathname === "/__nr_desktop/health") {
      const profile = this.options.getActiveProfile();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          ok: true,
          profileId: profile.id,
          apiUrl: profile.apiUrl,
        })
      );
      return;
    }

    if (pathname === "/config.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store, max-age=0",
      });
      res.end(this.renderRuntimeConfigJs());
      return;
    }

    const rootResolved = path.resolve(this.options.rendererDir);
    const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const candidate = path.resolve(rootResolved, relativePath);

    // Prevent path traversal outside rendererDir
    if (!candidate.startsWith(rootResolved + path.sep) && candidate !== rootResolved) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    let fileToServe: string | null = null;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      fileToServe = candidate;
    } else if (fs.existsSync(path.join(candidate, "index.html"))) {
      fileToServe = path.join(candidate, "index.html");
    } else {
      // SPA fallback for client-side React Router paths (e.g. /new, /chat/:id)
      const ext = path.extname(pathname);
      const fallback = path.join(rootResolved, "index.html");
      if (!ext && fs.existsSync(fallback)) {
        fileToServe = fallback;
      }
    }

    if (!fileToServe) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(fileToServe).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const isHashedAsset = fileToServe.includes(`${path.sep}assets${path.sep}`);

    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
    });

    const stream = fs.createReadStream(fileToServe);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end("Internal Server Error");
    });
    stream.pipe(res);
  }
}
