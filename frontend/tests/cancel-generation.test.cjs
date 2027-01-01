const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

global.localStorage = { getItem: key => key === 'token' ? 'test-token' : null, setItem() {}, removeItem() {} };
global.window = { localStorage: global.localStorage };
const sidebar = { conversations: [], setConversationTitle() {}, moveConversationToTop() {} };
let subscribeToTestRequest;
const catalog = [];
const projects = { currentSandbox: null, workspaceSandbox: null, linkConversationToSandbox() {}, fetchFiles() {} };

function load(filename) {
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded.require = id => {
    if (id === "@/lib/env") return { env: { API_URL: "http://localhost:8000", GOOGLE_CLIENT_ID: "", ENABLE_STUDIO: false } };
    if (id === '@/lib/default-models') return { DEFAULT_MODELS: [], DEFAULT_PLATFORM_MODELS: [], DEFAULT_CHAT_MODEL: 'default-model' };
    if (id === '@/components/ui/toaster') return { toaster: { create() {} } };
    if (id === '@/lib/axios') return { workspaceHeaders: () => ({ 'X-Workspace-ID': 'test-workspace' }) };
    if (id === '@/i18n') return { __esModule: true, default: { t: k => k } };
    if (id === '@/lib/request-stream') {
      const requestStream = load(path.resolve(__dirname, '../src/lib/request-stream.ts'));
      return {
        ...requestStream,
        subscribeToRequest: options => (subscribeToTestRequest || requestStream.subscribeToRequest)(options),
      };
    }
    if (id === 'openai') return { __esModule: true, default: class {} };
    if (id === './sidebar') return { __esModule: true, default: { getState: () => sidebar } };
    if (id === './sandbox-projects') return { __esModule: true, default: { getState: () => projects } };
    if (id === './workspace-tabs') return { __esModule: true, default: { getState: () => ({ openChatTab() {} }) } };
    if (id === './vms') return { __esModule: true, default: { getState: () => ({ selectedVMUuid: null }) } };
    if (id === './search-models') return { __esModule: true, default: { getState: () => ({ models: catalog }) } };
    if (id === './recent-models') return { __esModule: true, default: { getState: () => ({ recentModels: [] }) } };
    if (id === '@/stores/chat-branch') return { getWorktreeProjectKey: () => null, useChatBranchStore: { getState: () => ({ pending: null, activeByProject: {}, setPending() {}, setActiveWorktree() {} }) } };
    if (id === '@/hooks/use-repository-status') return { useRepositoryChanges: { getState: () => ({ changed() {} }) } };
    if (id === '@/lib/reasoning') return load(path.resolve(__dirname, '../src/lib/reasoning.ts'));
    if (id === '@/lib/browser-preview') return load(path.resolve(__dirname, '../src/lib/browser-preview.ts'));
    if (id === '@/lib/agent-panel-triggers') return load(path.resolve(__dirname, '../src/lib/agent-panel-triggers.ts'));
    if (id === '@/lib/media-url') return load(path.resolve(__dirname, '../src/lib/media-url.ts'));
    if (id === '@cloud') return load(path.resolve(__dirname, '../src/extensions/noop/index.ts'));
    if (id.startsWith('@/components/chat/')) return load(path.resolve(__dirname, '../src/components/chat/', id.split('/').at(-1) + '.ts'));
    return Module.prototype.require.call(loaded, id);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  }).outputText, filename);
  return loaded.exports;
}

const { default: store, localHistory } = load(path.resolve(__dirname, '../src/stores/chat.ts'));
const conversationId = 'conv-123';

