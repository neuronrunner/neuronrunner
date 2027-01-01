---
title: Architecture
description: How the React frontend, Django ASGI backend, sandboxes, and preview proxy fit together.
keywords: architecture, react, vite, django, asgi, daphne, channels, postgres, pgvector, redis, docker, preview proxy
---

Neuron Runner is a React single-page app (also packaged as an Electron Desktop app) talking to a Django ASGI backend. The backend stores state in PostgreSQL and Redis and runs isolated sandboxes per workspace.

```text
React 19 + Vite web app / Neuron Runner Desktop
  Chat | Files | Editor | Terminal | Git & PRs | Browser | VNC
        │  HTTP (REST / SSE) + WebSocket
        ▼
Django 5.2 ASGI API (Daphne + Channels)
  chat | sandbox | mcp | model | issues | authentication | user
   │              │                 │
   ▼              ▼                 ▼
PostgreSQL     Redis             Docker / Cloud VM ──► Preview proxy (:8090)
+ pgvector     channels, cache,  isolated runtime
               WS tickets,       per workspace
               preview tokens
```

## Backend apps

| App | Responsibility |
| --- | --- |
| `authentication` | JWT auth, email one-time codes, Google and GitHub OAuth, optional Turnstile |
| `chat` | Streaming LLM chat, tool calling, memory, notes, attachments |
| `sandbox` | Docker/VM runtime, PTY terminal, port previews, Git, BYOK keys, secrets |
| `mcp` | Model Context Protocol client, OAuth, and tool execution |
| `model` | Model catalog and reasoning settings |
| `issues` | Project-scoped issues that users and agents create and work on |
| `openai_compat` | OpenAI-compatible `/v1/chat/completions` and `/v1/responses` endpoints |
| `user` | User model, profiles, API keys |
| `core` | Extension registry (see [Extensions](./08-extensions.md)) |

## Request flow

1. The browser or Desktop app sends a chat message over HTTP; the reply streams back with Server-Sent Events (or local Desktop bridge for local machines).
2. The chat agent calls tools (read file, run command, Git, MCP tools). Sandbox tools execute inside the active machine or workspace container.
3. The terminal is a WebSocket served by Django Channels (or Desktop IPC for local runtimes). Each remote connection uses a one-time signed ticket stored in Redis.
4. Port previews go through the separate preview proxy so sandbox apps never share an origin, cookies, or storage with Neuron Runner itself.

## Isolation

- Each self-hosted workspace container runs with CPU, memory, and PID limits (`--pids-limit 256`) and `no-new-privileges`.
- Files live in a persistent volume mounted at `/workspace`; stopping a container does not delete them.
- Workspace and project secrets are encrypted at rest and injected into the container as environment variables.
