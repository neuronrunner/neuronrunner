const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function loadTs(filename) {
  const abs = path.resolve(filename);
  const loaded = new Module(abs, module);
  loaded.filename = abs;
  loaded.paths = Module._nodeModulePaths(path.dirname(abs));
  const source = fs.readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: abs,
  });
  loaded._compile(outputText, abs);
  return loaded.exports;
}

const contextUsage = loadTs(path.resolve(__dirname, "../src/lib/context-usage.ts"));

test("estimateLocalContextUsage computes token breakdown and remaining percentage", () => {
  const result = contextUsage.estimateLocalContextUsage({
    conversationId: "conv-1",
    modelName: "claude-sonnet",
    modelDisplayName: "Claude Sonnet",
    provider: "anthropic_sub",
    isByos: true,
    contextLength: 200000,
    systemPrompt: "Be helpful.",
    messages: [
      { role: "user", content: "Hello world ".repeat(100) },
      {
        role: "assistant",
        content: "Response text ".repeat(100),
        tool_calls: [{ name: "shell_exec", arguments: '{"command":"ls"}', result: { output: "ok" } }],
      },
    ],
  });

  assert.equal(result.context_limit, 200000);
  assert.ok(result.used_tokens > 0);
  assert.equal(result.remaining_tokens, 200000 - result.used_tokens);
  const sum = result.breakdown.reduce((acc, item) => acc + item.tokens, 0);
  assert.equal(sum, result.used_tokens);
  assert.ok(result.remaining_percent > 95);
});

test("mergeDraftIntoContext dynamically accounts for typed text and staged files", () => {
  const base = contextUsage.estimateLocalContextUsage({
    conversationId: null,
    modelName: "demo",
    contextLength: 10000,
    messages: [],
  });

  const merged = contextUsage.mergeDraftIntoContext(base, "a".repeat(4000), [
    { name: "screenshot.png", type: "image/png", size: 50000 },
    { name: "notes.txt", type: "text/plain", size: 4000 },
  ]);

  // 4000 chars = 1000 tokens + 1024 image + 1000 txt = 3024 draft tokens
  assert.equal(merged.draft_tokens, 3024);
  assert.equal(merged.used_tokens, base.used_tokens + 3024);
  assert.equal(merged.remaining_tokens, 10000 - merged.used_tokens);
  const draftEntry = merged.breakdown.find((item) => item.key === "draft");
  assert.ok(draftEntry);
  assert.equal(draftEntry.tokens, 3024);
  assert.equal(draftEntry.count, 3);
});

test("getContextRingTone transitions at warning and critical remaining thresholds", () => {
  assert.equal(contextUsage.getContextRingTone(80), "healthy");
  assert.equal(contextUsage.getContextRingTone(36), "healthy");
  assert.equal(contextUsage.getContextRingTone(35), "warning");
  assert.equal(contextUsage.getContextRingTone(16), "warning");
  assert.equal(contextUsage.getContextRingTone(15), "critical");
  assert.equal(contextUsage.getContextRingTone(0), "critical");
});

test("formatCompactTokens formats small, thousands, and millions cleanly", () => {
  assert.equal(contextUsage.formatCompactTokens(420), "420");
  assert.equal(contextUsage.formatCompactTokens(1500), "1.5k");
  assert.equal(contextUsage.formatCompactTokens(25400), "25k");
  assert.equal(contextUsage.formatCompactTokens(1048576), "1.0M");
});

test("formatContextPercent avoids misleading 0% and 100% rounding near boundaries", () => {
  assert.equal(contextUsage.formatContextPercent(0), "0");
  assert.equal(contextUsage.formatContextPercent(0.3), "<1");
  assert.equal(contextUsage.formatContextPercent(0.99), "<1");
  assert.equal(contextUsage.formatContextPercent(1), "1");
  assert.equal(contextUsage.formatContextPercent(50.4), "50");
  assert.equal(contextUsage.formatContextPercent(99.1), ">99");
  assert.equal(contextUsage.formatContextPercent(99.7), ">99");
  assert.equal(contextUsage.formatContextPercent(100), "100");
});

test("ContextUsageIndicator uses authedAxios, system_prompt_chars, and normalized model key matching", () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, "../src/components/chat/context-usage-indicator.tsx"),
    "utf8"
  );
  assert.ok(src.includes("authedAxios.get"), "Should use authedAxios for auth + refresh + workspace headers");
  assert.ok(src.includes("system_prompt_chars"), "Should send system_prompt_chars instead of full prompt text");
  assert.ok(!src.includes('params.set("system_prompt"'), "Should not put raw system_prompt text in URL query");
  assert.ok(src.includes("extractModelKey(serverData?.model?.name)"), "Should compare normalized model keys");
});

test("PromptInput places ContextUsageIndicator immediately to the left of the microphone button", () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, "../src/components/prompt-input.tsx"),
    "utf8"
  );
  const ctxIdx = src.indexOf("<ContextUsageIndicator");
  const voiceIdx = src.indexOf("{/* Voice Input */}");
  const micIdx = src.indexOf("<LuMic", voiceIdx);
  assert.ok(ctxIdx > -1, "ContextUsageIndicator should be rendered in PromptInput");
  assert.ok(voiceIdx > -1 && micIdx > -1, "Microphone button should be rendered in PromptInput");
  assert.ok(ctxIdx < voiceIdx, "ContextUsageIndicator must appear to the left of the microphone button");
  assert.ok(voiceIdx - ctxIdx < 400, "ContextUsageIndicator should sit directly before the Voice Input section");
});

test("local usage replaces full transcript estimates before adding the draft", () => {
  const base = contextUsage.applyLocalUsage({ model: {}, sync: {} }, {
    usedTokens: 412, limit: 1024, source: "provider_usage", resumed: true, compacted: true,
  });
  const snapshot = contextUsage.mergeDraftIntoContext(base, "test", []);
  assert.equal(snapshot.used_tokens, 412 + snapshot.draft_tokens);
  assert.equal(snapshot.sync.mode, "resume");
  assert.equal(snapshot.breakdown[0].tokens, 412);
  assert.ok(snapshot.compacted);
});
