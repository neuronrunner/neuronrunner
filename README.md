# Neuron Runner

<p align="center">
  <img src="assets/readme-cover.png" alt="Neuron Runner — your agent works in the cloud, with its own computer" width="100%">
</p>

Neuron Runner is an open-source AI coding workspace and multi-model agent platform — available as a **native desktop app** (macOS, Windows, Linux) and a **self-hosted web stack**. Run Claude Code, Codex, OpenCode, Antigravity, or BYOK models inside isolated local Docker containers, `bwrap`-sandboxed local folders, SSH servers, or remote workspaces — with interactive terminals, port previews, Git/GitHub PR workflows, MCP connectors, and live multi-device sync.

![Django](https://img.shields.io/badge/Django-5.2-092E20?style=flat-square&logo=django)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite)
![Electron](https://img.shields.io/badge/Desktop-Electron-47848F?style=flat-square&logo=electron)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript)
![Docker](https://img.shields.io/badge/Sandbox-Docker-2496ED?style=flat-square&logo=docker)
![License](https://img.shields.io/badge/License-AGPLv3-blue?style=flat-square)

---

## Install Desktop App (one command)

Install the native **Neuron Runner Desktop** app (with automatic background updates, OS Keychain token encryption, local Docker & `bwrap` folder execution, SSH BYO-Server, and `127.0.0.1` port forwarding):

### macOS & Linux

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/desktop/install.sh | bash
```

- **macOS (Apple Silicon & Intel):** Downloads and installs the matching `.dmg` into `/Applications` (set `NR_INSTALL_METHOD=pkg` for the `.pkg` installer with automatic Docker setup).
- **Linux (Ubuntu / Debian):** Installs the `.deb` package via `apt` (automatically recommends Docker Engine and configures the `docker` group).
- **Linux (Fedora / Arch / Portable / No sudo):** Installs the `.AppImage` to `~/.local/bin/neuronrunner-desktop` and registers a desktop launcher (set `NR_INSTALL_METHOD=appimage` to force AppImage).

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/desktop/install.ps1 | iex
```

Downloads the latest Windows NSIS installer (`.exe`), verifies its SHA-256 checksum, and launches setup (with optional automatic Docker Desktop setup; set `$env:NR_SILENT = "1"` for silent `/S` installation).

> Prefer manual installers? Grab `.dmg`, `.pkg`, `.exe`, `.deb`, or `.AppImage` directly from [GitHub Releases](https://github.com/neuronrunner/neuronrunner/releases).

---

## Architecture

```text
+-------------------------------------------------------------------------+
|         Web App (React 19 + Vite)  &  Desktop App (Electron)            |
|  Chat | File Explorer | Code Editor | PTY Terminal | Git & PR | Browser |
|       Desktop: Local Docker / bwrap Folder | SSH | Port Forwarding      |
+------------------------------------+------------------------------------+
                                     | HTTP (REST / Sync) + WebSocket (WS)
+------------------------------------v------------------------------------+
|              Django 5.2 ASGI API (Uvicorn + uvloop + Channels)          |
|   chat | sandbox | mcp | model | openai_compat | authentication | user  |
+----+-----------------------+-----------------------+--------------------+
     |                       |                       |
+----v--------+       +------v------+       +--------v---------+
| PostgreSQL  |       |    Redis    |       |  Docker Engine   |
| + pgvector  |       | - Channels  |       | - 1 container /  |
| - Users     |       | - Streams   |       |   workspace      |
| - Chats     |       | - Cache     |       | - Persistent     |
| - Memory    |       | - Preview   |       |   /workspace vol |
| - Secrets   |       | - WS tickets|       | - PTY + tools    |
+-------------+       +-------------+       +--------+---------+
                                                     |
                                            +--------v---------+
                                            | Preview Proxy    |
                                            | (port 8090)      |
                                            | Isolated origin  |
                                            +------------------+
```

## Key Features

- **Native Desktop App (macOS, Windows, Linux)**: Frameless custom titlebar, OS Keychain (`safeStorage`) token encryption, system-browser PKCE OAuth, background delta auto-updates (`electron-updater`), and native completion alerts.
- **Zero-Cost Local Agent Execution + On-Demand Live Sync**: Run Claude Code, Codex, OpenCode, or Antigravity locally inside managed Docker containers or `bwrap`-sandboxed local folders, with an offline-resilient sync outbox and live multi-device watch/cancel over `/ws/desktop-link/`.
- **SSH BYO-Server & Localhost Port Forwarding**: Connect your own Linux/GPU servers with auto-generated Ed25519 keys, import `~/.ssh/config`, open remote workspaces in Cursor / VS Code / Zed, and forward remote ports directly to `127.0.0.1`.
- **Isolated Docker Sandboxes**: Every self-hosted workspace gets an isolated Docker container with a persistent `/workspace` mount, memory/CPU/PID limits (`--pids-limit 256`, `--security-opt no-new-privileges`), and automatic workspace secret injection.
- **Multi-Model Chat & Tool Calling**: Stream responses from OpenAI, Anthropic, Google Gemini, OpenRouter, xAI, DeepSeek, Ollama, or any OpenAI-compatible endpoint via BYOK (workspace-level encrypted provider keys) or server-configured models.
- **OpenAI-Compatible Gateway (`/v1/chat/completions`)**: Connect external tools (Continue.dev, Open WebUI, custom scripts) using Neuron Runner API keys.
- **Interactive Browser Terminal**: Full PTY shell (`xterm.js` + Django Channels WebSocket) running inside your workspace container with one-time signed WebSocket tickets.
- **Isolated-Origin Live Port Previews**: Automatically detects HTTP servers running inside your workspace container and serves them through an isolated reverse proxy on port `8090`.
- **Integrated Git & GitHub PR Studio**: Browse branches, inspect staged/unstaged diffs, commit changes, clone repositories, and review GitHub pull requests and issues.
- **Team Workspaces & Encrypted Secrets**: Invite teammates with owner/admin/member roles, share workspace sandboxes and encrypted environment variables (`.env` bulk import supported).
- **Model Context Protocol (MCP)**: Connect remote MCP servers with OAuth/bearer auth and expose their tools directly to the chat agent.
- **Persistent Agent Memory & Notes**: Store user preferences and project/workspace notes with optional `pgvector` semantic search (gracefully falls back to lexical search when no embedding model is configured).

---

## Install on a VPS (one command)

On a fresh Ubuntu/Debian server (2 GB RAM+, ports 80/443 open) this installs Docker, the app, HTTPS, sandbox network isolation, daily backups and an admin account. No `.env` editing:

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh | sudo bash
```

No domain? It uses a free `<ip>.sslip.io` name. See [Install on a VPS](docs/02-self-hosting/04-vps-install.md) for options, local models (Ollama/vLLM), backups and updates.

---

## Quick Start (Docker Compose)

### Prerequisites
- Docker Engine & Docker Compose v2
- At least one LLM API key (e.g. OpenRouter, OpenAI, Anthropic, Gemini, or a local Ollama instance)

### 1. Clone and configure environment

```bash
git clone https://github.com/neuronrunner/neuronrunner.git
cd neuronrunner
cp backend/.env.example backend/.env
```

`backend/.env` is optional for a local try-out: without it, Docker Compose uses the defaults in `backend/.env.example` (debug mode with an insecure development `SECRET_KEY`). For anything beyond local use, create `backend/.env` and set at least:
- `SECRET_KEY` (generate with `python3 -c "import secrets; print(secrets.token_urlsafe(50))"`)
- No LLM key is needed here: each workspace connects its own API key or subscription on first sign-in (the **Hello** page)

### 2. Build the sandbox image

```bash
docker build -f Dockerfile.sandbox -t neuronrunner-sandbox:latest .
```

> If you skip this step, Neuron Runner automatically falls back to `python:3.11-slim`.

### 3. Start the stack

```bash
docker compose up -d --build
```

Services will be available at:
- **Frontend**: http://localhost:3000
- **Backend API**: http://localhost:8000
- **Port Preview Proxy**: http://localhost:8090

---

## Local Development

### Backend (Django 5.2 ASGI)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python manage.py migrate
python manage.py createsuperuser
uvicorn app.asgi:application --host 0.0.0.0 --port 8000 --loop uvloop --http httptools --ws auto
```

To enable isolated-origin local port previews in development, run the preview proxy in a second terminal:

```bash
python manage.py run_preview_proxy --host 127.0.0.1 --port 8090
```

### Frontend (React 19 + Vite 8)

```bash
cd frontend
npm ci
cp .env.example .env.local
npm run dev
```

The frontend dev server runs at http://localhost:3000 and connects to `VITE_API_URL` (`http://localhost:8000`).

### Desktop App (Electron)

```bash
cd desktop
npm ci
npm run build
npm start
```

See [desktop/README.md](desktop/README.md) for packaging (`.dmg`, `.pkg`, `.exe`, `.deb`, `.AppImage`) and container launch options.

---

## Project Structure

```text
.
├── Dockerfile.sandbox        # Docker image used for workspace sandboxes
├── docker-compose.yml        # Full self-hosted stack (Postgres, Redis, Backend, Proxy, Frontend)
├── backend/
│   ├── app/                  # Django settings, ASGI, root URLs, health & config endpoints
│   ├── authentication/       # JWT auth, email OTP, Google/GitHub OAuth, optional Turnstile
│   ├── chat/                 # Streaming LLM chat, tool calling, memory, notes, attachments
│   ├── mcp/                  # Model Context Protocol client, OAuth & tool execution
│   ├── model/                # Model catalog and reasoning specs
│   ├── openai_compat/        # OpenAI-compatible /v1/chat/completions proxy
│   ├── sandbox/              # Docker sandbox runtime, PTY terminal, port preview, Git, BYOK, secrets
│   └── user/                 # Custom User model, profiles, API keys
├── frontend/
│   ├── src/                  # React 19 + TypeScript application
│   ├── tests/                # Node test suite
│   └── scripts/              # Test runner & SEO prerenderer
└── desktop/
    ├── src/                  # Electron main, preload, local agent, sync, SSH & port forwarder
    ├── build/                # Platform installer hooks (Linux deb, Windows NSIS, macOS pkg)
    ├── install.sh            # One-command macOS & Linux desktop installer
    ├── install.ps1           # One-command Windows PowerShell desktop installer
    └── tests/                # Desktop service unit tests
```

---

## Running Tests

### Backend

```bash
cd backend
python manage.py check
python manage.py test
```

### Frontend

```bash
cd frontend
npm run typecheck
npm test
npm run build
```

### Desktop

```bash
cd desktop
npm run typecheck
npm test
```

---

## Configuration Reference

Key environment variables in `backend/.env`:

| Variable | Description | Default |
| --- | --- | --- |
| `SECRET_KEY` | Django cryptographic secret key (required in production) | — |
| `DEBUG` | Enable debug mode (`True` / `False`) | `False` |
| `DB_ENGINE` | Database backend (`django.db.backends.postgresql` or `sqlite3`) | `sqlite3` (dev) |
| `REDIS_URL` | Redis URL for Channels, cache, WS tickets, and preview tokens | `redis://127.0.0.1:6379/0` |
| `SANDBOX_PROVIDER` | Sandbox runtime provider | `docker` |
| `DOCKER_SANDBOX_IMAGE` | Preferred Docker image for workspace sandboxes | `neuronrunner-sandbox:latest` |
| `DOCKER_SANDBOX_FALLBACK_IMAGE` | Fallback image if preferred image is not built locally | `python:3.11-slim` |
| `LOCAL_WORKSPACE_ROOT` | Host directory storing persistent workspace files | `backend/workspaces` |
| `PREVIEW_PROXY_BASE_URL` | Base URL of the isolated-origin port preview proxy | `http://127.0.0.1:8090` |
| `FRONTEND_BASE_URL` | Public URL of the frontend (used for CORS & OAuth redirects) | `http://localhost:3000` |
| `OPENROUTER_API_KEY` | Optional; only for `openrouter:` memory embeddings and admin catalog tools (chat always uses workspace keys) | — |
| `MEMORY_EMBEDDING_MODEL` | Optional embedding model (e.g. `openrouter:openai/text-embedding-3-small`) | `""` (lexical fallback) |
| `TURNSTILE_REQUIRED` | Require Cloudflare Turnstile on auth endpoints | `False` |
| `REMOTE_ONLY_MCP` | Restrict user-added MCP connectors to remote HTTP/SSE servers | `True` |

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Neuron Runner is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [LICENSE](LICENSE) for the full text.
