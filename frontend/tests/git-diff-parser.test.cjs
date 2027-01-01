const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function loadTsModule(relPath) {
  const fullPath = path.join(__dirname, "..", relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  });
  const mod = { exports: {} };
  vm.runInNewContext(outputText, { module: mod, exports: mod.exports, require });
  return mod.exports;
}

const { parseUnifiedDiff, buildSplitDiffRows, buildCommitGraph } = loadTsModule("src/lib/git-diff-parser.ts");

test("parseUnifiedDiff parses multiple hunks, line numbers, standalone patches, and conflict markers", () => {
  const sampleDiff = [
    "diff --git a/foo.ts b/foo.ts",
    "index 1111111..2222222 100644",
    "--- a/foo.ts",
    "+++ b/foo.ts",
    "@@ -1,3 +1,4 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 20;",
    "+const c = 30;",
    " const d = 4;",
    "@@ -20,2 +21,3 @@",
    " export default a;",
    "+<<<<<<< HEAD",
    "+// conflict",
    "",
  ].join("\n");

  const parsed = parseUnifiedDiff(sampleDiff);
  assert.equal(parsed.hunks.length, 2);
  assert.equal(parsed.hasConflictMarkers, true);
  assert.equal(parsed.hunks[0].hasConflictMarkers, false);
  assert.equal(parsed.hunks[1].hasConflictMarkers, true);

  // Hunk 0 standalone patch includes clean file headers + only hunk 0
  assert.match(parsed.hunks[0].patch, /^diff --git a\/foo\.ts b\/foo\.ts\n--- a\/foo\.ts\n\+\+\+ b\/foo\.ts\n@@ -1,3 \+1,4 @@/);
  assert.doesNotMatch(parsed.hunks[0].patch, /@@ -20,2/);

  // Split diff pairs deletions and additions side-by-side
  const splitRows = buildSplitDiffRows(parsed.hunks[0]);
  assert.equal(splitRows.length, 4);
  assert.equal(splitRows[0].left.oldLine, 1);
  assert.equal(splitRows[0].right.newLine, 1);
  assert.equal(splitRows[1].left.type, "del");
  assert.equal(splitRows[1].right.type, "add");
  assert.equal(splitRows[2].left, null);
  assert.equal(splitRows[2].right.type, "add");
  assert.equal(splitRows[3].left.oldLine, 3);
  assert.equal(splitRows[3].right.newLine, 4);
});

test("buildCommitGraph assigns distinct lanes for merge commits and converges branches", () => {
  const commits = [
    { hash: "m1", parents: ["a1", "b1"] },
    { hash: "b1", parents: ["base"] },
    { hash: "a1", parents: ["base"] },
    { hash: "base", parents: [] },
  ];
  const rows = buildCommitGraph(commits);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].isMerge, true);
  assert.equal(rows[0].lane, 0);
  assert.equal(rows[0].edges.length, 2);
  assert.equal(rows[1].lane, 1);
  assert.equal(rows[2].lane, 0);
  assert.equal(rows[3].lane, 0);
});

test("buildCommitGraph falls back to a continuous single-color rail when parents metadata is absent", () => {
  const commits = [{ hash: "c1" }, { hash: "c2" }, { hash: "c3" }];
  const rows = buildCommitGraph(commits);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].colorIndex, 0);
  assert.equal(rows[1].colorIndex, 0);
  assert.equal(rows[2].colorIndex, 0);
  assert.equal(rows[0].hasIncoming, false);
  assert.equal(rows[1].hasIncoming, true);
  assert.equal(rows[2].hasIncoming, true);
  assert.equal(rows[0].edges.length, 1);
  assert.equal(rows[1].edges.length, 1);
  assert.equal(rows[2].edges.length, 0);
});

test("parseUnifiedDiff does not falsely flag Markdown/comment ======= dividers as merge conflicts", () => {
  const mdDiff = [
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1,2 +1,4 @@",
    " Title",
    "+=======",
    "+",
    " Body",
    "",
  ].join("\n");
  const parsed = parseUnifiedDiff(mdDiff);
  assert.equal(parsed.hasConflictMarkers, false);
  assert.equal(parsed.hunks[0].hasConflictMarkers, false);
});
