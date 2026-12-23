import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { LocalWorkspaceFs } from "../src/main/local-workspace/local-fs";
import { LocalWorkspaceGit } from "../src/main/local-workspace/local-git";
import { LocalTerminalManager } from "../src/main/local-workspace/local-terminal";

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
