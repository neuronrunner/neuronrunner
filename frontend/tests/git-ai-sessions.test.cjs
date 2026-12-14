const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const storage = new Map();
global.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => {
    storage.set(key, String(value));
    global.localStorage[key] = String(value);
  },
  removeItem: (key) => {
    storage.delete(key);
    delete global.localStorage[key];
  },
  clear: () => {
    for (const key of storage.keys()) {
      delete global.localStorage[key];
    }
    storage.clear();
  },
};
global.window = {
  localStorage: global.localStorage,
  setInterval: global.setInterval,
  clearInterval: global.clearInterval,
};

const enGit = require("../src/locales/en/git.json");
const t = (key, vars = {}) => {
  const pathKey = key.replace(/^git:/, "");
  const value = pathKey.split(".").reduce((acc, part) => acc?.[part], enGit);
  if (typeof value !== "string") return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name] ?? ""));
};

// Captured realtime subscriptions, so tests can drive a run to its end.
const subscriptions = [];
const requestStreamMock = {
  subscribeToRequest: (options) => {
    const sub = { options, closed: false, close: () => { sub.closed = true; }, requestSync: () => {} };
    subscriptions.push(sub);
    return sub;
  },
};

let axiosResponses = new Map();
let cancelRequests = [];
const repoMutations = [];

function loadTs(relPath, extraMocks = {}) {
  const filename = path.resolve(__dirname, relPath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded.require = (id) => {
    if (id in extraMocks) return extraMocks[id];
    if (id === "@/lib/env") return { env: { API_URL: "https://api.example.com" } };
    if (id === "@/lib/axios") {
      return {
        authedAxios: {
          get: async (url) => {
            const handler = axiosResponses.get(url);
            if (!handler) throw new Error(`Unexpected GET ${url}`);
            return typeof handler === "function" ? handler(url) : handler;
          },
        },
        workspaceHeaders: () => ({ "X-Workspace-Id": "ws-1" }),
      };
    }
    if (id === "@/lib/repository-api") {
      return {
        repositoryError: (err) => err?.message || "error",
        repositoryMutation: async (vmUuid, endpoint, body) => {
          repoMutations.push({ vmUuid, endpoint, body });
          return { branch: body.branch || "main" };
        },
      };
    }
    if (id === "@cloud") {
      return { __esModule: true, default: { runtimeBridge: { getSelectedRuntimeUuid: () => null } } };
    }
    if (id === "@/lib/request-stream") return requestStreamMock;
    if (id === "@/components/chat/normalize-tool-calls") {
      return {
        mergeRequestUpdateMessage: (prev, data) => ({
          role: "assistant",
          content: data?.partial_content ?? prev?.content ?? "",
          tool_calls: data?.tool_calls ?? prev?.tool_calls ?? [],
          phases: data?.phases ?? prev?.phases ?? [],
        }),
        applyRequestStreamDelta: (prev, delta) => ({
          message: {
            role: "assistant",
            content: (prev?.content || "") + (delta?.content || ""),
            tool_calls: delta?.tool_calls ?? prev?.tool_calls ?? [],
            phases: prev?.phases ?? [],
          },
          needsSync: false,
        }),
      };
    }
    if (id === "@/components/chat/tool-status") return { formatToolName: (name) => name };
    if (id === "@/i18n") {
      return { __esModule: true, default: { t } };
    }
    if (id === "@/lib/utils") {
      return { cn: (...values) => values.filter(Boolean).join(" ") };
    }
    if (id === "react-i18next") {
      return { useTranslation: () => ({ t }) };
    }
    if (id.startsWith("react-icons/")) {
      return new Proxy({}, { get: () => () => null });
    }
    return Module.prototype.require.call(loaded, id);
  };
  loaded._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText,
    filename
  );
  return loaded.exports;
}

const sessionStoreModule = loadTs("../src/stores/git-ai-sessions.ts");
const useGitAISessionsStore = sessionStoreModule.default;
const {
  buildGitAISessionKey,
  isGitAISessionActiveStatus,
  launchGitAISession,
  cancelGitAISession,
  reconcileGitAISessions,
} = sessionStoreModule;

const { GitAISessionBadge } = loadTs("../src/components/git/ai-session-badge.tsx", {
  "@/stores/git-ai-sessions": sessionStoreModule,
});

let createdRequests = [];
global.fetch = async (url, options = {}) => {
  if (url.endsWith("/chat/requests/")) {
    createdRequests.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ conversation_id: "conv-pr-42", request_id: "req-pr-42" }) };
  }
  cancelRequests.push({ url, options });
  return { ok: true, json: async () => ({}) };
};

beforeEach(() => {
  global.localStorage.clear();
  useGitAISessionsStore.setState({ sessions: {} });
  axiosResponses = new Map();
  cancelRequests = [];
  repoMutations.length = 0;
  createdRequests = [];
  subscriptions.length = 0;
});

