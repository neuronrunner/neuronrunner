---
title: Models & Provider Keys
description: Bring your own API keys (BYOK), choose auxiliary models, and connect local Ollama or vLLM servers.
keywords: models, byok, api key, openrouter, openai, anthropic, gemini, deepseek, groq, ollama, vllm, embeddings
---

Neuron Runner does not lock you into one provider: every workspace connects the API keys or [CLI subscriptions](./01-supported-agents.md) it wants to use and pays that provider directly.

## First-time setup (Hello page & Settings)

A workspace without a usable model is guided through initial model setup before its first chat. An owner or admin can:

- **Add an API key** for OpenRouter, OpenAI, Anthropic, Google Gemini, DeepSeek, Groq, or a custom OpenAI-compatible endpoint. The key is verified against the provider, then its model list is fetched so you can choose which models appear in chat. With OpenRouter you can filter for free models and start without adding credit (free models are rate limited by OpenRouter).
- **Use a CLI subscription (BYOS):** Sign in to Claude Code, OpenAI Codex, OpenCode, or Antigravity (see [Supported AI Agents](./01-supported-agents.md)).

Members who are not admins see a notice asking an admin to connect a provider. Keys and models can be changed anytime under **Settings → Provider Keys**.

## Bring your own key (BYOK)

Provider keys:

- belong to one workspace and are used only for its requests,
- are encrypted at rest (see `WORKSPACE_KEYS_ENCRYPTION_KEY` in [Configuration](../08-self-hosting/03-configuration.md)),
- also pay for the small side calls a chat makes: conversation titles, reasoning summaries, memory extraction, and project suggestions.

## Auxiliary model for titles and memory

Side calls run on the workspace's **auxiliary model**, so generating a short chat title does not cost as much as a reply from your largest reasoning model. When you first add a provider that publishes prices (such as OpenRouter), the auxiliary model defaults to the cheapest paid model you selected. Change it anytime under **Settings → Provider Keys → Models**; choosing **Same as the chat model** uses whatever model the chat runs on.

A workspace that only uses a subscription (BYOS) has no API key for side calls: titles then use the first line of the message, and reasoning summaries, memory extraction, and AI project suggestions are skipped. Add any API key and pick it as the auxiliary model to turn them on.

## Custom and local models (Ollama, vLLM, LM Studio)

A workspace can add a custom model pointing at any OpenAI-compatible base URL, such as a local Ollama or vLLM server. Use the **Test** button to verify the connection before saving.

> [!NOTE]
> For self-hosted Docker Compose / VPS deployments, the **backend container** makes the request — not your browser. A server on `http://localhost:11434` must be reached from the backend via `http://host.docker.internal:11434/v1` (or your host/VPN IP). See [Use a local model](../08-self-hosting/02-vps-install.md#use-a-local-model-ollama-vllm-llamacpp).

## Memory embeddings

Agent memory works with full-text search out of the box. For semantic search on self-hosted instances, set `MEMORY_EMBEDDING_MODEL` (for example `openrouter:openai/text-embedding-3-small`). Keep it consistent once set, because embeddings from different models cannot be compared.
