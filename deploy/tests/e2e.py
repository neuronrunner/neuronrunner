"""End-to-end check of a running stack through Caddy (HTTPS, WebSocket, preview origin).

Runs inside a throwaway container on the stack's network, so it needs no
trusted certificate (the local CA is self-signed; verification is skipped for
this test client only):

  docker run --rm --network neuronrunner_default \
    --add-host api.<domain>:<caddy-ip> --add-host preview.<domain>:<caddy-ip> \
    -v deploy/tests/e2e.py:/e2e.py -e APP=... -e API=... -e PREVIEW=... -e EMAIL=... -e PASSWORD=... \
    <backend image> python /e2e.py
"""
import asyncio, json, os, ssl, subprocess, sys, time, urllib.request, urllib.error, uuid

APP, API, PREVIEW = os.environ["APP"], os.environ["API"], os.environ["PREVIEW"]
EMAIL, PASSWORD = os.environ["EMAIL"], os.environ["PASSWORD"]
CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
results = []

def check(name, ok, detail=""):
    results.append(ok); print(("PASS  " if ok else "FAIL  ") + name + (f"  [{detail}]" if detail else ""), flush=True)

def call(method, url, body=None, token=None, headers=None):
    h = {"Content-Type": "application/json", "Origin": f"https://{APP}", **(headers or {})}
    if token: h["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, context=CTX, timeout=60) as r:
            raw = r.read(); return r.status, (json.loads(raw) if raw[:1] in b"{[" else raw.decode()), dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read(); 
        try: return e.code, json.loads(raw), dict(e.headers)
        except Exception: return e.code, raw.decode()[:200], dict(e.headers)

st, login, _ = call("POST", f"https://{API}/auth/login/", {"email": EMAIL, "password": PASSWORD})
check("login with the installer-created admin", st == 200 and "access" in login, f"status={st}")
token = login["access"]

st, sbs, _ = call("GET", f"https://{API}/sandbox/sandboxes/", token=token)
rows = sbs if isinstance(sbs, list) else sbs.get("results", [])
if not rows:
    st, ws, _ = call("GET", f"https://{API}/sandbox/workspaces/", token=token)
    wrows = ws if isinstance(ws, list) else ws.get("results", [])
    check("personal workspace exists", st == 200 and len(wrows) >= 1, f"workspaces={len(wrows)}")
    st, created, _ = call("POST", f"https://{API}/sandbox/sandboxes/", {"display_name": "e2e", "workspace_uuid": wrows[0]["uuid"]}, token=token)
    check("create sandbox", st in (200, 201), f"status={st} {str(created)[:150]}")
    rows = [created]
sb = rows[0]; sid = sb["uuid"]
print(f"      sandbox {sid}")

st, started, _ = call("POST", f"https://{API}/sandbox/sandboxes/{sid}/start/", token=token)
check("start sandbox container", st in (200, 201, 202), f"status={st} {str(started)[:150]}")

async def terminal():
    import websockets
    st, tk, _ = call("POST", f"https://{API}/sandbox/sandboxes/{sid}/terminal-ticket/", token=token)
    check("terminal ticket issued", st == 200 and "ticket" in tk, f"status={st}")
    marker = uuid.uuid4().hex[:8]
    out = ""
    async with websockets.connect(f"wss://{API}/ws/sandbox/terminal/{sid}/?cols=100&rows=30", ssl=CTX,
                                  additional_headers={"Origin": f"https://{APP}"}, open_timeout=20) as ws:
        await ws.send(json.dumps({"type": "auth", "ticket": tk["ticket"]}))
        await asyncio.sleep(2)
        await ws.send(json.dumps({"type": "input", "data": "(python3 -m http.server 8123 --directory /tmp >/dev/null 2>&1 &)\n"}))
        await ws.send(json.dumps({"type": "input", "data": f"echo NR_{marker}_$(whoami)_$(pwd | tr / :)\n"}))
        deadline = time.time() + 40
        def done(): return f"NR_{marker}_root_:" in out
        while time.time() < deadline and not done():
            try:
                msg = json.loads(await asyncio.wait_for(ws.recv(), 5))
                if msg.get("type") == "output": out += msg.get("data", "")
            except asyncio.TimeoutError: pass
    seen = [f"NR_{marker}_root_:..."] if f"NR_{marker}_root_:" in out else []
    check("terminal WebSocket via Caddy runs a command in the sandbox", bool(seen), seen[0] if seen else out[-200:])
    return marker

marker = asyncio.run(terminal())

# Put a file in the served dir, then open the preview.
subprocess.run(["true"])
time.sleep(2)
st, pv, _ = call("POST", f"https://{API}/sandbox/sandboxes/{sid}/port-preview/", {"port": 8123, "path": "/"}, token=token)
check("create port preview", st == 200 and "url" in pv, f"status={st} {str(pv)[:200]}")
if st == 200:
    url = pv["url"]
    check("preview URL is on the isolated preview origin", url.startswith(f"https://{PREVIEW}/"), url.split("?")[0])
    check("preview origin differs from the app origin", PREVIEW != APP)
    # follow bootstrap: sets cookie then redirects
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k): return None
    op = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=CTX))
    try: op.open(url, timeout=20); r = None
    except urllib.error.HTTPError as e: r = e
    check("preview bootstrap sets cookie and redirects", r is not None and r.code == 302 and "Set-Cookie" in r.headers, f"{r.code if r else None}")
    cookie = r.headers["Set-Cookie"].split(";")[0] if r else ""
    req = urllib.request.Request(f"https://{PREVIEW}/", headers={"Cookie": cookie})
    try:
        with urllib.request.urlopen(req, context=CTX, timeout=20) as resp: body = resp.read().decode(); code = resp.status
    except urllib.error.HTTPError as e: body, code = e.read().decode()[:200], e.code
    check("preview proxy reaches the sandbox server (directory listing)", code == 200 and "Directory listing" in body, f"status={code} {body[:80]!r}")
    req = urllib.request.Request(f"https://{PREVIEW}/")
    try: urllib.request.urlopen(req, context=CTX, timeout=20); c2 = 200
    except urllib.error.HTTPError as e: c2 = e.code
    check("preview without cookie is rejected", c2 == 403, f"status={c2}")

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
