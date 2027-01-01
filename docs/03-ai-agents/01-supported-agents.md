---
title: Supported AI Agents
description: Connect Claude Code, OpenAI Codex, OpenCode, and Antigravity using your existing subscription (BYOS) or API keys (BYOK).
badge: 4 agents
keywords: claude code, codex, opencode, antigravity, byos, subscription, cli, sign in, login, agent
---

Neuron Runner runs the official CLI coding agents directly inside your selected machine — **Local Docker**, **Local Folder**, or **Cloud VM** — and streams their tool calls, edits, and diffs into one unified workspace.

## Supported agents at a glance

| Agent | How you pay / authenticate | Works without API key? | Where credentials stay |
| --- | --- | --- | --- |
| **Claude Code** | Claude Pro / Max subscription or Anthropic API key | Yes (with Claude Pro / Max) | Inside your machine's home directory |
| **OpenAI Codex** | ChatGPT Plus / Pro subscription or OpenAI API key | Yes (with ChatGPT Plus / Pro) | Inside your machine's home directory |
| **OpenCode** | Free built-in models or any provider API key | Yes (free models included) | Inside your machine or encrypted workspace vault |
| **Antigravity** | Antigravity account sign-in | Yes | Inside your machine / local session |

> [!TIP]
> **Want to try Neuron Runner before adding any key or paid plan?** Pick **OpenCode** in the agent/model selector — every workspace has OpenCode's free models ready out of the box.

## Connecting each agent

### Claude Code

1. Open the **Agent / Model selector** in the chat composer (or **Settings → Provider Keys**).
2. Choose **Claude Code** and click **Connect / Sign in**.
3. Follow the official CLI login link in your browser and paste/confirm the sign-in code if prompted.
4. Once connected, Claude Code appears ready in the selector and keeps its session inside your machine's home directory.

### OpenAI Codex

1. Select **Codex** in the agent selector and click **Connect / Sign in**.
2. Complete the ChatGPT Plus / Pro OAuth login in your browser (or provide an OpenAI API key under **Settings → Provider Keys**).
3. Multiple parallel Codex chats keep independent streams and cancellation state, so you can work on different tasks side by side.

### OpenCode

1. Select **OpenCode** in the agent selector.
2. Start immediately with free models, or add provider keys (OpenRouter, Anthropic, OpenAI, Gemini, DeepSeek, Groq, or custom endpoints) in **Settings → Provider Keys** (see [Models & Provider Keys](./02-models-and-byok.md)).

### Antigravity

1. Sign in to Antigravity on your machine (Desktop automatically detects active local Antigravity sign-in states).
2. Choose **Antigravity** from the agent selector to run tasks with streamed tool calls and file diffs.

## Subscription (BYOS) vs. API keys (BYOK)

- **BYOS (Bring Your Own Subscription):** Best for predictable monthly cost using your Claude Pro/Max or ChatGPT Plus/Pro plan. Side calls that require a direct API (AI-generated chat titles, reasoning summaries, memory extraction) are skipped unless you also configure an auxiliary API key.
- **BYOK (Bring Your Own Key):** Pay-as-you-go directly to OpenRouter, OpenAI, Anthropic, Google Gemini, DeepSeek, Groq, or a local Ollama/vLLM server. Enables custom models and auxiliary features (see [Models & Provider Keys](./02-models-and-byok.md)).

## Expected result & common issues

**Expected result:** The agent shows a **Connected** badge in the selector, responds with streamed text and tool cards in chat, and edits files inside your active machine.

- **Agent asks you to sign in again after switching machines:** CLI subscription tokens live inside each machine's home directory (they are not copied between unrelated machines). Sign in once per machine (Local vs. Cloud VM).
- **Antigravity or CLI agent not detected in Desktop:** Make sure the CLI is installed and signed in on your machine, then reopen or refresh the agent selector. See [Agent troubleshooting](../09-troubleshooting/01-troubleshooting.md#agent-wont-start-or-no-usable-model).
