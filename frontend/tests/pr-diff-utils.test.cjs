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
  const fn = new Function("module", "exports", "require", outputText);
  fn(mod, mod.exports, require);
  return mod.exports;
}

const {
  computeInlineWordDiff,
  parsePrPatchToHunks,
  buildValidDiffRightLines,
  buildPrUnifiedRows,
  buildPrSplitRows,
  buildPrFileTree,
  groupReviewCommentThreads,
  filterWhitespaceOnlyHunks,
  parseSuggestionBlocks,
  extractLinkedIssueNumbers,
  categorizePrFileRisk,
  extractAiReviewFindings,
  parseBugbotReport,
  formatBugbotReportForGithub,
} = loadTsModule("src/lib/pr-diff-utils.ts");

const {
  tokenizeCodeLine,
  mergeSyntaxWithInlineDiff,
} = loadTsModule("src/lib/pr-syntax-highlight.ts");

test("computeInlineWordDiff highlights only modified tokens and preserves shared prefix/suffix", () => {
  const res = computeInlineWordDiff(
    "const timeoutMs = 5000;",
    "const timeoutMs = 15000;",
  );
  assert.deepEqual(res.oldSegments, [
    { text: "const timeoutMs = ", changed: false },
    { text: "5000", changed: true },
    { text: ";", changed: false },
  ]);
  assert.deepEqual(res.newSegments, [
    { text: "const timeoutMs = ", changed: false },
    { text: "15000", changed: true },
    { text: ";", changed: false },
  ]);

  const same = computeInlineWordDiff("unchanged", "unchanged");
  assert.deepEqual(same.oldSegments, [{ text: "unchanged", changed: false }]);
  assert.deepEqual(same.newSegments, [{ text: "unchanged", changed: false }]);
});

test("parsePrPatchToHunks, buildPrUnifiedRows, and buildPrSplitRows pair lines with inline diffs", () => {
  const patch = [
    "@@ -10,4 +10,5 @@ function greet()",
    " const name = 'world';",
    "-return `hello ${name}`;",
    "+return `hi ${name}!`;",
    "+console.log(name);",
    " // end",
  ].join("\n");

  const hunks = parsePrPatchToHunks(patch);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].lines.length, 5);

  const unified = buildPrUnifiedRows(hunks[0]);
  assert.equal(unified[0].line.type, "hunk");
  assert.equal(unified[1].line.oldLine, 10);
  assert.equal(unified[1].line.newLine, 10);
  // Del + Add pair receives word-level inline segments
  assert.ok(unified[2].inlineSegments.some((s) => s.changed && s.text.includes("hello")));
  assert.ok(unified[3].inlineSegments.some((s) => s.changed && s.text.includes("hi")));
  // Unpaired extra add line has no inline diff segments
  assert.equal(unified[4].inlineSegments, undefined);

  const split = buildPrSplitRows(hunks[0]);
  assert.equal(split[0].kind, "hunk");
  assert.equal(split[1].left.content, "const name = 'world';");
  assert.equal(split[1].right.content, "const name = 'world';");
  // Paired modification row
  assert.equal(split[2].left.type, "del");
  assert.equal(split[2].right.type, "add");
  assert.ok(split[2].leftInline.some((s) => s.changed));
  assert.ok(split[2].rightInline.some((s) => s.changed));
  // Unpaired extra addition on right side only
  assert.equal(split[3].left, null);
  assert.equal(split[3].right.content, "console.log(name);");
});

test("buildPrFileTree compacts single-child folders and aggregates stats", () => {
  const files = [
    { filename: "src/components/git/pr-ai-thread.tsx", status: "added", additions: 100, deletions: 0, changes: 100 },
    { filename: "src/components/git/pr-diff-viewer.tsx", status: "modified", additions: 40, deletions: 12, changes: 52 },
    { filename: "README.md", status: "modified", additions: 2, deletions: 1, changes: 3 },
  ];

  const tree = buildPrFileTree(files, {
    viewedFiles: { "src/components/git/pr-ai-thread.tsx": true },
    commentCounts: { "src/components/git/pr-diff-viewer.tsx": 3 },
  });

  assert.equal(tree.length, 2);
  // Folders sort before root files, and single-child folder chain is compacted
  assert.equal(tree[0].type, "folder");
  assert.equal(tree[0].name, "src/components/git");
  assert.equal(tree[0].fileCount, 2);
  assert.equal(tree[0].additions, 140);
  assert.equal(tree[0].deletions, 12);
  assert.equal(tree[0].viewedCount, 1);
  assert.equal(tree[0].commentCount, 3);
  assert.equal(tree[0].children.length, 2);

  assert.equal(tree[1].type, "file");
  assert.equal(tree[1].name, "README.md");
});

