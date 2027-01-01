import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { LocalWorkspaceFs, parseDockerFsUri } from "../src/main/local-workspace/local-fs";
import { LocalWorkspaceGit } from "../src/main/local-workspace/local-git";
import {
  parseEslintJsonOutput,
  parseRuffJsonOutput,
  parseShellcheckJsonOutput,
  parseTscOutput,
} from "../src/main/local-workspace/local-linter";
import { LocalTerminalManager } from "../src/main/local-workspace/local-terminal";
import {
  captureContainerAgentCredentials,
  collectHostAgentCredentialFiles,
  getLocalDockerCredentialCacheDir,
  injectHostCredentialsIntoContainer,
  LocalDockerRuntime,
  parseDockerByteSize,
} from "../src/main/local-runtime/docker-runtime";
import { isAllowedOAuthPopupNavigation, isOAuthPopupRequest } from "../src/main/window-manager";

test("LocalWorkspaceFs lists, reads, writes, renames, deletes, and protects root/home", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-local-fs-"));
  const fsSvc = new LocalWorkspaceFs();
  try {
    const fileA = path.join(tmpDir, "hello.txt");
    const created = await fsSvc.create(fileA, false);
    assert.equal(created.ok, true);

    const written = await fsSvc.write(fileA, "hello world\n");
    assert.equal(written.ok, true);

    const read = await fsSvc.read(fileA);
    assert.equal(read.ok, true);
    assert.equal(read.isBinary, false);
    assert.equal(read.content, "hello world\n");

    const binPath = path.join(tmpDir, "tiny.png");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    const binWrite = await fsSvc.writeBase64(binPath, pngBytes.toString("base64"));
    assert.equal(binWrite.ok, true);
    const binRead = await fsSvc.readBase64(binPath);
    assert.equal(binRead.ok, true);
    assert.equal(binRead.mimeType, "image/png");
    assert.equal(binRead.base64, pngBytes.toString("base64"));

    // Symlink pointing to home directory must also be refused by remove()
    const homeLink = path.join(tmpDir, "link-to-home");
    fs.symlinkSync(os.homedir(), homeLink);
    const symlinkGuard = await fsSvc.remove(homeLink);
    assert.equal(symlinkGuard.ok, false);
    fs.unlinkSync(homeLink);

    const listed = await fsSvc.list(tmpDir);
    assert.equal(listed.ok, true);
    assert.ok(listed.files.some((f) => f.path.endsWith("/hello.txt") && f.uuid.startsWith("local:")));

    const fileB = path.join(tmpDir, "renamed.txt");
    const renamed = await fsSvc.rename(fileA, fileB);
    assert.equal(renamed.ok, true);
    assert.equal(fs.existsSync(fileB), true);

    const removed = await fsSvc.remove(fileB);
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(fileB), false);

    // Must refuse deleting home directory or root
    const homeGuard = await fsSvc.remove(os.homedir());
    assert.equal(homeGuard.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalWorkspaceGit discovers repo, inspects status/diff, stages, commits, and switches branches", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-local-git-"));
  const gitSvc = new LocalWorkspaceGit();
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: tmpDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmpDir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, "README.md"), "# Local Repo\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: tmpDir });

    // Unborn repo (before initial commit) must still render diff for mode="all"
    const unbornDiff = await gitSvc.getFileDiff(tmpDir, "README.md", "all");
    assert.match(unbornDiff.diff, /\+# Local Repo/);

    execFileSync("git", ["commit", "-m", "initial commit"], { cwd: tmpDir });

    const discovered = await gitSvc.discoverRepositories(tmpDir);
    assert.equal(discovered.repositories.length, 1);
    assert.equal(discovered.repositories[0].name, path.basename(tmpDir));

    // Modify tracked file and add untracked file
    fs.writeFileSync(path.join(tmpDir, "README.md"), "# Local Repo\nUpdated\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "notes.txt"), "brand new\n", "utf8");

    const status = await gitSvc.getStatus(tmpDir);
    assert.equal(status.branch, "main");
    assert.equal(status.files.length, 2);

    const diffTracked = await gitSvc.getFileDiff(tmpDir, "README.md", "unstaged");
    assert.match(diffTracked.diff, /\+Updated/);

    const diffUntracked = await gitSvc.getFileDiff(tmpDir, "notes.txt", "unstaged");
    assert.match(diffUntracked.diff, /\+brand new/);

    const staged = await gitSvc.stage(tmpDir, { files: ["README.md"] });
    assert.equal(staged.files.find((f) => f.path === "README.md")?.staged, true);

    const committed = await gitSvc.commit(tmpDir, { message: "update readme", staged_only: true });
    assert.equal(committed.history[0].subject, "update readme");
    assert.equal(committed.files.length, 1);

    const switched = await gitSvc.switchBranch(tmpDir, { branch: "feat/local", create: true });
    assert.equal(switched.branch, "feat/local");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalTerminalManager spawns interactive PTY in cwd, streams output, resizes, and closes cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-local-term-"));
  let output = "";
  const termMgr = new LocalTerminalManager((ev) => {
    if (ev.type === "data" && ev.data) output += ev.data;
  });
  try {
    const started = termMgr.create({ sessionId: "t1", cwd: tmpDir, cols: 80, rows: 24 });
    assert.equal(started.ok, true);
    termMgr.resize("t1", 100, 30);
    termMgr.write("t1", "printf 'NR_CWD=%s\\n' \"$(pwd)\"\n");

    const expectedMarker = `NR_CWD=${tmpDir}`;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !output.includes(expectedMarker)) {
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(output.includes(expectedMarker), `Expected PTY output to contain ${expectedMarker}, got: ${output}`);
  } finally {
    termMgr.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseDockerFsUri validates managed container URIs and rejects unmanaged ones", () => {
  const parsed = parseDockerFsUri("docker://nr-local-dev/workspace/src/app.ts");
  assert.deepEqual(parsed, {
    containerName: "nr-local-dev",
    innerPath: "/workspace/src/app.ts",
    uri: "docker://nr-local-dev/workspace/src/app.ts",
  });
  assert.equal(parseDockerFsUri("/home/user/project"), null);
  assert.throws(() => parseDockerFsUri("docker://unmanaged-container/workspace"));
});

test("LocalTerminalManager rejects unmanaged Docker container names", () => {
  const termMgr = new LocalTerminalManager(() => {});
  const res = termMgr.create({ sessionId: "t-docker", containerName: "evil-container" });
  assert.equal(res.ok, false);
  assert.match(res.error || "", /unmanaged container/i);
});

test("LocalDockerRuntime renameContainer and getDesktopUrl work with mocked docker CLI", async () => {
  let renamed = false;
  const runtime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      if (args[0] === "version") return { ok: true, stdout: "27.0.0", stderr: "" };
      if (args[0] === "ps" && args.includes("label=neuronrunner.desktop=true")) {
        const name = renamed ? "nr-local-backend" : "nr-local-old";
        const display = renamed ? "Backend" : "Old";
        return {
          ok: true,
          stdout: `abc123def456\t${name}\tneuronrunner-sandbox:latest\tUp 5m\trunning\t127.0.0.1:49152->6080/tcp\t2026-01-01\t${display}\t\t\t`,
          stderr: "",
        };
      }
      if (args[0] === "ps") return { ok: true, stdout: "", stderr: "" };
      if (args[0] === "rename") {
        assert.deepEqual(args, ["rename", "nr-local-old", "nr-local-backend"]);
        renamed = true;
        return { ok: true, stdout: "", stderr: "" };
      }
      if (args[0] === "port") {
        return { ok: true, stdout: "127.0.0.1:49152", stderr: "" };
      }
      if (args[0] === "exec") {
        return { ok: true, stdout: "", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const renameRes = await runtime.renameContainer("nr-local-old", "Backend");
  assert.equal(renameRes.ok, true);
  assert.equal(renameRes.container?.containerName, "nr-local-backend");
  assert.equal(renameRes.container?.name, "Backend");

  const desktopRes = await runtime.getDesktopUrl("nr-local-backend");
  assert.equal(desktopRes.ok, true);
  assert.equal(desktopRes.url, "http://127.0.0.1:49152/vnc.html?autoconnect=true&resize=scale");
});

test("LocalDockerRuntime getDesktopUrl returns error when desktop services are unavailable", async () => {
  const runtime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      if (args[0] === "version") return { ok: true, stdout: "27.0.0", stderr: "" };
      if (args[0] === "port") return { ok: true, stdout: "127.0.0.1:49152", stderr: "" };
      if (args[0] === "exec") return { ok: false, stdout: "", stderr: "exit 42" };
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const res = await runtime.getDesktopUrl("nr-local-slim");
  assert.equal(res.ok, false);
  assert.match(res.error || "", /not installed/i);
});

test("LocalDockerRuntime getDesktopUrl installs desktop packages on demand and retries start", async () => {
  const execCalls: string[][] = [];
  const runtime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      if (args[0] === "version") return { ok: true, stdout: "27.0.0", stderr: "" };
      if (args[0] === "port") return { ok: true, stdout: "127.0.0.1:50123", stderr: "" };
      if (args[0] === "exec") {
        execCalls.push(args);
        // First exec (startScript) fails because desktop packages are missing
        if (execCalls.length === 1) return { ok: false, stdout: "", stderr: "exit 42" };
        // Second exec (installScript as root) succeeds
        if (execCalls.length === 2) return { ok: true, stdout: "", stderr: "" };
        // Third exec (retry startScript) succeeds
        return { ok: true, stdout: "", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const res = await runtime.getDesktopUrl("nr-local-slim");
  assert.equal(res.ok, true);
  assert.equal(res.url, "http://127.0.0.1:50123/vnc.html?autoconnect=true&resize=scale");
  assert.equal(execCalls.length, 3);
  assert.equal(execCalls[1][1], "-u");
  assert.equal(execCalls[1][2], "0");
  assert.equal(execCalls[1][3], "nr-local-slim");
  assert.match(execCalls[1][6], /apt-get install/);
});

test("LocalWorkspaceFs rename rejects mixed docker/host and cross-container moves", async () => {
  const fsSvc = new LocalWorkspaceFs();
  const mixed1 = await fsSvc.rename("docker://nr-local-a/workspace/a.txt", "/tmp/a.txt");
  assert.equal(mixed1.ok, false);
  assert.match(mixed1.error || "", /between host and container/i);

  const mixed2 = await fsSvc.rename("/tmp/a.txt", "docker://nr-local-a/workspace/a.txt");
  assert.equal(mixed2.ok, false);
  assert.match(mixed2.error || "", /between host and container/i);

  const cross = await fsSvc.rename(
    "docker://nr-local-a/workspace/a.txt",
    "docker://nr-local-b/workspace/a.txt",
  );
  assert.equal(cross.ok, false);
  assert.match(cross.error || "", /different containers/i);
});

test("parseDockerByteSize converts binary and decimal docker stats units", () => {
  assert.equal(parseDockerByteSize("512MiB"), 512 * 1024 ** 2);
  assert.equal(parseDockerByteSize("1.5GiB"), 1.5 * 1024 ** 3);
  assert.equal(parseDockerByteSize("250MB"), 250 * 1000 ** 2);
  assert.equal(parseDockerByteSize("1024B"), 1024);
  assert.equal(parseDockerByteSize("100kB"), 100 * 1000);
  assert.equal(parseDockerByteSize("bad"), 0);
});

test("LocalDockerRuntime getMetrics returns host and docker CPU/RAM/Disk metrics", async () => {
  const hostRuntime = new LocalDockerRuntime({ sleep: async () => {} });
  const hostMetrics = await hostRuntime.getMetrics({ kind: "local" });
  assert.equal(hostMetrics.ok, true);
  assert.equal(hostMetrics.source, "host");
  assert.ok(hostMetrics.cpuCount >= 1);
  assert.ok(hostMetrics.memoryTotalBytes > 0);
  assert.ok(hostMetrics.diskTotalBytes > 0);
  assert.ok(hostMetrics.cpuPercent >= 0 && hostMetrics.cpuPercent <= 100);
  assert.ok(hostMetrics.memoryPercent >= 0 && hostMetrics.memoryPercent <= 100);
  assert.ok(hostMetrics.diskPercent >= 0 && hostMetrics.diskPercent <= 100);

  const dockerRuntime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      if (args[0] === "stats") {
        return { ok: true, stdout: "150.00%\t512MiB / 4GiB\t12.50%", stderr: "" };
      }
      if (args[0] === "exec") {
        return {
          ok: true,
          stdout: [
            "Filesystem     1024-blocks     Used Available Capacity Mounted on",
            "overlay          20971520  5242880  15728640      25% /workspace",
            "---NR_SPLIT---",
            "4",
          ].join("\n"),
          stderr: "",
        };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const dockerMetrics = await dockerRuntime.getMetrics({ kind: "docker", containerName: "nr-local-dev" });
  assert.equal(dockerMetrics.ok, true);
  assert.equal(dockerMetrics.source, "docker");
  assert.equal(dockerMetrics.cpuPercent, 37.5);
  assert.equal(dockerMetrics.cpuCount, 4);
  assert.equal(dockerMetrics.memoryUsedBytes, 512 * 1024 ** 2);
  assert.equal(dockerMetrics.memoryTotalBytes, 4 * 1024 ** 3);
  assert.equal(dockerMetrics.memoryPercent, 12.5);
  assert.equal(dockerMetrics.diskUsedBytes, 5242880 * 1024);
  assert.equal(dockerMetrics.diskTotalBytes, 20971520 * 1024);
  assert.equal(dockerMetrics.diskPercent, 25);

  const stoppedRuntime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      if (args[0] === "stats") {
        return { ok: true, stdout: "0.00%\t0B / 0B\t0.00%", stderr: "" };
      }
      if (args[0] === "exec") {
        return { ok: false, stdout: "", stderr: "Container is not running" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });
  const stoppedMetrics = await stoppedRuntime.getMetrics({ kind: "docker", containerName: "nr-local-stopped" });
  assert.equal(stoppedMetrics.ok, false);
  assert.equal(stoppedMetrics.source, "docker");
  assert.match(stoppedMetrics.error || "", /not running/i);

  const rejected = await dockerRuntime.getMetrics({ kind: "docker", containerName: "evil-container" });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.source, "docker");
});

test("LocalWorkspaceGit initRepository creates empty git repo and guards unsafe targets", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nr-local-init-"));
  const gitSvc = new LocalWorkspaceGit();
  try {
    const target = path.join(tmpRoot, "brand-new-app");
    const created = await gitSvc.initRepository(target, { defaultBranch: "main" });
    assert.equal(created.name, "brand-new-app");
    assert.equal(created.branch, "main");
    assert.equal(fs.existsSync(path.join(target, ".git")), true);

    // Re-initializing an existing git repo must be rejected with clear guidance
    await assert.rejects(
      () => gitSvc.initRepository(target),
      /already a Git repository/i,
    );

    // Unsafe clone URLs (flag injection or file://) must be rejected before spawning git
    await assert.rejects(
      () => gitSvc.cloneRepository({ url: "--upload-pack=evil", path: path.join(tmpRoot, "bad") }),
      /Invalid repository URL/i,
    );
    await assert.rejects(
      () => gitSvc.cloneRepository({ url: "file:///etc/passwd", path: path.join(tmpRoot, "bad2") }),
      /Only HTTPS or SSH/i,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("LocalDockerRuntime getDesktopUrl auto-starts stopped container and launches XFCE desktop supervisor", async () => {
  const calls: string[][] = [];
  let running = false;
  const runtime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      calls.push(args);
      if (args[0] === "version") return { ok: true, stdout: "27.0.0", stderr: "" };
      if (args[0] === "inspect") return { ok: true, stdout: running ? "true" : "false", stderr: "" };
      if (args[0] === "start") {
        running = true;
        return { ok: true, stdout: "nr-local-box", stderr: "" };
      }
      if (args[0] === "port") {
        assert.equal(running, true, "container must be started before reading mapped port");
        return { ok: true, stdout: "127.0.0.1:52345", stderr: "" };
      }
      if (args[0] === "exec") {
        const script = args[args.length - 1] || "";
        assert.match(script, /neuronrunner-desktop\.py --ensure/);
        assert.match(script, /start-desktop\.sh/);
        return { ok: true, stdout: "", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const res = await runtime.getDesktopUrl("nr-local-box");
  assert.equal(res.ok, true);
  assert.equal(res.url, "http://127.0.0.1:52345/vnc.html?autoconnect=true&resize=scale");
  assert.ok(calls.some((c) => c[0] === "start" && c[1] === "nr-local-box"));
});

test("LocalDockerRuntime detects Docker installed on disk as daemon_stopped instead of not_installed", async () => {
  let started = false;
  const runtime = new LocalDockerRuntime({
    platform: "darwin",
    sleep: async () => {},
    fileExists: (p) => p === "/Applications/Docker.app",
    commandRunner: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "version") {
        return started
          ? { ok: true, stdout: "27.3.0", stderr: "" }
          : { ok: false, stdout: "", stderr: "spawn docker ENOENT" };
      }
      if (cmd === "docker" && args[0] === "--version") {
        return { ok: false, stdout: "", stderr: "spawn docker ENOENT" };
      }
      if (cmd === "test") return { ok: false, stdout: "", stderr: "" };
      if (cmd === "open" && args[1] === "Docker") {
        started = true;
        return { ok: true, stdout: "", stderr: "" };
      }
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const status = await runtime.getStatus();
  assert.equal(status.dockerAvailable, false);
  assert.equal(status.dockerCliInstalled, true);
  assert.equal(status.dockerInstallState, "daemon_stopped");

  // Even calling installDocker when already installed must start the daemon instead of running brew/dmg installer
  const res = await runtime.installDocker();
  assert.equal(res.ok, true);
  assert.equal(res.status?.dockerAvailable, true);
});

test("LocalDockerRuntime getDesktopUrl opens loopback bridge for legacy containers without published port 6080", async () => {
  const runtime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      if (args[0] === "version") return { ok: true, stdout: "27.0.0", stderr: "" };
      if (args[0] === "inspect") return { ok: true, stdout: "true", stderr: "" };
      if (args[0] === "exec") return { ok: true, stdout: "", stderr: "" };
      if (args[0] === "port") return { ok: false, stdout: "", stderr: "" };
      if (args[0] === "stop") return { ok: true, stdout: "", stderr: "" };
      if (args[0] === "ps") return { ok: true, stdout: "", stderr: "" };
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  try {
    const first = await runtime.getDesktopUrl("nr-local-legacy");
    assert.equal(first.ok, true);
    assert.match(first.url || "", /^http:\/\/127\.0\.0\.1:\d+\/vnc\.html\?autoconnect=true&resize=scale$/);

    // Second call reuses the same loopback bridge port
    const second = await runtime.getDesktopUrl("nr-local-legacy");
    assert.equal(second.ok, true);
    assert.equal(second.url, first.url);

    // Stopping container closes the loopback bridge cleanly
    await runtime.stopContainer("nr-local-legacy");
  } finally {
    runtime.dispose();
  }
});

test("LocalWorkspaceGit cloneRepository fetches connected OAuth credentials and never leaks tokens in errors", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nr-local-clone-auth-"));
  const fetchCalls: Array<{ url: string; auth: string | null; body: any }> = [];
  const gitSvc = new LocalWorkspaceGit({
    getSyncCredentials: () => ({ apiUrl: "https://api.example.test", token: "nr-session-jwt" }),
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      fetchCalls.push({
        url: String(url),
        auth: headers.get("authorization"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({ connected: true, username: "x-access-token", token: "gho_super_secret_token_123" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch,
  });

  try {
    // Point at a non-existent repo URL so git clone fails quickly after requesting credentials
    let caughtError = "";
    try {
      await gitSvc.cloneRepository({
        url: "https://github.com/neuronrunner-nonexistent-org-xyz/nonexistent-repo-xyz.git",
        path: path.join(tmpRoot, "repo"),
        provider: "github",
      });
    } catch (err: any) {
      caughtError = String(err?.message || "");
    }
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://api.example.test/sandbox/git/local-clone-credentials/");
    assert.equal(fetchCalls[0].auth, "Bearer nr-session-jwt");
    assert.deepEqual(fetchCalls[0].body, {
      provider: "github",
      repo_url: "https://github.com/neuronrunner-nonexistent-org-xyz/nonexistent-repo-xyz.git",
    });
    assert.ok(!caughtError.includes("gho_super_secret_token_123"), "token must never appear in error output");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("WindowManager OAuth popup helpers allow only named OAuth frames and safe HTTPS/loopback navigations", () => {
  assert.equal(isOAuthPopupRequest("about:blank", "neuronrunner_mcp_oauth"), true);
  assert.equal(isOAuthPopupRequest("about:blank", "neuronrunner_github_connection"), true);
  assert.equal(isOAuthPopupRequest("about:blank", "neuronrunner_gitlab_connection"), true);
  assert.equal(isOAuthPopupRequest("about:blank", "random_frame"), false);
  assert.equal(isOAuthPopupRequest("file:///etc/passwd", "neuronrunner_mcp_oauth"), false);

  assert.equal(isAllowedOAuthPopupNavigation("about:blank", "http://127.0.0.1:41937"), true);
  assert.equal(isAllowedOAuthPopupNavigation("https://github.com/login/oauth/authorize", "http://127.0.0.1:41937"), true);
  assert.equal(isAllowedOAuthPopupNavigation("http://127.0.0.1:41937/integrations/oauth/callback", "http://127.0.0.1:41937"), true);
  assert.equal(isAllowedOAuthPopupNavigation("file:///etc/passwd", "http://127.0.0.1:41937"), false);
  assert.equal(isAllowedOAuthPopupNavigation("javascript:alert(1)", "http://127.0.0.1:41937"), false);
});

test("local-linter parsers normalize ESLint, tsc, Ruff, and ShellCheck outputs", () => {
  const eslintOut = JSON.stringify([
    {
      filePath: "/repo/src/app.ts",
      messages: [
        { line: 4, column: 7, endLine: 4, endColumn: 12, severity: 2, message: "Unused var", ruleId: "no-unused-vars" },
        { line: 9, column: 1, severity: 1, message: "Prefer const", ruleId: "prefer-const" },
      ],
    },
  ]);
  const eslintDiags = parseEslintJsonOutput(eslintOut);
  assert.equal(eslintDiags.length, 2);
  assert.equal(eslintDiags[0].severity, "error");
  assert.equal(eslintDiags[0].code, "no-unused-vars");
  assert.equal(eslintDiags[1].severity, "warning");

  const tscOut = [
    "src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    "src/other.ts(3,1): error TS2304: Cannot find name 'foo'.",
  ].join("\n");
  const tscDiags = parseTscOutput(tscOut, "/repo/src/app.ts", "/repo");
  assert.equal(tscDiags.length, 1);
  assert.equal(tscDiags[0].startLine, 12);
  assert.equal(tscDiags[0].code, "TS2322");

  const ruffOut = JSON.stringify([
    { code: "F401", message: "`os` imported but unused", location: { row: 1, column: 8 }, end_location: { row: 1, column: 10 } },
    { code: "E999", message: "SyntaxError: invalid syntax", location: { row: 5, column: 1 }, end_location: { row: 5, column: 3 } },
  ]);
  const ruffDiags = parseRuffJsonOutput(ruffOut);
  assert.equal(ruffDiags.length, 2);
  assert.equal(ruffDiags[0].severity, "warning");
  assert.equal(ruffDiags[1].severity, "error");

  const scOut = JSON.stringify([
    { line: 3, column: 5, endLine: 3, endColumn: 9, level: "warning", code: 2086, message: "Double quote to prevent globbing." },
  ]);
  const scDiags = parseShellcheckJsonOutput(scOut);
  assert.equal(scDiags.length, 1);
  assert.equal(scDiags[0].code, "SC2086");
});

test("LocalWorkspaceGit getFileHeadAndDiff returns HEAD content for modified and untracked files", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-git-head-"));
  const gitSvc = new LocalWorkspaceGit();
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: tmpDir });
    execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: tmpDir });
    execFileSync("git", ["config", "user.name", "Dev"], { cwd: tmpDir });

    const tracked = path.join(tmpDir, "index.ts");
    fs.writeFileSync(tracked, "export const a = 1;\nexport const b = 2;\n");
    execFileSync("git", ["add", "index.ts"], { cwd: tmpDir });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: tmpDir });

    // Modify tracked file
    fs.writeFileSync(tracked, "export const a = 1;\nexport const b = 99;\nexport const c = 3;\n");
    const modRes = await gitSvc.getFileHeadAndDiff(tracked);
    assert.equal(modRes.isGitRepo, true);
    assert.equal(modRes.isUntracked, false);
    assert.equal(modRes.originalContent, "export const a = 1;\nexport const b = 2;\n");
    assert.match(modRes.diff, /\+export const b = 99;/);

    // Untracked file
    const untracked = path.join(tmpDir, "new.ts");
    fs.writeFileSync(untracked, "export const hello = true;\n");
    const untrackedRes = await gitSvc.getFileHeadAndDiff(untracked);
    assert.equal(untrackedRes.isGitRepo, true);
    assert.equal(untrackedRes.isUntracked, true);
    assert.equal(untrackedRes.originalContent, "");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LocalDockerRuntime resizeDesktop validates bounds and runs xrandr inside managed containers", async () => {
  const execCalls: string[][] = [];
  const runtime = new LocalDockerRuntime({
    commandRunner: async (_cmd, args) => {
      execCalls.push(args);
      return { ok: true, stdout: "", stderr: "" };
    },
  });

  const badName = await runtime.resizeDesktop("unmanaged-box", 1280, 960);
  assert.equal(badName.ok, false);

  const badBounds = await runtime.resizeDesktop("nr-local-dev", 100, 100);
  assert.equal(badBounds.ok, false);

  const panelRes = await runtime.resizeDesktop("nr-local-dev", 1280, 960);
  assert.equal(panelRes.ok, true);
  assert.equal(panelRes.width, 1280);
  assert.equal(panelRes.height, 960);
  assert.match(execCalls[0].join(" "), /xrandr.*1280x960/);

  const fullRes = await runtime.resizeDesktop("nr-local-dev", 1600, 900);
  assert.equal(fullRes.ok, true);
  assert.equal(fullRes.width, 1600);
  assert.equal(fullRes.height, 900);
  assert.match(execCalls[1].join(" "), /xrandr.*1600x900/);
});

test("injectHostCredentialsIntoContainer copies missing host credentials with 0600 perms and skips existing ones", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "nr-cred-home-"));
  try {
    fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".gemini", "antigravity-cli"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".config", "antigravity"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".claude", ".credentials.json"), '{"token":"abc"}');
    fs.writeFileSync(path.join(fakeHome, ".codex", "auth.json"), '{"api_key":"xyz"}');
    fs.writeFileSync(path.join(fakeHome, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "tok");
    // Keyring marker must NOT be injected into headless Docker containers
    fs.writeFileSync(path.join(fakeHome, ".config", "antigravity", "credential-user-scope"), "scope");

    const calls: string[][] = [];
    const res = await injectHostCredentialsIntoContainer("nr-local-dev", {
      homeDir: fakeHome,
      commandRunner: async (_cmd, args) => {
        calls.push(args);
        if (args[0] === "exec" && args[1] === "nr-local-dev") {
          // Simulate .codex/auth.json already present in container, while claude and antigravity token are missing
          return {
            ok: true,
            stdout: [
              "META:/home/sandbox\t10001\t10001",
              "MISSING:.claude/.credentials.json",
              "MISSING:.gemini/antigravity-cli/antigravity-oauth-token",
            ].join("\n"),
            stderr: "",
          };
        }
        return { ok: true, stdout: "", stderr: "" };
      },
    });

    assert.deepEqual(res.injected, [
      ".claude/.credentials.json",
      ".gemini/antigravity-cli/antigravity-oauth-token",
    ]);
    const cpCalls = calls.filter((c) => c[0] === "cp");
    assert.equal(cpCalls.length, 2);
    assert.equal(cpCalls[0][1], "-L");
    assert.equal(cpCalls[0][3], "nr-local-dev:/home/sandbox/.claude/.credentials.json");
    assert.equal(cpCalls[1][3], "nr-local-dev:/home/sandbox/.gemini/antigravity-cli/antigravity-oauth-token");
    const chmodCall = calls.find((c) => c[0] === "exec" && c.join(" ").includes("chmod 600"));
    assert.ok(chmodCall, "must lock down injected credential permissions");
    assert.match(chmodCall.join(" "), /chown -h '10001:10001'/);

    // Spoofed/malformed containerHome or non-numeric uid must be rejected before any root exec
    const spoofCalls: string[][] = [];
    const spoofRes = await injectHostCredentialsIntoContainer("nr-local-dev", {
      homeDir: fakeHome,
      commandRunner: async (_cmd, args) => {
        spoofCalls.push(args);
        return {
          ok: true,
          stdout: "META:/etc\troot\t0\nMISSING:.claude/.credentials.json\n",
          stderr: "",
        };
      },
    });
    assert.deepEqual(spoofRes.injected, []);
    assert.equal(spoofCalls.length, 1);

    // Unmanaged container names must be ignored
    const badRes = await injectHostCredentialsIntoContainer("evil-box", { homeDir: fakeHome });
    assert.deepEqual(badRes.injected, []);

    // Probe must also refresh stale container credential files when host copy is newer
    const probeCall = calls.find((c) => c[0] === "exec" && c[1] === "nr-local-dev");
    assert.ok(probeCall, "must probe container home and credential mtimes");
    assert.match(probeCall.join(" "), /stat -c %Y/, "must compare host vs container mtime to refresh stale creds");

    // Starting an existing stopped container must also inject host credentials
    const startCalls: string[][] = [];
    const runtime = new LocalDockerRuntime({
      fileExists: (p) => p === path.join(fakeHome, ".claude", ".credentials.json"),
      commandRunner: async (_cmd, args) => {
        startCalls.push(args);
        if (args[0] === "version") return { ok: true, stdout: "27.0.0", stderr: "" };
        if (args[0] === "info") return { ok: true, stdout: "27.0.0", stderr: "" };
        if (args[0] === "start") return { ok: true, stdout: "nr-local-dev", stderr: "" };
        if (args[0] === "exec") {
          return { ok: true, stdout: "META:/home/sandbox\t10001\t10001\nMISSING:.claude/.credentials.json\n", stderr: "" };
        }
        return { ok: true, stdout: "", stderr: "" };
      },
    });
    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      const started = await runtime.startContainer("nr-local-dev");
      assert.equal(started.ok, true);
      assert.ok(
        startCalls.some((c) => c[0] === "cp" && c[3] === "nr-local-dev:/home/sandbox/.claude/.credentials.json"),
        "startContainer must inject host credentials into the started container",
      );
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("LocalWorkspaceGit lists, creates, protects dirty/main, and removes linked Git worktrees", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nr-local-wt-"));
  const repoDir = path.join(tmpRoot, "demo-repo");
  fs.mkdirSync(repoDir, { recursive: true });
  const gitSvc = new LocalWorkspaceGit();
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, "README.md"), "# demo\n");
    execFileSync("git", ["add", "README.md"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir });

    const initial = await gitSvc.listWorktrees(repoDir);
    assert.equal(initial.worktrees.length, 1);
    assert.equal(initial.worktrees[0].is_main, true);
    assert.equal(initial.worktrees[0].branch, "main");

    const createdRes = await gitSvc.createWorktree(repoDir, {
      branch: "feat/auth",
      base_branch: "main",
      create_branch: true,
    });
    assert.ok(createdRes.created, "must return created worktree");
    assert.equal(createdRes.created.branch, "feat/auth");
    assert.equal(createdRes.worktrees.length, 2);
    assert.equal(fs.existsSync(createdRes.created.path), true);

    // Main checkout cannot be removed
    await assert.rejects(() => gitSvc.removeWorktree(repoDir, initial.worktrees[0].path, true), /main project folder/i);

    // Dirty worktree requires force=true
    fs.writeFileSync(path.join(createdRes.created.path, "dirty.txt"), "uncommitted\n");
    await assert.rejects(() => gitSvc.removeWorktree(repoDir, createdRes.created.path, false), /uncommitted changes/i);

    const afterForce = await gitSvc.removeWorktree(repoDir, createdRes.created.path, true);
    assert.equal(afterForce.worktrees.length, 1);
    assert.equal(fs.existsSync(createdRes.created.path), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("captureContainerAgentCredentials caches container logins locally and collectHostAgentCredentialFiles reuses them", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "nr-cred-cache-"));
  try {
    const cacheDir = getLocalDockerCredentialCacheDir(fakeHome);
    const res = await captureContainerAgentCredentials("nr-local-dev", {
      homeDir: fakeHome,
      commandRunner: async (_cmd, args) => {
        if (args[0] === "exec") {
          return {
            ok: true,
            stdout: [
              "HOME:/home/sandbox",
              "PRESENT:.gemini/antigravity-cli/antigravity-oauth-token\t1798477000",
              "PRESENT:.codex/auth.json\t1798477000",
            ].join("\n"),
            stderr: "",
          };
        }
        if (args[0] === "cp") {
          const destPath = args[2];
          fs.writeFileSync(destPath, '{"cached":true}');
          return { ok: true, stdout: "", stderr: "" };
        }
        return { ok: true, stdout: "", stderr: "" };
      },
    });

    assert.deepEqual(res.captured, [
      ".gemini/antigravity-cli/antigravity-oauth-token",
      ".codex/auth.json",
    ]);
    const agyCached = path.join(cacheDir, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    assert.equal(fs.existsSync(agyCached), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(agyCached).mode & 0o777, 0o600);
    }

    // Future containers automatically pick up the locally cached credentials even when host home lacks them
    // (mirroring Antigravity OAuth tokens across both legacy and unified filenames).
    const collected = collectHostAgentCredentialFiles(fakeHome);
    assert.deepEqual(
      collected.map((e) => e.relPath),
      [
        ".codex/auth.json",
        ".gemini/antigravity-cli/antigravity-oauth-token",
        ".gemini/antigravity-cli/antigravity-oauth-token-unified",
      ],
    );
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("LocalWorkspaceGit Phase 1-3: discard, amend, undo, commit details, hunk stage/unstage, stash, merge/conflict, blame, AI heuristic", async () => {
  const { execFileSync } = await import("node:child_process");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nr-git-pro-"));
  const repoDir = path.join(tmpRoot, "repo");
  const gitSvc = new LocalWorkspaceGit();
  const gitSync = (args: string[]) =>
    execFileSync("git", args, { cwd: repoDir, stdio: "pipe", encoding: "utf8" });

  try {
    await gitSvc.initRepository(repoDir, { defaultBranch: "main" });
    gitSync(["config", "user.name", "Test Dev"]);
    gitSync(["config", "user.email", "test@example.com"]);

    fs.writeFileSync(
      path.join(repoDir, "app.ts"),
      ["line1", "line2", "line3", "line4", "line5", "line6", "line7", "line8", "line9", "line10"].join("\n") + "\n",
    );
    const firstCommitStatus = await gitSvc.commit(repoDir, { message: "feat: initial app" });
    assert.equal(firstCommitStatus.history.length, 1);
    assert.ok(Array.isArray(firstCommitStatus.history[0].parents));
    assert.ok(firstCommitStatus.history[0].refs.includes("main"));

    // 1. Discard tracked + untracked changes
    fs.writeFileSync(path.join(repoDir, "app.ts"), "dirty-content\n");
    fs.writeFileSync(path.join(repoDir, "temp.txt"), "untracked\n");
    const afterDiscard = await gitSvc.discard(repoDir, { all: true });
    assert.equal(afterDiscard.files.length, 0);
    assert.equal(fs.existsSync(path.join(repoDir, "temp.txt")), false);

    // 2. Per-hunk staging & unstaging
    fs.writeFileSync(
      path.join(repoDir, "app.ts"),
      ["line1-edited", "line2", "line3", "line4", "line5", "line6", "line7", "line8", "line9", "line10-edited"].join("\n") + "\n",
    );
    const diffRes = await gitSvc.getFileDiff(repoDir, "app.ts", "unstaged");
    assert.match(diffRes.diff, /@@ -1,4 \+1,4 @@/);
    // Stage only the first hunk
    const firstHunkPatch = [
      "diff --git a/app.ts b/app.ts",
      "--- a/app.ts",
      "+++ b/app.ts",
      "@@ -1,4 +1,4 @@",
      "-line1",
      "+line1-edited",
      " line2",
      " line3",
      " line4",
      "",
    ].join("\n");
    const afterHunkStage = await gitSvc.applyHunk(repoDir, {
      file: "app.ts",
      patch: firstHunkPatch,
      mode: "stage",
    });
    assert.equal(afterHunkStage.files[0].staged, true);
    assert.equal(afterHunkStage.files[0].worktree_status, "M");
    // Unstage that hunk
    const afterHunkUnstage = await gitSvc.applyHunk(repoDir, {
      file: "app.ts",
      patch: firstHunkPatch,
      mode: "unstage",
    });
    assert.equal(afterHunkUnstage.files[0].staged, false);

    // 3. Heuristic commit message generator
    const generated = await gitSvc.generateCommitMessage(repoDir);
    assert.ok(generated.message.length > 5);
    assert.match(generated.message, /app\.ts/);

    // 4. Commit, amend, commit details, and undo last commit
    const c2 = await gitSvc.commit(repoDir, { message: "feat: edit app" });
    assert.equal(c2.history.length, 2);
    const amended = await gitSvc.commit(repoDir, { message: "feat(app): edit lines 1 and 10", amend: true });
    assert.equal(amended.history.length, 2);
    assert.equal(amended.history[0].subject, "feat(app): edit lines 1 and 10");

    const details = await gitSvc.getCommitDetails(repoDir, amended.head_commit);
    assert.equal(details.subject, "feat(app): edit lines 1 and 10");
    assert.equal(details.files.length, 1);
    assert.equal(details.files[0].path, "app.ts");
    assert.equal(details.files[0].additions, 2);
    assert.equal(details.files[0].deletions, 2);

    const fileDetail = await gitSvc.getCommitDetails(repoDir, amended.head_commit, "app.ts");
    assert.match((fileDetail as { diff: string }).diff, /\+line1-edited/);

    // 5. Git Blame
    const blame = await gitSvc.getBlame(repoDir, "app.ts");
    assert.equal(blame.lines.length, 10);
    assert.equal(blame.lines[0].author, "Test Dev");
    assert.equal(blame.lines[0].summary, "feat(app): edit lines 1 and 10");

    // 6. Undo last commit (soft reset keeps changes staged)
    const afterUndo = await gitSvc.undoLastCommit(repoDir);
    assert.equal(afterUndo.history.length, 1);
    assert.equal(afterUndo.files.length, 1);
    assert.equal(afterUndo.files[0].staged, true);

    // 7. Stash push / list / apply / drop
    const pushedStash = await gitSvc.pushStash(repoDir, { message: "wip app edits", include_untracked: true });
    assert.equal(pushedStash.stashes.length, 1);
    assert.equal(pushedStash.status.files.length, 0);
    const poppedStash = await gitSvc.applyStash(repoDir, { ref: "stash@{0}", pop: true });
    assert.equal(poppedStash.stashes.length, 0);
    assert.equal(poppedStash.status.files.length, 1);
    await gitSvc.commit(repoDir, { message: "feat: restore stashed edits" });

    // 8. Branch merge conflict + inline conflict resolution + branch delete
    await gitSvc.switchBranch(repoDir, { branch: "feat/conflict", create: true });
    fs.writeFileSync(path.join(repoDir, "conflict.txt"), "theirs-value\n");
    await gitSvc.commit(repoDir, { message: "feat: theirs version" });

    await gitSvc.switchBranch(repoDir, { branch: "main" });
    fs.writeFileSync(path.join(repoDir, "conflict.txt"), "ours-value\n");
    await gitSvc.commit(repoDir, { message: "feat: ours version" });

    const mergeRes = await gitSvc.mergeBranch(repoDir, { branch: "feat/conflict" });
    assert.equal(mergeRes.conflict, true);
    assert.equal(mergeRes.has_conflicts, true);

    const resolvedStatus = await gitSvc.resolveConflict(repoDir, { file: "conflict.txt", strategy: "both" });
    assert.equal(resolvedStatus.has_conflicts, false);
    const resolvedText = fs.readFileSync(path.join(repoDir, "conflict.txt"), "utf8");
    assert.equal(resolvedText, "ours-value\ntheirs-value\n");

    await gitSvc.commit(repoDir, { message: "merge: resolve conflict with both" });
    const afterDelete = await gitSvc.deleteBranch(repoDir, { branch: "feat/conflict" });
    assert.equal(afterDelete.branches.some((b) => b.name === "feat/conflict"), false);

    // 9. Security & regression guards
    // 9a. Ref name injection blocked
    await assert.rejects(
      () => gitSvc.initRepository(path.join(tmpRoot, "inj"), { defaultBranch: "main@{$(id)}" }),
      /Invalid branch name/i,
    );

    // 9b. discard rejects ".", ".git", and gitignored files
    fs.writeFileSync(path.join(repoDir, ".gitignore"), ".env\n");
    fs.writeFileSync(path.join(repoDir, ".env"), "SECRET=keep\n");
    await gitSvc.commit(repoDir, { message: "chore: ignore env" });
    await assert.rejects(() => gitSvc.discard(repoDir, { files: ["."] }), /Invalid file path/i);
    await assert.rejects(() => gitSvc.discard(repoDir, { files: [".git"] }), /Invalid file path/i);
    await assert.rejects(() => gitSvc.discard(repoDir, { files: [".env"] }), /changed file/i);
    assert.equal(fs.existsSync(path.join(repoDir, ".env")), true);

    // 9c. getFileDiff does NOT fabricate diff for unmodified tracked files or gitignored files
    const cleanDiff = await gitSvc.getFileDiff(repoDir, "app.ts", "unstaged");
    assert.equal(cleanDiff.diff, "");
    const envDiff = await gitSvc.getFileDiff(repoDir, ".env", "unstaged");
    assert.equal(envDiff.diff, "");

    // 9d. applyHunk rejects cross-file target and symlink mode 120000
    const badTargetPatch = [
      "diff --git a/other.ts b/other.ts",
      "--- a/other.ts",
      "+++ b/other.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    await assert.rejects(
      () => gitSvc.applyHunk(repoDir, { file: "app.ts", patch: badTargetPatch, mode: "stage" }),
      /unexpected file/i,
    );
    const symlinkPatch = [
      "diff --git a/app.ts b/app.ts",
      "new file mode 120000",
      "--- /dev/null",
      "+++ b/app.ts",
      "@@ -0,0 +1 @@",
      "+/etc/passwd",
      "",
    ].join("\n");
    await assert.rejects(
      () => gitSvc.applyHunk(repoDir, { file: "app.ts", patch: symlinkPatch, mode: "stage" }),
      /Symlink mode/i,
    );

    // 9e. getCommitDetails accurately handles renamed files
    gitSync(["mv", "conflict.txt", "resolved.txt"]);
    const renameCommit = await gitSvc.commit(repoDir, { message: "refactor: rename conflict.txt" });
    const renameDetails = await gitSvc.getCommitDetails(repoDir, renameCommit.head_commit);
    assert.equal(renameDetails.files.length, 1);
    assert.equal(renameDetails.files[0].path, "resolved.txt");
    assert.equal(renameDetails.files[0].status, "renamed");

    // 9f. undoLastCommit cleanly rejects an unborn repo with 0 commits
    const emptyRepo = path.join(tmpRoot, "empty-repo");
    await gitSvc.initRepository(emptyRepo, { defaultBranch: "main" });
    await assert.rejects(() => gitSvc.undoLastCommit(emptyRepo), /no commits to undo/i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
