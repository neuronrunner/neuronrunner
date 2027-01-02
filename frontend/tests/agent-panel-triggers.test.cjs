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
  isLiveBrowserTriggerToolCall,
  extractBrowserTriggerUrl,
  extractWorktreeSyncEvent,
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
  assert.equal(isDesktopTriggerToolCall({ name: "default_api:mcp_neuronrunner_desktop" }), true);
  assert.equal(isDesktopTriggerToolCall({ function: { name: "neuronrunner:desktop" } }), true);
  assert.equal(
    isDesktopTriggerToolCall({
      name: "call_mcp_tool",
      arguments: { server_name: "neuronrunner", tool_name: "desktop", arguments: { action: "launch" } },
    }),
    true,
  );
  assert.equal(isDesktopTriggerToolCall({ name: "browser" }), false);
  assert.equal(isLiveBrowserTriggerToolCall({ name: "browser" }), true);
  assert.equal(isLiveBrowserTriggerToolCall({ name: "mcp__neuronrunner__browser" }), true);
  assert.equal(isLiveBrowserTriggerToolCall({ name: "browser_scroll" }), true);
  assert.equal(isLiveBrowserTriggerToolCall({ name: "file_read" }), false);
});

test("isDesktopTriggerToolCall detects GUI browser/desktop shell launches without false positives", () => {
  // Real visible Chrome / desktop launches via shell commands should open the right-side Desktop panel
  assert.equal(
    isDesktopTriggerToolCall({
      name: "run_command",
      arguments: {
        CommandLine:
          "DISPLAY=:1 google-chrome --no-sandbox --test-type --disable-dev-shm-usage --password-store=basic https://example.com >/dev/null 2>&1 &",
      },
    }),
    true,
  );
  assert.equal(
    isDesktopTriggerToolCall({
      name: "shell_exec",
      arguments: { command: "nohup env DISPLAY=:1 chromium --no-sandbox &" },
    }),
    true,
  );
  assert.equal(
    isDesktopTriggerToolCall({
      name: "bash",
      arguments: { command: "bash -lc 'export DISPLAY=:1; google-chrome-stable --no-sandbox https://google.com &'" },
    }),
    true,
  );
  assert.equal(
    isDesktopTriggerToolCall({
      name: "shell_exec",
      arguments: { command: "start-desktop.sh" },
    }),
    true,
  );
  assert.equal(
    isDesktopTriggerToolCall({
      name: "shell_exec",
      arguments: { command: "python3 /usr/local/bin/neuronrunner-desktop.py --ensure" },
    }),
    true,
  );
  assert.equal(
    isDesktopTriggerToolCall({
      name: "shell_exec",
      arguments: { command: "DISPLAY=:1 xfce4-terminal --working-directory=/workspace &" },
    }),
    true,
  );

  // Headless, inspection, search, install, and kill commands must NOT open Desktop panel
  for (const cmd of [
    "google-chrome --headless --dump-dom https://example.com",
    "google-chrome --version",
    "chromium --help",
    "which google-chrome || which chromium",
    "command -v google-chrome",
    "rg google-chrome .",
    "grep -rn chromium cloud_backend/",
    "apt-get install -y google-chrome-stable",
    "dpkg -i /tmp/google-chrome.deb",
    "curl -fsSL -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb",
    "pkill -f chromium",
    "pgrep google-chrome",
    "python3 /usr/local/bin/neuronrunner-desktop.py --prepare-system",
    "python3 -m unittest test_desktop_launch.py",
    "echo google-chrome",
  ]) {
    assert.equal(
      isDesktopTriggerToolCall({ name: "shell_exec", arguments: { command: cmd } }),
      false,
      `Expected false for non-GUI command: ${cmd}`,
    );
  }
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

test("extractWorktreeSyncEvent parses built-in and MCP worktree_create/switch/remove results", () => {
  assert.deepEqual(
    extractWorktreeSyncEvent({
      name: "worktree_create",
      result: JSON.stringify({
        status: "ok",
        project_uuid: "proj-1",
        switched: true,
        worktree_path: "/workspace/.worktrees/app-1234/feat-auth",
        worktree_name: "feat-auth",
        branch: "feat/auth",
      }),
    }),
    {
      action: "set",
      projectUuid: "proj-1",
      path: "/workspace/.worktrees/app-1234/feat-auth",
      name: "feat-auth",
      branch: "feat/auth",
    },
  );

  // switched: false must not auto-switch UI
  assert.equal(
    extractWorktreeSyncEvent({
      name: "mcp__neuronrunner__worktree_create",
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: "ok", switched: false, worktree_path: "/workspace/.worktrees/a/b" }),
          },
        ],
      },
    }),
    null,
  );

  // Returning to main checkout emits clear
  assert.deepEqual(
    extractWorktreeSyncEvent({
      name: "mcp__neuronrunner__worktree_switch",
      result: { content: [{ type: "text", text: JSON.stringify({ status: "ok", is_main: true, worktree_path: "" }) }] },
    }),
    { action: "clear", projectUuid: undefined },
  );

  // Removing a worktree emits removed
  assert.deepEqual(
    extractWorktreeSyncEvent({
      name: "worktree_remove",
      result: JSON.stringify({ status: "ok", project_uuid: "proj-1", removed_worktree_path: "/workspace/.worktrees/a/b" }),
    }),
    { action: "removed", projectUuid: "proj-1", removedPath: "/workspace/.worktrees/a/b" },
  );
});