test("groupReviewCommentThreads groups replies via in_reply_to_id and ignores general issue comments", () => {
  const comments = [
    {
      id: 1,
      type: "issue_comment",
      author: "alice",
      body: "General comment",
      created_at: "2026-12-28T10:00:00Z",
    },
    {
      id: 10,
      type: "review_comment",
      author: "bob",
      body: "Can we simplify this?",
      path: "src/app.ts",
      line: 42,
      side: "RIGHT",
      diff_hunk: "@@ -40,3 +40,4 @@",
      created_at: "2026-12-28T10:01:00Z",
    },
    {
      id: 11,
      type: "review_comment",
      author: "alice",
      body: "Good catch, updated!",
      path: "src/app.ts",
      line: 42,
      side: "RIGHT",
      in_reply_to_id: 10,
      created_at: "2026-12-28T10:05:00Z",
    },
    {
      id: 12,
      type: "review_comment",
      author: "bob",
      body: "Looks great now.",
      path: "src/app.ts",
      line: 42,
      side: "RIGHT",
      in_reply_to_id: 11,
      created_at: "2026-12-28T10:06:00Z",
    },
  ];

  const threads = groupReviewCommentThreads(comments);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].root.id, 10);
  assert.deepEqual(
    threads[0].replies.map((r) => r.id),
    [11, 12],
  );
  assert.equal(threads[0].latestAt, "2026-12-28T10:06:00Z");
});

test("tokenizeCodeLine and mergeSyntaxWithInlineDiff compose syntax tokens with inline diff marks", () => {
  const tokens = tokenizeCodeLine("const count = 42; // answer", "src/index.ts");
  assert.equal(tokens[0].kind, "keyword");
  assert.equal(tokens[0].text, "const");
  assert.ok(tokens.some((t) => t.kind === "number" && t.text === "42"));
  assert.ok(tokens.some((t) => t.kind === "comment" && t.text.includes("answer")));

  const diff = computeInlineWordDiff("const count = 42;", "const count = 99;");
  const merged = mergeSyntaxWithInlineDiff("const count = 99;", "src/index.ts", diff.newSegments);
  assert.equal(merged.map((s) => s.text).join(""), "const count = 99;");
  assert.ok(merged.some((s) => s.kind === "number" && s.text === "99" && s.changed === true));
  assert.ok(merged.some((s) => s.kind === "keyword" && s.text === "const" && s.changed === false));
});

test("parseSuggestionBlocks extracts markdown and suggestion code blocks cleanly", () => {
  const body = "Use nullish coalescing:\n```suggestion\nconst x = a ?? b;\n```\nMuch cleaner.";
  const parts = parseSuggestionBlocks(body);
  assert.equal(parts.length, 3);
  assert.equal(parts[0].kind, "markdown");
  assert.equal(parts[1].kind, "suggestion");
  assert.equal(parts[1].code, "const x = a ?? b;");
  assert.equal(parts[2].kind, "markdown");
});

test("extractLinkedIssueNumbers detects Closes/Fixes refs and branch numbers", () => {
  const nums = extractLinkedIssueNumbers(
    "This PR fixes #12 and closes #45.",
    "feat/issue-9-pr-studio",
    "Resolves #12",
  );
  assert.deepEqual(nums, [9, 12, 45]);
});

test("categorizePrFileRisk groups files into high, core, ui, tests, and config", () => {
  assert.equal(categorizePrFileRisk({ filename: "src/auth/token.ts", additions: 10, deletions: 2 }), "high");
  assert.equal(categorizePrFileRisk({ filename: "src/lib/math.ts", additions: 10, deletions: 2 }, 1), "high");
  assert.equal(categorizePrFileRisk({ filename: "src/lib/math.ts", additions: 10, deletions: 2 }, 0), "core");
  assert.equal(categorizePrFileRisk({ filename: "src/components/Button.tsx", additions: 10, deletions: 2 }), "ui");
  assert.equal(categorizePrFileRisk({ filename: "tests/auth.test.ts", additions: 20, deletions: 0 }), "tests");
  assert.equal(categorizePrFileRisk({ filename: "package.json", additions: 2, deletions: 1 }), "config");
});

test("filterWhitespaceOnlyHunks neutralizes indent-only changes into context lines", () => {
  const hunks = parsePrPatchToHunks([
    "@@ -1,3 +1,3 @@",
    "-  const x = 1;",
    "+    const x = 1;",
    "-const y = 2;",
    "+const y = 3;",
  ].join("\n"));
  const filtered = filterWhitespaceOnlyHunks(hunks);
  assert.equal(filtered[0].lines[0].type, "context");
  assert.equal(filtered[0].lines[1].type, "del");
  assert.equal(filtered[0].lines[2].type, "add");
});

