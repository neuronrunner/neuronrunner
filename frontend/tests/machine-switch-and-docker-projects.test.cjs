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
  assert.match(sidebarSource, /dockerProjects\.length > 0/);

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

test("Local Computer uses Create project dialog parity, Docker auto-starts on click, and All Machines is removed", () => {
  const sidebarSource = fs.readFileSync(path.join(srcDir, "components/sidebar.tsx"), "utf8");
  assert.doesNotMatch(sidebarSource, /Add Folder/);
  assert.match(sidebarSource, /setCreateProjectDialogOpen\(true\)/);

  const selectorSource = fs.readFileSync(
    path.join(srcDir, "components/projects/chat-project-selector.tsx"),
    "utf8",
  );
  assert.doesNotMatch(selectorSource, /Add Local Folder/);
  assert.match(selectorSource, /projects\.selector\.cloneFromGithub/);
  assert.match(selectorSource, /projects\.selector\.newProject/);

  const createDialogSource = fs.readFileSync(
    path.join(srcDir, "components/projects/create-project-dialog.tsx"),
    "utf8",
  );
  assert.match(createDialogSource, /"git\/clone"/);
  assert.match(createDialogSource, /"git\/init"/);
  assert.match(createDialogSource, /runtime_kind: "local"/);

  const ossSwitcherSource = fs.readFileSync(
    path.join(srcDir, "extensions/noop/SidebarMachineSwitcher.tsx"),
    "utf8",
  );
  assert.match(ossSwitcherSource, /handleSelectLocalContainer/);
  assert.doesNotMatch(ossSwitcherSource, /if \(!isRunning \|\| isRenaming\) return;/);

  const cloudSwitcherPath = path.resolve(
    __dirname,
    "../../../cloud_frontend/src/components/vm/sidebar-machine-switcher.tsx",
  );
  if (fs.existsSync(cloudSwitcherPath)) {
    const cloudSwitcherSource = fs.readFileSync(cloudSwitcherPath, "utf8");
    assert.doesNotMatch(cloudSwitcherSource, /vm\.header\.allMachines/);
    assert.match(cloudSwitcherSource, /handleSelectLocalContainer/);
    assert.doesNotMatch(cloudSwitcherSource, /if \(!isRunning \|\| isRenaming\) return;/);
    assert.doesNotMatch(cloudSwitcherSource, /Add local folder/);
  }

  const chromeSource = fs.readFileSync(
    path.join(srcDir, "components/desktop/desktop-chrome.tsx"),
    "utf8",
  );
  assert.match(chromeSource, /dockerSetupAction === "start"/);
  assert.match(chromeSource, /Starting Docker/);
});

test("normalizeLocalProjectPath supports relative names, POSIX/Windows absolute paths, and rejects traversal", () => {
  const filename = path.join(srcDir, "lib/project-import.ts");
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const loaded = new Module(filename, module);
  loaded._compile(compiled.outputText, filename);
  const { normalizeLocalProjectPath } = loaded.exports;

  assert.equal(normalizeLocalProjectPath("my-app", "/Users/kaan/Projects"), "/Users/kaan/Projects/my-app");
  assert.equal(normalizeLocalProjectPath("~/code/demo", "/Users/kaan/Projects"), "/Users/kaan/code/demo");
  assert.equal(normalizeLocalProjectPath("/home/dev/repo"), "/home/dev/repo");
  assert.equal(normalizeLocalProjectPath("C:\\Users\\kaan\\app"), "C:/Users/kaan/app");
  assert.equal(normalizeLocalProjectPath("../escape", "/Users/kaan/Projects"), null);
  assert.equal(normalizeLocalProjectPath("/Users/kaan/.git"), null);
  assert.equal(normalizeLocalProjectPath("/"), null);
});

test("switching to a Docker container automatically selects OpenCode and syncs composer models", () => {
  const filename = path.join(srcDir, "lib/request-stream.ts");
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const loaded = new Module(filename, module);
  loaded._compile(compiled.outputText, filename);
  const {
    setActiveLocalAgentTarget,
    setActiveLocalAgentProvider,
    getActiveLocalAgentProvider,
  } = loaded.exports;

  const store = new Map();
  const dispatched = [];
  const prevWindow = global.window;
  const prevCustomEvent = global.CustomEvent;
  global.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  global.window = {
    nrDesktop: { isDesktop: true },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    dispatchEvent: (ev) => dispatched.push(ev),
  };

  try {
    // Simulate a previous Antigravity local provider before switching from Cloud VM -> Docker
    setActiveLocalAgentProvider("antigravity");
    assert.equal(getActiveLocalAgentProvider(), "antigravity");

    setActiveLocalAgentTarget({ kind: "docker", containerName: "nr-local-box1", label: "Box 1" });
    assert.equal(getActiveLocalAgentProvider(), "opencode");

    // Explicitly switching to Claude inside the SAME container and updating workdir preserves Claude
    setActiveLocalAgentProvider("claude");
    setActiveLocalAgentTarget({ kind: "docker", containerName: "nr-local-box1", label: "Box 1", workdir: "/workspace/app" });
    assert.equal(getActiveLocalAgentProvider(), "claude");

    // Switching to a DIFFERENT Docker container resets back to OpenCode
    setActiveLocalAgentTarget({ kind: "docker", containerName: "nr-local-box2", label: "Box 2" });
    assert.equal(getActiveLocalAgentProvider(), "opencode");
  } finally {
    global.window = prevWindow;
    global.CustomEvent = prevCustomEvent;
  }

  const selectorSource = fs.readFileSync(
    path.join(srcDir, "components/chat/cloud-agent-selector.tsx"),
    "utf8",
  );
  assert.match(selectorSource, /p\.id === "opencode" && p\.available && p\.authenticated/);
  assert.match(selectorSource, /setActiveLocalAgentProvider\(expectedLocal\)/);
  assert.match(selectorSource, /const matchingModel = findModelForByosProvider\(activeAgentId\)/);

  const promptInputSource = fs.readFileSync(
    path.join(srcDir, "components/prompt-input.tsx"),
    "utf8",
  );
  assert.match(promptInputSource, /const activeProviderMatch = localProviderScope \|\| inferredCurrentScope;/);
  assert.match(promptInputSource, /const showModelSelector = Boolean\(/);
});
