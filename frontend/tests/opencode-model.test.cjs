const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync(require.resolve("../src/lib/opencode-model.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const helpers = {};
new Function("exports", compiled.outputText)(helpers);
const { openCodePresentation } = helpers;

test("legacy OpenCode labels get readable names and a Free badge despite stale flags", () => {
  for (const [id, displayName] of [
    ["tidepool-alpha-free", "Tidepool Alpha"],
    ["seaglass-alpha-free", "Seaglass Alpha"],
    ["nemotron-3.5-super-vl-free", "Nemotron 3.5 Super VL"],
    ["nemotron-3.5-lightning-free", "Nemotron 3.5 Lightning"],
    ["mimo-v2.6-flash-free", "MiMo V2.6 Flash"],
    ["iceman-free", "Iceman"],
    ["opencode/flint-40b-free", "Flint 40B"],
    ["ws-123-byos-opencode-opencode-tidepool-alpha-free", "Tidepool Alpha"],
  ]) {
    assert.deepEqual(openCodePresentation("legacy", id, false), { displayName, isFreeTier: true });
  }
});

test("preserves catalog labels, free flags, and provider qualifiers", () => {
  for (const label of ["DeepSeek V4.1 Flash", "Big Pickle"]) {
    assert.deepEqual(openCodePresentation("catalog", label, true), { displayName: label, isFreeTier: true });
  }
  assert.deepEqual(openCodePresentation("ws-123-byos-opencode-opencode-iceman-free", "Iceman"), {
    displayName: "Iceman", isFreeTier: true,
  });
  assert.deepEqual(openCodePresentation("other", "gpt-5.5 (github-copilot)"), {
    displayName: "GPT 5.5 (github-copilot)", isFreeTier: false,
  });
  assert.equal(openCodePresentation("free-trial", "free-trial").isFreeTier, false);
});