test("extractAiReviewFindings parses both markdown file:line citations and JSON blocks", () => {
  const files = [
    { filename: "core/backend/sandbox/repository_views.py", status: "modified", additions: 20, deletions: 5, changes: 25 },
    { filename: "core/frontend/src/lib/pr-diff-utils.ts", status: "added", additions: 100, deletions: 0, changes: 100 },
  ];
  const messages = [
    {
      role: "assistant",
      content: [
        "- **Security bug** in `core/backend/sandbox/repository_views.py:142`: Missing path traversal check.",
        "- Suggestion in `pr-diff-utils.ts:88`: Consider simplifying loop.",
        "```suggestion",
        "return items.filter(Boolean);",
        "```",
      ].join("\n"),
    },
  ];
  const findings = extractAiReviewFindings(messages, files);
  assert.equal(findings.length, 2);
  assert.equal(findings[0].path, "core/backend/sandbox/repository_views.py");
  assert.equal(findings[0].line, 142);
  assert.equal(findings[0].severity, "critical");
  assert.equal(findings[1].path, "core/frontend/src/lib/pr-diff-utils.ts");
  assert.equal(findings[1].line, 88);
  assert.equal(findings[1].suggestionCode, "return items.filter(Boolean);");
});

test("parseBugbotReport parses structured pr-review JSON and formats GitHub summary", () => {
  const files = [
    { filename: "src/api/auth.ts", status: "modified", additions: 15, deletions: 3, changes: 18 },
  ];
  const raw = [
    "```pr-review",
    JSON.stringify({
      verdict: "request_changes",
      risk: "high",
      summary: "Found one critical auth bypass that must be fixed before merge.",
      findings: [
        {
          severity: "critical",
          path: "src/api/auth.ts",
          line: 27,
          title: "Missing signature check",
          body: "Verify HMAC-SHA256 using timing-safe comparison.",
          suggestion: "if (!timingSafeEqual(sig, expected)) return 403;",
        },
      ],
    }),
    "```",
  ].join("\n");

  const report = parseBugbotReport(raw, files);
  assert.ok(report);
  assert.equal(report.verdict, "request_changes");
  assert.equal(report.riskLevel, "high");
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].severity, "critical");
  assert.equal(report.findings[0].line, 27);
  assert.equal(report.remainingMarkdown, "");

  const ghMarkdown = formatBugbotReportForGithub(report, report.findings);
  assert.match(ghMarkdown, /Changes recommended before merge/);
  assert.match(ghMarkdown, /Missing signature check/);
  assert.match(ghMarkdown, /`src\/api\/auth\.ts:27`/);
});

test("parsePrPatchToHunks preserves line numbers for deleted -- and added ++ lines and trailing newline", () => {
  const patch = [
    "@@ -10,4 +10,4 @@",
    "--- old SQL comment",
    "+++new counter",
    "--- another deleted line",
    " context line",
    "",
  ].join("\n");

  const hunks = parsePrPatchToHunks(patch);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].lines.length, 4);

  assert.equal(hunks[0].lines[0].type, "del");
  assert.equal(hunks[0].lines[0].oldLine, 10);
  assert.equal(hunks[0].lines[0].content, "-- old SQL comment");

  assert.equal(hunks[0].lines[1].type, "add");
  assert.equal(hunks[0].lines[1].newLine, 10);
  assert.equal(hunks[0].lines[1].content, "++new counter");

  assert.equal(hunks[0].lines[2].type, "del");
  assert.equal(hunks[0].lines[2].oldLine, 11);

  assert.equal(hunks[0].lines[3].type, "context");
  assert.equal(hunks[0].lines[3].oldLine, 12);
  assert.equal(hunks[0].lines[3].newLine, 11);
});

test("buildValidDiffRightLines includes add and context lines and excludes del lines and removed files", () => {
  const files = [
    {
      filename: "src/app.ts",
      status: "modified",
      patch: ["@@ -10,3 +10,3 @@", " keep", "-removed", "+added", " tail"].join("\n"),
    },
    {
      filename: "src/deleted.ts",
      status: "removed",
      patch: ["@@ -1,2 +0,0 @@", "-line1", "-line2"].join("\n"),
    },
  ];
  const valid = buildValidDiffRightLines(files);
  assert.ok(valid.has("src/app.ts"));
  assert.ok(!valid.has("src/deleted.ts"));
  const lines = valid.get("src/app.ts");
  assert.equal(lines.has(10), true);
  assert.equal(lines.has(11), true);
  assert.equal(lines.has(12), true);
  assert.equal(lines.has(13), false);
});

