---
title: Self-host with Docker Compose
description: Run the full open-source Neuron Runner platform (PostgreSQL, Redis, backend, preview proxy, and frontend) with Docker Compose.
badge: 5 min
keywords: docker compose, self-host, quickstart, postgres, redis, backend, preview proxy, open source
---

> [!NOTE]
> Just want to run an AI coding agent locally on your own computer at `$0/hr`? You do **not** need Docker Compose — install [Neuron Runner Desktop](../01-getting-started/02-install-desktop.md) instead.

This guide starts the full self-hosted Neuron Runner stack (PostgreSQL, Redis, backend, preview proxy, and frontend) with Docker Compose on your own machine.

> [!TIP]
> Want it on a production server instead? [Install on a VPS](./02-vps-install.md) sets up HTTPS, secrets, sandbox isolation, and daily backups with a single command and no `.env` editing.

## Prerequisites

- Docker Engine and Docker Compose v2
- At least one LLM API key (OpenRouter, OpenAI, Anthropic, Gemini) or a local Ollama instance

## 1. Clone the repository

```bash
git clone https://github.com/neuronrunner/neuronrunner.git
cd neuronrunner
cp backend/.env.example backend/.env
```

`backend/.env` is optional for a local try-out. Without it, Compose uses the defaults from `backend/.env.example`: debug mode with an insecure development `SECRET_KEY`.

> [!WARNING]
> This setup is for local evaluation. Before exposing it to anyone else, use the [VPS installer](./02-vps-install.md), which generates secrets and turns debug mode off, or set a real `SECRET_KEY` and `DEBUG=False` yourself (see [Configuration](./03-configuration.md)).

## 2. Build the sandbox image

```bash
docker build -f Dockerfile.sandbox -t neuronrunner-sandbox:latest .
```

This image is what every workspace container runs. If you skip this step, Neuron Runner falls back to `python:3.11-slim`, which works but has far fewer tools installed.

## 3. Start the stack

```bash
docker compose up -d --build
```

| Service | URL |
| --- | --- |
| Frontend | http://localhost:3000 |
| Backend API | http://localhost:8000 |
| Port preview proxy | http://localhost:8090 |

## 4. Sign in and connect your AI

1. Open http://localhost:3000 and create an account. With the default console email backend, the one-time code is printed in the backend logs: `docker compose logs -f backend`.
2. On first sign-in you land on the **Hello** page. Connect an API key (OpenRouter, OpenAI, Google Gemini, DeepSeek, Groq, or any OpenAI-compatible endpoint) or sign in with a Claude, ChatGPT, or Antigravity subscription, then pick the models you want.
3. Start a chat and run [Your first task](../01-getting-started/03-first-task.md).

> [!TIP]
> No credit yet? Pick OpenRouter and filter for free models, or use OpenCode's free models to try Neuron Runner at no cost. See [Models & Provider Keys](../03-ai-agents/02-models-and-byok.md).

> [!TIP]
> When the agent starts a server inside the sandbox, the preview opens through the proxy on port 8090, so the app runs on its own origin, separate from Neuron Runner.
