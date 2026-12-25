import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { LocalWorkspaceFs, parseDockerFsUri } from "../src/main/local-workspace/local-fs";
import { LocalWorkspaceGit } from "../src/main/local-workspace/local-git";
import { LocalTerminalManager } from "../src/main/local-workspace/local-terminal";
import { LocalDockerRuntime, parseDockerByteSize } from "../src/main/local-runtime/docker-runtime";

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