test("groupReviewCommentThreads keeps distinct root comments on the same line as separate threads", () => {
  const comments = [
    {
      id: 100,
      type: "review_comment",
      author: "alice",
      body: "First concern on line 20",
      path: "src/index.ts",
      line: 20,
      side: "RIGHT",
      created_at: "2026-12-28T10:00:00Z",
    },
    {
      id: 101,
      type: "review_comment",
      author: "bob",
      body: "Separate concern on line 20",
      path: "src/index.ts",
      line: 20,
      side: "RIGHT",
      created_at: "2026-12-28T10:05:00Z",
    },
    {
      id: 102,
      type: "review_comment",
      author: "carol",
      body: "Reply to Bob",
      path: "src/index.ts",
      line: 20,
      side: "RIGHT",
      in_reply_to_id: 101,
      created_at: "2026-12-28T10:06:00Z",
    },
  ];

  const threads = groupReviewCommentThreads(comments);
  assert.equal(threads.length, 2);
  assert.equal(threads[0].root.id, 100);
  assert.equal(threads[0].replies.length, 0);
  assert.equal(threads[1].root.id, 101);
  assert.deepEqual(
    threads[1].replies.map((r) => r.id),
    [102],
  );
});

test("parseBugbotReport and extractAiReviewFindings handle embedded triple backticks, no duplicates, and slash path boundaries", () => {
  const files = [
    { filename: "src/my-auth.ts", status: "modified", additions: 5, deletions: 1, changes: 6 },
    { filename: "src/auth.ts", status: "modified", additions: 5, deletions: 1, changes: 6 },
  ];
  const raw = [
    "```pr-review",
    JSON.stringify({
      verdict: "request_changes",
      risk: "high",
      summary: "Check src/auth.ts:15 for backticks.",
      findings: [
        {
          severity: "critical",
          path: "auth.ts",
          line: 15,
          title: "Unescaped fence",
          body: "Example:\n```ts\nconst x = 1;\n```\nSee `src/auth.ts:15`.",
        },
      ],
    }),
    "```",
  ].join("\n");

  const report = parseBugbotReport(raw, files);
  assert.ok(report);
  assert.equal(report.findings.length, 1);
  // Must resolve to src/auth.ts (slash boundary), NOT src/my-auth.ts
  assert.equal(report.findings[0].path, "src/auth.ts");
  assert.ok(report.findings[0].body.includes("```ts"));

  // extractAiReviewFindings must not duplicate findings from the JSON block in pass 2
  const extracted = extractAiReviewFindings([{ role: "assistant", content: raw }], files);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].path, "src/auth.ts");
  assert.equal(extracted[0].line, 15);
});

test("tokenizeCodeLine handles JS regex literals, JSX tags/apostrophes, Rust lifetimes, YAML #, and Dockerfile.*", () => {
  const jsTokens = tokenizeCodeLine("const re = /https?:\\/\\//g; // ok", "src/url.ts");
  assert.ok(jsTokens.some((t) => t.kind === "string" && t.text === "/https?:\\/\\//g"));
  assert.ok(jsTokens.some((t) => t.kind === "comment" && t.text === "// ok"));

  const jsxTokens = tokenizeCodeLine("<Button>Don't click</Button>", "src/App.tsx");
  assert.ok(jsxTokens.some((t) => t.kind === "tag" && t.text === "<Button"));
  assert.ok(jsxTokens.some((t) => t.kind === "tag" && t.text === "</Button"));
  assert.ok(!jsxTokens.some((t) => t.kind === "string" && t.text.includes("t click")));

  const rsTokens = tokenizeCodeLine("fn foo<'a>(x: &'a str) -> char { 'z' }", "src/lib.rs");
  assert.ok(rsTokens.some((t) => t.kind === "type" && t.text === "'a"));
  assert.ok(rsTokens.some((t) => t.kind === "string" && t.text === "'z'"));

  const yamlTokens = tokenizeCodeLine("url: https://example.com#section # comment", "config.yml");
  assert.ok(!yamlTokens.some((t) => t.kind === "comment" && t.text.includes("#section")));
  assert.ok(yamlTokens.some((t) => t.kind === "comment" && t.text === "# comment"));

  const dockerTokens = tokenizeCodeLine("FROM ubuntu:24.04", "Dockerfile.sandbox");
  assert.equal(dockerTokens[0].kind, "keyword");
  assert.equal(dockerTokens[0].text, "FROM");
});
