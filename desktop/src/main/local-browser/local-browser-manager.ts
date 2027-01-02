import crypto from "node:crypto";
import http from "node:http";
import type { BrowserWindow, Rectangle } from "electron";

export interface LocalBrowserState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  attached: boolean;
  visible: boolean;
  interactive: boolean;
  agentActive: boolean;
  agentAction: string;
  agentLabel: string;
}

export interface LocalBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function isAllowedLocalBrowserUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

export function computeBezierPath(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  steps: number
): Array<[number, number]> {
  const count = Math.max(2, Math.round(steps));
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  let cx = (x0 + x1) * 0.5;
  let cy = (y0 + y1) * 0.5;
  if (dist > 40) {
    const arc = Math.min(34, dist * 0.08) * (dx + dy >= 0 ? 1 : -1);
    cx -= (dy / dist) * arc;
    cy += (dx / dist) * arc;
  }
  const points: Array<[number, number]> = [];
  for (let i = 1; i <= count; i++) {
    const u = i / count;
    const t = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    const inv = 1 - t;
    points.push([
      Math.round(inv * inv * x0 + 2 * inv * t * cx + t * t * x1),
      Math.round(inv * inv * y0 + 2 * inv * t * cy + t * t * y1),
    ]);
  }
  points[points.length - 1] = [Math.round(x1), Math.round(y1)];
  return points;
}

