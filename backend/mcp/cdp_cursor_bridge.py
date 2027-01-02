"""Stdlib-only CDP visual cursor bridge for Playwright browser actions on DISPLAY :1.

Translates browser selectors / viewport coordinates into live X11 desktop
coordinates, glides the visible mouse cursor smoothly, emits events to the
noVNC cursor overlay (/tmp/neuronrunner-desktop-runtime/cursor-events.jsonl),
and implements smooth wheel scrolling & mouse movement over loopback CDP.
"""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import socket
import struct
import subprocess
import time
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

_CDP_WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
_CURSOR_RUNTIME_DIR = Path('/tmp/neuronrunner-desktop-runtime')
_CURSOR_EVENTS_FILE = _CURSOR_RUNTIME_DIR / 'cursor-events.jsonl'
_CURSOR_EVENTS_MAX = 65536


def _cdp_emit_cursor(event):
    try:
        _CURSOR_RUNTIME_DIR.mkdir(mode=0o700, exist_ok=True)
        payload = {'ts': round(time.time(), 4), 'source': 'browser', **event}
        line = json.dumps(payload, separators=(',', ':'), ensure_ascii=False) + '\n'
        try:
            if _CURSOR_EVENTS_FILE.is_file() and _CURSOR_EVENTS_FILE.stat().st_size > _CURSOR_EVENTS_MAX:
                tmp = _CURSOR_EVENTS_FILE.with_suffix('.jsonl.tmp')
                tmp.write_text(line, encoding='utf-8')
                tmp.chmod(0o600)
                tmp.replace(_CURSOR_EVENTS_FILE)
                return
        except OSError:
            pass
        fd = os.open(str(_CURSOR_EVENTS_FILE), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, line.encode('utf-8'))
        finally:
            os.close(fd)
    except Exception:
        pass


def _cdp_screen_size(env):
    try:
        res = subprocess.run(['xwininfo', '-root'], env=env, capture_output=True, text=True, timeout=3)
        if res.returncode == 0:
            match = re.search(r'Width:\s+(\d+)\s+Height:\s+(\d+)', res.stdout or '')
            if match:
                return int(match.group(1)), int(match.group(2))
    except Exception:
        pass
    return 1600, 900


def _cdp_mouse_location(env, screen_w, screen_h):
    try:
        res = subprocess.run(['xdotool', 'getmouselocation', '--shell'], env=env, capture_output=True, text=True, timeout=2)
        if res.returncode == 0:
            vals = dict(re.findall(r'^([A-Z]+)=(-?\d+)$', res.stdout or '', re.MULTILINE))
            if 'X' in vals and 'Y' in vals:
                return (
                    max(0, min(max(0, screen_w - 1), int(vals['X']))),
                    max(0, min(max(0, screen_h - 1), int(vals['Y']))),
                )
    except Exception:
        pass
    return screen_w // 2, screen_h // 2


def _cdp_bezier_points(x0, y0, x1, y1, steps):
    steps = max(2, int(steps))
    dx = x1 - x0
    dy = y1 - y0
    dist = math.hypot(dx, dy)
    if dist > 40.0:
        arc = min(32.0, dist * 0.08) * (1.0 if (dx + dy) >= 0 else -1.0)
        cx = (x0 + x1) * 0.5 - (dy / dist) * arc
        cy = (y0 + y1) * 0.5 + (dx / dist) * arc
    else:
        cx = (x0 + x1) * 0.5
        cy = (y0 + y1) * 0.5
    pts = []
    for i in range(1, steps + 1):
        u = i / steps
        t = 4.0 * u * u * u if u < 0.5 else 1.0 - ((-2.0 * u + 2.0) ** 3) / 2.0
        inv = 1.0 - t
        pts.append([
            int(round(inv * inv * x0 + 2.0 * inv * t * cx + t * t * x1)),
            int(round(inv * inv * y0 + 2.0 * inv * t * cy + t * t * y1)),
        ])
    pts[-1] = [int(x1), int(y1)]
    return pts


