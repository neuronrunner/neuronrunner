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
  const customRequire = (id) => {
    if (id === "@/lib/browser-preview") return loadTsModule("src/lib/browser-preview.ts");
    return require(id);
  };
  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
}

const {
  normalizeWorkspaceToolName,
  isDesktopTriggerToolCall,
  extractBrowserTriggerUrl,
  getToolCallTriggerKey,
} = loadTsModule("src/lib/agent-panel-triggers.ts");

test("normalizeWorkspaceToolName strips all BYOS NeuronRunner MCP prefixes", () => {
  assert.equal(normalizeWorkspaceToolName("mcp__neuronrunner__desktop"), "desktop");
  assert.equal(normalizeWorkspaceToolName("neuronrunner_desktop"), "desktop");
  assert.equal(normalizeWorkspaceToolName("neuronrunner__browser"), "browser");
  assert.equal(normalizeWorkspaceToolName("mcp_neuronrunner_browser"), "browser");
  assert.equal(normalizeWorkspaceToolName("neuronrunner:desktop"), "desktop");
  assert.equal(normalizeWorkspaceToolName("neuronrunner/browser"), "browser");
  assert.equal(normalizeWorkspaceToolName("bash"), "bash");
});

test("isDesktopTriggerToolCall detects desktop across Neuron Agent and all BYOS CLIs", () => {
  assert.equal(isDesktopTriggerToolCall({ name: "desktop" }), true);
  assert.equal(isDesktopTriggerToolCall({ name: "mcp__neuronrunner__desktop" }), true);
  assert.equal(isDesktopTriggerToolCall({ name: "neuronrunner_desktop" }), true);
  assert.equal(isDesktopTriggerToolCall({ function: { name: "neuronrunner:desktop" } }), true);
  assert.equal(isDesktopTriggerToolCall({ name: "browser" }), false);
});

test("extractBrowserTriggerUrl extracts valid localhost and HTTPS URLs and rejects non-nav/unsafe inputs", () => {
  // Built-in browser tool (Neuron Agent & BYOS MCP)
  assert.equal(
    extractBrowserTriggerUrl({
      name: "mcp__neuronrunner__browser",
      arguments: { action: "navigate", url: "http://localhost:3000/dashboard" },
    }),
    "http://localhost:3000/dashboard",
  );
  assert.equal(
    extractBrowserTriggerUrl({
      name: "neuronrunner_browser",
      arguments: JSON.stringify({ action: "navigate", url: "https://example.com/docs" }),
    }),
    "https://example.com/docs",
  );
  assert.equal(
    extractBrowserTriggerUrl({
      name: "browser",
      arguments: { action: "open", port: 5173 },
    }),
    "http://localhost:5173/",
  );

  // Legacy / Playwright MCP browser_navigate
  assert.equal(
    extractBrowserTriggerUrl({
      name: "mcp__io_github_microsoft_playwright-mcp__browser_navigate",
      arguments: { url: "http://127.0.0.1:8000/admin" },
    }),
    "http://localhost:8000/admin",
  );

  // Non-navigation actions should NOT re-trigger browser navigation
  assert.equal(
    extractBrowserTriggerUrl({
      name: "browser",
      arguments: { action: "snapshot" },
    }),
    null,
  );
  assert.equal(
    extractBrowserTriggerUrl({
      name: "browser",
      arguments: { action: "click", target: "button" },
    }),
    null,
  );

  // Reserved workspace ports & unsafe schemes rejected
  assert.equal(
    extractBrowserTriggerUrl({
      name: "browser",
      arguments: { action: "navigate", url: "http://localhost:6080/vnc.html" },
    }),
    null,
  );
  assert.equal(
    extractBrowserTriggerUrl({
      name: "browser",
      arguments: { action: "navigate", url: "javascript:alert(1)" },
    }),
    null,
  );
  assert.equal(
    extractBrowserTriggerUrl({
      name: "browser",
      arguments: { action: "navigate", url: "http://insecure.example.com" },
    }),
    null,
  );

  assert.equal(getToolCallTriggerKey({ id: "call-1" }, 0, "http://localhost:3000/"), "call-1:http://localhost:3000/");
});
