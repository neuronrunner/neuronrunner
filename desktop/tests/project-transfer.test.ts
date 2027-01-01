import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { exportProject, importProject } from "../src/main/local-workspace/project-transfer";

test("project archive preserves hidden files, prevents overwrites and cleans up failures", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nr-project-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, "repo");
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, ".env"), "sample");
  const archive = await exportProject(source);
  const copy = await importProject(dir, "new repo", archive);
  assert.equal(await fs.readFile(path.join(copy, ".env"), "utf8"), "sample");
  await assert.rejects(importProject(dir, "repo", archive), /exists/);
  await assert.rejects(importProject(dir, "../outside", archive));
  await assert.rejects(importProject(dir, "bad", archive.subarray(0, 12)));
  await assert.rejects(exportProject(os.homedir()));
  await fs.writeFile(path.join(source, ".git"), "gitdir: ../other");
  await assert.rejects(exportProject(source), /worktrees/);
  assert.deepEqual((await fs.readdir(dir)).sort(), ["new repo", "repo"]);
});