beforeEach(() => {
  store.setState({
    conversationId,
    conversationCache: {
      [conversationId]: {
        messages: [],
        currentMessage: null,
        activeRequestId: 'req-456',
        activeRequestParentId: null,
        activeRequestModelType: null,
        isStreaming: true,
        selectedMessage: null,
        updatedAt: Date.now(),
      }
    },
    messages: [],
    currentMessage: { role: 'assistant', content: 'Partial text...', type: 'text' },
    isStreaming: true,
    isActivelyGenerating: true,
    generatingConversations: { [conversationId]: true },
    selectedModelType: 'text',
    toolTimeouts: {},
    abortController: new AbortController(),
    activeRequestId: 'req-456',
    error: null,
  });
});

test('cancelGeneration aborts controller immediately and calls cancel endpoints', async () => {
  const controller = store.getState().abortController;
  assert.equal(controller.signal.aborted, false);

  const fetchCalls = [];
  global.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    if (url.includes('/conversations/')) {
      return new Response(JSON.stringify({
        conversation: {
          uuid: conversationId,
          title: 'Test',
          messages: [{ uuid: 'msg-1', role: 'assistant', content: 'Stopped content' }],
          requests: [{ uuid: 'req-456', status: 'canceled' }]
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ message: 'Generation canceled' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const cancelResult = await store.getState().cancelGeneration();
  assert.equal(cancelResult, true);

  // Controller must be aborted
  assert.equal(controller.signal.aborted, true);

  // State must reflect generation stopped
  assert.equal(store.getState().isStreaming, false);
  assert.equal(store.getState().isActivelyGenerating, false);
  assert.equal(store.getState().abortController, null);
  assert.equal(store.getState().activeRequestId, null);
  assert.equal(store.getState().generatingConversations[conversationId], false);

  // Backend cancel requests must have been sent
  const cancelReqUrl = fetchCalls.find(c => c.url === 'http://localhost:8000/requests/req-456/cancel/');
  assert.ok(cancelReqUrl, 'Expected request cancel endpoint to be called');
  assert.equal(cancelReqUrl.options.method, 'POST');
  assert.equal(cancelReqUrl.options.headers['Authorization'], 'Bearer test-token');
  assert.equal(cancelReqUrl.options.headers['X-Workspace-ID'], 'test-workspace');

  const cancelConvUrl = fetchCalls.find(c => c.url === `http://localhost:8000/conversations/${conversationId}/cancel/`);
  assert.ok(cancelConvUrl, 'Expected conversation cancel endpoint to be called');
  assert.equal(cancelConvUrl.options.method, 'POST');
});

test('cancelGeneration preserves partial generation in messages even if backend fetch does not have it yet', async () => {
  store.setState({
    currentMessage: { role: 'assistant', content: 'Generation up to this point', type: 'text', parent: 'user-1' },
    messages: [{ uuid: 'user-1', role: 'user', content: 'Hello' }],
    isStreaming: true,
  });

  global.fetch = async () => new Response(JSON.stringify({
    conversation: {
      uuid: conversationId,
      messages: [{ uuid: 'user-1', role: 'user', content: 'Hello' }],
      requests: []
    }
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  await store.getState().cancelGeneration();

  const msgs = store.getState().messages;
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[1].role, 'assistant');
  assert.equal(msgs[1].content, 'Generation up to this point');
});

test('stopStreaming stops stream and resets active generation flag while preserving partial content', () => {
  const controller = store.getState().abortController;
  store.getState().stopStreaming();

  assert.equal(controller.signal.aborted, true);
  assert.equal(store.getState().isStreaming, false);
  assert.equal(store.getState().isActivelyGenerating, false);
  assert.equal(store.getState().abortController, null);

  const msgs = store.getState().messages;
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].content, 'Partial text...');
});

function mockCodexRequests(t) {
  store.getState().reset();
  store.setState({ conversationCache: {}, generatingConversations: {} });
  const pending = new Map();
  const streams = new Map();
  const histories = new Map();
  const originalFetch = global.fetch;

  subscribeToTestRequest = options => {
    streams.set(options.requestId, options);
    return { close() {}, requestSync() {} };
  };
  global.fetch = async (url, options) => {
    if (url.endsWith('/chat/requests/')) {
      const body = JSON.parse(options.body);
      return new Promise(resolve => pending.set(body.input, { resolve, body, signal: options.signal }));
    }
    const id = url.split('/').at(-2);
    if (url.includes('/requests/')) return Response.json({ request: { status: 'failed' } });
    assert.ok(histories.has(id), `Unexpected refresh of ${id}`);
    return Response.json({ conversation: { uuid: id, messages: histories.get(id), requests: [] } });
  };
  t.after(() => {
    subscribeToTestRequest = undefined;
    global.fetch = originalFetch;
  });

  return {
    pending,
    async accept(prompt, id) {
      pending.get(prompt).resolve(Response.json({
        conversation_id: id, request_id: `req-${id}`, user_message_uuid: `user-${id}`,
      }));
      for (let attempts = 0; attempts < 20 && !streams.has(`req-${id}`); attempts++) {
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.ok(streams.has(`req-${id}`), `No subscription for ${id}`);
      return streams.get(`req-${id}`);
    },
    complete(id, prompt, reply) {
      histories.set(id, [
        { uuid: `user-${id}`, role: 'user', content: prompt },
        { uuid: `assistant-${id}`, role: 'assistant', content: reply, parent: `user-${id}` },
      ]);
      streams.get(`req-${id}`).onTerminal('completed', { partial_content: reply });
    },
  };
}

test('parallel Codex replies stay in their chats when the first request finishes in the background', { timeout: 3000 }, async (t) => {
  const codex = mockCodexRequests(t);
  store.getState().switchConversation('a');
  const first = store.getState().sendMessage('Prompt A', 'parent-a', 'gpt-5-codex', 'a');
  const temporaryUserA = store.getState().messages[0];
  assert.match(temporaryUserA.uuid, /^temp-/);
  assert.equal(temporaryUserA.clientKey, temporaryUserA.uuid);
  store.getState().switchConversation('b');
  const second = store.getState().sendMessage('Prompt B', 'parent-b', 'gpt-5-codex', 'b');
  const [streamA, streamB] = await Promise.all([codex.accept('Prompt A', 'a'), codex.accept('Prompt B', 'b')]);

  const requestA = codex.pending.get('Prompt A');
  const requestB = codex.pending.get('Prompt B');
  assert.deepEqual([requestA.body.conversation, requestA.body.parent_message_id], ['a', 'parent-a']);
  assert.deepEqual([requestB.body.conversation, requestB.body.parent_message_id], ['b', 'parent-b']);
  assert.equal(requestA.signal.aborted, false);
  assert.equal(store.getState().activeRequestId, 'req-b');
  assert.deepEqual(store.getState().messages.map(message => message.uuid), ['user-b']);

  streamA.onSnapshot({ partial_content: 'Streaming A' });
  streamB.onSnapshot({ partial_content: 'Streaming B' });
  assert.equal(store.getState().conversationCache.a.currentMessage.content, 'Streaming A');
  assert.equal(store.getState().currentMessage.content, 'Streaming B');
  store.getState().switchConversation('a');
  assert.equal(store.getState().abortController.signal, requestA.signal);
  assert.equal(store.getState().currentMessage.content, 'Streaming A');
  store.getState().switchConversation('b');

  codex.complete('a', 'Prompt A', 'Reply A');
  assert.equal(await first, 'a');
  assert.equal(store.getState().conversationId, 'b');
  assert.equal(store.getState().abortController.signal, requestB.signal);
  assert.equal(store.getState().currentMessage.content, 'Streaming B');
  assert.equal(store.getState().conversationCache.a.messages.at(-1).content, 'Reply A');
  assert.equal(store.getState().conversationCache.a.messages[0].uuid, 'user-a');
  assert.equal(store.getState().conversationCache.a.messages[0].clientKey, temporaryUserA.clientKey);

  codex.complete('b', 'Prompt B', 'Reply B');
  assert.equal(await second, 'b');
  assert.deepEqual(store.getState().messages.map(message => message.content), ['Prompt B', 'Reply B']);
  assert.equal(store.getState().isStreaming, false);
});

test('late creation and failure of a new Codex chat leave the visible chat intact', { timeout: 3000 }, async (t) => {
  const codex = mockCodexRequests(t);
  const first = store.getState().sendMessage('New A', undefined, 'gpt-5-codex', null);
  store.getState().reset();
  const second = store.getState().sendMessage('New B', undefined, 'gpt-5-codex', null);

  await codex.accept('New B', 'b');
  const streamA = await codex.accept('New A', 'a');
  assert.equal(codex.pending.get('New A').body.conversation, undefined);
  assert.equal(codex.pending.get('New B').body.conversation, undefined);
  assert.equal(store.getState().conversationId, 'b');
  assert.deepEqual(store.getState().messages.map(message => message.uuid), ['user-b']);
  assert.deepEqual(store.getState().conversationCache.a.messages.map(message => message.uuid), ['user-a']);

  streamA.onTerminal('failed', { error_message: 'Codex A failed' });
  assert.equal(await first, null);
  assert.equal(store.getState().error, null);
  assert.equal(store.getState().activeRequestId, 'req-b');
  assert.equal(store.getState().conversationCache.a.messages.at(-1).content, 'Codex A failed');
  codex.complete('b', 'New B', 'Reply B');
  assert.equal(await second, 'b');
});

test('parallel desktop Codex streams keep their request listeners and conversation state separate', { timeout: 3000 }, async (t) => {
  store.getState().reset();
  store.setState({ conversationCache: {}, generatingConversations: {} });
  const listeners = new Set();
  const originalLookup = localStorage.getItem;
  const originalFetch = global.fetch;
  localStorage.getItem = key => key === 'nr_desktop_local_target'
    ? JSON.stringify({ kind: 'local' })
    : originalLookup(key);
  window.nrDesktop = {
    isDesktop: true,
    events: {
      onLocalAgentStream(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    localAgent: {
      async startRun({ conversationId }) {
        return {
          ok: true,
          requestId: `desktop-${conversationId}`,
          conversationId,
          userMessageId: `user-${conversationId}`,
        };
      },
    },
  };
  global.fetch = async url => {
    const id = url.split('/').at(-2);
    return Response.json({
      conversation: {
        uuid: id,
        messages: [{ uuid: `assistant-${id}`, role: 'assistant', content: `Reply ${id}` }],
        requests: [],
      },
    });
  };
  t.after(() => {
    delete window.nrDesktop;
    localStorage.getItem = originalLookup;
    global.fetch = originalFetch;
  });

  store.getState().switchConversation('a');
  const first = store.getState().sendMessage('Prompt A', undefined, 'gpt-5-codex', 'a');
  store.getState().switchConversation('b');
  const second = store.getState().sendMessage('Prompt B', undefined, 'gpt-5-codex', 'b');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(listeners.size, 2);

  const sendEvent = (id, event) => {
    for (const listener of listeners) listener({ requestId: `desktop-${id}`, ...event });
  };
  sendEvent('a', { type: 'snapshot', data: { request: { partial_content: 'Streaming A' } } });
  sendEvent('b', { type: 'snapshot', data: { request: { partial_content: 'Streaming B' } } });
  assert.equal(store.getState().conversationCache.a.currentMessage.content, 'Streaming A');
  assert.equal(store.getState().currentMessage.content, 'Streaming B');
  sendEvent('a', { type: 'terminal', status: 'completed' });
  assert.equal(await first, 'a');
  assert.equal(listeners.size, 1);
  assert.equal(store.getState().activeRequestId, 'desktop-b');
  assert.equal(store.getState().currentMessage.content, 'Streaming B');
  sendEvent('b', { type: 'terminal', status: 'completed' });
  assert.equal(await second, 'b');
  assert.equal(listeners.size, 0);
});

test('a fast local reply survives delayed history, repeat refresh and switching chats', { timeout: 3000 }, async t => {
  store.getState().reset();
  store.setState({ conversationCache: {}, generatingConversations: {} });
  const listeners = new Set();
  const initialWindow = global.window;
  const originalFetch = global.fetch;
  t.after(() => { global.window = initialWindow; global.fetch = originalFetch; });
  const savedSidebar = { ...sidebar };
  const titles = [];
  sidebar.conversations = [{ uuid: conversationId, title: 'merhaba' }];
  sidebar.setConversationTitle = (uuid, title) => titles.push([uuid, title]);
  t.after(() => Object.assign(sidebar, savedSidebar));
  const savedStorage = global.localStorage;
  const cache = new Map();
  global.localStorage = {
    getItem: key => cache.get(key) || savedStorage.getItem(key),
    setItem: (key, value) => cache.set(key, value),
    removeItem: key => cache.delete(key),
  };
  t.after(() => { global.localStorage = savedStorage; });
  let history = [];
  let request;
  global.fetch = async () => Response.json({ conversation: {
    uuid: conversationId, messages: history,
    active_request: { uuid: request, status: 'processing', parent_uuid: 'prompt' },
  } });
  global.window = {
    localStorage: { getItem: key => key === 'nr_desktop_local_target' ? '{"kind":"local"}' : 'opencode' },
    nrDesktop: {
      isDesktop: true,
      events: { onLocalAgentStream(fn) { listeners.add(fn); return () => listeners.delete(fn); } },
      localAgent: {
        async startRun({ requestId }) {
          request = requestId;
          for (const notify of listeners) {
            notify({ requestId, seq: 1, type: 'delta', data: { content_delta: 'Merhaba!' } });
            notify({ requestId, seq: 2, type: 'terminal', status: 'completed',
              data: { assistant_message_uuid: 'reply', request: { partial_content: 'Merhaba!', harnessTitle: 'Selamlama', provisionalTitle: 'merhaba', localContext: { usedTokens: 321, limit: 128000, source: "provider_usage" } } } });
          }
          return { ok: true, conversationId, requestId, userMessageId: 'prompt' };
        }
      }
    }
  };
  store.getState().switchConversation(conversationId);
  assert.equal(await store.getState().sendMessage('merhaba'), conversationId);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(listeners.size, 0);
  assert.deepEqual(titles, [[conversationId, 'Selamlama']]);
  const ids = () => store.getState().messages.map(m => m.uuid);
  assert.deepEqual(ids(), ['prompt', 'reply']);
  history = [{ role: 'user', uuid: 'prompt', content: 'merhaba', created_at: '2099-01-01T00:00:00Z' }];
  await store.getState().fetchConversation(conversationId);
  assert.equal(store.getState().isStreaming, false);
  assert.deepEqual(ids(), ['prompt', 'reply']);
  store.getState().switchConversation('other');
  await store.getState().fetchConversation(conversationId);
  assert.deepEqual(ids(), []);
  store.getState().switchConversation(conversationId);
  assert.deepEqual(ids(), ['prompt', 'reply']);
  history.push({ role: 'assistant', uuid: 'reply', parent_uuid: 'prompt', content: 'Merhaba!', request_uuid: request });
  await store.getState().fetchConversation(conversationId);
  assert.equal(store.getState().isStreaming, false);
  assert.deepEqual(ids(), ['prompt', 'reply']);
  assert.equal(store.getState().messages[1].parent, 'prompt');
  assert.equal(store.getState().messages[1].localContext.usedTokens, 321);
  store.setState({ messages: [], conversationCache: {} });
  await store.getState().fetchConversation(conversationId);
  assert.equal(store.getState().messages[1].localContext.usedTokens, 321);
  assert.ok(!cache.get("nr-local-context-v1").includes("Merhaba!"));
});

test('local OpenCode sends exact workspace model IDs and never starts a missing selection', async t => {
  store.getState().reset();
  store.setState({ conversationCache: {}, generatingConversations: {} });
  const originalWindow = global.window;
  const originalFetch = global.fetch;
  t.after(() => {
    global.window = originalWindow;
    global.fetch = originalFetch;
    catalog.length = 0;
  });
  const selected = 'ws-abc-byos-opencode-github-copilot-gpt-5-5';
  catalog.push({ name: selected, provider_name: 'opencode_sub', external_model_id: 'github-copilot/gpt-5.5' });
  const runs = [];
  global.window = {
    localStorage: { getItem: key => key === 'nr_desktop_local_target' ? '{"kind":"local"}' : 'opencode' },
    nrDesktop: {
      isDesktop: true,
      events: { onLocalAgentStream: () => () => {} },
      localAgent: { async startRun(input) { runs.push(input.modelName); return { ok: false, error: 'test stop' }; } },
    },
  };
  global.fetch = async url => url.includes('/models/ws-abc-byos-opencode-mimo/')
    ? Response.json({ external_model_id: 'opencode/mimo-v2.6-flash-free' })
    : new Response(null, { status: 404 });
  for (const model of [selected, 'ws-abc-byos-opencode-mimo', 'ws-abc-byos-opencode-unknown']) {
    store.getState().switchConversation(model);
    await store.getState().sendMessage('hello', undefined, model, model);
  }
  assert.deepEqual(runs, ['github-copilot/gpt-5.5', 'opencode/mimo-v2.6-flash-free']);
  assert.equal(store.getState().error, 'chat:store.openCodeModelMissing');
});

test('Desktop passes exact Codex and Antigravity IDs rather than the display slugs', async t => {
  store.getState().reset();
  store.setState({ conversationCache: {}, generatingConversations: {} });
  const original = global.window;
  t.after(() => { global.window = original; catalog.length = 0; });
  const runs = [];
  for (const [provider, provider_name, name, external_model_id] of [
    ['codex', 'openai_sub', 'ws-ab-byos-gpt-6-1-terra', 'gpt-6.1-terra'],
    ['antigravity', 'antigravity_sub', 'ws-ab-byos-antigravity-gemini-3-5-flash', 'gemini-3.5-flash'],
  ]) {
    catalog.push({ name, provider_name, external_model_id });
    global.window = {
      localStorage: { getItem: key => key === 'nr_desktop_local_target' ? '{"kind":"local"}' : provider },
      nrDesktop: {
        isDesktop: true,
        events: { onLocalAgentStream: () => () => {} },
        localAgent: { async startRun(input) { runs.push([input.provider, input.modelName]); return { ok: false, error: 'test stop' }; } },
      },
    };
    store.getState().switchConversation(provider);
    await store.getState().sendMessage('hello', undefined, name, provider);
  }
  assert.deepEqual(runs, [['codex', 'gpt-6.1-terra'], ['antigravity', 'gemini-3.5-flash']]);
});

test('local handoff follows only the chosen branch and bounds IPC', () => {
  const messages = [
    { uuid: 'a', role: 'user', content: 'root' },
    { uuid: 'b', role: 'assistant', parent: 'a', content: 'excluded' },
    { uuid: 'c', role: 'assistant', parent: 'a', content: 'chosen', thinking: 'secret' },
  ];
  assert.deepEqual(localHistory(messages, 'c').messages, [
    { role: 'user', content: 'root' }, { role: 'assistant', content: 'chosen' }
  ]);
  assert.deepEqual(localHistory(messages).messages, []);
  messages.push({ uuid: 'd', role: 'user', parent: 'c', content: '🧪'.repeat(100000) });
  const result = localHistory(messages, 'd');
  assert.equal(result.compacted, true);
  assert.equal(result.messages[0].content, 'root');
  assert.ok(result.messages.at(-1).content.length < 128 * 1024);
});
