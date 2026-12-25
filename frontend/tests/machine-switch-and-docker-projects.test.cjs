const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const srcDir = path.resolve(__dirname, "../src");

function loadMachineSwitchHelper({ chatState, tabState }) {
  const filename = path.join(srcDir, "lib/machine-switch.ts");
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  assert.equal(compiled.diagnostics?.length ?? 0, 0);

  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const transitions = [];
  loaded.require = (id) => {
    if (id === "@/lib/prompt-transition") {
      return {
        prepareNewChatTransition: () => transitions.push("prepareNewChatTransition"),
      };
    }
    if (id === "@/stores/chat") {
      return { __esModule: true, default: { getState: () => chatState } };
    }
    if (id === "@/stores/workspace-tabs") {
      return { __esModule: true, default: { getState: () => tabState } };
    }
    return Module.prototype.require.call(loaded, id);
  };
  loaded._compile(compiled.outputText, filename);
  return { resetChatForMachineSwitch: loaded.exports.resetChatForMachineSwitch, transitions };
}

test("resetChatForMachineSwitch navigates /chat/:uuid to /new and reuses existing empty tab", () => {
  const calls = [];
  const chatState = {
    conversationId: "conv-123",
    messages: [{ uuid: "m1" }],
    isStreaming: false,
    setChatMode: (mode) => calls.push(["setChatMode", mode]),
    reset: () => calls.push(["reset"]),
  };
  const tabState = {
    tabs: [
      { id: "chat-conv-123", type: "chat", conversationUuid: "conv-123" },
      { id: "chat-empty", type: "chat" },
    ],
    setActiveTab: (id) => calls.push(["setActiveTab", id]),
    openChatTab: () => calls.push(["openChatTab"]),
  };

  const { resetChatForMachineSwitch } = loadMachineSwitchHelper({ chatState, tabState });
  resetChatForMachineSwitch({
    pathname: "/chat/conv-123",
    push: (target) => calls.push(["push", target]),
    chatMode: "code",
  });

  assert.deepEqual(calls, [
    ["setChatMode", "code"],
    ["setActiveTab", "chat-empty"],
    ["push", "/new"],
  ]);
});

test("resetChatForMachineSwitch resets stale chat state and opens tab on /new when no empty tab exists", () => {
  const calls = [];
  const chatState = {
    conversationId: "conv-stale",
    messages: [{ uuid: "m1" }],
    isStreaming: false,
    setChatMode: (mode) => calls.push(["setChatMode", mode]),
    reset: () => calls.push(["reset"]),
  };
  const tabState = {
    tabs: [{ id: "chat-conv-123", type: "chat", conversationUuid: "conv-123" }],
    setActiveTab: (id) => calls.push(["setActiveTab", id]),
    openChatTab: () => calls.push(["openChatTab"]),
  };

  const { resetChatForMachineSwitch } = loadMachineSwitchHelper({ chatState, tabState });
  resetChatForMachineSwitch({
    pathname: "/new",
    push: (target) => calls.push(["push", target]),
    chatMode: "chat",
  });

  assert.deepEqual(calls, [
    ["setChatMode", "chat"],
    ["reset"],
    ["openChatTab"],
  ]);
});

test("resetChatForMachineSwitch navigates from /projects/* to /new", () => {
  const calls = [];
  const chatState = {
    conversationId: null,
    messages: [],
    isStreaming: false,
    setChatMode: (mode) => calls.push(["setChatMode", mode]),
    reset: () => calls.push(["reset"]),
  };
  const tabState = {
    tabs: [{ id: "chat-empty", type: "chat" }],
    setActiveTab: (id) => calls.push(["setActiveTab", id]),
    openChatTab: () => calls.push(["openChatTab"]),
  };

  const { resetChatForMachineSwitch } = loadMachineSwitchHelper({ chatState, tabState });
  resetChatForMachineSwitch({
    pathname: "/projects/demo-app",
    push: (target) => calls.push(["push", target]),
    chatMode: "code",
  });

  assert.deepEqual(calls, [
    ["setChatMode", "code"],
    ["setActiveTab", "chat-empty"],
    ["push", "/new"],
  ]);
});

test("ChatProjectSelector and Sidebar isolate Docker containers from Cloud and This Computer projects", () => {
  const selectorSource = fs.readFileSync(
    path.join(srcDir, "components/projects/chat-project-selector.tsx"),
    "utf8",
  );
  assert.match(selectorSource, /const isLocalDocker = activeLocalTarget\?\.kind === "docker";/);
  assert.match(selectorSource, /if \(isLocalDocker && activeLocalTarget\?\.kind === "docker"\)/);

  const sidebarSource = fs.readFileSync(path.join(srcDir, "components/sidebar.tsx"), "utf8");
  assert.match(
    sidebarSource,
    /const isLocalComputerActive =\s*\n\s*activeLocalTarget\?\.kind === "local" \|\| activeLocalTarget\?\.kind === "folder";/,
  );
  assert.match(sidebarSource, /if \(isLocalDockerActive\) return \[\];/);
  assert.match(sidebarSource, /Container workspace/);

  const chatStoreSource = fs.readFileSync(path.join(srcDir, "stores/chat.ts"), "utf8");
  assert.match(chatStoreSource, /activeLocalTarget && activeLocalTarget\.kind !== "docker"/);
});

test("ChatWorkspace dynamically updates scroll content paddingBottom via ResizeObserver on promptWrapperRef", () => {
  const workspaceSource = fs.readFileSync(
    path.join(srcDir, "components/chat/chat-workspace.tsx"),
    "utf8",
  );
  assert.match(workspaceSource, /const promptEl = promptWrapperRef\.current;/);
  assert.match(workspaceSource, /content\.style\.paddingBottom = `\$\{nextPadding\}px`/);
  assert.match(workspaceSource, /observer\.observe\(promptEl\)/);
  assert.match(workspaceSource, /ref=\{bottomGradientRef\}/);
});