export function buildIsolatedCursorScript(): string {
  return `(function(){
  if (window.__nrCursor) return;
  var host = null, shadow = null, layer = null, node = null, badge = null, badgeText = null, scrollEl = null, dragLine = null, dragDot = null;
  var curX = 0, curY = 0, animId = 0, idleTimer = 0, scrollTimer = 0, pressTimer = 0, dragging = false, dragSX = 0, dragSY = 0, hidden = false;
  function ensureDom(){
    if (host && host.isConnected) return;
    if (!document.documentElement) return;
    host = document.createElement("div");
    host.id = "__nr_agent_cursor_host";
    host.style.cssText = "position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important;";
    shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = '<style>'
      + '.layer{position:fixed;inset:0;pointer-events:none;overflow:hidden;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}'
      + '.drag-svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;}'
      + '.node{position:absolute;left:0;top:0;opacity:0;transform:translate3d(-100px,-100px,0);transition:opacity .22s ease;will-change:transform,opacity;}'
      + '.node.visible{opacity:1;}'
      + '.arrow{display:block;width:24px;height:24px;filter:drop-shadow(0 2px 5px rgba(0,0,0,.5));transition:transform 90ms ease;}'
      + '.node.pressing .arrow{transform:scale(.84);}'
      + '.badge{position:absolute;left:18px;top:18px;display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;background:rgba(10,10,18,.88);border:1px solid rgba(129,140,248,.48);color:#f4f4f5;font-size:11px;font-weight:500;line-height:1.2;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.38);backdrop-filter:blur(6px);}'
      + '.dot{width:6px;height:6px;border-radius:999px;background:#818cf8;box-shadow:0 0 8px #818cf8;flex-shrink:0;}'
      + '.scroll{position:absolute;left:22px;top:-4px;width:20px;height:20px;border-radius:999px;background:rgba(99,102,241,.92);color:#fff;font-size:12px;font-weight:700;display:none;align-items:center;justify-content:center;box-shadow:0 2px 10px rgba(99,102,241,.5);animation:nrsp .45s ease-in-out infinite alternate;}'
      + '.scroll.show{display:flex;}'
      + '.ripple{position:absolute;width:14px;height:14px;margin-left:-7px;margin-top:-7px;border-radius:999px;border:2.5px solid #818cf8;background:rgba(99,102,241,.22);pointer-events:none;animation:nrrip .52s cubic-bezier(.16,1,.3,1) forwards;}'
      + '.ripple.right{border-color:#f59e0b;background:rgba(245,158,11,.22);}'
      + '@keyframes nrrip{0%{transform:scale(.45);opacity:.95;}100%{transform:scale(3.1);opacity:0;}}'
      + '@keyframes nrsp{0%{transform:translateY(-2px);}100%{transform:translateY(2px);}}'
      + '</style>'
      + '<div class="layer"><svg class="drag-svg"><line class="dl" x1="0" y1="0" x2="0" y2="0" stroke="#818cf8" stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round" opacity="0"/><circle class="dd" cx="0" cy="0" r="4.5" fill="#6366f1" stroke="#fff" stroke-width="1.5" opacity="0"/></svg>'
      + '<div class="node"><svg class="arrow" viewBox="0 0 24 24" fill="none"><path d="M3.5 2.5L19.5 11.2L12.4 13.1L9.6 20.2L3.5 2.5Z" fill="#6366f1" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/></svg>'
      + '<div class="scroll"></div><div class="badge"><span class="dot"></span><span class="bt"></span></div></div></div>';
    document.documentElement.appendChild(host);
    layer = shadow.querySelector(".layer");
    node = shadow.querySelector(".node");
    badge = shadow.querySelector(".badge");
    badgeText = shadow.querySelector(".bt");
    scrollEl = shadow.querySelector(".scroll");
    dragLine = shadow.querySelector(".dl");
    dragDot = shadow.querySelector(".dd");
    layer.style.display = hidden ? "none" : "block";
  }
  function renderPos(x, y){
    curX = x; curY = y;
    if (!node) return;
    node.style.transform = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0)";
    if (dragging && dragLine && dragDot){
      dragLine.setAttribute("x1", dragSX.toFixed(1));
      dragLine.setAttribute("y1", dragSY.toFixed(1));
      dragLine.setAttribute("x2", x.toFixed(1));
      dragLine.setAttribute("y2", y.toFixed(1));
      dragLine.setAttribute("opacity", "0.9");
      dragDot.setAttribute("cx", dragSX.toFixed(1));
      dragDot.setAttribute("cy", dragSY.toFixed(1));
      dragDot.setAttribute("opacity", "0.95");
    }
  }
  function setLabel(lbl){
    if (!badge || !badgeText) return;
    if (lbl){ badgeText.textContent = lbl; badge.style.display = "inline-flex"; }
    else { badgeText.textContent = ""; badge.style.display = "none"; }
  }
  function bump(){
    if (idleTimer) clearTimeout(idleTimer);
    if (node) node.classList.add("visible");
    idleTimer = setTimeout(function(){
      if (node) node.classList.remove("visible");
      dragging = false;
      if (dragLine) dragLine.setAttribute("opacity", "0");
      if (dragDot) dragDot.setAttribute("opacity", "0");
    }, 3200);
  }
  function ripple(x, y, isRight, delay){
    setTimeout(function(){
      if (!layer || hidden) return;
      var el = document.createElement("div");
      el.className = "ripple" + (isRight ? " right" : "");
      el.style.left = x.toFixed(1) + "px";
      el.style.top = y.toFixed(1) + "px";
      layer.appendChild(el);
      setTimeout(function(){ el.remove(); }, 560);
    }, delay || 0);
  }
  window.__nrCursor = {
    setVisible: function(v){ hidden = !v; if (layer) layer.style.display = hidden ? "none" : "block"; },
    move: function(pts, dur, lbl){
      ensureDom(); setLabel(lbl || ""); bump();
      if (animId){ cancelAnimationFrame(animId); animId = 0; }
      if (!pts || !pts.length) return;
      if (!dur || dur <= 16 || pts.length === 1){ renderPos(pts[pts.length - 1][0], pts[pts.length - 1][1]); return; }
      var start = performance.now();
      function step(now){
        var p = Math.min(1, (now - start) / dur);
        var idx = Math.min(pts.length - 1, Math.floor(p * (pts.length - 1)));
        var nxt = Math.min(pts.length - 1, idx + 1);
        var loc = p * (pts.length - 1) - idx;
        renderPos(pts[idx][0] + (pts[nxt][0] - pts[idx][0]) * loc, pts[idx][1] + (pts[nxt][1] - pts[idx][1]) * loc);
        if (p < 1) animId = requestAnimationFrame(step); else { animId = 0; renderPos(pts[pts.length - 1][0], pts[pts.length - 1][1]); }
      }
      animId = requestAnimationFrame(step);
    },
    click: function(x, y, opts){
      ensureDom(); var o = opts || {}; setLabel(o.label || "Clicking"); bump(); renderPos(x, y);
      if (node){ node.classList.add("pressing"); if (pressTimer) clearTimeout(pressTimer); pressTimer = setTimeout(function(){ node && node.classList.remove("pressing"); }, 130); }
      ripple(x, y, o.button === "right", 0);
      if (o.doubleClick) ripple(x, y, false, 140);
    },
    scroll: function(x, y, dir, dur, lbl){
      ensureDom(); setLabel(lbl || ("Scrolling " + dir)); bump(); renderPos(x, y);
      if (scrollEl){
        var arrows = { up: "\\u2191", down: "\\u2193", left: "\\u2190", right: "\\u2192" };
        scrollEl.textContent = arrows[dir] || "\\u2195";
        scrollEl.classList.add("show");
        if (scrollTimer) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(function(){ scrollEl && scrollEl.classList.remove("show"); }, Math.max(500, (dur || 240) + 260));
      }
    },
    dragStart: function(x, y, lbl){ ensureDom(); dragging = true; dragSX = x; dragSY = y; setLabel(lbl || "Dragging"); bump(); renderPos(x, y); },
    dragEnd: function(x, y){ ensureDom(); dragging = false; if (dragLine) dragLine.setAttribute("opacity", "0"); if (dragDot) dragDot.setAttribute("opacity", "0"); renderPos(x, y); },
    badge: function(x, y, lbl){ ensureDom(); setLabel(lbl || ""); bump(); renderPos(x, y); }
  };
})();`;
}