test("launchGitAISession runs a hidden background request and tracks its lifecycle", async () => {
  global.localStorage.setItem("token", "jwt-abc");
  const key = buildGitAISessionKey("pr", "acme/app", 42);
  assert.equal(key, "pr:acme/app:42");

  let linkedConversation = null;
  await launchGitAISession({
    kind: "pr",
    repoKey: "acme/app",
    number: 42,
    title: "Refactor auth",
    mode: "pr-fix",
    projectUuid: "proj-1",
    prompt: "Fix PR #42",
    model: "claude-byos-claude-sonnet",
    agentLabel: "Claude Code",
    modelLabel: "Claude Sonnet",
    branch: "feature/auth",
    branchFetch: true,
    onConversation: (id) => {
      linkedConversation = id;
    },
  });

  // The run goes straight to the request API (no chat store / tabs) and is kept out of chat history.
  assert.equal(createdRequests.length, 1);
  const body = createdRequests[0].body;
  assert.equal(body.hidden, true);
  assert.equal(body.model, "claude-byos-claude-sonnet");
  assert.equal(body.project_uuid, "proj-1");
  assert.equal(body.input, "Fix PR #42");
  assert.equal(body.branch, "feature/auth");
  assert.equal(body.branch_fetch, true);
  assert.equal(body.branch_create, false);
  assert.equal(linkedConversation, "conv-pr-42");

  const inProgress = useGitAISessionsStore.getState().sessions[key];
  assert.equal(inProgress.status, "generating");
  assert.equal(inProgress.barVisible, true);
  assert.equal(inProgress.conversationId, "conv-pr-42");
  assert.equal(inProgress.activeRequestId, "req-pr-42");
  assert.equal(inProgress.agentLabel, "Claude Code");
  assert.equal(isGitAISessionActiveStatus(inProgress.status), true);

  const persistedRaw = global.localStorage.getItem("git-ai-sessions-storage");
  assert.ok(persistedRaw && persistedRaw.includes("conv-pr-42"));

  assert.equal(subscriptions.length, 1);
  const sub = subscriptions[0];
  sub.options.onDelta({ tool_calls: [{ id: "t1", name: "Bash", status: "calling", arguments: { command: "npm test" } }] });
  assert.equal(useGitAISessionsStore.getState().sessions[key].phaseLabel, "Bash · npm test");

  sub.options.onTerminal("completed", { partial_content: "Fixed the login bug.", tool_calls: [] });
  const completed = useGitAISessionsStore.getState().sessions[key];
  assert.equal(completed.status, "completed");
  assert.equal(completed.activeRequestId, null);
  assert.equal(completed.summary, "Fixed the login bug.");
  assert.equal(completed.phaseLabel, null);
  assert.equal(sub.closed, true);
});

test("reconcileGitAISessions recovers active, completed, failed, and 404 sessions after reload", async () => {
  global.localStorage.setItem("token", "jwt-abc");
  const activeKey = buildGitAISessionKey("pr", "acme/app", 10);
  const doneKey = buildGitAISessionKey("issue", "acme/app", 11);
  const errKey = buildGitAISessionKey("issue", "acme/app", 12);
  const orphanKey = buildGitAISessionKey("pr", "acme/app", 13);

  useGitAISessionsStore.setState({
    sessions: {
      [activeKey]: {
        key: activeKey,
        kind: "pr",
        repoKey: "acme/app",
        number: 10,
        mode: "pr-review",
        barVisible: true,
        conversationId: "conv-10",
        activeRequestId: "req-old",
        status: "generating",
        startedAt: 1,
        updatedAt: 1,
      },
      [doneKey]: {
        key: doneKey,
        kind: "issue",
        repoKey: "acme/app",
        number: 11,
        mode: "issue-review",
        barVisible: true,
        conversationId: "conv-11",
        activeRequestId: "req-11",
        status: "generating",
        startedAt: 1,
        updatedAt: 1,
      },
      [errKey]: {
        key: errKey,
        kind: "issue",
        repoKey: "acme/app",
        number: 12,
        mode: "issue-solve",
        barVisible: true,
        conversationId: "conv-12",
        activeRequestId: "req-12",
        status: "generating",
        startedAt: 1,
        updatedAt: 1,
      },
      [orphanKey]: {
        key: orphanKey,
        kind: "pr",
        repoKey: "acme/app",
        number: 13,
        mode: "pr-review",
        barVisible: true,
        conversationId: null,
        activeRequestId: null,
        status: "preparing",
        startedAt: 1,
        updatedAt: 1,
      },
    },
  });

  axiosResponses.set("https://api.example.com/conversations/conv-10/", {
    data: { conversation: { active_request: { uuid: "req-10-live", status: "processing" }, messages: [] } },
  });
  axiosResponses.set("https://api.example.com/conversations/conv-11/", {
    data: { conversation: { active_request: null, messages: [{ role: "assistant", content: "Review done" }] } },
  });
  axiosResponses.set("https://api.example.com/conversations/conv-12/", {
    data: { conversation: { active_request: null, messages: [{ role: "assistant", error: "VM offline" }] } },
  });

  await reconcileGitAISessions("acme/app");

  const next = useGitAISessionsStore.getState().sessions;
  assert.equal(next[activeKey].status, "generating");
  assert.equal(next[activeKey].activeRequestId, "req-10-live");
  // A run still going after a reload is followed live again.
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].options.requestId, "req-10-live");
  assert.equal(next[doneKey].summary, "Review done");
  assert.equal(next[doneKey].status, "completed");
  assert.equal(next[doneKey].activeRequestId, null);
  assert.equal(next[errKey].status, "error");
  assert.equal(next[errKey].errorMessage, "VM offline");
  assert.equal(next[orphanKey].status, "canceled");
});

