# Neuron Runner Desktop

Electron desktop shell for Neuron Runner (supports both the open-source core frontend and the `neuronrunner-cloud` overlay).

## Features

- **Server Profiles (Cloud / Local / Self-Hosted):** Switch between Neuron Runner Cloud, Local Runtime, or any self-hosted backend URL. Each profile stores isolated auth tokens via Electron `safeStorage` (macOS Keychain, Windows DPAPI, Linux Secret Service).
- **Loopback Static Server:** Serves the bundled React/Vite app on `http://127.0.0.1:41937` (with automatic port fallback) and dynamically generates `/config.js` (`window.__NR_CONFIG__`) for the active profile.
- **System Browser OAuth:** Google (loopback callback) and GitHub (`neuronrunner://auth/callback` deep link + polling fallback) open in the user's system browser.
- **SSH Servers (BYO-Server):** Generates a dedicated Ed25519 keypair, imports hosts from `~/.ssh/config`, tests connectivity (OS + remote Docker detection), and opens remote workspaces in detected IDEs (`cursor`, `code`, `zed`, `agy`).
- **Localhost Port Forwarding:** Maps Cloud/HTTP preview URLs or SSH remote ports to `http://127.0.0.1:<localPort>` with reserved/busy port detection.
- **Local Docker Runtime & Installer Dependency:**
  - **Linux `.deb`:** Declares `Depends: docker.io | docker-ce | docker-ce-cli | docker-desktop` (so `apt install ./neuronrunner-desktop_*.deb` installs Docker Engine automatically) and configures `docker.service` + `docker` group membership in `postinst` (`build/linux/after-install.tpl`).
  - **Windows NSIS:** Checks for Docker Desktop during installation (`build/windows/installer.nsh`) and installs it via `winget` or the official Docker Desktop Installer if missing.
  - **macOS `.pkg`:** Checks for Docker / OrbStack in `build/macos/pkg-scripts/postinstall` and installs Docker Desktop via Homebrew or the official Apple Silicon/Intel `Docker.dmg` if missing.
  - **In-App Auto-Installer (AppImage / `.dmg` / First-Run):** Detects missing, stopped, or unpermitted Docker engines and provides 1-click installation/startup with live progress directly inside the app.
- **Native Desktop Integrations:** OS notifications on agent completion/failure, Dock/Taskbar badge counts, system tray menu, global shortcut (`Cmd/Ctrl+Shift+N`), and Control Center shortcut (`Cmd/Ctrl+Shift+D`).

## Commands

```bash
# Install Electron dependencies (isolated from core/frontend)
npm install

# Build Electron main + preload + sync web frontend bundle
npm run build

# Build with Cloud overlay (from neuronrunner-cloud root)
make desktop-build

# Run unit tests
npm test

# Launch desktop app
npm start
# Inside unprivileged Linux containers without suid chrome-sandbox:
npm run start:linux-container

# Package Linux build (AppImage + deb)
npm run dist:linux
```