const FIND_ELEMENT_HELPER_JS = `
  const visible = (node) => {
    if (!node || !node.getBoundingClientRect) return false;
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const nodeText = (n) => (n.innerText || n.textContent || n.getAttribute('aria-label') || n.getAttribute('placeholder') || n.getAttribute('title') || n.value || '').trim().toLowerCase();
  const pickSmallest = (nodes) => {
    let best = null, bestArea = Infinity;
    for (const n of nodes) {
      const r = n.getBoundingClientRect();
      const area = r.width * r.height;
      if (area < bestArea) { best = n; bestArea = area; }
    }
    return best;
  };
  const matchTextIn = (needle, selector) => {
    const want = needle.toLowerCase();
    const list = Array.from(document.querySelectorAll(selector)).filter(visible);
    const exact = list.filter((n) => nodeText(n) === want);
    if (exact.length) return pickSmallest(exact);
    const partial = list.filter((n) => nodeText(n).includes(want));
    if (partial.length) return pickSmallest(partial);
    return null;
  };
  const matchText = (needle, selector) => {
    if (selector) return matchTextIn(needle, selector);
    return matchTextIn(needle, 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],label,summary,h1,h2,h3,h4')
      || matchTextIn(needle, 'span,div,li,p,td,th');
  };
  const findElement = (rawTarget) => {
    const t = String(rawTarget || '').trim();
    if (!t) return null;
    try {
      const textMatch = t.match(/^text=(['"]?)(.*)\\1$/i);
      const hasTextMatch = t.match(/^([^:]+):has-text\\((['"])(.*)\\2\\)$/i);
      const roleMatch = t.match(/^role=([a-zA-Z0-9_-]+)(?:\\[name=(['"])(.*)\\2\\])?$/i);
      if (textMatch) return matchText(textMatch[2]);
      if (hasTextMatch) return matchText(hasTextMatch[3], hasTextMatch[1].trim() || '*');
      if (roleMatch) {
        const role = roleMatch[1].toLowerCase();
        const name = (roleMatch[3] || '').toLowerCase();
        const map = { button: 'button,[role="button"],input[type="submit"],input[type="button"]', link: 'a,[role="link"]', textbox: 'input,textarea,[role="textbox"]', combobox: 'select,[role="combobox"]', checkbox: 'input[type="checkbox"],[role="checkbox"]' };
        const nodes = Array.from(document.querySelectorAll(map[role] || ('[role="' + role + '"]'))).filter(visible);
        if (!name) return nodes[0] || null;
        const exact = nodes.filter((n) => nodeText(n) === name);
        if (exact.length) return pickSmallest(exact);
        const partial = nodes.filter((n) => nodeText(n).includes(name));
        return partial.length ? pickSmallest(partial) : null;
      }
      return document.querySelector(t);
    } catch {
      return null;
    }
  };
`;

const RESOLVE_ELEMENT_EXPR = `((target) => {
  const iw = window.innerWidth || 1024;
  const ih = window.innerHeight || 720;
  if (!target) return { found: false, x: Math.round(iw / 2), y: Math.round(ih / 2), iw, ih };
  ${FIND_ELEMENT_HELPER_JS}
  const el = findElement(target);
  if (!el || !el.getBoundingClientRect) return { found: false, x: Math.round(iw / 2), y: Math.round(ih / 2), iw, ih };
  let rect = el.getBoundingClientRect();
  if (rect.top < 0 || rect.bottom > ih || rect.left < 0 || rect.right > iw) {
    try { el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }); } catch {}
    rect = el.getBoundingClientRect();
  }
  return { found: true, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), iw, ih, tag: el.tagName.toLowerCase() };
})`;