test("cancelGitAISession marks the session canceled and cancels the run on the server", async () => {
  global.localStorage.setItem("token", "jwt-abc");
  const key = buildGitAISessionKey("pr", "acme/app", 77);
  useGitAISessionsStore.getState().setSession({
    key,
    kind: "pr",
    repoKey: "acme/app",
    number: 77,
    mode: "pr-review",
    barVisible: true,
    conversationId: "conv-remote-77",
    activeRequestId: "req-77",
    status: "generating",
    startedAt: 1,
    updatedAt: 1,
  });

  await cancelGitAISession(key);

  const updated = useGitAISessionsStore.getState().sessions[key];
  assert.equal(updated.status, "canceled");
  assert.equal(updated.activeRequestId, null);
  assert.equal(cancelRequests.length, 1);
  assert.equal(cancelRequests[0].url, "https://api.example.com/conversations/conv-remote-77/cancel/");
});

test("GitAISessionBadge surfaces generating review and ready labels cleanly", () => {
  const generatingHtml = renderToStaticMarkup(
    React.createElement(GitAISessionBadge, {
      session: {
        key: "pr:acme/app:1",
        kind: "pr",
        repoKey: "acme/app",
        number: 1,
        mode: "pr-review",
        barVisible: true,
        conversationId: "c1",
        activeRequestId: "r1",
        status: "generating",
        startedAt: 1,
        updatedAt: 1,
      },
    })
  );
  assert.ok(generatingHtml.includes("Generating review…"));

  const readyHtml = renderToStaticMarkup(
    React.createElement(GitAISessionBadge, {
      session: {
        key: "issue:acme/app:2",
        kind: "issue",
        repoKey: "acme/app",
        number: 2,
        mode: "issue-solve",
        barVisible: false,
        conversationId: "c2",
        activeRequestId: null,
        status: "completed",
        startedAt: 1,
        updatedAt: 1,
      },
    })
  );
  assert.ok(readyHtml.includes("Solution ready"));
});

test("all 10 git locale bundles include new AI session and issue review keys", () => {
  const localesDir = path.resolve(__dirname, "../src/locales");
  const langs = fs.readdirSync(localesDir).sort();
  assert.equal(langs.length, 10);

  const requiredPaths = [
    "aiStudio.title.issueReview",
    "aiStudio.rerun",
    "aiStudio.rerunTitle",
    "aiStudio.generatingReview",
    "aiStudio.loadingSession",
    "aiStudio.badges.generatingReview",
    "aiStudio.badges.fixingWithAi",
    "aiStudio.badges.fixingCi",
    "aiStudio.badges.solvingWithAi",
    "aiStudio.badges.reviewReady",
    "aiStudio.badges.fixReady",
    "aiStudio.badges.solutionReady",
    "aiStudio.badges.failed",
    "aiStudio.badges.stopped",
    "issues.aiReview",
    "issues.generatingReview",
    "issues.solvingWithAi",
    "pullRequests.generatingReview",
    "pullRequests.fixingWithAi",
    "aiLaunch.title.issue-solve",
    "aiLaunch.title.pr-review",
    "aiLaunch.subtitle.pr-fix-ci",
    "aiLaunch.instructions",
    "aiLaunch.backgroundNote",
    "aiLaunch.startAgent",
    "aiLaunch.bar.working",
    "aiLaunch.bar.reviewing",
    "aiLaunch.bar.stop",
  ];

  for (const lang of langs) {
    const bundle = JSON.parse(fs.readFileSync(path.join(localesDir, lang, "git.json"), "utf8"));
    for (const keyPath of requiredPaths) {
      const value = keyPath.split(".").reduce((acc, part) => acc?.[part], bundle);
      assert.equal(typeof value, "string", `${lang}/git.json missing ${keyPath}`);
      assert.ok(value.trim().length > 0, `${lang}/git.json empty ${keyPath}`);
    }
  }
});
