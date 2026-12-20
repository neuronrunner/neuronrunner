import http from "node:http";
import crypto from "node:crypto";
import type { DesktopOAuthResult } from "../../shared/bridge-types";

interface PendingOAuth {
  provider: "google" | "github";
  state: string;
  codeVerifier: string;
  exchangeUrl: string;
  resolve: (result: DesktopOAuthResult) => void;
  cleanup: () => void;
}

const CALLBACK_SUCCESS_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Neuron Runner — Signed In</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { text-align: center; padding: 2rem 2.5rem; border: 1px solid #27272a; border-radius: 16px; background: #18181b; max-width: 420px; }
    h1 { font-size: 1.15rem; margin: 0 0 0.5rem; }
    p { color: #a1a1aa; font-size: 0.9rem; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authentication complete</h1>
    <p>You can close this browser tab and return to Neuron Runner Desktop.</p>
  </div>
  <script>setTimeout(() => { try { window.close(); } catch {} }, 1200);</script>
</body>
</html>`;

const CALLBACK_ERROR_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Neuron Runner — Sign-In Failed</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { text-align: center; padding: 2rem 2.5rem; border: 1px solid #3f3f46; border-radius: 16px; background: #18181b; max-width: 420px; }
    h1 { font-size: 1.15rem; margin: 0 0 0.5rem; color: #f87171; }
    p { color: #a1a1aa; font-size: 0.9rem; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authentication failed</h1>
    <p>Return to Neuron Runner Desktop for details.</p>
  </div>
</body>
</html>`;

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export class OAuthFlowManager {
  private pending: PendingOAuth | null = null;

  constructor(private readonly openExternalUrl: (url: string) => Promise<void>) {}

  private async exchangeDesktopCode(
    provider: "google" | "github",
    exchangeUrl: string,
    code: string,
    codeVerifier: string,
    nonce: string
  ): Promise<DesktopOAuthResult> {
    try {
      const res = await fetch(exchangeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          code,
          code_verifier: codeVerifier,
          nonce,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        token?: string;
        access?: string;
        refresh?: string;
        user?: Record<string, unknown>;
        error?: string;
      } | null;

      if (!res.ok || !data || data.error) {
        return {
          ok: false,
          provider,
          error: data?.error || `OAuth code exchange failed (HTTP ${res.status}).`,
        };
      }

      const token = data.access || data.token;
      if (!token) {
        return {
          ok: false,
          provider,
          error: "OAuth sign-in did not return a session token.",
        };
      }

      return {
        ok: true,
        provider,
        token,
        refresh: data.refresh,
        user: data.user,
      };
    } catch (err) {
      return {
        ok: false,
        provider,
        error: err instanceof Error ? err.message : "Failed to complete OAuth exchange.",
      };
    }
  }

  /**
   * Handles deep-link callbacks (`neuronrunner://auth/callback?...`) from the
   * OS protocol handler when a provider redirects to the custom URL scheme.
   * Always validates `state` strictly against the pending OAuth request.
   */
  handleDeepLink(rawUrl: string): boolean {
    if (!rawUrl.startsWith("neuronrunner://")) return false;
    try {
      const parsed = new URL(rawUrl);
      const pending = this.pending;
      if (!pending) return true;

      const returnedState = parsed.searchParams.get("state") || "";
      if (!returnedState || returnedState !== pending.state) {
        pending.cleanup();
        pending.resolve({
          ok: false,
          provider: pending.provider,
          error: "OAuth state mismatch.",
        });
        return true;
      }

      const error = parsed.searchParams.get("error") || undefined;
      if (error) {
        pending.cleanup();
        pending.resolve({
          ok: false,
          provider: pending.provider,
          error,
        });
        return true;
      }

      const code = parsed.searchParams.get("code") || undefined;
      if (code) {
        const { provider, exchangeUrl, codeVerifier, state, resolve } = pending;
        pending.cleanup();
        void this.exchangeDesktopCode(provider, exchangeUrl, code, codeVerifier, state).then(resolve);
        return true;
      }

      const accessToken =
        parsed.searchParams.get("access_token") || parsed.searchParams.get("token") || undefined;
      const refresh = parsed.searchParams.get("refresh") || undefined;
      const userParam = parsed.searchParams.get("user");
      let user: Record<string, unknown> | undefined;
      if (userParam) {
        try {
          user = JSON.parse(userParam);
        } catch {
          // Ignore malformed user payload
        }
      }

      pending.cleanup();
      if (!accessToken) {
        pending.resolve({
          ok: false,
          provider: pending.provider,
          error: "OAuth sign-in did not return an authorization code or token.",
        });
      } else {
        pending.resolve({
          ok: true,
          provider: pending.provider,
          accessToken,
          token: accessToken,
          refresh,
          user,
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  cancelPending(): void {
    if (!this.pending) return;
    const current = this.pending;
    current.cleanup();
    current.resolve({
      ok: false,
      provider: current.provider,
      error: "OAuth request cancelled.",
    });
  }

  async start(
    provider: "google" | "github",
    options: { apiUrl: string; googleClientId?: string }
  ): Promise<DesktopOAuthResult> {
    this.cancelPending();

    const apiBase = options.apiUrl.replace(/\/+$/, "");
    const state = crypto.randomBytes(24).toString("base64url");
    const { codeVerifier, codeChallenge } = createPkcePair();

    return this.startBackendLoopbackPkceFlow(provider, apiBase, state, codeVerifier, codeChallenge);
  }

  /**
   * RFC 8252 OAuth 2.0 for Native Apps:
   * Opens the backend's OAuth start endpoint in the system browser with a
   * one-time PKCE S256 challenge and an ephemeral 127.0.0.1 loopback callback.
   * After provider authorization, the backend redirects to 127.0.0.1:<port>/oauth/callback
   * with a single-use authorization code + state (never tokens in the URL).
   * The Electron main process verifies `state` strictly and redeems the code
   * with `code_verifier` via POST to the backend.
   */
  private async startBackendLoopbackPkceFlow(
    provider: "google" | "github",
    apiBase: string,
    state: string,
    codeVerifier: string,
    codeChallenge: string
  ): Promise<DesktopOAuthResult> {
    const startPath = provider === "github" ? "/auth/github/login/" : "/auth/google/login/";
    const exchangeUrl =
      provider === "github"
        ? `${apiBase}/auth/github/result/`
        : `${apiBase}/auth/google/result/`;

    return new Promise<DesktopOAuthResult>((resolve) => {
      let finished = false;
      const server = http.createServer((req, res) => {
        let reqUrl: URL;
        try {
          reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        } catch {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Bad Request");
          return;
        }

        if (reqUrl.pathname !== "/oauth/callback") {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }

        const returnedState = reqUrl.searchParams.get("state") || "";
        const error = reqUrl.searchParams.get("error") || "";
        const code = reqUrl.searchParams.get("code") || "";

        if (!returnedState || returnedState !== state) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(CALLBACK_ERROR_HTML);
          cleanup();
          resolve({ ok: false, provider, error: "OAuth state mismatch." });
          return;
        }

        if (error || !code) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(CALLBACK_ERROR_HTML);
          cleanup();
          resolve({
            ok: false,
            provider,
            error: error || `${provider === "github" ? "GitHub" : "Google"} sign-in failed.`,
          });
          return;
        }

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
        res.end(CALLBACK_SUCCESS_HTML);

        cleanup();
        void this.exchangeDesktopCode(provider, exchangeUrl, code, codeVerifier, state).then(resolve);
      });

      const timeoutTimer = setTimeout(() => {
        cleanup();
        resolve({
          ok: false,
          provider,
          error: `${provider === "github" ? "GitHub" : "Google"} sign-in timed out.`,
        });
      }, 3 * 60 * 1000);

      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timeoutTimer);
        try {
          server.closeAllConnections?.();
          server.close();
        } catch {
          // Ignore close errors
        }
        if (this.pending?.state === state) {
          this.pending = null;
        }
      };

      this.pending = {
        provider,
        state,
        codeVerifier,
        exchangeUrl,
        resolve,
        cleanup,
      };

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          cleanup();
          resolve({ ok: false, provider, error: "Failed to bind OAuth loopback listener." });
          return;
        }

        const callbackOrigin = `http://127.0.0.1:${addr.port}`;
        const desktopRedirect = `${callbackOrigin}/oauth/callback`;
        const loginUrl = new URL(`${apiBase}${startPath}`);
        loginUrl.searchParams.set("origin", callbackOrigin);
        loginUrl.searchParams.set("nonce", state);
        loginUrl.searchParams.set("desktop", "1");
        loginUrl.searchParams.set("desktop_redirect", desktopRedirect);
        loginUrl.searchParams.set("code_challenge", codeChallenge);
        loginUrl.searchParams.set("code_challenge_method", "S256");

        void this.openExternalUrl(loginUrl.toString()).catch((err) => {
          cleanup();
          resolve({
            ok: false,
            provider,
            error: err instanceof Error ? err.message : "Failed to open system browser.",
          });
        });
      });

      server.on("error", (err) => {
        cleanup();
        resolve({ ok: false, provider, error: err.message });
      });
    });
  }
}