def _cdp_smooth_x11_move(env, target_x, target_y, *, screen_w, screen_h, animate=True, label=None, event_type='move'):
    tx = max(0, min(max(0, screen_w - 1), int(target_x)))
    ty = max(0, min(max(0, screen_h - 1), int(target_y)))
    x0, y0 = _cdp_mouse_location(env, screen_w, screen_h)
    dist = math.hypot(tx - x0, ty - y0)
    if not animate or dist < 3.0:
        _cdp_emit_cursor({
            'type': event_type,
            'x': tx, 'y': ty, 'to_x': tx, 'to_y': ty,
            'duration_ms': 0, 'screen_w': screen_w, 'screen_h': screen_h,
            **({'label': label} if label else {}),
        })
        subprocess.run(['xdotool', 'mousemove', str(tx), str(ty)], env=env, capture_output=True, timeout=3, check=False)
        return tx, ty

    dur = int(max(120, min(340, 105 + dist * 0.22)))
    steps = max(8, min(20, dur // 16))
    points = _cdp_bezier_points(x0, y0, tx, ty, steps)
    step_sleep = max(0.008, (dur / 1000.0) / steps)
    _cdp_emit_cursor({
        'type': event_type,
        'x': x0, 'y': y0, 'to_x': tx, 'to_y': ty,
        'points': points, 'duration_ms': dur,
        'screen_w': screen_w, 'screen_h': screen_h,
        **({'label': label} if label else {}),
    })
    cmd = ['xdotool']
    for idx, (px, py) in enumerate(points):
        cmd.extend(['mousemove', str(px), str(py)])
        if idx + 1 < len(points):
            cmd.extend(['sleep', f'{step_sleep:.3f}'])
    subprocess.run(cmd, env=env, capture_output=True, timeout=8, check=False)
    return tx, ty


class _MinimalCDPClient:
    """Tiny RFC 6455 client for loopback Chrome DevTools Protocol."""

    def __init__(self, ws_url, timeout=4.0):
        parsed = urlsplit(ws_url)
        host = parsed.hostname or '127.0.0.1'
        port = parsed.port or 9222
        path = parsed.path or '/'
        if parsed.query:
            path += '?' + parsed.query
        self._sock = socket.create_connection((host, port), timeout=timeout)
        self._sock.settimeout(timeout)
        self._buf = bytearray()
        self._next_id = 0
        key = base64.b64encode(os.urandom(16)).decode('ascii')
        req = (
            f'GET {path} HTTP/1.1\r\n'
            f'Host: {host}:{port}\r\n'
            'Upgrade: websocket\r\n'
            'Connection: Upgrade\r\n'
            f'Sec-WebSocket-Key: {key}\r\n'
            'Sec-WebSocket-Version: 13\r\n\r\n'
        ).encode('ascii')
        self._sock.sendall(req)
        while b'\r\n\r\n' not in self._buf:
            chunk = self._sock.recv(4096)
            if not chunk:
                raise RuntimeError('CDP handshake closed')
            self._buf.extend(chunk)
        header, _, rest = bytes(self._buf).partition(b'\r\n\r\n')
        self._buf = bytearray(rest)
        if b' 101 ' not in header.split(b'\r\n', 1)[0]:
            raise RuntimeError('CDP handshake rejected')

    def _send_text(self, text):
        data = text.encode('utf-8')
        mask = os.urandom(4)
        length = len(data)
        frame = bytearray([0x81])
        if length < 126:
            frame.append(0x80 | length)
        elif length < 65536:
            frame.append(0x80 | 126)
            frame.extend(struct.pack('!H', length))
        else:
            frame.append(0x80 | 127)
            frame.extend(struct.pack('!Q', length))
        frame.extend(mask)
        frame.extend(bytes(b ^ mask[i & 3] for i, b in enumerate(data)))
        self._sock.sendall(frame)

    def _read_exact(self, n):
        while len(self._buf) < n:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise EOFError('CDP connection closed')
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_control(self, opcode, payload=b''):
        data = payload[:125]
        mask = os.urandom(4)
        frame = bytearray([0x80 | (opcode & 0x0F), 0x80 | len(data)])
        frame.extend(mask)
        frame.extend(bytes(b ^ mask[i & 3] for i, b in enumerate(data)))
        self._sock.sendall(frame)

    def _recv_message(self):
        fragments = bytearray()
        in_fragment = False
        while True:
            head = self._read_exact(2)
            fin = bool(head[0] & 0x80)
            opcode = head[0] & 0x0F
            masked = bool(head[1] & 0x80)
            length = head[1] & 0x7F
            if length == 126:
                length = struct.unpack('!H', self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack('!Q', self._read_exact(8))[0]
            mask = self._read_exact(4) if masked else b''
            payload = self._read_exact(length)
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if opcode == 0x08:
                raise EOFError('CDP closed')
            if opcode == 0x09:
                # RFC 6455: echo Ping payload in masked Pong
                self._send_control(0x0A, payload)
                continue
            if opcode == 0x0A:
                continue
            if opcode in (0x01, 0x02):
                if fin and not in_fragment:
                    return payload.decode('utf-8', 'replace')
                fragments = bytearray(payload)
                in_fragment = not fin
                if fin:
                    return fragments.decode('utf-8', 'replace')
            elif opcode == 0x00 and in_fragment:
                fragments.extend(payload)
                if fin:
                    in_fragment = False
                    return fragments.decode('utf-8', 'replace')

    def call(self, method, params=None):
        self._next_id += 1
        req_id = self._next_id
        self._send_text(json.dumps({'id': req_id, 'method': method, 'params': params or {}}))
        while True:
            msg = json.loads(self._recv_message())
            if msg.get('id') == req_id:
                if 'error' in msg:
                    raise RuntimeError(str(msg['error']))
                return msg.get('result') or {}

    def close(self):
        try:
            self._sock.close()
        except Exception:
            pass


def _cdp_active_page_ws(cdp_url='http://127.0.0.1:9222'):
    try:
        with build_opener(ProxyHandler({})).open(cdp_url.rstrip('/') + '/json/list', timeout=1.5) as resp:
            targets = json.loads(resp.read(262144))
        for item in targets:
            if item.get('type') == 'page' and item.get('webSocketDebuggerUrl'):
                return item['webSocketDebuggerUrl']
    except Exception:
        pass
    return None


_RESOLVE_TARGET_JS = r"""
((target) => {
  const metrics = () => ({
    sx: window.screenX || 0,
    sy: window.screenY || 0,
    ow: window.outerWidth || window.innerWidth || 1280,
    iw: window.innerWidth || 1280,
    oh: window.outerHeight || window.innerHeight || 720,
    ih: window.innerHeight || 720,
  });
  if (!target) {
    const m = metrics();
    return { found: false, vx: Math.round(m.iw / 2), vy: Math.round(m.ih / 2), ...m };
  }
  const t = String(target).trim();
  let el = null;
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
  try {
    const textMatch = t.match(/^text=(['"]?)(.*)\1$/i);
    const hasTextMatch = t.match(/^([^:]+):has-text\((['"])(.*)\2\)$/i);
    const roleMatch = t.match(/^role=([a-zA-Z0-9_-]+)(?:\[name=(['"])(.*)\2\])?$/i);
    if (textMatch) {
      el = matchText(textMatch[2]);
    } else if (hasTextMatch) {
      el = matchText(hasTextMatch[3], hasTextMatch[1].trim() || '*');
    } else if (roleMatch) {
      const role = roleMatch[1].toLowerCase();
      const name = (roleMatch[3] || '').toLowerCase();
      const roleMap = { button: 'button,[role="button"],input[type="submit"],input[type="button"]', link: 'a,[role="link"]', textbox: 'input,textarea,[role="textbox"]', combobox: 'select,[role="combobox"]', checkbox: 'input[type="checkbox"],[role="checkbox"]' };
      const sel = roleMap[role] || `[role="${role}"]`;
      const nodes = Array.from(document.querySelectorAll(sel)).filter(visible);
      if (!name) {
        el = nodes[0] || null;
      } else {
        const exact = nodes.filter((n) => nodeText(n) === name);
        const partial = exact.length ? exact : nodes.filter((n) => nodeText(n).includes(name));
        el = partial.length ? pickSmallest(partial) : null;
      }
    } else {
      el = document.querySelector(t);
    }
  } catch (e) {
    el = null;
  }
  const m = metrics();
  if (!el || !el.getBoundingClientRect) {
    return { found: false, vx: Math.round(m.iw / 2), vy: Math.round(m.ih / 2), ...m };
  }
  let rect = el.getBoundingClientRect();
  let scrolled = false;
  if (rect.top < 0 || rect.bottom > m.ih || rect.left < 0 || rect.right > m.iw) {
    try { el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }); scrolled = true; } catch (e) {}
    rect = el.getBoundingClientRect();
  }
  return {
    found: true,
    scrolled,
    vx: Math.round(rect.left + rect.width / 2),
    vy: Math.round(rect.top + rect.height / 2),
    ...m,
  };
})
"""


def _cdp_resolve_target(client, target=None):
    expr = f'({_RESOLVE_TARGET_JS})({json.dumps(target)})'
    res = client.call('Runtime.evaluate', {'expression': expr, 'returnByValue': True})
    val = (res.get('result') or {}).get('value')
    return val if isinstance(val, dict) else None


def _viewport_to_desktop(info, vx=None, vy=None):
    sx = int(info.get('sx', 0))
    sy = int(info.get('sy', 0))
    ow = int(info.get('ow', info.get('iw', 1280)))
    iw = int(info.get('iw', 1280))
    oh = int(info.get('oh', info.get('ih', 720)))
    ih = int(info.get('ih', 720))
    left_chrome = max(0, (ow - iw) // 2)
    top_chrome = max(0, oh - ih)
    px = int(vx if vx is not None else info.get('vx', iw // 2))
    py = int(vy if vy is not None else info.get('vy', ih // 2))
    return sx + left_chrome + px, sy + top_chrome + py


def _activate_chrome_window(env):
    try:
        res = subprocess.run(['xdotool', 'search', '--onlyvisible', '--class', 'chrome'], env=env, capture_output=True, text=True, timeout=2)
        wids = [w for w in (res.stdout or '').split() if w.isdigit()]
        if wids:
            subprocess.run(['xdotool', 'windowactivate', wids[-1]], env=env, capture_output=True, timeout=2, check=False)
    except Exception:
        pass


def _visual_env(env):
    display = env.get('DISPLAY') or (':1' if Path('/tmp/.X11-unix/X1').exists() else '')
    if not display:
        return None
    return {**env, 'DISPLAY': display}


def visual_browser_pre_action(tool_name, arguments, env):
    """Best-effort smooth visible cursor animation ahead of Playwright MCP actions."""
    args = arguments if isinstance(arguments, dict) else {}
    if args.get('animate') is False:
        return
    x_env = _visual_env(env)
    if x_env is None:
        return
    cdp_url = env.get('PLAYWRIGHT_MCP_CDP_ENDPOINT') or 'http://127.0.0.1:9222'
    screen_w, screen_h = _cdp_screen_size(x_env)

    if tool_name == 'browser_navigate':
        _activate_chrome_window(x_env)
        url = str(args.get('url') or '').strip()
        host = urlsplit(url).netloc or url[:36] or 'page'
        _cdp_emit_cursor({
            'type': 'launch',
            'x': screen_w // 2, 'y': max(80, screen_h // 5),
            'screen_w': screen_w, 'screen_h': screen_h,
            'label': f'Opening {host}',
        })
        return

    interactive = {
        'browser_click', 'browser_hover', 'browser_type',
        'browser_fill_form', 'browser_select_option', 'browser_drag',
        'browser_press_key',
    }
    if tool_name not in interactive:
        return

    ws_url = _cdp_active_page_ws(cdp_url)
    if not ws_url:
        return
    client = None
    try:
        client = _MinimalCDPClient(ws_url, timeout=3.0)
        _activate_chrome_window(x_env)

        if tool_name == 'browser_drag':
            start_info = _cdp_resolve_target(client, args.get('startTarget'))
            end_info = _cdp_resolve_target(client, args.get('endTarget'))
            if start_info and end_info and start_info.get('found') and end_info.get('found'):
                sx, sy = _viewport_to_desktop(start_info)
                ex, ey = _viewport_to_desktop(end_info)
                _cdp_smooth_x11_move(x_env, sx, sy, screen_w=screen_w, screen_h=screen_h, label='Dragging')
                _cdp_emit_cursor({'type': 'drag_start', 'x': sx, 'y': sy, 'to_x': ex, 'to_y': ey, 'screen_w': screen_w, 'screen_h': screen_h, 'label': 'Dragging'})
                _cdp_smooth_x11_move(x_env, ex, ey, screen_w=screen_w, screen_h=screen_h, label='Dragging', event_type='drag_move')
                _cdp_emit_cursor({'type': 'drag_end', 'x': ex, 'y': ey, 'screen_w': screen_w, 'screen_h': screen_h})
            return

        if tool_name == 'browser_press_key':
            cx, cy = _cdp_mouse_location(x_env, screen_w, screen_h)
            key_name = str(args.get('key') or 'key')
            _cdp_emit_cursor({'type': 'press', 'x': cx, 'y': cy, 'screen_w': screen_w, 'screen_h': screen_h, 'label': f'Pressing {key_name}'})
            return

        target = args.get('target')
        if not target and tool_name == 'browser_fill_form':
            fields = args.get('fields')
            if isinstance(fields, list) and fields and isinstance(fields[0], dict):
                target = fields[0].get('ref') or fields[0].get('target') or fields[0].get('name')
        info = _cdp_resolve_target(client, target)
        if not info or not info.get('found'):
            return
        dx, dy = _viewport_to_desktop(info)
        element_desc = str(args.get('element') or '').strip()
        if tool_name == 'browser_click':
            is_dbl = bool(args.get('doubleClick'))
            btn = str(args.get('button') or 'left')
            evt_type = 'double_click' if is_dbl else ('right_click' if btn == 'right' else 'click')
            lbl = f'Clicking {element_desc[:28]}' if element_desc else ('Double-clicking' if is_dbl else ('Right-clicking' if btn == 'right' else 'Clicking'))
            _cdp_smooth_x11_move(x_env, dx, dy, screen_w=screen_w, screen_h=screen_h, label=lbl)
            time.sleep(0.03)
            _cdp_emit_cursor({'type': evt_type, 'x': dx, 'y': dy, 'button': btn, 'count': 2 if is_dbl else 1, 'screen_w': screen_w, 'screen_h': screen_h, 'label': lbl})
        elif tool_name == 'browser_hover':
            lbl = f'Hovering {element_desc[:28]}' if element_desc else 'Hovering'
            _cdp_smooth_x11_move(x_env, dx, dy, screen_w=screen_w, screen_h=screen_h, label=lbl)
        elif tool_name in ('browser_type', 'browser_fill_form', 'browser_select_option'):
            lbl = 'Selecting option' if tool_name == 'browser_select_option' else 'Typing…'
            _cdp_smooth_x11_move(x_env, dx, dy, screen_w=screen_w, screen_h=screen_h, label=lbl)
            _cdp_emit_cursor({'type': 'type', 'x': dx, 'y': dy, 'screen_w': screen_w, 'screen_h': screen_h, 'label': lbl})
    except Exception:
        pass
    finally:
        if client is not None:
            client.close()


def execute_direct_browser_action(tool_name, arguments, env):
    """Execute first-party smooth scroll / move_mouse directly over loopback CDP."""
    if tool_name not in ('browser_scroll', 'browser_move_mouse'):
        return None
    args = arguments if isinstance(arguments, dict) else {}
    cdp_url = env.get('PLAYWRIGHT_MCP_CDP_ENDPOINT') or 'http://127.0.0.1:9222'
    ws_url = _cdp_active_page_ws(cdp_url)
    if not ws_url:
        raise RuntimeError('Browser is not open yet. Call browser(action="navigate", url=...) first.')
    x_env = _visual_env(env)
    animate = args.get('animate') is not False
    client = _MinimalCDPClient(ws_url, timeout=8.0)
    try:
        info = _cdp_resolve_target(client, args.get('target')) or {'sx': 0, 'sy': 0, 'ow': 1280, 'iw': 1280, 'oh': 720, 'ih': 720, 'vx': 640, 'vy': 360}
        vx = int(args['x']) if args.get('x') is not None else int(info.get('vx', 640))
        vy = int(args['y']) if args.get('y') is not None else int(info.get('vy', 360))

        if tool_name == 'browser_move_mouse':
            if x_env is not None:
                _activate_chrome_window(x_env)
                screen_w, screen_h = _cdp_screen_size(x_env)
                dx, dy = _viewport_to_desktop(info, vx, vy)
                _cdp_smooth_x11_move(x_env, dx, dy, screen_w=screen_w, screen_h=screen_h, animate=animate, label='Moving cursor')
            client.call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': vx, 'y': vy})
            return json.dumps({'status': 'ok', 'action': 'move_mouse', 'x': vx, 'y': vy})

        direction = str(args.get('direction') or 'down').strip().lower()
        if direction not in ('up', 'down', 'left', 'right'):
            raise RuntimeError("scroll direction must be 'up', 'down', 'left', or 'right'")
        amount = max(1, min(100, int(args.get('amount') or 5)))
        total_px = amount * 120
        total_dx = total_px if direction == 'right' else (-total_px if direction == 'left' else 0)
        total_dy = total_px if direction == 'down' else (-total_px if direction == 'up' else 0)
        steps = max(4, min(12, amount + 3)) if animate else 1
        step_dx = total_dx / steps
        step_dy = total_dy / steps
        step_delay = 0.028 if animate else 0.0

        if x_env is not None:
            _activate_chrome_window(x_env)
            screen_w, screen_h = _cdp_screen_size(x_env)
            dx, dy = _viewport_to_desktop(info, vx, vy)
            _cdp_smooth_x11_move(x_env, dx, dy, screen_w=screen_w, screen_h=screen_h, animate=animate, label=f'Scrolling {direction}')
            _cdp_emit_cursor({
                'type': 'scroll',
                'x': dx, 'y': dy,
                'direction': direction, 'amount': amount,
                'duration_ms': int(steps * step_delay * 1000),
                'screen_w': screen_w, 'screen_h': screen_h,
                'label': f'Scrolling {direction}',
            })
        client.call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': vx, 'y': vy})
        for idx in range(steps):
            client.call('Input.dispatchMouseEvent', {
                'type': 'mouseWheel',
                'x': vx,
                'y': vy,
                'deltaX': step_dx,
                'deltaY': step_dy,
            })
            if idx + 1 < steps and step_delay > 0:
                time.sleep(step_delay)
        return json.dumps({'status': 'ok', 'action': 'scroll', 'direction': direction, 'amount': amount, 'x': vx, 'y': vy})
    finally:
        client.close()
