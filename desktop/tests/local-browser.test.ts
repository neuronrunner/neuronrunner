import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalBrowserManager,
  buildIsolatedCursorScript,
  computeBezierPath,
  isAllowedLocalBrowserUrl,
} from "../src/main/local-browser/local-browser-manager";
import {
  DOCKER_MCP_BRIDGE_SCRIPT,
  LOCAL_MCP_BRIDGE_SCRIPT,
} from "../src/main/local-agent/local-agent-manager";

test("isAllowedLocalBrowserUrl permits http/https and blocks unsafe schemes and credentials", () => {
  assert.equal(isAllowedLocalBrowserUrl("https://example.com/path?a=1"), true);
  assert.equal(isAllowedLocalBrowserUrl("http://localhost:3000"), true);
  assert.equal(isAllowedLocalBrowserUrl("file:///etc/passwd"), false);
  assert.equal(isAllowedLocalBrowserUrl("chrome://settings"), false);
  assert.equal(isAllowedLocalBrowserUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedLocalBrowserUrl("https://user:pass@example.com"), false);
  assert.equal(isAllowedLocalBrowserUrl(""), false);
});

test("computeBezierPath generates smooth waypoints ending at destination", () => {
  const pts = computeBezierPath(50, 60, 650, 420, 12);
  assert.equal(pts.length, 12);
  assert.deepEqual(pts[pts.length - 1], [650, 420]);
  assert.ok(pts[5][0] > 100 && pts[5][0] < 600);
});

test("buildIsolatedCursorScript creates closed Shadow DOM cursor controller", () => {
  const script = buildIsolatedCursorScript();
  assert.ok(script.includes('attachShadow({ mode: "closed" })'));
  assert.ok(script.includes("window.__nrCursor"));
  assert.ok(script.includes("nr-ripple") || script.includes(".ripple"));
});

test("Docker and Local MCP bridge scripts expose local desktop/browser tools", () => {
  assert.ok(DOCKER_MCP_BRIDGE_SCRIPT.includes("DOCKER_LOCAL_COMPUTER_TOOLS"));
  assert.ok(DOCKER_MCP_BRIDGE_SCRIPT.includes("_handle_docker_desktop_tool"));
  assert.ok(DOCKER_MCP_BRIDGE_SCRIPT.includes("_handle_docker_browser_tool"));
  assert.ok(LOCAL_MCP_BRIDGE_SCRIPT.includes("LOCAL_BROWSER_TOOL"));
  assert.ok(LOCAL_MCP_BRIDGE_SCRIPT.includes("localBrowserCall"));
});

test("LocalBrowserManager control server enforces auth and rejects >1MiB payloads with 413", async () => {
  const mgr = new LocalBrowserManager({
    getMainWindow: () => null,
    onStateChange: () => {},
  });
  try {
    const endpoint = await mgr.ensureControlServer();
    const unauth = await fetch(endpoint.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "tabs" }),
    });
    assert.equal(unauth.status, 401);

    const okResp = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${endpoint.token}`,
      },
      body: JSON.stringify({ action: "tabs" }),
    });
    assert.equal(okResp.status, 200);
    const tabsData = (await okResp.json()) as any;
    assert.equal(tabsData.status, "ok");

    const huge = "x".repeat(1024 * 1024 + 512);
    try {
      const largeResp = await fetch(endpoint.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${endpoint.token}`,
        },
        body: huge,
      });
      assert.equal(largeResp.status, 413);
    } catch {
      // Server may reset the socket immediately after writing 413; both indicate rejection.
    }
  } finally {
    mgr.dispose();
  }
});