const SNAPSHOT_EXPR = `(() => {
  const title = document.title || '';
  const url = location.href;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0;
  };
  const items = [];
  const interactive = document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="tab"],[role="menuitem"],h1,h2,h3');
  let idx = 0;
  for (const el of interactive) {
    if (idx >= 120) break;
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' || tag === 'textarea' ? 'textbox' : tag);
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.textContent || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const id = el.id ? ('#' + el.id) : '';
    const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 80) : '';
    if (!label && !id && !href) continue;
    idx++;
    items.push('- [' + role + '] ' + JSON.stringify(label) + (id ? (' selector=' + id) : '') + (href ? (' href=' + href) : '') + ' @(' + Math.round(r.left + r.width / 2) + ',' + Math.round(r.top + r.height / 2) + ')');
  }
  const text = (document.body ? (document.body.innerText || '') : '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 3000);
  return 'Page: ' + title + '\\nURL: ' + url + '\\n\\nInteractive elements:\\n' + items.join('\\n') + '\\n\\nVisible text excerpt:\\n' + text;
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface LocalBrowserManagerOptions {
  getMainWindow: () => BrowserWindow | null;
  onStateChange: (state: LocalBrowserState) => void;
}

export class LocalBrowserManager {
  private view: any = null;
  private attachedWindow: BrowserWindow | null = null;
  private bounds: Rectangle = { x: 0, y: 0, width: 1280, height: 800 };
  private hasMeasuredBounds = false;
  private visible = false;
  private interactive = false;
  private agentActive = false;
  private agentAction = "";
  private agentLabel = "";
  private agentIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private curX = 320;
  private curY = 220;
  private isolatedWorldId: number | null = null;
  private debuggerAttached = false;
  private consoleLogs: Array<{ level: string; text: string; ts: number }> = [];
  private networkLogs: Array<{ url: string; method: string; status?: number }> = [];
  private controlServer: http.Server | null = null;
  private controlPort = 0;
  private readonly controlToken = crypto.randomBytes(32).toString("hex");
  private readonly opts: LocalBrowserManagerOptions;

  constructor(opts: LocalBrowserManagerOptions) {
    this.opts = opts;
  }

  getState(): LocalBrowserState {
    const wc = this.view?.webContents;
    const alive = Boolean(wc && !wc.isDestroyed());
    return {
      url: alive ? wc.getURL() || "" : "",
      title: alive ? wc.getTitle() || "" : "",
      loading: alive ? wc.isLoading() : false,
      canGoBack: alive ? wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.() ?? false : false,
      canGoForward: alive ? wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.() ?? false : false,
      attached: Boolean(this.attachedWindow && !this.attachedWindow.isDestroyed() && this.view),
      visible: this.visible,
      interactive: this.interactive,
      agentActive: this.agentActive,
      agentAction: this.agentAction,
      agentLabel: this.agentLabel,
    };
  }

  private emitState(): void {
    try {
      this.opts.onStateChange(this.getState());
    } catch {
      // ignore
    }
  }

  private bumpAgentState(action: string, label: string): void {
    this.agentActive = true;
    this.agentAction = action;
    this.agentLabel = label;
    if (this.agentIdleTimer) clearTimeout(this.agentIdleTimer);
    this.agentIdleTimer = setTimeout(() => {
      this.agentActive = false;
      this.agentAction = "";
      this.agentLabel = "";
      this.emitState();
    }, 3200);
    this.emitState();
  }

  async ensureControlServer(): Promise<{ url: string; token: string }> {
    if (this.controlServer && this.controlPort > 0) {
      return { url: `http://127.0.0.1:${this.controlPort}/browser`, token: this.controlToken };
    }
    const server = http.createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/browser") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
        return;
      }
      const auth = String(req.headers.authorization || "");
      const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const a = Buffer.from(provided);
      const b = Buffer.from(this.controlToken);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      let tooLarge = false;
      req.on("data", (chunk: Buffer) => {
        if (tooLarge) return;
        total += chunk.length;
        if (total > 1024 * 1024) {
          tooLarge = true;
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Payload too large" }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (tooLarge) return;
        void (async () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            const action = String(parsed.action || "").trim();
            const args = parsed.arguments && typeof parsed.arguments === "object" ? parsed.arguments : parsed;
            const result = await this.executeAction(action, args);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(result));
          } catch (err: any) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: err?.message || "Local browser action failed." }));
          }
        })();
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          this.controlPort = addr.port;
        }
        resolve();
      });
    });
    this.controlServer = server;
    return { url: `http://127.0.0.1:${this.controlPort}/browser`, token: this.controlToken };
  }

  private ensureView(): any {
    if (this.view && this.view.webContents && !this.view.webContents.isDestroyed()) {
      return this.view;
    }
    // Lazy require so pure helpers stay importable in Node unit tests without Electron runtime.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require("electron") as typeof import("electron");
    const view = new electron.WebContentsView({
      webPreferences: {
        partition: "persist:nr-agent-browser",
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
      },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }: { url: string }) => {
      if (isAllowedLocalBrowserUrl(url)) {
        void wc.loadURL(url);
      }
      return { action: "deny" };
    });
    wc.on("will-navigate", (event: any, url: string) => {
      if (!isAllowedLocalBrowserUrl(url)) {
        event.preventDefault();
      }
    });
    wc.on("did-start-loading", () => this.emitState());
    wc.on("did-stop-loading", () => {
      this.isolatedWorldId = null;
      this.emitState();
    });
    wc.on("did-navigate", () => {
      this.isolatedWorldId = null;
      this.emitState();
    });
    wc.on("did-navigate-in-page", () => this.emitState());
    wc.on("page-title-updated", () => this.emitState());
    wc.on("console-message", (_ev: any, level: number, message: string) => {
      const levels = ["verbose", "info", "warning", "error"];
      this.consoleLogs.push({ level: levels[level] || "info", text: String(message).slice(0, 1000), ts: Date.now() });
      if (this.consoleLogs.length > 200) this.consoleLogs.shift();
    });
    wc.session.webRequest.onCompleted({ urls: ["http://*/*", "https://*/*"] }, (details: any) => {
      this.networkLogs.push({ url: details.url, method: details.method, status: details.statusCode });
      if (this.networkLogs.length > 200) this.networkLogs.shift();
    });

    this.view = view;
    this.debuggerAttached = false;
    this.isolatedWorldId = null;
    this.attachIfWindowReady();
    return view;
  }

  private attachIfWindowReady(): void {
    const win = this.opts.getMainWindow();
    if (!win || win.isDestroyed() || !this.view) return;
    if (this.attachedWindow !== win) {
      try {
        win.contentView.addChildView(this.view);
        this.attachedWindow = win;
        win.once("closed", () => {
          if (this.attachedWindow === win) {
            this.attachedWindow = null;
          }
        });
      } catch {
        // ignore if already attached
      }
    }
    this.applyBounds();
  }

  private applyBounds(): void {
    if (!this.view) return;
    try {
      const width = this.bounds.width >= 10 ? Math.round(this.bounds.width) : 1280;
      const height = this.bounds.height >= 10 ? Math.round(this.bounds.height) : 800;
      const x = Math.max(0, Math.round(this.bounds.x));
      const y = Math.max(0, Math.round(this.bounds.y));
      const shouldShow = Boolean(this.visible && this.hasMeasuredBounds && this.bounds.width >= 10 && this.bounds.height >= 10);
      // Keep a real non-zero layout surface even while hidden so background agent
      // navigate/snapshot/screenshot actions render properly before the panel opens.
      this.view.setBounds({ x, y, width, height });
      if (typeof this.view.setVisible === "function") {
        this.view.setVisible(shouldShow);
      } else if (!shouldShow) {
        this.view.setBounds({ x: -10000, y: -10000, width, height });
      }
    } catch {
      // ignore
    }
  }

  setBounds(bounds: LocalBrowserBounds): { ok: boolean } {
    this.bounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    this.hasMeasuredBounds = this.bounds.width >= 10 && this.bounds.height >= 10;
    this.ensureView();
    this.attachIfWindowReady();
    return { ok: true };
  }

  setVisible(visible: boolean): { ok: boolean } {
    this.visible = Boolean(visible);
    if (this.visible) {
      this.ensureView();
      this.attachIfWindowReady();
    } else {
      this.applyBounds();
    }
    this.emitState();
    return { ok: true };
  }

  setInteractive(interactive: boolean): { ok: boolean } {
    this.interactive = Boolean(interactive);
    void this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.setVisible(${JSON.stringify(!this.interactive)})`);
    if (this.interactive && this.view?.webContents && !this.view.webContents.isDestroyed()) {
      this.view.webContents.focus();
    }
    this.emitState();
    return { ok: true };
  }

  private async ensureDebugger(): Promise<any> {
    const view = this.ensureView();
    const wc = view.webContents;
    if (!this.debuggerAttached || !wc.debugger.isAttached()) {
      try {
        wc.debugger.attach("1.3");
      } catch {
        // already attached
      }
      this.debuggerAttached = true;
      await wc.debugger.sendCommand("Page.enable").catch(() => undefined);
      await wc.debugger.sendCommand("Runtime.enable").catch(() => undefined);
    }
    return wc.debugger;
  }

  private async ensureCursorWorld(): Promise<number | null> {
    const dbg = await this.ensureDebugger();
    try {
      const tree = await dbg.sendCommand("Page.getFrameTree");
      const frameId = tree?.frameTree?.frame?.id;
      if (!frameId) return null;
      if (this.isolatedWorldId === null) {
        const created = await dbg.sendCommand("Page.createIsolatedWorld", {
          frameId,
          worldName: "nr-agent-cursor",
          grantUniveralAccess: false,
        });
        this.isolatedWorldId = created?.executionContextId ?? null;
      }
      if (this.isolatedWorldId !== null) {
        await dbg.sendCommand("Runtime.evaluate", {
          contextId: this.isolatedWorldId,
          expression: buildIsolatedCursorScript(),
        });
        await dbg.sendCommand("Runtime.evaluate", {
          contextId: this.isolatedWorldId,
          expression: `window.__nrCursor && window.__nrCursor.setVisible(${JSON.stringify(!this.interactive)})`,
        });
      }
      return this.isolatedWorldId;
    } catch {
      this.isolatedWorldId = null;
      return null;
    }
  }

  private async evalInCursorWorld(expression: string): Promise<void> {
    if (!this.view || this.view.webContents.isDestroyed()) return;
    try {
      const ctxId = await this.ensureCursorWorld();
      if (ctxId === null) return;
      const dbg = await this.ensureDebugger();
      await dbg.sendCommand("Runtime.evaluate", { contextId: ctxId, expression });
    } catch {
      this.isolatedWorldId = null;
    }
  }

  private async resolveElement(target?: string): Promise<{ found: boolean; x: number; y: number; iw: number; ih: number }> {
    const dbg = await this.ensureDebugger();
    const res = await dbg.sendCommand("Runtime.evaluate", {
      expression: `${RESOLVE_ELEMENT_EXPR}(${JSON.stringify(target || "")})`,
      returnByValue: true,
    });
    const val = res?.result?.value;
    if (val && typeof val === "object") return val;
    return { found: false, x: 400, y: 300, iw: 1024, ih: 720 };
  }

  private async glideCursor(targetX: number, targetY: number, label: string, animate = true): Promise<void> {
    const dbg = await this.ensureDebugger();
    const dist = Math.hypot(targetX - this.curX, targetY - this.curY);
    if (!animate || dist < 3) {
      this.curX = targetX;
      this.curY = targetY;
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.move([[${targetX},${targetY}]], 0, ${JSON.stringify(label)})`);
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: targetX, y: targetY });
      return;
    }
    const dur = Math.round(Math.max(120, Math.min(340, 105 + dist * 0.22)));
    const steps = Math.max(8, Math.min(20, Math.floor(dur / 16)));
    const points = computeBezierPath(this.curX, this.curY, targetX, targetY, steps);
    const fullPts = [[this.curX, this.curY], ...points];
    const stepMs = Math.max(8, Math.round(dur / steps));
    await this.evalInCursorWorld(
      `window.__nrCursor && window.__nrCursor.move(${JSON.stringify(fullPts)}, ${dur}, ${JSON.stringify(label)})`
    );
    for (let i = 0; i < points.length; i++) {
      const [px, py] = points[i];
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py });
      if (i + 1 < points.length) await sleep(stepMs);
    }
    this.curX = targetX;
    this.curY = targetY;
  }

  async navigateUser(rawUrl: string): Promise<{ ok: boolean; url?: string; error?: string }> {
    const candidate = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    if (!isAllowedLocalBrowserUrl(candidate)) {
      return { ok: false, error: "Only http:// and https:// addresses are allowed." };
    }
    const view = this.ensureView();
    this.attachIfWindowReady();
    try {
      await view.webContents.loadURL(candidate);
      this.isolatedWorldId = null;
      this.emitState();
      return { ok: true, url: view.webContents.getURL() || candidate };
    } catch (err: any) {
      // Benign client-side redirect / superseded navigation returns ERR_ABORTED (-3).
      const isAborted = err?.code === "ERR_ABORTED" || err?.errno === -3;
      const current = view.webContents.isDestroyed() ? "" : view.webContents.getURL() || "";
      if (isAborted && current && isAllowedLocalBrowserUrl(current)) {
        this.isolatedWorldId = null;
        this.emitState();
        return { ok: true, url: current };
      }
      return { ok: false, error: err?.message || "Failed to load URL." };
    }
  }

  goBack(): { ok: boolean } {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) {
      if (wc.navigationHistory?.canGoBack?.()) wc.navigationHistory.goBack();
      else if (wc.canGoBack?.()) wc.goBack();
    }
    return { ok: true };
  }

  goForward(): { ok: boolean } {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) {
      if (wc.navigationHistory?.canGoForward?.()) wc.navigationHistory.goForward();
      else if (wc.canGoForward?.()) wc.goForward();
    }
    return { ok: true };
  }

  reload(): { ok: boolean } {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.reload();
    return { ok: true };
  }

  async executeAction(action: string, args: Record<string, any> = {}): Promise<Record<string, any>> {
    const op = String(action || "").trim().toLowerCase();
    const animate = args.animate !== false;

    if (op === "navigate") {
      const rawUrl = String(args.url || "").trim();
      if (!rawUrl) return { error: "browser action 'navigate' requires: url" };
      const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      if (!isAllowedLocalBrowserUrl(normalized)) return { error: "Blocked URL protocol. Use http:// or https://." };
      const host = (() => { try { return new URL(normalized).host; } catch { return normalized.slice(0, 32); } })();
      this.bumpAgentState("navigate", `Opening ${host}`);
      const nav = await this.navigateUser(normalized);
      if (!nav.ok) return { error: nav.error || "Navigation failed" };
      await sleep(200);
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.badge(${this.curX}, ${this.curY}, ${JSON.stringify(`Opened ${host}`)})`);
      return { status: "ok", action: "navigate", url: nav.url, title: this.getState().title };
    }

    if (op === "back") {
      this.bumpAgentState("back", "Going back");
      this.goBack();
      await sleep(250);
      return { status: "ok", action: "back", url: this.getState().url };
    }

    if (op === "close") {
      this.setVisible(false);
      return { status: "ok", action: "close" };
    }

    if (op === "wait") {
      const sec = Math.max(0.1, Math.min(15, Number(args.time || 1)));
      await sleep(sec * 1000);
      return { status: "ok", action: "wait", seconds: sec };
    }

    if (op === "console") {
      return { status: "ok", action: "console", messages: this.consoleLogs.slice(-50) };
    }

    if (op === "network") {
      return { status: "ok", action: "network", requests: this.networkLogs.slice(-50) };
    }

    if (op === "tabs") {
      return {
        status: "ok",
        action: "tabs",
        tabs: [{ index: 0, url: this.getState().url, title: this.getState().title, active: true }],
      };
    }

    const dbg = await this.ensureDebugger();

    if (op === "snapshot") {
      const res = await dbg.sendCommand("Runtime.evaluate", { expression: SNAPSHOT_EXPR, returnByValue: true });
      return { status: "ok", action: "snapshot", result: String(res?.result?.value || "") };
    }

    if (op === "find") {
      const text = args.text ? String(args.text) : "";
      const regex = args.regex ? String(args.regex) : "";
      const res = await dbg.sendCommand("Runtime.evaluate", {
        expression: `(() => {
          const body = document.body ? (document.body.innerText || '') : '';
          const lines = body.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);
          const re = ${regex ? `new RegExp(${JSON.stringify(regex)}, 'i')` : "null"};
          const needle = ${JSON.stringify(text.toLowerCase())};
          const matches = lines.filter(l => re ? re.test(l) : (needle ? l.toLowerCase().includes(needle) : false)).slice(0, 40);
          return matches.join('\\n');
        })()`,
        returnByValue: true,
      });
      return { status: "ok", action: "find", result: String(res?.result?.value || "") };
    }

    if (op === "move_mouse" || op === "hover") {
      const loc = args.target ? await this.resolveElement(String(args.target)) : null;
      const x = typeof args.x === "number" ? args.x : loc?.x ?? this.curX;
      const y = typeof args.y === "number" ? args.y : loc?.y ?? this.curY;
      const lbl = op === "hover" ? (args.element ? `Hovering ${String(args.element).slice(0, 28)}` : "Hovering") : "Moving cursor";
      this.bumpAgentState(op, lbl);
      await this.glideCursor(x, y, lbl, animate);
      return { status: "ok", action: op, x, y };
    }

    if (op === "click") {
      const loc = args.target ? await this.resolveElement(String(args.target)) : null;
      if (args.target && loc && !loc.found && typeof args.x !== "number") {
        return { error: `Element not found for target: ${args.target}` };
      }
      const x = typeof args.x === "number" ? args.x : loc?.x ?? this.curX;
      const y = typeof args.y === "number" ? args.y : loc?.y ?? this.curY;
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
      const clickCount = args.doubleClick ? 2 : 1;
      const lbl = args.element ? `Clicking ${String(args.element).slice(0, 28)}` : args.doubleClick ? "Double-clicking" : button === "right" ? "Right-clicking" : "Clicking";
      this.bumpAgentState("click", lbl);
      await this.glideCursor(x, y, lbl, animate);
      if (animate) await sleep(35);
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.click(${x}, ${y}, ${JSON.stringify({ button, doubleClick: Boolean(args.doubleClick), label: lbl })})`);
      for (let c = 1; c <= clickCount; c++) {
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: c });
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: c });
        if (c < clickCount) await sleep(70);
      }
      return { status: "ok", action: "click", x, y, button, clickCount };
    }

    if (op === "scroll") {
      const direction = ["up", "down", "left", "right"].includes(String(args.direction || "down")) ? String(args.direction || "down") : "down";
      const amount = Math.max(1, Math.min(100, Number(args.amount || 5)));
      const loc = args.target ? await this.resolveElement(String(args.target)) : null;
      const x = typeof args.x === "number" ? args.x : loc?.x ?? Math.round((loc?.iw || 900) / 2);
      const y = typeof args.y === "number" ? args.y : loc?.y ?? Math.round((loc?.ih || 650) / 2);
      const lbl = `Scrolling ${direction}`;
      const totalPx = amount * 120;
      const totalDx = direction === "right" ? totalPx : direction === "left" ? -totalPx : 0;
      const totalDy = direction === "down" ? totalPx : direction === "up" ? -totalPx : 0;
      const steps = animate ? Math.max(4, Math.min(12, amount + 3)) : 1;
      const stepDelay = animate ? 28 : 0;
      this.bumpAgentState("scroll", lbl);
      await this.glideCursor(x, y, lbl, animate);
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.scroll(${x}, ${y}, ${JSON.stringify(direction)}, ${steps * stepDelay}, ${JSON.stringify(lbl)})`);
      for (let i = 0; i < steps; i++) {
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: totalDx / steps, deltaY: totalDy / steps });
        if (i + 1 < steps && stepDelay > 0) await sleep(stepDelay);
      }
      return { status: "ok", action: "scroll", direction, amount, x, y };
    }

    if (op === "drag") {
      const sLoc = args.startTarget ? await this.resolveElement(String(args.startTarget)) : null;
      const eLoc = args.endTarget ? await this.resolveElement(String(args.endTarget)) : null;
      const sx = typeof args.x === "number" ? args.x : sLoc?.x ?? this.curX;
      const sy = typeof args.y === "number" ? args.y : sLoc?.y ?? this.curY;
      const ex = typeof args.to_x === "number" ? args.to_x : eLoc?.x ?? sx;
      const ey = typeof args.to_y === "number" ? args.to_y : eLoc?.y ?? sy;
      this.bumpAgentState("drag", "Dragging");
      await this.glideCursor(sx, sy, "Dragging", animate);
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.dragStart(${sx}, ${sy}, "Dragging")`);
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: sx, y: sy, button: "left", clickCount: 1 });
      await this.glideCursor(ex, ey, "Dragging", animate);
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: ex, y: ey, button: "left", clickCount: 1 });
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.dragEnd(${ex}, ${ey})`);
      return { status: "ok", action: "drag", from: [sx, sy], to: [ex, ey] };
    }

    if (op === "type") {
      const text = String(args.text ?? "");
      if (args.target) {
        const loc = await this.resolveElement(String(args.target));
        if (!loc.found) return { error: `Element not found for target: ${args.target}` };
        this.bumpAgentState("type", "Typing…");
        await this.glideCursor(loc.x, loc.y, "Typing…", animate);
        await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.click(${loc.x}, ${loc.y}, {"label":"Typing…"})`);
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: loc.x, y: loc.y, button: "left", clickCount: 1 });
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: loc.x, y: loc.y, button: "left", clickCount: 1 });
      } else {
        this.bumpAgentState("type", "Typing…");
        await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.badge(${this.curX}, ${this.curY}, "Typing…")`);
      }
      await dbg.sendCommand("Input.insertText", { text });
      if (args.submit) {
        await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      }
      return { status: "ok", action: "type", length: text.length };
    }

    if (op === "press_key") {
      const key = String(args.key || "").trim();
      if (!key) return { error: "browser action 'press_key' requires: key" };
      this.bumpAgentState("press_key", `Pressing ${key}`);
      await this.evalInCursorWorld(`window.__nrCursor && window.__nrCursor.badge(${this.curX}, ${this.curY}, ${JSON.stringify(`Pressing ${key}`)})`);
      const vk = key === "Enter" ? 13 : key === "Escape" ? 27 : key === "Tab" ? 9 : key === "Backspace" ? 8 : 0;
      await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key, ...(vk ? { windowsVirtualKeyCode: vk } : {}) });
      await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key, ...(vk ? { windowsVirtualKeyCode: vk } : {}) });
      return { status: "ok", action: "press_key", key };
    }

    if (op === "select_option") {
      const target = String(args.target || "");
      const values = Array.isArray(args.values) ? args.values.map(String) : [];
      if (!target || !values.length) return { error: "select_option requires target and values" };
      const loc = await this.resolveElement(target);
      if (loc.found) {
        this.bumpAgentState("select_option", "Selecting option");
        await this.glideCursor(loc.x, loc.y, "Selecting option", animate);
      }
      const res = await dbg.sendCommand("Runtime.evaluate", {
        expression: `(() => {
          ${FIND_ELEMENT_HELPER_JS}
          const el = findElement(${JSON.stringify(target)});
          if (!el || el.tagName.toLowerCase() !== 'select') return { ok: false, error: 'Select element not found' };
          const want = new Set(${JSON.stringify(values)});
          for (const opt of Array.from(el.options)) {
            opt.selected = want.has(opt.value) || want.has(opt.textContent.trim());
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, value: el.value };
        })()`,
        returnByValue: true,
      });
      return res?.result?.value?.ok ? { status: "ok", action: "select_option", value: res.result.value.value } : { error: res?.result?.value?.error || "select_option failed" };
    }

    if (op === "screenshot") {
      const format = args.type === "jpeg" ? "jpeg" : args.type === "webp" ? "webp" : "png";
      const shot = await dbg.sendCommand("Page.captureScreenshot", {
        format,
        fromSurface: true,
        ...(args.fullPage ? { captureBeyondViewport: true } : {}),
      });
      const data = String(shot?.data || "");
      const mime = `image/${format}`;
      return {
        status: "ok",
        action: "screenshot",
        image_url: `data:${mime};base64,${data}`,
        mime,
        url: this.getState().url,
        title: this.getState().title,
        message: "Browser screenshot captured and attached to your visual context.",
      };
    }

    if (op === "evaluate") {
      const fn = String(args.function || "").trim();
      if (!fn) return { error: "browser action 'evaluate' requires: function" };
      const res = await dbg.sendCommand("Runtime.evaluate", {
        expression: `(() => { const __nr_eval = (${fn}); return typeof __nr_eval === "function" ? __nr_eval() : __nr_eval; })()`,
        returnByValue: true,
        awaitPromise: true,
      });
      return { status: "ok", action: "evaluate", result: res?.result?.value };
    }

    return { error: `Unsupported local browser action: ${op}` };
  }

  dispose(): void {
    if (this.agentIdleTimer) {
      clearTimeout(this.agentIdleTimer);
      this.agentIdleTimer = null;
    }
    if (this.controlServer) {
      try {
        this.controlServer.close();
      } catch {
        // ignore
      }
      this.controlServer = null;
      this.controlPort = 0;
    }
    if (this.view && this.attachedWindow && !this.attachedWindow.isDestroyed()) {
      try {
        this.attachedWindow.contentView.removeChildView(this.view);
      } catch {
        // ignore
      }
    }
    if (this.view?.webContents && !this.view.webContents.isDestroyed()) {
      try {
        if (this.view.webContents.debugger.isAttached()) {
          this.view.webContents.debugger.detach();
        }
        this.view.webContents.close();
      } catch {
        // ignore
      }
    }
    this.view = null;
    this.attachedWindow = null;
  }
}
