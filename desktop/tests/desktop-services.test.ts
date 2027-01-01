import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import type { AddressInfo } from "node:net";

import { ProfileStore } from "../src/main/profiles/profile-store";
import { AuthKeychain, type SafeStorageAdapter } from "../src/main/auth/keychain";
import { LoopbackStaticServer } from "../src/main/static-server";
import { SSHManager, parseSSHConfigText } from "../src/main/ssh/ssh-manager";
import {
  PortForwardManager,
  buildProxyTargetPath,
  findAvailablePort,
} from "../src/main/tunnel/port-forwarder";
import { OAuthFlowManager } from "../src/main/auth/oauth-flow";
import { DockerInstaller, buildMacDmgInstallScript } from "../src/main/local-runtime/docker-installer";
import { isAllowedExternalUrl, isSameLoopbackOrigin } from "../src/main/window-manager";
import {
  LocalDockerRuntime,
  buildDockerGpuArgs,
  collectHostAgentCredentialFiles,
  isGpuDockerRunError,
  isManagedContainerName,
  sanitizeLocalContainerSlug,
  validatePortMappings,
  validateWorkspaceMountPath,
  type DockerCommandRunner,
} from "../src/main/local-runtime/docker-runtime";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { CloudSyncManager } from "../src/main/sync/sync-outbox";
import {
  LOCAL_MCP_BRIDGE_SCRIPT,
  LocalAgentManager,
  buildDockerLoginCommand,
  buildProviderCliArgs,
  isLocalProviderAuthenticated,
  normalizeLocalToolName,
  parseCliStreamLine,
  parseDockerCapabilitiesOutput,
  resolveBridgeUrlForTarget,
  wrapWithBubblewrap,
} from "../src/main/local-agent/local-agent-manager";
import { AppUpdaterManager } from "../src/main/integrations/updater";

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nr-desktop-test-"));
}

