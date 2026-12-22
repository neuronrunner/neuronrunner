# Neuron Runner Desktop

Native Electron desktop application for Neuron Runner — run AI coding agents locally in Docker containers or sandboxed folders, connect SSH servers, forward remote ports to `127.0.0.1`, and sync live across devices.

## One-Command Install

### macOS & Linux

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/desktop/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/desktop/install.ps1 | iex
```

## Features

- **Server Profiles (Cloud / Local / Self-Hosted):** Switch between Neuron Runner Cloud, Local Runtime, or any self-hosted backend URL. Each profile stores isolated auth tokens via Electron `safeStorage` (macOS Keychain, Windows DPAPI, Linux Secret Service).
- **Loopback Static Server:** Serves the bundled React/Vite app on `http://127.0.0.1:41937` (with automatic port fallback) and dynamically generates `/config.js` (`window.__NR_CONFIG__`) for the active profile.
- **System Browser OAuth (PKCE):** Google and GitHub sign-in open in the user's system browser using loopback PKCE or `neuronrunner://auth/callback` deep links.
- **Local Execution & On-Demand Cloud Sync:** Run agents locally in managed Docker containers or Dockerless local folders (with `bwrap` sandboxing on Linux), with an offline-resilient outbox and on-demand multi-device live streaming/cancel via `/ws/desktop-link/`.
- **SSH Servers (BYO-Server):** Generates a dedicated Ed25519 keypair, imports hosts from `~/.ssh/config`, tests connectivity (OS + remote Docker detection), and opens remote workspaces in detected IDEs (`cursor`, `code`, `zed`, `agy`).
- **Localhost Port Forwarding:** Maps HTTP preview URLs or SSH remote ports to `http://127.0.0.1:<localPort>` with reserved/busy port detection.
- **Local Docker Runtime & Installer Integration:**
  - **Linux `.deb`:** Recommends `docker.io | docker-ce | docker-desktop` and configures `docker.service` + `docker` group membership in `postinst` (`build/linux/after-install.tpl`).
  - **Windows NSIS:** Checks for Docker Desktop during installation (`build/windows/installer.nsh`) and installs it via `winget` or the official Docker Desktop Installer if missing.
  - **macOS `.pkg`:** Checks for Docker / OrbStack in `build/macos/pkg-scripts/postinstall` and installs Docker Desktop via Homebrew or the official Apple Silicon/Intel `Docker.dmg` if missing.
  - **In-App Auto-Installer (AppImage / `.dmg` / First-Run):** Detects missing, stopped, or unpermitted Docker engines and provides 1-click installation/startup with live progress directly inside the app.
- **Automatic Updates & Native Integrations:** Background delta updates via `electron-updater` (GitHub Releases), OS notifications on agent completion/failure, Dock/Taskbar badge counts, system tray menu, global shortcut (`Cmd/Ctrl+Shift+N`), and Control Center shortcut (`Cmd/Ctrl+Shift+D`).

## Commands

```bash
# Install Electron dependencies (isolated from frontend/)
npm install

# Build Electron main + preload + sync web frontend bundle
npm run build

# Run unit tests & typecheck
npm run typecheck
npm test

# Launch desktop app
npm start
# Inside unprivileged Linux containers without suid chrome-sandbox:
npm run start:linux-container

# Package installers
npm run dist:linux   # AppImage + .deb
npm run dist:mac     # .dmg + .pkg + .zip
npm run dist:win     # NSIS .exe
```
