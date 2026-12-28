const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function loadTsModule(relPath) {
  const fullPath = path.resolve(__dirname, "..", relPath);
  const src = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, require, mod);
  return mod.exports;
}

const {
  parseUnifiedDiffToLineChanges,
  reconstructOriginalFromUnifiedDiff,
  computeLineChangesFromContents,
} = loadTsModule("src/lib/editor-git-diff.ts");

test("parseUnifiedDiffToLineChanges classifies added, modified, and deleted lines like VS Code", () => {
  const diff = [
    "diff --git a/demo.ts b/demo.ts",
    "index 1111111..2222222 100644",
    "--- a/demo.ts",
    "+++ b/demo.ts",
    "@@ -1,6 +1,7 @@",
    " line 1",
    "-line 2 old",
    "+line 2 new",
    "+line 2 extra",
    " line 3",
    "-line 4 removed",
    " line 5",
    "+line 6 added",
    " line 7",
  ].join("\n");

  const changes = parseUnifiedDiffToLineChanges(diff);
  assert.deepEqual(changes.modified, [2]);
  assert.deepEqual(changes.added, [3, 6]);
  assert.deepEqual(changes.deleted, [4]);
});

test("reconstructOriginalFromUnifiedDiff reverses hunks cleanly and handles untracked files", () => {
  const original = ["alpha", "beta", "gamma", "delta", "epsilon"].join("\n") + "\n";
  const current = ["alpha", "beta-edited", "gamma", "inserted", "epsilon"].join("\n") + "\n";
  const diff = [
    "--- a/file.txt",
    "+++ b/file.txt",
    "@@ -1,5 +1,5 @@",
    " alpha",
    "-beta",
    "+beta-edited",
    " gamma",
    "-delta",
    "+inserted",
    " epsilon",
  ].join("\n");

  assert.equal(reconstructOriginalFromUnifiedDiff(current, diff), original);

  const untrackedDiff = [
    "--- /dev/null",
    "+++ b/new.ts",
    "@@ -0,0 +1,2 @@",
    "+export const a = 1;",
    "+export const b = 2;",
  ].join("\n");
  assert.equal(reconstructOriginalFromUnifiedDiff("export const a = 1;\nexport const b = 2;\n", untrackedDiff), "");

  // Completely emptied file should not append an extra blank line
  const emptiedDiff = [
    "--- a/emptied.ts",
    "+++ b/emptied.ts",
    "@@ -1,2 +0,0 @@",
    "-line1",
    "-line2",
  ].join("\n");
  assert.equal(reconstructOriginalFromUnifiedDiff("", emptiedDiff), "line1\nline2");
});

test("computeLineChangesFromContents updates live added/modified/deleted lines accurately", () => {
  const head = ["const a = 1;", "const b = 2;", "const c = 3;", "const d = 4;"].join("\n") + "\n";
  const edited = [
    "const a = 1;",
    "const b = 20;",
    "const b2 = 21;",
    "const d = 4;",
  ].join("\n") + "\n";

  const changes = computeLineChangesFromContents(head, edited);
  assert.deepEqual(changes.modified, [2, 3]);
  assert.deepEqual(changes.added, []);
  assert.deepEqual(changes.deleted, []);

  // Pure addition & pure deletion
  const edited2 = ["const a = 1;", "const a2 = 1.5;", "const b = 2;", "const d = 4;"].join("\n") + "\n";
  const changes2 = computeLineChangesFromContents(head, edited2);
  assert.deepEqual(changes2.added, [2]);
  assert.deepEqual(changes2.modified, []);
  assert.deepEqual(changes2.deleted, [3]);
});