test("ProfileStore manages built-in and custom self-hosted profiles and tests connectivity", async () => {
  const tmpDir = makeTmpDir();
  const store = new ProfileStore(tmpDir);

  const initial = store.list();
  assert.equal(initial.activeProfileId, "cloud");
  assert.ok(initial.profiles.some((p) => p.id === "cloud"));
  assert.ok(initial.profiles.some((p) => p.id === "local"));

  assert.throws(() => store.remove("cloud"), /cannot be removed/i);
  assert.throws(
    () => store.upsert({ name: "Bad", kind: "self-hosted", apiUrl: "ftp://example.com" }),
    /http:\/\/ or https:\/\//i
  );

  // Spin up a real local mock health server
  const healthSrv = http.createServer((req, res) => {
    if (req.url === "/health/") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => healthSrv.listen(0, "127.0.0.1", r));
  const { port } = healthSrv.address() as AddressInfo;

  try {
    const custom = store.upsert({
      name: "My VPS",
      kind: "self-hosted",
      apiUrl: `http://127.0.0.1:${port}/`,
    });
    assert.equal(custom.apiUrl, `http://127.0.0.1:${port}`);

    const testRes = await store.testConnection(custom.apiUrl);
    assert.equal(testRes.ok, true);
    assert.equal(testRes.status, 200);

    store.setActive(custom.id);
    assert.equal(store.getActive().id, custom.id);

    // Persisted reload check
    const reloaded = new ProfileStore(tmpDir);
    assert.equal(reloaded.getActive().id, custom.id);

    reloaded.remove(custom.id);
    assert.equal(reloaded.getActive().id, "cloud");
  } finally {
    await new Promise<void>((r) => healthSrv.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AuthKeychain encrypts tokens per profile and isolates sessions", () => {
  const tmpDir = makeTmpDir();
  const mockSafeStorage: SafeStorageAdapter = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`ENC:${text}`, "utf8"),
    decryptString: (buf) => {
      const s = buf.toString("utf8");
      assert.ok(s.startsWith("ENC:"));
      return s.slice(4);
    },
  };

  try {
    const keychain = new AuthKeychain(tmpDir, mockSafeStorage);
    const saveCloud = keychain.saveTokens("cloud", {
      token: "cloud-jwt-123",
      refreshToken: "cloud-refresh-456",
      userJson: JSON.stringify({ email: "cloud@example.com" }),
    });
    assert.equal(saveCloud.encrypted, true);

    keychain.saveTokens("local", {
      token: "local-jwt-999",
      refreshToken: null,
      userJson: JSON.stringify({ email: "local@example.com" }),
    });

    assert.equal(keychain.getTokens("cloud")?.token, "cloud-jwt-123");
    assert.equal(keychain.getTokens("local")?.token, "local-jwt-999");

    // Verify raw file on disk does not contain plaintext token
    const rawVault = fs.readFileSync(path.join(tmpDir, "auth-vault.json"), "utf8");
    assert.equal(rawVault.includes("cloud-jwt-123"), false);

    keychain.clearTokens("cloud");
    assert.equal(keychain.getTokens("cloud"), null);
    assert.equal(keychain.getTokens("local")?.token, "local-jwt-999");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LoopbackStaticServer serves SPA routes, dynamic /config.js, and blocks traversal", async () => {
  const tmpDir = makeTmpDir();
  const rendererDir = path.join(tmpDir, "renderer");
  fs.mkdirSync(rendererDir, { recursive: true });
  fs.writeFileSync(path.join(rendererDir, "index.html"), "<html><body>NR_SPA</body></html>");
  fs.writeFileSync(path.join(tmpDir, "secret.txt"), "TOP_SECRET");

  let activeApiUrl = "https://api.neuronrunner.com";
  const server = new LoopbackStaticServer({
    rendererDir,
    preferredPort: 0,
    getActiveProfile: () => ({
      id: "cloud",
      name: "Cloud",
      kind: "cloud",
      apiUrl: activeApiUrl,
      createdAt: new Date().toISOString(),
    }),
  });

  try {
    const origin = await server.start();

    const cfg1 = await (await fetch(`${origin}/config.js`)).text();
    assert.ok(cfg1.includes("https://api.neuronrunner.com"));
    assert.ok(cfg1.includes('"DESKTOP_MODE":true'));

    activeApiUrl = "http://127.0.0.1:8000";
    const cfg2 = await (await fetch(`${origin}/config.js`)).text();
    assert.ok(cfg2.includes("http://127.0.0.1:8000"));

    // SPA fallback on /chat/abc
    const spa = await fetch(`${origin}/chat/abc`);
    assert.equal(spa.status, 200);
    assert.ok((await spa.text()).includes("NR_SPA"));

    // Health endpoint
    const health = await (await fetch(`${origin}/__nr_desktop/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.apiUrl, "http://127.0.0.1:8000");

    // Path traversal blocked
    const traversal = await fetch(`${origin}/..%2fsecret.txt`);
    assert.equal(traversal.status, 403);
  } finally {
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("SSHManager parses ~/.ssh/config and generates Ed25519 keypair", () => {
  const tmpDir = makeTmpDir();
  try {
    const sampleConfig = `
# Sample SSH config
Host *
  ServerAliveInterval 60

Host hetzner-gpu
  HostName 203.0.113.50
  User ubuntu
  Port 2222
  IdentityFile ~/.ssh/id_gpu

Host staging
  HostName staging.example.com
  User deploy
`;
    const parsed = parseSSHConfigText(sampleConfig);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].alias, "hetzner-gpu");
    assert.equal(parsed[0].host, "203.0.113.50");
    assert.equal(parsed[0].port, 2222);
    assert.equal(parsed[0].username, "ubuntu");
    assert.equal(parsed[1].alias, "staging");
    assert.equal(parsed[1].port, 22);

    const ssh = new SSHManager(tmpDir);
    const key = ssh.ensureGeneratedKey();
    assert.ok(key.publicKey.startsWith("ssh-ed25519 "));
    assert.ok(fs.existsSync(key.keyPath));

    const added = ssh.upsert({
      name: "Hetzner GPU",
      host: "203.0.113.50",
      port: 2222,
      username: "ubuntu",
      authMethod: "generated-key",
      remoteWorkdir: "/workspace",
      useDocker: true,
      dockerImage: "ghcr.io/neuronrunner/sandbox:latest",
    });
    assert.equal(ssh.list().length, 1);
    assert.equal(ssh.getById(added.id)?.host, "203.0.113.50");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("PortForwardManager proxies HTTP traffic to 127.0.0.1 and rejects reserved/busy ports", async () => {
  const tmpDir = makeTmpDir();
  const ssh = new SSHManager(tmpDir);
  const pf = new PortForwardManager(ssh);

  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        path: req.url,
        auth: req.headers.authorization || null,
      })
    );
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = (upstream.address() as AddressInfo).port;

  try {
    // Reserved port rejected with suggestion
    const reserved = await pf.create({
      label: "Reserved",
      source: "http-proxy",
      localPort: 6080,
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
    });
    assert.equal(reserved.ok, false);
    assert.ok(reserved.suggestedPort && reserved.suggestedPort > 6080);

    // Active HTTP proxy forward
    const freePort = await findAvailablePort(18100);
    const created = await pf.create({
      label: "Upstream Test",
      source: "http-proxy",
      localPort: freePort,
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
      authHeader: "Bearer test-secret",
    });
    assert.equal(created.ok, true);
    assert.equal(created.rule?.status, "active");

    const proxied = await (await fetch(`http://127.0.0.1:${freePort}/hello?x=1`)).json();
    assert.equal(proxied.ok, true);
    assert.equal(proxied.path, "/hello?x=1");
    assert.equal(proxied.auth, "Bearer test-secret");

    // Busy port conflict returns suggestedPort
    const conflict = await pf.create({
      label: "Conflict",
      source: "http-proxy",
      localPort: freePort,
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
    });
    assert.equal(conflict.ok, false);
    assert.ok(conflict.suggestedPort && conflict.suggestedPort !== freePort);

    await pf.stopAll();
    assert.equal(pf.activeCount(), 0);
  } finally {
    await pf.stopAll();
    await new Promise<void>((r) => upstream.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("OAuthFlowManager enforces state validation and completes loopback PKCE flow for GitHub and Google", async () => {
  // 1. Deep-link callback rejects missing/mismatched state and accepts matching state
  let openedUrl = "";
  const oauth = new OAuthFlowManager(async (url) => {
    openedUrl = url;
  });

  const mismatchPromise = oauth.start("github", { apiUrl: "https://api.neuronrunner.com" });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(openedUrl.startsWith("https://api.neuronrunner.com/auth/github/login/"));

  // Missing state must fail
  assert.equal(oauth.handleDeepLink("neuronrunner://auth/callback?token=stolen"), true);
  const mismatchResult = await mismatchPromise;
  assert.equal(mismatchResult.ok, false);
  assert.match(mismatchResult.error || "", /state mismatch/i);

  // 2. End-to-end loopback PKCE flow for both GitHub and Google
  for (const provider of ["github", "google"] as const) {
    let seenChallenge = "";
    let seenNonce = "";
    let seenExchangeBody: Record<string, string> | null = null;

    const mockBackend = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === `/auth/${provider}/result/`) {
        let body = "";
        req.on("data", (chunk) => {
          body += String(chunk);
        });
        req.on("end", () => {
          seenExchangeBody = JSON.parse(body);
          const computed = crypto
            .createHash("sha256")
            .update(seenExchangeBody!.code_verifier)
            .digest("base64url");
          if (computed !== seenChallenge || seenExchangeBody!.nonce !== seenNonce) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "PKCE mismatch" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              source: `${provider}-oauth`,
              token: `${provider}-jwt-123`,
              refresh: `${provider}-ref-456`,
              user: { uuid: "u-1", email: "dev@example.com" },
            })
          );
        });
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    await new Promise<void>((r) => mockBackend.listen(0, "127.0.0.1", r));
    const backendPort = (mockBackend.address() as AddressInfo).port;

    try {
      const flow = new OAuthFlowManager(async (url) => {
        const parsed = new URL(url);
        assert.equal(parsed.pathname, `/auth/${provider}/login/`);
        assert.equal(parsed.searchParams.get("desktop"), "1");
        assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
        seenChallenge = parsed.searchParams.get("code_challenge") || "";
        seenNonce = parsed.searchParams.get("nonce") || "";
        const desktopRedirect = parsed.searchParams.get("desktop_redirect") || "";
        assert.match(desktopRedirect, /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);

        // Simulate system browser being redirected by backend back to desktop loopback
        const cbUrl = new URL(desktopRedirect);
        cbUrl.searchParams.set("code", "one-time-code-xyz");
        cbUrl.searchParams.set("state", seenNonce);
        const cbRes = await fetch(cbUrl.toString());
        assert.equal(cbRes.status, 200);
      });

      const result = await flow.start(provider, { apiUrl: `http://127.0.0.1:${backendPort}` });
      assert.equal(result.ok, true);
      assert.equal(result.provider, provider);
      assert.equal(result.token, `${provider}-jwt-123`);
      assert.equal(result.refresh, `${provider}-ref-456`);
      assert.ok(seenExchangeBody);
    } finally {
      mockBackend.closeAllConnections?.();
      await new Promise<void>((r) => mockBackend.close(() => r()));
    }
  }
});

test("LocalDockerRuntime validates inputs and manages local container lifecycle", async () => {
  const tmpDir = makeTmpDir();
  const projectDir = path.join(tmpDir, "my-project");
  fs.mkdirSync(projectDir, { recursive: true });

  // Validation helpers
  assert.equal(sanitizeLocalContainerSlug("My Dev Box!!"), "my-dev-box");
  assert.equal(sanitizeLocalContainerSlug("   ---  "), "");
  assert.equal(isManagedContainerName("nr-local-dev-box"), true);
  assert.equal(isManagedContainerName("nr-sandbox-workspace-1"), true);
  assert.equal(isManagedContainerName("postgres-prod"), false);

  assert.equal(validateWorkspaceMountPath("/").ok, false);
  assert.equal(validateWorkspaceMountPath("/etc").ok, false);
  assert.equal(validateWorkspaceMountPath("/etc/ssh").ok, false);
  assert.equal(validateWorkspaceMountPath("/var/run").ok, false);
  assert.equal(validateWorkspaceMountPath("/root/.ssh").ok, false);
  assert.equal(validateWorkspaceMountPath(`${projectDir},readonly`).ok, false);
  assert.equal(validateWorkspaceMountPath(projectDir).ok, true);

  assert.equal(validatePortMappings([{ hostPort: 22, containerPort: 22 }]).ok, false);
  assert.equal(validatePortMappings([{ hostPort: 6080, containerPort: 6080 }]).ok, false);
  const validPorts = validatePortMappings([{ hostPort: 3000, containerPort: 3000 }]);
  assert.equal(validPorts.ok, true);
  if (validPorts.ok) {
    assert.deepEqual(validPorts.dockerArgs, ["-p", "127.0.0.1:3000:3000"]);
  }

  // Simulated Docker daemon
  const containers = new Map<
    string,
    { id: string; name: string; image: string; state: string; status: string; displayName: string; workspacePath: string; cpus: string; mem: string }
  >();
  const executedCommands: string[][] = [];

  const mockRunner: DockerCommandRunner = async (_cmd, args) => {
    executedCommands.push(args);
    if (args[0] === "version") return { ok: true, stdout: "27.3.1", stderr: "" };
    if (args[0] === "info") return { ok: true, stdout: "Docker Desktop", stderr: "" };
    if (args[0] === "compose") return { ok: true, stdout: "v2.29.0", stderr: "" };
    if (args[0] === "image" && args[1] === "inspect") {
      // Simulate neuronrunner-sandbox:latest not built yet -> fallback to python:3.11-slim
      return { ok: false, stdout: "", stderr: "No such image" };
    }
    if (args[0] === "ps") {
      const nameFilterIdx = args.indexOf("--filter");
      if (nameFilterIdx >= 0 && args[nameFilterIdx + 1]?.startsWith("name=^/")) {
        const wanted = args[nameFilterIdx + 1].replace(/^name=\^\//, "").replace(/\$$/, "");
        return { ok: true, stdout: containers.has(wanted) ? wanted : "", stderr: "" };
      }
      if (args.includes("label=neuronrunner.desktop=true")) {
        const lines = Array.from(containers.values()).map((c) =>
          [c.id, c.name, c.image, c.status, c.state, "127.0.0.1:3000->3000/tcp", "2026-12-19", c.displayName, c.workspacePath, c.cpus, c.mem].join("\t")
        );
        return { ok: true, stdout: lines.join("\n"), stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    }
    if (args[0] === "run") {
      const nameIdx = args.indexOf("--name");
      const containerName = args[nameIdx + 1];
      const image = args[args.length - 3]; // ... <image> sleep infinity
      const displayLabel = args.find((a) => a.startsWith("neuronrunner.display_name="))?.split("=")[1] || containerName;
      const wsLabel = args.find((a) => a.startsWith("neuronrunner.workspace_path="))?.split("=")[1] || "";
      const cpuLabel = args.find((a) => a.startsWith("neuronrunner.cpus="))?.split("=")[1] || "";
      const memLabel = args.find((a) => a.startsWith("neuronrunner.memory_gb="))?.split("=")[1] || "";
      containers.set(containerName, {
        id: "abc123def456",
        name: containerName,
        image,
        state: "running",
        status: "Up 2 seconds",
        displayName: displayLabel,
        workspacePath: wsLabel,
        cpus: cpuLabel,
        mem: memLabel,
      });
      return { ok: true, stdout: "abc123def4567890", stderr: "" };
    }
    if (args[0] === "stop") {
      const c = containers.get(args[1]);
      if (c) {
        c.state = "exited";
        c.status = "Exited (0) 1 second ago";
      }
      return { ok: true, stdout: args[1], stderr: "" };
    }
    if (args[0] === "start") {
      const c = containers.get(args[1]);
      if (c) {
        c.state = "running";
        c.status = "Up 1 second";
      }
      return { ok: true, stdout: args[1], stderr: "" };
    }
    if (args[0] === "rm") {
      const selected = Array.from(containers.values()).find(c => c.id === args[2]);
      assert.ok(selected);
      containers.delete(selected.name);
      return { ok: true, stdout: args[2], stderr: "" };
    }
    return { ok: false, stdout: "", stderr: `Unexpected command: ${args.join(" ")}` };
  };

  try {
    const runtime = new LocalDockerRuntime({ commandRunner: mockRunner });

    // Create container with auto image fallback, folder mount, CPU/RAM limits, and loopback port
    const created = await runtime.createContainer({
      name: "Swift Sandbox",
      image: "auto",
      workspacePath: projectDir,
      cpuLimit: 4,
      memoryGb: 8,
      ports: [{ hostPort: 3000, containerPort: 3000 }],
    });
    assert.equal(created.ok, true);
    assert.equal(created.container?.containerName, "nr-local-swift-sandbox");
    assert.equal(created.container?.image, "python:3.11-slim");
    assert.equal(created.container?.workspacePath, projectDir);
    assert.equal(created.container?.cpuLimit, 4);
    assert.equal(created.container?.memoryGb, 8);

    const runCmd = executedCommands.find((a) => a[0] === "run");
    assert.ok(runCmd);
    assert.ok(runCmd.includes("127.0.0.1:3000:3000"));
    assert.ok(runCmd.includes("--add-host=host.docker.internal:host-gateway"));
    assert.ok(runCmd.includes("--mount"));
    assert.ok(runCmd.includes(`type=bind,source=${projectDir},target=/workspace`));

    // Duplicate name rejected
    const dup = await runtime.createContainer({ name: "Swift Sandbox" });
    assert.equal(dup.ok, false);
    assert.match(dup.error || "", /already exists/i);

    // Stop, start, and reject unmanaged container
    const stopped = await runtime.stopContainer("nr-local-swift-sandbox");
    assert.equal(stopped.ok, true);
    assert.equal(stopped.container?.state, "exited");

    const started = await runtime.startContainer("nr-local-swift-sandbox");
    assert.equal(started.ok, true);
    assert.equal(started.container?.state, "running");

    const forbidden = await runtime.removeContainer("unrelated-postgres");
    assert.equal(forbidden.ok, false);

    assert.equal((await runtime.removeContainer("nr-sandbox-workspace-1")).ok, false);
    assert.ok(!executedCommands.some(args => args.includes("name=nr-sandbox-")));

    // Remove managed container
    const removed = await runtime.removeContainer("nr-local-swift-sandbox");
    assert.equal(removed.ok, true);
    assert.equal(removed.containers?.length, 0);

    // Docker unavailable handling
    const offlineRuntime = new LocalDockerRuntime({
      commandRunner: async () => ({ ok: false, stdout: "", stderr: "spawn docker ENOENT" }),
    });
    const offlineRes = await offlineRuntime.createContainer({ name: "test-box" });
    assert.equal(offlineRes.ok, false);
    assert.equal(offlineRes.dockerUnavailable, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalDockerRuntime detects missing/stopped/permission states and auto-installs Docker", async () => {
  const noSleep = async () => {};

  // 1. Linux: Docker not installed -> auto-install via pkexec -> daemon running
  let installed = false;
  let daemonRunning = false;
  const progressEvents: Array<{ stage: string; percent: number; done: boolean }> = [];
  const linuxCalls: Array<{ cmd: string; args: string[] }> = [];

  const linuxRuntime = new LocalDockerRuntime({
    platform: "linux",
    username: "devuser",
    isRoot: false,
    sleep: noSleep,
    commandRunner: async (cmd, args) => {
      linuxCalls.push({ cmd, args });
      if (cmd === "docker" && args[0] === "version") {
        if (installed && daemonRunning) return { ok: true, stdout: "27.4.0", stderr: "" };
        if (installed) return { ok: false, stdout: "", stderr: "Cannot connect to the Docker daemon" };
        return { ok: false, stdout: "", stderr: "spawn docker ENOENT" };
      }
      if (cmd === "docker" && args[0] === "--version") {
        if (installed) return { ok: true, stdout: "Docker version 27.4.0", stderr: "" };
        return { ok: false, stdout: "", stderr: "spawn docker ENOENT" };
      }
      if (cmd === "docker" && args[0] === "info") {
        return { ok: true, stdout: "Ubuntu 24.04 LTS", stderr: "" };
      }
      if (cmd === "docker" && args[0] === "compose") {
        return { ok: true, stdout: "Docker Compose version v2.29.1", stderr: "" };
      }
      if (cmd === "docker" && args[0] === "ps") {
        return { ok: true, stdout: "", stderr: "" };
      }
      if (cmd === "sudo") {
        return { ok: false, stdout: "", stderr: "sudo: a password is required" };
      }
      if (cmd === "which" && args[0] === "pkexec") {
        return { ok: true, stdout: "/usr/bin/pkexec", stderr: "" };
      }
      if (cmd === "pkexec") {
        installed = true;
        daemonRunning = true;
        return { ok: true, stdout: "Installed docker.io and started docker.service", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const beforeStatus = await linuxRuntime.getStatus();
  assert.equal(beforeStatus.dockerAvailable, false);
  assert.equal(beforeStatus.dockerCliInstalled, false);
  assert.equal(beforeStatus.dockerInstallState, "not_installed");

  const installRes = await linuxRuntime.installDocker((p) => {
    progressEvents.push({ stage: p.stage, percent: p.percent, done: p.done });
  });
  assert.equal(installRes.ok, true);
  assert.equal(installRes.status?.dockerAvailable, true);
  assert.equal(installRes.status?.dockerInstallState, "ready");
  assert.equal(installRes.status?.dockerVersion, "27.4.0");
  assert.ok(progressEvents.some((e) => e.stage === "installing"));
  assert.ok(progressEvents.some((e) => e.done && e.percent === 100));
  const pkexecCall = linuxCalls.find((c) => c.cmd === "pkexec");
  assert.ok(pkexecCall);
  assert.match(pkexecCall.args[2] || "", /docker\.io/);
  assert.match(pkexecCall.args[2] || "", /usermod -aG docker "devuser"/);

  // 2. Permission denied state on Linux -> fix permissions flags requiresRelogin
  const permRuntime = new LocalDockerRuntime({
    platform: "linux",
    username: "devuser",
    isRoot: false,
    sleep: noSleep,
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "version") {
        return { ok: false, stdout: "", stderr: "permission denied while trying to connect to the Docker daemon socket" };
      }
      if (cmd === "docker" && args[0] === "--version") {
        return { ok: true, stdout: "Docker version 27.4.0", stderr: "" };
      }
      if (cmd === "sudo") {
        return { ok: false, stdout: "", stderr: "sudo: a password is required" };
      }
      if (cmd === "which" && args[0] === "pkexec") {
        return { ok: true, stdout: "/usr/bin/pkexec", stderr: "" };
      }
      if (cmd === "pkexec") {
        return { ok: true, stdout: "Added devuser to docker group", stderr: "" };
      }
      return { ok: false, stdout: "", stderr: "" };
    },
  });

  const permStatus = await permRuntime.getStatus();
  assert.equal(permStatus.dockerAvailable, false);
  assert.equal(permStatus.dockerCliInstalled, true);
  assert.equal(permStatus.dockerPermissionDenied, true);
  assert.equal(permStatus.dockerInstallState, "permission_denied");

  const permFixRes = await permRuntime.installDocker();
  assert.equal(permFixRes.ok, true);
  assert.equal(permFixRes.requiresRelogin, true);

  // 3. macOS: Docker CLI installed but daemon stopped -> startDockerDaemon launches Docker.app
  let macDaemonUp = false;
  const macCalls: string[] = [];
  const macRuntime = new LocalDockerRuntime({
    platform: "darwin",
    arch: "arm64",
    sleep: noSleep,
    commandRunner: async (cmd, args) => {
      macCalls.push(`${cmd} ${args.join(" ")}`);
      if (cmd === "docker" && args[0] === "version") {
        return macDaemonUp
          ? { ok: true, stdout: "27.3.1", stderr: "" }
          : { ok: false, stdout: "", stderr: "Cannot connect to the Docker daemon" };
      }
      if (cmd === "docker" && args[0] === "--version") {
        return { ok: true, stdout: "Docker version 27.3.1", stderr: "" };
      }
      if (cmd === "test") return { ok: false, stdout: "", stderr: "" };
      if (cmd === "open") {
        macDaemonUp = true;
        return { ok: true, stdout: "", stderr: "" };
      }
      if (cmd === "docker" && args[0] === "info") return { ok: true, stdout: "Docker Desktop", stderr: "" };
      if (cmd === "docker" && args[0] === "compose") return { ok: true, stdout: "v2.29.0", stderr: "" };
      if (cmd === "docker" && args[0] === "ps") return { ok: true, stdout: "", stderr: "" };
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const macBefore = await macRuntime.getStatus();
  assert.equal(macBefore.dockerInstallState, "daemon_stopped");

  const macStart = await macRuntime.startDockerDaemon();
  assert.equal(macStart.ok, true);
  assert.equal(macStart.status?.dockerAvailable, true);
  assert.ok(macCalls.includes("open -a Docker"));

  // 4. Linux install where CLI installs but daemon still fails (without permission denied) must return ok: false
  let cliOnlyInstalled = false;
  const linuxDaemonFail = new LocalDockerRuntime({
    platform: "linux",
    username: "devuser",
    isRoot: false,
    sleep: noSleep,
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "version") {
        return { ok: false, stdout: "", stderr: "Cannot connect to the Docker daemon" };
      }
      if (cmd === "docker" && args[0] === "--version") {
        return cliOnlyInstalled
          ? { ok: true, stdout: "Docker version 27.4.0", stderr: "" }
          : { ok: false, stdout: "", stderr: "spawn docker ENOENT" };
      }
      if (cmd === "which" && args[0] === "pkexec") return { ok: true, stdout: "/usr/bin/pkexec", stderr: "" };
      if (cmd === "pkexec") {
        cliOnlyInstalled = true;
        return { ok: true, stdout: "Installed cli", stderr: "" };
      }
      return { ok: false, stdout: "", stderr: "" };
    },
  });
  const daemonFailRes = await linuxDaemonFail.installDocker();
  assert.equal(daemonFailRes.ok, false);
  assert.equal(daemonFailRes.requiresRelogin, false);

  // 5. Windows arm64 installer uses arm64 Docker Desktop URL
  const winCalls: Array<{ cmd: string; args: string[] }> = [];
  const winArmRuntime = new LocalDockerRuntime({
    platform: "win32",
    arch: "arm64",
    sleep: noSleep,
    commandRunner: async (cmd, args) => {
      winCalls.push({ cmd, args });
      if (cmd === "docker") return { ok: false, stdout: "", stderr: "not found" };
      if (cmd === "where") return { ok: false, stdout: "", stderr: "not found" };
      if (cmd === "powershell.exe") return { ok: true, stdout: "", stderr: "" };
      return { ok: false, stdout: "", stderr: "" };
    },
  });
  await winArmRuntime.installDocker();
  const psCall = winCalls.find((c) => c.cmd === "powershell.exe" && c.args.some((a) => a.includes("desktop.docker.com")));
  assert.ok(psCall);
  assert.ok(psCall.args.some((a) => a.includes("/win/main/arm64/")));
});

test("macOS DMG install script and pkg postinstall script have valid shell syntax", () => {
  const script = buildMacDmgInstallScript("/tmp/nr-test-dir/Docker.dmg", "alice");
  assert.ok(!script.includes("then &&"), "must not join if/then with &&");
  const syntaxCheck = spawnSync("sh", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr);

  const postinstallPath = path.resolve(process.cwd(), "build", "macos", "pkg-scripts", "postinstall");
  if (fs.existsSync(postinstallPath)) {
    const bashCheck = spawnSync("bash", ["-n", postinstallPath], { encoding: "utf8" });
    assert.equal(bashCheck.status, 0, bashCheck.stderr);
  }
});

test("Security guards: URL origins, malformed static URLs, SSH flags, and proxy query strings", async () => {
  // Window origin & external URL guards
  assert.equal(isSameLoopbackOrigin("http://127.0.0.1:41937/chat/1", "http://127.0.0.1:41937"), true);
  assert.equal(isSameLoopbackOrigin("http://127.0.0.1:419370/evil", "http://127.0.0.1:41937"), false);
  assert.equal(isSameLoopbackOrigin("http://127.0.0.1:4193.evil.com/", "http://127.0.0.1:4193"), false);
  assert.equal(isSameLoopbackOrigin("file:///etc/passwd", "http://127.0.0.1:41937"), false);
  assert.equal(isAllowedExternalUrl("https://neuronrunner.com"), true);
  assert.equal(isAllowedExternalUrl("file:///etc/passwd"), false);
  assert.equal(isAllowedExternalUrl("javascript:alert(1)"), false);

  // Proxy query string preservation
  const mergedPath = buildProxyTargetPath(
    new URL("https://proxy.example.com/app?token=abc"),
    new URL("http://127.0.0.1:3000/api?page=2")
  );
  assert.equal(mergedPath, "/app/api?token=abc&page=2");

  // SSH flag injection guards
  const tmpDir = makeTmpDir();
  try {
    const ssh = new SSHManager(tmpDir);
    assert.throws(
      () =>
        ssh.upsert({
          name: "Evil Host",
          host: "-oProxyCommand=id",
          port: 22,
          username: "ubuntu",
          authMethod: "generated-key",
          remoteWorkdir: "/workspace",
          useDocker: false,
          dockerImage: "",
        }),
      /Invalid SSH hostname/i
    );
    assert.throws(
      () =>
        ssh.upsert({
          name: "Evil User",
          host: "example.com",
          port: 22,
          username: "-root",
          authMethod: "generated-key",
          remoteWorkdir: "/workspace",
          useDocker: false,
          dockerImage: "",
        }),
      /Invalid SSH username/i
    );
    assert.throws(
      () =>
        ssh.upsert({
          name: "Evil Workdir",
          host: "example.com",
          port: 22,
          username: "ubuntu",
          authMethod: "generated-key",
          remoteWorkdir: "--evil-flag",
          useDocker: false,
          dockerImage: "",
        }),
      /Invalid remote working directory/i
    );

    const added = ssh.upsert({
      name: "Good Host",
      host: "10.0.0.1",
      port: 22,
      username: "ubuntu",
      authMethod: "generated-key",
      remoteWorkdir: "/workspace",
      useDocker: false,
      dockerImage: "",
    });
    const pf = new PortForwardManager(ssh);
    const badRemote = await pf.create({
      label: "Bad Remote Host",
      source: "ssh-tunnel",
      localPort: await findAvailablePort(18400),
      sshServerId: added.id,
      remoteHost: "-oProxyCommand=id",
      remotePort: 3000,
    });
    assert.equal(badRemote.ok, false);
    assert.match(badRemote.error || "", /Remote host is invalid/i);

    // LoopbackStaticServer handles malformed URI encoding without crashing
    const rendererDir = path.join(tmpDir, "renderer");
    fs.mkdirSync(rendererDir, { recursive: true });
    fs.writeFileSync(path.join(rendererDir, "index.html"), "<html>ok</html>");
    const store = new ProfileStore(tmpDir);
    const srv = new LoopbackStaticServer({
      rendererDir,
      preferredPort: 0,
      getActiveProfile: () => store.getActive(),
    });
    const origin = await srv.start();
    try {
      const badRes = await fetch(`${origin}/%E0%A4%A`);
      assert.equal(badRes.status, 400);
      const okRes = await fetch(`${origin}/config.js`);
      assert.equal(okRes.status, 200);
      const cfgText = await okRes.text();
      assert.ok(cfgText.includes('"DESKTOP_PROFILE_ID":"cloud"'));
    } finally {
      await srv.stop();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CloudSyncManager persists outbox retries and flushes idempotently", async () => {
  const tmpDir = makeTmpDir();
  const requests: Array<{ url: string; body: any }> = [];
  let failOnce = true;

  const mockFetch = (async (url: string | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    requests.push({ url: String(url), body });
    if (failOnce) {
      failOnce = false;
      return new Response(JSON.stringify({ error: "temporary 503" }), { status: 503 });
    }
    return new Response(JSON.stringify({ ok: true, synced_count: 2 }), { status: 200 });
  }) as unknown as typeof fetch;

  try {
    const sync = new CloudSyncManager({
      userDataDir: tmpDir,
      getCredentials: () => ({ apiUrl: "https://api.example.com", token: "jwt-token" }),
      fetchImpl: mockFetch,
    });

    sync.enqueueConversationSync("conv-1", { conversation_uuid: "conv-1", messages: [] }, "req-1");
    await sync.flush();

    // First attempt failed with 503 -> item remains safely persisted in outbox
    assert.equal(sync.getStatus().pendingCount, 1);

    // Reload from disk to prove durability across app restarts
    const reloaded = new CloudSyncManager({
      userDataDir: tmpDir,
      getCredentials: () => ({ apiUrl: "https://api.example.com", token: "jwt-token" }),
      fetchImpl: mockFetch,
    });
    assert.equal(reloaded.getStatus().pendingCount, 1);

    // Clear retry backoff for immediate flush test
    const outboxPath = path.join(tmpDir, "cloud-sync-outbox.json");
    const persisted = JSON.parse(fs.readFileSync(outboxPath, "utf8"));
    persisted.queue[0].nextRetryAt = 0;
    fs.writeFileSync(outboxPath, JSON.stringify(persisted));

    const reloaded2 = new CloudSyncManager({
      userDataDir: tmpDir,
      getCredentials: () => ({ apiUrl: "https://api.example.com", token: "jwt-token" }),
      fetchImpl: mockFetch,
    });
    const afterFlush = await reloaded2.flush();
    assert.equal(afterFlush.pendingCount, 0);
    assert.ok(afterFlush.syncedConversations["conv-1"]);

    // Disabling sync stops pushes
    const disabled = reloaded2.setEnabled(false);
    assert.equal(disabled.enabled, false);
    sync.dispose();
    reloaded.dispose();
    reloaded2.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalAgentManager streams locally, relays to Cloud ONLY when viewers > 0, and honors remote cancel", async () => {
  const tmpDir = makeTmpDir();
  const projectDir = path.join(tmpDir, "my-project");
  fs.mkdirSync(projectDir, { recursive: true });

  // Verify parser + bwrap wrapper helpers
  const claudeLine = parseCliStreamLine(
    JSON.stringify({
      type: "assistant",
      session_id: "sess-abc",
      message: { content: [{ type: "text", text: "Hello from Claude" }] },
    }),
    "claude"
  );
  assert.equal(claudeLine?.contentDelta, "Hello from Claude");
  assert.equal(claudeLine?.externalSessionId, "sess-abc");

  const wrapped = wrapWithBubblewrap(projectDir, "claude", ["-p", "hi"], "claude");
  assert.equal(wrapped.command, "bwrap");
  assert.ok(wrapped.args.includes("--bind"));
  assert.ok(wrapped.args.includes(projectDir));

  // Verify local provider credential detection
  const fakeHome = path.join(tmpDir, "fake-home");
  fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
  assert.equal(isLocalProviderAuthenticated("claude", true, fakeHome, {}), false);
  assert.equal(isLocalProviderAuthenticated("codex", true, fakeHome, {}), false);
  assert.equal(isLocalProviderAuthenticated("opencode", true, fakeHome, {}), true);
  assert.equal(isLocalProviderAuthenticated("opencode", false, fakeHome, {}), false);
  fs.writeFileSync(path.join(fakeHome, ".claude", ".credentials.json"), '{"token":"ok"}');
  fs.writeFileSync(path.join(fakeHome, ".codex", "auth.json"), '{"token":"ok"}');
  assert.equal(isLocalProviderAuthenticated("claude", true, fakeHome, {}), true);
  assert.equal(isLocalProviderAuthenticated("codex", true, fakeHome, {}), true);

  // Ended / expired Claude OAuth credentials must NOT report as authenticated
  fs.writeFileSync(
    path.join(fakeHome, ".claude", ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "",
        refreshToken: "",
        expiresAt: 0,
        loginEnded: "time_limit",
      },
    }),
  );
  assert.equal(isLocalProviderAuthenticated("claude", true, fakeHome, {}), false);

  // Valid Claude OAuth credentials with active token report as authenticated
  fs.writeFileSync(
    path.join(fakeHome, ".claude", ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "sk-ant-oat-valid",
        refreshToken: "sk-ant-ort-valid",
        expiresAt: Date.now() + 3600_000,
      },
    }),
  );
  assert.equal(isLocalProviderAuthenticated("claude", true, fakeHome, {}), true);

  // Unified Antigravity OAuth token file is detected
  fs.mkdirSync(path.join(fakeHome, ".gemini", "antigravity-cli"), { recursive: true });
  assert.equal(isLocalProviderAuthenticated("antigravity", true, fakeHome, {}), false);
  fs.writeFileSync(path.join(fakeHome, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified"), "tok");
  assert.equal(isLocalProviderAuthenticated("antigravity", true, fakeHome, {}), true);

  // Verify Docker container login command & capabilities parser
  const dockerCmd = buildDockerLoginCommand("nr-local-dev", "codex login --device-auth");
  assert.equal(dockerCmd, "docker exec -it nr-local-dev sh -lc 'codex login --device-auth'");
  assert.throws(() => buildDockerLoginCommand("bad;name", "echo hi"), /Invalid managed Docker container name/);
  const parsedCaps = parseDockerCapabilitiesOutput("claude:1:1\ncodex:1:0\nopencode:0:0\nantigravity:1:1\n");
  assert.deepEqual(parsedCaps.get("claude"), { available: true, authenticated: true });
  assert.deepEqual(parsedCaps.get("codex"), { available: true, authenticated: false });
  assert.deepEqual(parsedCaps.get("opencode"), { available: false, authenticated: false });
  assert.deepEqual(parsedCaps.get("antigravity"), { available: true, authenticated: true });

  // Verify multi-turn Claude output is NOT overwritten by final `result`, and
  // Docker exec passes secret env var names without exposing values in cmdline args.
  const dockerSpawnArgs: string[][] = [];
  const multiTurnEvents: any[] = [];
  const multiEmitter = new EventEmitter();
  const multiStdout = new PassThrough();
  const multiStderr = new PassThrough();
  const dummySync = new CloudSyncManager({
    userDataDir: tmpDir,
    getCredentials: () => ({ apiUrl: "https://api.example.com", token: "super-secret-jwt" }),
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          viewers: 0,
          canceled: false,
          mcp_bridge_token: "signed-hmac-bridge-token",
          saved_context: "<saved_context>\n[{\"kind\":\"user\",\"content\":\"Uses uv\"}]\n</saved_context>",
          memory_allowed: true,
          mcp_instructions: "NeuronRunner workspace tools (via `neuronrunner` MCP server):",
        }),
        { status: 200 }
      )) as unknown as typeof fetch,
  });
  try {
    const dockerEnvs: NodeJS.ProcessEnv[] = [];
    const dockerManager = new LocalAgentManager({
      userDataDir: tmpDir,
      cloudSync: dummySync,
      getSyncCredentials: () => ({ apiUrl: "https://api.example.com", token: "super-secret-jwt" }),
      onStreamEvent: (ev) => multiTurnEvents.push(ev),
      whichImpl: async () => true,
      prepareDockerMcpImpl: async (_c, reqId) => ({
        scriptPath: "/tmp/nr-byos-mcp-server.py",
        tokenConfigPath: `/tmp/nr-mcp-tok-${reqId}.json`,
        claudeConfigPath: `/tmp/nr-mcp-cfg-${reqId}.json`,
        runnerCommand: "python3",
        runnerArgs: ["/tmp/nr-byos-mcp-server.py", "--config", `/tmp/nr-mcp-tok-${reqId}.json`],
        cleanupPaths: [`/tmp/nr-mcp-tok-${reqId}.json`, `/tmp/nr-mcp-cfg-${reqId}.json`],
        isDocker: true,
      }),
      spawnImpl: (_cmd, args, opts) => {
        dockerSpawnArgs.push(args);
        if (opts.env) dockerEnvs.push(opts.env);
        return {
          stdout: multiStdout,
          stderr: multiStderr,
          kill: () => true,
          on: (ev: string, fn: (...a: any[]) => void) => multiEmitter.on(ev, fn),
        };
      },
    });
    await dockerManager.startRun({
      prompt: "Multi turn",
      provider: "claude",
      target: { kind: "docker", containerName: "nr-local-dev" },
    });
    assert.equal(dockerSpawnArgs.length, 1);
    assert.ok(dockerSpawnArgs[0].includes("NR_MCP_BRIDGE_TOKEN"));
    assert.ok(!dockerSpawnArgs[0].some((a) => a.includes("super-secret-jwt")), "JWT must not appear in docker exec args");
    assert.ok(!dockerSpawnArgs[0].some((a) => a.includes("signed-hmac-bridge-token")), "HMAC token must not appear in docker exec args");
    assert.equal(dockerEnvs[0].NR_MCP_BRIDGE_TOKEN, "signed-hmac-bridge-token", "Must use HMAC bridge token, never raw JWT");
    assert.ok(dockerSpawnArgs[0].includes("--mcp-config"), "Claude inside Docker must receive --mcp-config");
    assert.ok(dockerSpawnArgs[0].some((a) => a.includes("<saved_context>")), "CLI prompt must include <saved_context>");

    multiStdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Turn 1" }] } }) + "\n");
    multiStdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Turn 2" }] } }) + "\n");
    multiStdout.write(JSON.stringify({ type: "result", result: "Turn 2" }) + "\n");
    multiEmitter.emit("close", 0);
    for (let i = 0; i < 40 && !multiTurnEvents.some((e) => e.type === "terminal"); i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const finalEv = multiTurnEvents.find((e) => e.type === "terminal");
    assert.ok(finalEv?.data?.request?.partial_content?.includes("Turn 1"));
    assert.ok(finalEv?.data?.request?.partial_content?.includes("Turn 2"));
  } finally {
    dummySync.dispose();
  }

  const apiCalls: Array<{ path: string; body: any }> = [];
  const mockFetch = (async (url: string | URL, init?: RequestInit) => {
    const pathname = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    apiCalls.push({ path: pathname, body });
    if (pathname === "/conversations/sync/start/") {
      return new Response(JSON.stringify({ ok: true, viewers: 0, canceled: false }), { status: 200 });
    }
    if (pathname === "/conversations/sync/delta/") {
      return new Response(JSON.stringify({ ok: true, viewers: 1, canceled: false }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;

  const cloudSync = new CloudSyncManager({
    userDataDir: tmpDir,
    getCredentials: () => ({ apiUrl: "https://api.example.com", token: "jwt-live" }),
    fetchImpl: mockFetch,
  });

  const localEvents: any[] = [];
  const procEmitter = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let killed = false;

  const manager = new LocalAgentManager({
    userDataDir: tmpDir,
    cloudSync,
    getSyncCredentials: () => ({ apiUrl: "https://api.example.com", token: "jwt-live" }),
    onStreamEvent: (ev) => localEvents.push(ev),
    whichImpl: async (cmd) => cmd === "claude",
    liveDeltaIntervalMs: 40,
    spawnImpl: () => ({
      stdout,
      stderr,
      kill: () => {
        killed = true;
        procEmitter.emit("close", 143);
        return true;
      },
      on: (event: string, listener: (...args: any[]) => void) => procEmitter.on(event, listener),
    }),
  });

  try {
    const started = await manager.startRun({
      prompt: "Fix unit tests",
      provider: "claude",
      target: { kind: "folder", folderPath: projectDir },
    });
    assert.equal(started.ok, true);
    assert.ok(started.requestId);

    // Emit local output while viewers == 0
    stdout.write(
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "Step 1 complete." }] },
      }) + "\n"
    );
    await new Promise((r) => setTimeout(r, 120));

    // Local UI got the delta immediately, but Cloud received ZERO delta pushes while viewers == 0!
    assert.ok(localEvents.some((e) => e.type === "delta" && e.data.content === "Step 1 complete."));
    assert.equal(
      apiCalls.filter((c) => c.path === "/conversations/sync/delta/").length,
      0,
      "Expected 0 Cloud delta calls when viewers == 0"
    );

    // Remote device opens the chat -> viewers becomes 1 -> immediate live delta push!
    manager.handleViewerCountChange(started.requestId!, 1);
    await new Promise((r) => setTimeout(r, 100));
    const deltaCalls = apiCalls.filter((c) => c.path === "/conversations/sync/delta/");
    assert.ok(deltaCalls.length >= 1, "Expected live delta push once viewers > 0");
    assert.equal(deltaCalls[0].body.content, "Step 1 complete.");

    // Remote device clicks Cancel -> local process is terminated and finish is synced!
    manager.handleRemoteCancel(started.requestId!);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(killed, true);
    assert.ok(localEvents.some((e) => e.type === "terminal" && e.status === "canceled"));
    await cloudSync.flush();
    assert.ok(apiCalls.some((c) => c.path === "/conversations/sync/finish/" && c.body.status === "canceled"));
  } finally {
    cloudSync.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AppUpdaterManager tracks update lifecycle and safely guards unpackaged builds", async () => {
  const devUpdater = new AppUpdaterManager({ currentVersion: "0.1.0", isPackaged: false, autoUpdaterImpl: null });
  const devStatus = await devUpdater.checkForUpdates();
  assert.equal(devStatus.autoUpdateSupported, false);
  assert.equal(devUpdater.quitAndInstall().ok, false);

  const emitter = new EventEmitter();
  let installed = false;
  const states: string[] = [];
  const prodUpdater = new AppUpdaterManager({
    currentVersion: "0.1.0",
    isPackaged: true,
    onStatusChanged: (st) => states.push(st.state),
    autoUpdaterImpl: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      on: (ev, fn) => emitter.on(ev, fn),
      checkForUpdates: async () => {
        emitter.emit("checking-for-update");
        emitter.emit("update-available", { version: "0.2.0" });
        emitter.emit("download-progress", { percent: 65 });
        emitter.emit("update-downloaded", { version: "0.2.0" });
      },
      downloadUpdate: async () => {},
      quitAndInstall: () => {
        installed = true;
      },
    },
  });
  prodUpdater.init();
  const res = await prodUpdater.checkForUpdates();
  assert.equal(res.state, "downloaded");
  assert.equal(res.availableVersion, "0.2.0");
  assert.ok(states.includes("downloading"));
  assert.equal(prodUpdater.quitAndInstall().ok, true);
  assert.equal(installed, true);
  prodUpdater.dispose();
});

test("OpenCode & Antigravity JSON stream parsing and credential-user-scope detection", () => {
  const ocText = parseCliStreamLine(
    JSON.stringify({ type: "text", sessionID: "ses_abc", part: { text: "Hello from OpenCode" } }),
    "opencode"
  );
  assert.equal(ocText?.contentDelta, "Hello from OpenCode");
  assert.equal(ocText?.externalSessionId, "ses_abc");

  const ocReasoning = parseCliStreamLine(
    JSON.stringify({ type: "reasoning", part: { text: "Thinking step" } }),
    "opencode"
  );
  assert.equal(ocReasoning?.thinkingDelta, "Thinking step");

  const ocTool = parseCliStreamLine(
    JSON.stringify({
      type: "tool_use",
      part: { id: "t1", tool: "bash", state: { status: "completed", input: { command: "ls" }, output: "ok" } },
    }),
    "opencode"
  );
  assert.equal(ocTool?.toolCall?.name, "bash");
  assert.equal(ocTool?.toolCall?.status, "completed");

  const agyDelta = parseCliStreamLine(
    JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "Hi" } }),
    "antigravity"
  );
  assert.equal(agyDelta?.contentDelta, "Hi");

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "nr-agy-cred-"));
  try {
    assert.equal(isLocalProviderAuthenticated("antigravity", true, tmpHome, {}), false);
    fs.mkdirSync(path.join(tmpHome, ".config", "antigravity"), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, ".config", "antigravity", "credential-user-scope"), "user@example.com\n");
    assert.equal(isLocalProviderAuthenticated("antigravity", true, tmpHome, {}), true);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("DockerInstaller reports actionable manual command when pkexec fails under AppImage/no_new_privs", async () => {
  const installer = new DockerInstaller({
    platform: "linux",
    username: "kaan",
    isRoot: false,
    sleep: async () => {},
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "version") return { ok: false, stdout: "", stderr: "Cannot connect to the Docker daemon" };
      if (cmd === "docker" && args[0] === "--version") return { ok: true, stdout: "Docker version 27.3.1", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("systemctl --user")) return { ok: false, stdout: "", stderr: "Failed to connect to bus" };
      if (cmd === "sudo" && args[0] === "-n") return { ok: false, stdout: "", stderr: "sudo: a password is required" };
      if (cmd === "which" && args[0] === "pkexec") return { ok: true, stdout: "/usr/bin/pkexec", stderr: "" };
      if (cmd === "pkexec") return { ok: false, stdout: "", stderr: "pkexec must be setuid root" };
      return { ok: false, stdout: "", stderr: "" };
    },
  });
  const res = await installer.startDockerDaemon();
  assert.equal(res.ok, false);
  assert.match(res.error || "", /sudo systemctl enable --now docker/);
  assert.doesNotMatch(res.error || "", /^pkexec must be setuid root$/);
});

test("Local MCP bridge URL rewriting, tool normalization, host config lifecycle, and stdio script", async () => {
  // URL rewriting for local Docker vs host vs cloud
  assert.equal(resolveBridgeUrlForTarget("http://localhost:8000", "docker"), "http://host.docker.internal:8000/tools/byos-mcp/");
  assert.equal(resolveBridgeUrlForTarget("http://127.0.0.1:8000/", "docker"), "http://host.docker.internal:8000/tools/byos-mcp/");
  assert.equal(resolveBridgeUrlForTarget("https://api.neuronrunner.com", "docker"), "https://api.neuronrunner.com/tools/byos-mcp/");
  assert.equal(resolveBridgeUrlForTarget("http://127.0.0.1:8000", "folder"), "http://127.0.0.1:8000/tools/byos-mcp/");

  // Tool name normalization
  assert.equal(normalizeLocalToolName("mcp__neuronrunner__memory_add"), "memory_add");
  assert.equal(normalizeLocalToolName("mcp__neuronrunner__mcp__linear__list_issues"), "mcp__linear__list_issues");
  assert.equal(normalizeLocalToolName("shell_exec"), "shell_exec");

  const parsedAgyTool = parseCliStreamLine(
    JSON.stringify({
      event: "step_update",
      step_update: { step_type: "tool", tool_name: "mcp__neuronrunner__memory_search", state: "DONE", tool_info: { output: "[]" } },
    }),
    "antigravity"
  );
  assert.equal(parsedAgyTool?.toolCall?.name, "memory_search");

  // Codex MCP args omit secrets
  const codex = buildProviderCliArgs("codex", "hi", undefined, {
    scriptPath: "/u/mcp/nr-mcp-bridge.cjs",
    tokenConfigPath: "/u/mcp/token-1.json",
    runnerCommand: "node",
    runnerArgs: ["/u/mcp/nr-mcp-bridge.cjs", "--config", "/u/mcp/token-1.json"],
    cleanupPaths: [],
  });
  assert.ok(codex.args.some((a) => a.includes("mcp_servers.neuronrunner.command=")));
  assert.ok(codex.args.some((a) => a.includes("token-1.json")));
  assert.ok(!codex.args.some((a) => a.includes("NR_MCP_BRIDGE_TOKEN")));

  // OpenCode uses --standalone when MCP bridge is active so it inherits per-run env
  const opencodeWithMcp = buildProviderCliArgs("opencode", "hi", undefined, {
    scriptPath: "/u/mcp/nr-mcp-bridge.cjs",
    tokenConfigPath: "/u/mcp/token-1.json",
    runnerCommand: "node",
    runnerArgs: ["/u/mcp/nr-mcp-bridge.cjs"],
    cleanupPaths: [],
  });
  assert.ok(opencodeWithMcp.args.includes("--standalone"));

  // Host run writes bwrap-safe config inside userDataDir, never leaks JWT, keeps synced prompt clean, and cleans up files
  const tmpDir = makeTmpDir();
  const projectDir = path.join(tmpDir, "proj");
  fs.mkdirSync(projectDir, { recursive: true });
  const observedAuths: Array<string | undefined> = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url !== "/tools/byos-mcp/") {
        res.writeHead(404);
        res.end();
        return;
      }
      observedAuths.push(req.headers.authorization);
      const parsed = JSON.parse(body || "{}");
      res.writeHead(200, { "Content-Type": "application/json" });
      if (parsed.action === "list") {
        res.end(JSON.stringify({ tools: [{ name: "memory_add", description: "Add", inputSchema: { type: "object" } }] }));
      } else {
        res.end(JSON.stringify({ result: { status: "ok" } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const bridgePort = (server.address() as AddressInfo).port;
  const syncPayloads: any[] = [];
  const cloudSync = new CloudSyncManager({
    userDataDir: tmpDir,
    getCredentials: () => ({ apiUrl: `http://127.0.0.1:${bridgePort}`, token: "raw-user-jwt" }),
    webSocketFactory: () => ({ addEventListener: () => {}, removeEventListener: () => {}, send: () => {}, close: () => {} }),
    fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
      syncPayloads.push(JSON.parse(String(init?.body || "{}")));
      return new Response(
        JSON.stringify({
          ok: true,
          viewers: 0,
          canceled: false,
          mcp_bridge_token: "signed-hmac-tok",
          saved_context: "<saved_context>remembered</saved_context>",
          memory_allowed: true,
          mcp_instructions: "Use memory_add for durable facts.",
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch,
  });

  const capturedArgs: string[] = [];
  const capturedEnvs: NodeJS.ProcessEnv[] = [];
  const procEmitter = new EventEmitter();
  const events: any[] = [];
  const manager = new LocalAgentManager({
    userDataDir: tmpDir,
    cloudSync,
    getSyncCredentials: () => ({ apiUrl: `http://127.0.0.1:${bridgePort}`, token: "raw-user-jwt" }),
    onStreamEvent: (ev) => events.push(ev),
    whichImpl: async (cmd) => cmd === "claude",
    spawnImpl: (_cmd, args, opts) => {
      capturedArgs.push(...args);
      if (opts.env) capturedEnvs.push(opts.env);
      return {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => true,
        on: (ev: string, fn: (...a: any[]) => void) => procEmitter.on(ev, fn),
      };
    },
  });

  try {
    const started = await manager.startRun({
      prompt: "Original user prompt",
      provider: "claude",
      target: { kind: "folder", folderPath: projectDir },
    });
    assert.equal(started.ok, true);
    assert.equal(capturedEnvs[0].NR_MCP_BRIDGE_TOKEN, "signed-hmac-tok");
    assert.notEqual(capturedEnvs[0].NR_MCP_BRIDGE_TOKEN, "raw-user-jwt");

    // Verify clean prompt went to Cloud sync while CLI received <saved_context>
    assert.equal(syncPayloads[0].content, "Original user prompt");
    const promptArg = capturedArgs[capturedArgs.indexOf("-p") + 1];
    assert.ok(promptArg.includes("<saved_context>remembered</saved_context>"));
    assert.ok(promptArg.includes("Use memory_add for durable facts."));

    // Verify MCP config lives inside userDataDir (bwrap-safe, not /tmp)
    const cfgIdx = capturedArgs.indexOf("--mcp-config");
    assert.ok(cfgIdx >= 0);
    const claudeCfgPath = capturedArgs[cfgIdx + 1];
    assert.ok(claudeCfgPath.startsWith(path.join(tmpDir, "mcp")));
    assert.ok(fs.existsSync(claudeCfgPath));

    // Verify LOCAL_MCP_BRIDGE_SCRIPT speaks stdio JSON-RPC end-to-end against HTTP bridge.
    // Use async spawn (not spawnSync) so the in-process HTTP bridge server can respond.
    const scriptPath = path.join(tmpDir, "mcp", "nr-mcp-bridge.cjs");
    const cfgJson = JSON.parse(fs.readFileSync(claudeCfgPath, "utf8"));
    const scriptArgs = cfgJson.mcpServers.neuronrunner.args as string[];
    const initMsg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const listMsg = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const runResult = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, scriptArgs, { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, 5000);
      child.stdout.on("data", (c) => (out += c.toString()));
      child.stderr.on("data", (c) => (err += c.toString()));
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ status: code, stdout: out, stderr: err });
      });
      child.stdin.write(`${initMsg}\n${listMsg}\n`);
      child.stdin.end();
    });
    assert.equal(runResult.status, 0, runResult.stderr);
    const replies = runResult.stdout.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(replies[0].result.serverInfo.name, "neuronrunner");
    assert.equal(replies[1].result.tools[0].name, "memory_add");
    assert.deepEqual(observedAuths, ["Bearer signed-hmac-tok"]);
    assert.ok(fs.existsSync(scriptPath));

    // Also verify framed LSP/MCP message when Content-Type precedes Content-Length
    const framedBody = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "initialize", params: {} });
    const framedPayload =
      `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(framedBody, "utf8")}\r\n\r\n${framedBody}`;
    const framedResult = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, scriptArgs, { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, 5000);
      child.stdout.on("data", (c) => (out += c.toString()));
      child.stderr.on("data", (c) => (err += c.toString()));
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ status: code, stdout: out, stderr: err });
      });
      child.stdin.write(framedPayload);
      child.stdin.end();
    });
    assert.equal(framedResult.status, 0, framedResult.stderr);
    const sep = framedResult.stdout.indexOf("\r\n\r\n");
    assert.ok(sep > 0, "Expected Content-Length framed reply");
    const framedReply = JSON.parse(framedResult.stdout.slice(sep + 4));
    assert.equal(framedReply.id, 9);
    assert.equal(framedReply.result.serverInfo.name, "neuronrunner");

    // Finalize run -> per-run secret & claude config files are deleted
    procEmitter.emit("close", 0);
    for (let i = 0; i < 40 && !events.some((e) => e.type === "terminal"); i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(fs.existsSync(claudeCfgPath), false);
    assert.equal(fs.existsSync(scriptArgs[2]), false);
    assert.ok(LOCAL_MCP_BRIDGE_SCRIPT.includes("NR_MCP_BRIDGE_TOKEN"));

    // Verify missing mcp_bridge_token never falls back to raw JWT
    const noTokSync = new CloudSyncManager({
      userDataDir: tmpDir,
      getCredentials: () => ({ apiUrl: `http://127.0.0.1:${bridgePort}`, token: "raw-user-jwt" }),
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: true, viewers: 0, canceled: false }), { status: 200 })) as unknown as typeof fetch,
    });
    const noTokEnvs: NodeJS.ProcessEnv[] = [];
    const noTokEmitter = new EventEmitter();
    const noTokManager = new LocalAgentManager({
      userDataDir: tmpDir,
      cloudSync: noTokSync,
      getSyncCredentials: () => ({ apiUrl: `http://127.0.0.1:${bridgePort}`, token: "raw-user-jwt" }),
      onStreamEvent: () => {},
      whichImpl: async (cmd) => cmd === "claude",
      spawnImpl: (_cmd, _args, opts) => {
        if (opts.env) noTokEnvs.push(opts.env);
        return {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: () => true,
          on: (ev: string, fn: (...a: any[]) => void) => noTokEmitter.on(ev, fn),
        };
      },
    });
    try {
      await noTokManager.startRun({
        prompt: "No bridge token",
        provider: "claude",
        target: { kind: "folder", folderPath: projectDir },
      });
      assert.equal(noTokEnvs[0].NR_MCP_BRIDGE_TOKEN, undefined);
      noTokEmitter.emit("close", 0);
      await new Promise((r) => setTimeout(r, 25));
    } finally {
      noTokSync.dispose();
    }
  } finally {
    cloudSync.dispose();
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalDockerRuntime detects GPU capabilities across platforms and safely falls back to CPU", async () => {
  // 1. macOS Docker always disables GPU passthrough
  const macRuntime = new LocalDockerRuntime({
    platform: "darwin",
    commandRunner: async () => ({ ok: true, stdout: "", stderr: "" }),
  });
  const macCap = await macRuntime.detectGpuCapability();
  assert.equal(macCap.supported, false);
  assert.equal(macCap.provider, "none");
  assert.deepEqual(buildDockerGpuArgs(macCap, "auto", "darwin"), { args: [], provider: null });
  assert.deepEqual(buildDockerGpuArgs({ supported: true, provider: "nvidia", label: "NVIDIA" }, "on", "darwin"), {
    args: [],
    provider: null,
  });

  // 2. Linux NVIDIA runtime -> passes --gpus all and labels container; gpuMode:"off" skips GPU flags
  const nvidiaRuns: string[][] = [];
  const nvidiaRuntime = new LocalDockerRuntime({
    platform: "linux",
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "version") return { ok: true, stdout: "27.4.0", stderr: "" };
      if (cmd === "docker" && args[0] === "info" && args.includes("{{json .Runtimes}}")) {
        return { ok: true, stdout: JSON.stringify({ runc: {}, nvidia: { path: "nvidia-container-runtime" } }), stderr: "" };
      }
      if (cmd === "nvidia-smi") return { ok: true, stdout: "NVIDIA GeForce RTX 4090", stderr: "" };
      if (cmd === "docker" && args[0] === "ps") return { ok: true, stdout: "", stderr: "" };
      if (cmd === "docker" && args[0] === "image") return { ok: false, stdout: "", stderr: "not found" };
      if (cmd === "docker" && args[0] === "run") {
        nvidiaRuns.push(args);
        return { ok: true, stdout: "deadbeef1234", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const nvCap = await nvidiaRuntime.detectGpuCapability();
  assert.equal(nvCap.supported, true);
  assert.equal(nvCap.provider, "nvidia");
  assert.match(nvCap.label, /RTX 4090/);

  const nvCreated = await nvidiaRuntime.createContainer({ name: "ml-box", gpuMode: "auto" });
  assert.equal(nvCreated.ok, true);
  assert.equal(nvCreated.container?.gpuEnabled, true);
  assert.equal(nvCreated.container?.gpuProvider, "nvidia");
  assert.equal(nvCreated.gpuWarning, undefined);
  assert.ok(nvidiaRuns[0].includes("--gpus"));
  assert.ok(nvidiaRuns[0].includes("all"));
  assert.ok(nvidiaRuns[0].includes("neuronrunner.gpu=true"));

  const cpuOnly = await nvidiaRuntime.createContainer({ name: "cpu-box", gpuMode: "off" });
  assert.equal(cpuOnly.ok, true);
  assert.equal(cpuOnly.container?.gpuEnabled, undefined);
  assert.ok(!nvidiaRuns[1].includes("--gpus"));

  // 3. Linux AMD ROCm (/dev/kfd + /dev/dri) -> passes --device /dev/kfd --device /dev/dri
  const amdRuns: string[][] = [];
  const amdRuntime = new LocalDockerRuntime({
    platform: "linux",
    fileExists: (p) => p === "/dev/kfd" || p === "/dev/dri",
    readDir: () => ["renderD128", "card0"],
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "version") return { ok: true, stdout: "27.4.0", stderr: "" };
      if (cmd === "docker" && args[0] === "info") return { ok: true, stdout: JSON.stringify({ runc: {} }), stderr: "" };
      if (cmd === "nvidia-smi") return { ok: false, stdout: "", stderr: "ENOENT" };
      if (cmd === "docker" && args[0] === "ps") return { ok: true, stdout: "", stderr: "" };
      if (cmd === "docker" && args[0] === "image") return { ok: false, stdout: "", stderr: "not found" };
      if (cmd === "docker" && args[0] === "run") {
        amdRuns.push(args);
        return { ok: true, stdout: "abcd1234", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });
  const amdCreated = await amdRuntime.createContainer({ name: "rocm-box" });
  assert.equal(amdCreated.ok, true);
  assert.equal(amdCreated.container?.gpuEnabled, true);
  assert.equal(amdCreated.container?.gpuProvider, "amd");
  assert.ok(amdRuns[0].includes("/dev/kfd"));
  assert.ok(amdRuns[0].includes("/dev/dri"));

  // 4. Graceful CPU fallback when GPU docker run fails with runtime/driver error
  const fallbackCalls: string[][] = [];
  let runAttempt = 0;
  const fallbackRuntime = new LocalDockerRuntime({
    platform: "win32",
    commandRunner: async (cmd, args) => {
      if (cmd === "docker") fallbackCalls.push(args);
      if (cmd === "docker" && args[0] === "version") return { ok: true, stdout: "27.4.0", stderr: "" };
      if (cmd === "docker" && args[0] === "info") return { ok: true, stdout: JSON.stringify({ runc: {} }), stderr: "" };
      if (cmd === "nvidia-smi") return { ok: true, stdout: "NVIDIA GeForce RTX 3080", stderr: "" };
      if (cmd === "docker" && args[0] === "ps") return { ok: true, stdout: "", stderr: "" };
      if (cmd === "docker" && args[0] === "image") return { ok: false, stdout: "", stderr: "not found" };
      if (cmd === "docker" && args[0] === "run") {
        runAttempt += 1;
        if (runAttempt === 1) {
          return {
            ok: false,
            stdout: "",
            stderr: 'docker: Error response from daemon: could not select device driver "nvidia" with capabilities: [[gpu]].',
          };
        }
        return { ok: true, stdout: "fallback999", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  assert.equal(
    isGpuDockerRunError('could not select device driver "nvidia" with capabilities: [[gpu]]'),
    true
  );
  assert.equal(
    isGpuDockerRunError("Unable to find image 'my-gpu-image:bad' locally"),
    false
  );

  // 5. Linux host with NVIDIA GPU + /dev/dri but missing nvidia-container-toolkit reports toolkit warning instead of /dev/dri
  const missingToolkitRuntime = new LocalDockerRuntime({
    platform: "linux",
    fileExists: (p) => p === "/dev/dri",
    readDir: () => ["renderD128", "card0"],
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "info") return { ok: true, stdout: JSON.stringify({ runc: {} }), stderr: "" };
      if (cmd === "nvidia-smi") return { ok: true, stdout: "NVIDIA GeForce RTX 4070", stderr: "" };
      return { ok: true, stdout: "", stderr: "" };
    },
  });
  const missingToolkitCap = await missingToolkitRuntime.detectGpuCapability();
  assert.equal(missingToolkitCap.supported, false);
  assert.equal(missingToolkitCap.provider, "nvidia");
  assert.match(missingToolkitCap.reason || "", /nvidia-container-toolkit/i);

  const fallbackRes = await fallbackRuntime.createContainer({ name: "wsl-box" });
  assert.equal(fallbackRes.ok, true);
  assert.equal(runAttempt, 2);
  assert.equal(fallbackRes.container?.gpuEnabled, undefined);
  assert.match(fallbackRes.gpuWarning || "", /CPU-only mode/i);
  assert.ok(fallbackCalls.some((a) => a[0] === "rm" && a[1] === "-f" && a[2] === "nr-local-wsl-box"));
});

test("OpenCode preserves the tool patch and Antigravity completion does not erase arguments", () => {
  const diff = "@@ -1 +1 @@\n-old\n+new";
  const edit = parseCliStreamLine(JSON.stringify({
    type: "tool_use", part: { id: "e", tool: "edit", state: {
      status: "completed", input: { filePath: "a.ts" }, metadata: { diff }, output: "ok",
    } },
  }), "opencode");
  assert.deepEqual(edit?.toolCall?.arguments, { filePath: "a.ts", diff });
  const done = parseCliStreamLine(JSON.stringify({ event: "step_update", step_update: {
    step_type: "tool", tool_name: "edit_file", state: "DONE", tool_id: "e", tool_info: { output: "ok" },
  } }), "antigravity");
  assert.equal(done?.toolCall?.arguments, undefined);
});

test("OpenCode uses the selected native model ID with or without MCP", () => {
  for (const [name, expected] of [
    ["nr-byos-opencode-opencode-deepseek-v4-1-flash-free", "opencode/deepseek-v4.1-flash-free"],
    ["nr-byos-opencode-opencode-big-pickle:latest", "opencode/big-pickle"],
    ["github-copilot/gpt-5.5", "github-copilot/gpt-5.5"],
    ["openrouter/vendor/model-v1.2:free", "openrouter/vendor/model-v1.2:free"],
  ]) {
    const cli = buildProviderCliArgs("opencode", "hello", undefined, null, name);
    assert.deepEqual(cli.args, ["run", "--format", "json", "--model", expected, "hello"]);
    const sandbox = buildProviderCliArgs("opencode", "hello", undefined, {
      scriptPath: "bridge.cjs", tokenConfigPath: "token.json", runnerCommand: "node", runnerArgs: ["bridge.cjs"], cleanupPaths: [],
    }, name, { sandboxed: true });
    assert.deepEqual(sandbox.args, ["run", "--format", "json", "--model", expected, "--standalone", "hello"]);
  }
  assert.deepEqual(buildProviderCliArgs("opencode", "hello").args, ["run", "--format", "json", "hello"]);
});

test("LocalAgentManager auto provider selection prefers OpenCode over Claude when both are ready", async () => {
  const tmpDir = makeTmpDir();
  const projectDir = path.join(tmpDir, "proj");
  fs.mkdirSync(projectDir, { recursive: true });
  const spawned: Array<{ cmd: string; args: string[] }> = [];
  const sync = new CloudSyncManager({
    userDataDir: tmpDir,
    getCredentials: () => null,
  });
  const emitter = new EventEmitter();
  const manager = new LocalAgentManager({
    userDataDir: tmpDir,
    cloudSync: sync,
    getSyncCredentials: () => null,
    onStreamEvent: () => {},
    whichImpl: async (cmd) => cmd === "claude" || cmd === "opencode",
    spawnImpl: (cmd, args) => {
      spawned.push({ cmd, args });
      return {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => true,
        on: (ev: string, fn: (...a: any[]) => void) => emitter.on(ev, fn),
      };
    },
  });
  try {
    const res = await manager.startRun({
      prompt: "Hello",
      provider: "auto",
      modelName: "nr-byos-opencode-opencode-big-pickle",
      target: { kind: "folder", folderPath: projectDir },
    });
    assert.equal(res.ok, true);
    assert.equal(res.provider, "opencode");
    assert.equal(spawned[0]?.cmd, "opencode");
    assert.equal(spawned[0].args[spawned[0].args.indexOf("--model") + 1], "opencode/big-pickle");
    emitter.emit("close", 0);
    const unresolved = await manager.startRun({
      prompt: "Hello", provider: "opencode", modelName: "ws-123-byos-opencode-truncated",
      target: { kind: "folder", folderPath: projectDir },
    });
    assert.equal(unresolved.ok, false);
    assert.equal(spawned.length, 1);
  } finally {
    sync.dispose();
  }
});

test("collectHostAgentCredentialFiles mirrors Antigravity unified/legacy OAuth tokens and includes credential-user-scope", () => {
  const fakeHome = makeTmpDir();
  const unifiedPath = path.join(fakeHome, ".neuronrunner", "docker-credentials", ".gemini", "antigravity-cli", "antigravity-oauth-token-unified");
  const scopePath = path.join(fakeHome, ".config", "antigravity", "credential-user-scope");
  fs.mkdirSync(path.dirname(unifiedPath), { recursive: true });
  fs.mkdirSync(path.dirname(scopePath), { recursive: true });
  fs.writeFileSync(unifiedPath, JSON.stringify({ auth_method: "consumer", unified: true }));
  fs.writeFileSync(scopePath, "user-scope\n");

  const entries = collectHostAgentCredentialFiles(fakeHome);
  const byRel = new Map(entries.map((e) => [e.relPath, e]));
  assert.equal(byRel.get(".config/antigravity/credential-user-scope")?.hostPath, scopePath);
  assert.equal(byRel.get(".gemini/antigravity-cli/antigravity-oauth-token-unified")?.hostPath, unifiedPath);
  assert.equal(byRel.get(".gemini/antigravity-cli/antigravity-oauth-token")?.hostPath, unifiedPath);
});

test("buildProviderCliArgs configures Antigravity stream-json, sandbox-scoped auto-permissions, model, and conversation resume", () => {
  const agySandboxed = buildProviderCliArgs(
    "antigravity",
    "Build simulation",
    "conv-123",
    null,
    "kaankutan-byos-antigravity-gemini-4-neon-high",
    { sandboxed: true }
  );
  assert.equal(agySandboxed.command, "agy");
  assert.ok(agySandboxed.args.includes("--output-format"));
  assert.ok(agySandboxed.args.includes("stream-json"));
  assert.ok(agySandboxed.args.includes("--dangerously-skip-permissions"));
  const modelIdx = agySandboxed.args.indexOf("--model");
  assert.ok(modelIdx >= 0);
  assert.equal(agySandboxed.args[modelIdx + 1], "gemini-4-neon-high");
  const convIdx = agySandboxed.args.indexOf("--conversation");
  assert.ok(convIdx >= 0);
  assert.equal(agySandboxed.args[convIdx + 1], "conv-123");

  const agyHost = buildProviderCliArgs(
    "antigravity",
    "Build simulation",
    undefined,
    null,
    "gemini-4-neon-high"
  );
  assert.ok(!agyHost.args.includes("--dangerously-skip-permissions"));
});

test("manual update checks retry errors and preserve in-flight or downloaded updates", async (t) => {
  const events = new EventEmitter();
  let calls = 0;
  const manager = new AppUpdaterManager({
    currentVersion: "0.2.7",
    isPackaged: true,
    autoUpdaterImpl: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      on: (event, listener) => events.on(event, listener),
      checkForUpdates: async () => {
        calls++;
        if (calls === 1) throw new Error("offline");
        if (calls === 2) events.emit("update-not-available");
        if (calls === 3) events.emit("update-available", { version: "0.2.8" });
      },
      downloadUpdate: async () => {},
      quitAndInstall: () => {},
    },
  });
  manager.init();
  t.after(() => manager.dispose());
  assert.equal((await manager.checkForUpdates()).error, "offline");
  const retry = manager.checkForUpdates();
  assert.equal((await retry).state, "up_to_date");
  assert.equal(manager.getStatus().error, undefined);
  await manager.checkForUpdates();
  assert.equal((await manager.checkForUpdates()).state, "available");
  events.emit("download-progress", { percent: 42 });
  assert.equal((await manager.checkForUpdates()).progressPercent, 42);
  events.emit("update-downloaded", { version: "0.2.8" });
  assert.equal((await manager.checkForUpdates()).state, "downloaded");
  assert.equal(calls, 3);
});

test("CloudSyncManager does not head-of-line block unrelated conversations on HTTP 500", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-outbox-500-"));
  const attempted: string[] = [];
  const mockFetch = (async (_url: string | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    attempted.push(body.request_uuid);
    if (body.request_uuid === "req-bad-1") {
      return new Response(JSON.stringify({ error: "Internal server error" }), { status: 500 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;

  const sync = new CloudSyncManager({
    userDataDir: tmpDir,
    getCredentials: () => ({ apiUrl: "https://api.example.com", token: "tok" }),
    fetchImpl: mockFetch,
  });

  try {
    // Queue: conv-bad has 2 items (item 1 fails 500, item 2 must wait behind it),
    // conv-good has 1 item that MUST still flush without being blocked by conv-bad.
    sync.enqueueRunFinish("conv-bad", "req-bad-1", { request_uuid: "req-bad-1", status: "completed" });
    sync.enqueueRunFinish("conv-bad", "req-bad-2", { request_uuid: "req-bad-2", status: "completed" });
    sync.enqueueRunFinish("conv-good", "req-good-1", { request_uuid: "req-good-1", status: "completed" });
    await sync.flush();

    assert.deepEqual(attempted, ["req-bad-1", "req-good-1"]);
    const status = sync.getStatus();
    assert.equal(status.pendingCount, 2);
    assert.ok(status.syncedConversations["conv-good"]);
    assert.equal(status.syncedConversations["conv-bad"], undefined);
  } finally {
    sync.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseCliStreamLine serializes object tool outputs for Antigravity instead of [object Object]", () => {
  const parsed = parseCliStreamLine(
    JSON.stringify({
      event: "step_update",
      step_update: {
        step_type: "tool",
        step_index: 6,
        tool_name: "call_mcp_tool",
        state: "DONE",
        tool_info: {
          parameters: { ToolName: "note_list" },
          output: { notes: ["a", "b"] },
        },
      },
    }),
    "antigravity"
  );
  assert.equal(parsed?.toolCall?.status, "completed");
  assert.equal(parsed?.toolCall?.result, JSON.stringify({ notes: ["a", "b"] }));
});

test("Local agents pass exact model IDs and resume only the matching checkout and parent", async t => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sync = new CloudSyncManager({ userDataDir: dir, getCredentials: () => null });
  sync.setEnabled(false);
  t.after(() => sync.dispose());
  for (const provider of ["codex", "antigravity", "claude", "opencode"] as const) {
    const codex = provider === "codex";
    const modelName = {codex: "gpt-5.4-mini", antigravity: "gemini-3.5-flash", claude: "claude-sonnet-4-6", opencode: "opencode/test"}[provider];
    const session = "session-" + provider;
    if (provider === "codex") {
      const old = process.env.CODEX_HOME;
      process.env.CODEX_HOME = dir;
      t.after(() => { if (old === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = old; });
      fs.writeFileSync(path.join(dir, "session_index.jsonl"), [
        { id: session, thread_name: "Test başlığı" }, { id: "another", thread_name: "Wrong conversation" },
      ].map(entry => JSON.stringify(entry)).join("\n"));
    }
    async function turn(parentMessageId?: string, folderPath = dir, conversationId = "one", failure = false, contextLimit = 128000) {
      const stdout = new PassThrough();
      const child = new EventEmitter();
      const args: string[] = [];
      let resolve!: (event: any) => void;
      const terminal = new Promise<any>(done => { resolve = done; });
      const manager = new LocalAgentManager({
        userDataDir: dir, cloudSync: sync, getSyncCredentials: () => null,
        whichImpl: async () => true,
        spawnImpl: (_cmd, argv) => {
          args.push(...argv);
          return { stdout, stderr: new PassThrough(), kill: () => true, on: child.on.bind(child) };
        },
        onStreamEvent: event => { if (event.type === "terminal") resolve(event); },
      });
      const start = await manager.startRun({
        provider, modelName, conversationId, parentMessageId, target: { kind: "local", folderPath },
        prompt: "hello", reasoningEffort: "high", contextLimit,
        history: { compacted: false, messages: [{ role: "user", content: "previous goal" }] },
      });
      assert.ok(start.ok, start.error);
      const emit = (object: object) => stdout.write(JSON.stringify(object) + "\n");
      if (provider === "opencode") {
        emit({ type: "text", part: { type: "text", sessionID: session, text: "hi" } });
        emit({ type: "step_finish", part: { tokens: { input: 800, output: 12, cache: { read: 300 } } } });
      } else if (provider === "claude") {
        emit({ type: "assistant", session_id: session, message: { content: [{ type: "text", text: "hi" }],
          usage: { input_tokens: 800, output_tokens: 12, cache_read_input_tokens: 300 } } });
      } else {
        emit(codex ? { type: "thread.started", thread_id: session } : { event: "init", init: { conversation_id: session } });
        if (failure) {
          emit(codex ? { type: "turn.failed", error: { message: "quota" } }
            : { event: "result", result: { status: "ERROR", error: { message: "quota" } } });
        } else if (codex) {
          emit({ type: "error", message: "reconnecting" });
          emit({ type: "item.completed", item: { type: "agent_message", text: "hi" } });
          emit({ type: "turn.completed" });
        } else {
          emit({ event: "result", result: { response: "hi" } });
        }
      }
      child.emit("close", 0);
      const event = await terminal;
      assert.equal(event.status, failure ? "failed" : "completed");
      if (failure) assert.equal(event.data.request.error_message, "quota");
      assert.equal(args[args.indexOf("--model") + 1], modelName);
      assert.ok(!args.some(arg => arg.startsWith("--dangerously")));
      if (codex) {
        assert.ok(args.includes("--skip-git-repo-check"));
        assert.ok(args.includes('model_reasoning_effort="high"'));
      }
      if (codex && !failure) {
        assert.equal(event.data.request.harnessTitle, parentMessageId ? undefined : "Test başlığı");
        assert.equal(event.data.request.provisionalTitle, parentMessageId ? undefined : "hello");
      }
      const usage = event.data.request.localContext;
      if (provider === "opencode" || provider === "claude") {
        assert.equal(usage.source, "provider_usage");
        assert.equal(usage.usedTokens, 1112);
      }
      return { args, id: event.data.assistant_message_uuid, usage };
    }
    const first = await turn();
    assert.ok(!first.args.includes(session));
    const next = await turn(first.id);
    assert.ok(next.args.includes({ codex: "resume", antigravity: "--conversation", claude: "--resume", opencode: "--session" }[provider]));
    assert.ok(!next.args.join(" ").includes("previous goal"));
    assert.ok(next.usage.resumed);
    assert.ok(next.args.includes(session));
    const other = path.join(dir, provider);
    fs.mkdirSync(other);
    assert.ok(!(await turn(next.id, other)).args.includes(session));
    assert.ok(!(await turn(next.id, dir, "other")).args.includes(session));
    if (provider === "claude" || provider === "opencode") {
      const compact = await turn(next.id, dir, "one", false, 1200);
      assert.ok(compact.usage.compacted && !compact.usage.resumed);
      assert.ok(compact.args.join(" ").includes("previous goal"));
    } else {
      await turn(undefined, dir, "failed", true);
    }
    const branch = await turn(first.id);
    assert.ok(!branch.args.includes(session));
    assert.ok(branch.args.join(" ").includes("previous goal"));
  }
  assert.equal(parseCliStreamLine('{"event":"error","error":{"message":"offline"}}', "antigravity")?.failure, "offline");
});

test("handoff keeps the goal and newest text within the UTF-8 budget", async () => {
  const { handoff } = await import("../src/main/local-agent/context");
  const result = handoff({ compacted: false, messages: [
    { role: "user", content: "original goal" },
    { role: "assistant", content: "omitted".repeat(1000) },
    { role: "user", content: "🧪".repeat(10000) + "latest request" },
  ] }, 1024);
  assert.ok(result.compacted);
  assert.ok(Buffer.byteLength(result.text) <= 1024);
  assert.match(result.text, /original goal/);
  assert.match(result.text, /latest request/);
  assert.ok(!result.text.includes("�"));
});

test("CLI errors cannot promote a broken session to a completed checkpoint", () => {
  assert.equal(parseCliStreamLine('{"type":"error","error":{"data":{"message":"missing session"}}}', "opencode")?.failure, "missing session");
  assert.equal(parseCliStreamLine('{"type":"result","is_error":true,"result":"offline"}', "claude")?.failure, "offline");
});
