---
title: Files, Terminal, Browser & Desktop
description: Edit code, run shells, preview dev servers on localhost or via proxy, and interact with a live XFCE desktop.
keywords: files, editor, terminal, pty, browser, preview, port forwarding, localhost, vnc, novnc, xfce, desktop
---

Alongside **Chat**, Neuron Runner gives you split workspace tabs so you can inspect and verify everything your agent builds without leaving the app.

## Files & Code Editor

- Browse the full directory tree of your active machine in the **Files** tab.
- Click any file to inspect or edit it directly with syntax highlighting, or jump straight from a Git diff into the editor.
- Changes made by the agent appear immediately in the editor and file tree.

## Terminal (PTY)

- Open one or more full interactive PTY shells inside the selected machine (**Local Docker**, **Local Folder**, **Cloud VM**, or self-hosted sandbox).
- Switching the active runtime automatically reconnects open terminals to the selected machine.
- Use the terminal to run tests, inspect logs, or check `git status` alongside your agent.

## Port Previews & Localhost Forwarding

When you or your agent starts an HTTP server (for example Vite on `5173`, Next.js on `3000`, or Django on `8000`):

- **Bind to `0.0.0.0` inside containers/VMs:** Make sure your server listens on `0.0.0.0` (for example `npm run dev -- --host 0.0.0.0`) so the preview proxy or port forwarder can reach it.
- **Web & Cloud preview proxy:** Neuron Runner detects listening ports and serves them over an isolated preview origin with short-lived tokens so untrusted app code never shares cookies with Neuron Runner.
- **Desktop localhost forwarding (`127.0.0.1`):** In **Desktop Control Center → Port Forwarding**, map any Cloud VM or SSH server port directly to `http://127.0.0.1:<port>` on your computer — ideal for OAuth callbacks, local cookies, or inspecting with your own browser DevTools.

## Built-in Browser & Live Desktop (VNC)

| Feature | Local Docker | Local Folder | Cloud VM | SSH Server |
| --- | --- | --- | --- | --- |
| **Files & Code Editor** | Supported | Supported | Supported | Supported via IDE / terminal |
| **Interactive Terminal** | Supported | Supported | Supported | Supported |
| **Port Preview / `127.0.0.1` Forward** | Supported | Native `localhost` | Supported (proxy + Desktop forward) | Supported via Desktop SSH tunnel |
| **Built-in Playwright Browser tool** | Supported (when enabled) | Supported (when enabled) | Supported | Depends on remote tools |
| **Live XFCE Desktop (noVNC)** | Desktop-enabled sandbox image only | Not needed (use host desktop) | Built-in with audio & fullscreen | Not managed by Neuron Runner |

## Expected result & common issues

**Expected result:** Opening **Terminal**, **Files**, or **Desktop** connects to your selected machine; starting a dev server on `0.0.0.0:<port>` makes the live preview reachable within seconds.

- **Preview returns `502 Bad Gateway` or blank page:** Confirm the dev server is still running and bound to `0.0.0.0` rather than `127.0.0.1` inside the container/VM. See [Preview doesn't open](../09-troubleshooting/01-troubleshooting.md#preview-does-not-open-or-returns-502).
- **Live Desktop shows "Desktop setup timed out" or "session stopped":** Click **Reconnect desktop** — if the Cloud VM was asleep, give it a few seconds to wake before reconnecting.
