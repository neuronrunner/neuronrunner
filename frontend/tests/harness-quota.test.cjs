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
  loaded.require = (id) => {
    if (id === "@/lib/axios") return { authedAxios: { get: async () => ({ data: null }) }, workspaceHeaders: () => ({}) };
    if (id === "@/lib/env") return { env: { API_URL: "http://test-api" } };
    return Module.prototype.require.call(loaded, id);
  };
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

const quota = loadTs(path.resolve(__dirname, "../src/lib/harness-quota.ts"));

test("pickQuotaGroupForModel matches Antigravity model groups accurately", () => {
  const groups = [
    {
      name: "Gemini Models",
      modelsHint: "Models within this group: Gemini Neon, Gemini Carbon, Orchestrator (Carbon)",
      buckets: [{ id: "g-5h", label: "5h", remainingPercent: 95 }],
    },
    {
      name: "Claude and GPT models",
      modelsHint: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
      buckets: [{ id: "c-5h", label: "5h", remainingPercent: 100 }],
    },
  ];

  assert.equal(
    quota.pickQuotaGroupForModel(groups, "ws-1-byos-antigravity-orchestrator-carbon", "Orchestrator (Carbon)").name,
    "Gemini Models"
  );
  assert.equal(
    quota.pickQuotaGroupForModel(groups, "ws-1-byos-antigravity-claude-sonnet-5-5", "Claude Sonnet 5.5").name,
    "Claude and GPT models"
  );
  assert.equal(
    quota.pickQuotaGroupForModel(groups, "ws-1-byos-antigravity-gemini-neon-high", "Gemini Neon (High)").name,
    "Gemini Models"
  );
});

test("formatQuotaResetCountdown formats days, hours, minutes, and ignores past timestamps", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  assert.equal(quota.formatQuotaResetCountdown("2027-01-03T17:35:00Z", now), "2d 5h");
  assert.equal(quota.formatQuotaResetCountdown("2027-01-01T16:41:00Z", now), "4h 41m");
  assert.equal(quota.formatQuotaResetCountdown("2027-01-01T12:18:00Z", now), "18m");
  assert.equal(quota.formatQuotaResetCountdown("2027-01-01T12:00:20Z", now), "<1m");
  assert.equal(quota.formatQuotaResetCountdown("2027-01-01T11:59:00Z", now), "");
  assert.equal(quota.formatQuotaResetCountdown(null, now), "");
});

test("getQuotaTone transitions at warning and critical remaining thresholds", () => {
  assert.equal(quota.getQuotaTone(100), "healthy");
  assert.equal(quota.getQuotaTone(36), "healthy");
  assert.equal(quota.getQuotaTone(35), "warning");
  assert.equal(quota.getQuotaTone(16), "warning");
  assert.equal(quota.getQuotaTone(15), "critical");
  assert.equal(quota.getQuotaTone(0), "critical");
});

test("isQuotaSupportedProvider enables subscription harnesses and excludes neuron/opencode", () => {
  assert.equal(quota.isQuotaSupportedProvider("antigravity_sub"), true);
  assert.equal(quota.isQuotaSupportedProvider("openai_sub"), true);
  assert.equal(quota.isQuotaSupportedProvider("anthropic_sub"), true);
  assert.equal(quota.isQuotaSupportedProvider("opencode_sub"), false);
  assert.equal(quota.isQuotaSupportedProvider("neuron"), false);
});

test("PromptInput renders HarnessQuotaFooter inside the model dropdown", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../src/components/prompt-input.tsx"), "utf8");
  assert.ok(src.includes("<HarnessQuotaFooter"), "PromptInput should render HarnessQuotaFooter");
  assert.ok(src.includes("provider={activeProviderMatch}"), "PromptInput should pass activeProviderMatch");
});
