const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const vm = require("node:vm");

function loadTsModule(relPath, customRequire = require, extraGlobals = {}) {
  const fullPath = path.resolve(__dirname, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const out = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const context = {
    exports: {},
    module: { exports: {} },
    require: customRequire,
    Date,
    Map,
    Set,
    Array,
    Number,
    Math,
    JSON,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    ...extraGlobals,
  };
  context.module.exports = context.exports;
  vm.runInNewContext(out, context);
  return context.module.exports;
}

test("orderConversationMessages never places an assistant reply above its parent user prompt", () => {
  const { orderConversationMessages } = loadTsModule("../src/components/chat/message-order.ts");

  // Reproduces the exact local-agent bug: assistant created_at was stamped before
  // /conversations/sync/start/ created the user message on the server.
  const messages = [
    {
      uuid: "user-1",
      role: "user",
      content: "merhaba",
      parent: null,
      created_at: "2027-01-01T15:30:39.200Z",
    },
    {
      uuid: "asst-1",
      role: "assistant",
      content: "Merhaba! Size nasıl yardımcı olabilirim?",
      parent: "user-1",
      created_at: "2027-01-01T15:30:38.000Z",
    },
  ];

  const ordered = orderConversationMessages(messages);
  assert.deepEqual(
    Array.from(ordered, (m) => m.uuid),
    ["user-1", "asst-1"]
  );
});

test("orderConversationMessages keeps multi-turn parent chains intact even with clock skew", () => {
  const { orderConversationMessages } = loadTsModule("../src/components/chat/message-order.ts");

  const messages = [
    { uuid: "u2", role: "user", parent: null, created_at: "2027-01-01T15:31:00.000Z" },
    { uuid: "a1", role: "assistant", parent: "u1", created_at: "2027-01-01T15:30:00.000Z" },
    { uuid: "u1", role: "user", parent: null, created_at: "2027-01-01T15:30:05.000Z" },
    { uuid: "a2", role: "assistant", parent: "u2", created_at: "2027-01-01T15:30:55.000Z" },
  ];

  const ordered = orderConversationMessages(messages);
  assert.deepEqual(
    Array.from(ordered, (m) => m.uuid),
    ["u1", "a1", "u2", "a2"]
  );
});

test("orderConversationMessages handles sibling retries and missing timestamps safely", () => {
  const { orderConversationMessages } = loadTsModule("../src/components/chat/message-order.ts");

  const messages = [
    { uuid: "u1", role: "user", parent: null, created_at: "2027-01-01T15:30:05.000Z" },
    { uuid: "a1-err", role: "assistant", parent: "u1", created_at: "2027-01-01T15:30:06.000Z" },
    { uuid: "a1-ok", role: "assistant", parent: "u1" },
  ];

  const ordered = orderConversationMessages(messages);
  assert.equal(ordered[0].uuid, "u1");
  assert.equal(ordered.length, 3);
  assert.ok(ordered.slice(1).some((m) => m.uuid === "a1-err"));
  assert.ok(ordered.slice(1).some((m) => m.uuid === "a1-ok"));
});

test("subscribeToLocalAgentRun replays buffered early terminal events, deduplicates seq, and preserves assistant_message_uuid", () => {
  let activeListener = null;
  let unsubscribed = false;
  const fakeWindow = {
    nrDesktop: {
      isDesktop: true,
      events: {
        onLocalAgentStream: (cb) => {
          activeListener = cb;
          return () => {
            unsubscribed = true;
            activeListener = null;
          };
        },
      },
    },
  };

  const { subscribeToLocalAgentRun } = loadTsModule(
    "../src/lib/request-stream.ts",
    (id) => (id.startsWith("@/") ? {} : require(id)),
    { window: fakeWindow }
  );

  const deltas = [];
  let terminal = null;

  subscribeToLocalAgentRun({
    requestId: "req-1",
    bufferedEvents: [
      { requestId: "req-1", seq: 1, type: "delta", data: { content_delta: "Hi" } },
      { requestId: "req-1", seq: 1, type: "delta", data: { content_delta: "Hi" } },
      {
        requestId: "req-1",
        seq: 2,
        type: "terminal",
        status: "completed",
        data: {
          status: "completed",
          assistant_message_uuid: "asst-real-uuid",
          request: { uuid: "req-1", status: "completed", partial_content: "Hi" },
        },
      },
    ],
    onSnapshot: () => {},
    onDelta: (d) => deltas.push(d),
    onTerminal: (status, payload) => {
      terminal = { status, payload };
    },
  });

  assert.equal(deltas.length, 1);
  assert.equal(terminal?.status, "completed");
  assert.equal(terminal?.payload?.assistant_message_uuid, "asst-real-uuid");
  assert.equal(unsubscribed, true);
  assert.equal(activeListener, null);
});

test("a late reply stays with its prompt even when both prompts share a timestamp", () => {
  const { orderConversationMessages } = loadTsModule("../src/components/chat/message-order.ts");
  const time = "2027-01-01T15:30:05.000Z";
  const input = [
    { uuid: "u1", role: "user", created_at: time },
    { uuid: "u2", role: "user", created_at: time },
    { uuid: "a2", role: "assistant", parent: "u2", created_at: time },
    { uuid: "a1", role: "assistant", parent: "u1", created_at: "2027-01-01T15:30:10.000Z" },
  ];
  assert.deepEqual(Array.from(orderConversationMessages(input), m => m.uuid), ["u1", "a1", "u2", "a2"]);
});

test("cycles and missing parents never drop messages or loop", () => {
  const { orderConversationMessages } = loadTsModule("../src/components/chat/message-order.ts");
  const input = [{ uuid: "a", parent: "b" }, { uuid: "b", parent: "a" }, { uuid: "c", parent: "unknown" }];
  assert.deepEqual(Array.from(orderConversationMessages(input), m => m.uuid).sort(), ["a", "b", "c"]);
});
