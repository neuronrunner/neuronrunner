---
title: MCP Connectors
description: Give your AI agent tools from remote Model Context Protocol (MCP) servers like Linear, Notion, Slack, Supabase, and Playwright.
keywords: mcp, connectors, integrations, oauth, bearer token, linear, notion, slack, supabase, playwright, remote_only_mcp
---

The [Model Context Protocol (MCP)](https://modelcontextprotocol.io) lets external servers expose tools and context to an AI agent. Neuron Runner connects to remote MCP servers and makes their tools available directly inside chat.

## Adding an MCP server

Open **Integrations** from the sidebar, choose a catalog connector or click **Add connector**, and enter the server URL. Neuron Runner supports:

- **OAuth:** You are redirected to the provider (for example Linear, Notion, Slack, Supabase, or Vercel) to approve access.
- **Bearer token:** Paste an API key or bearer token expected by the server.
- **No auth:** For public read-only MCP servers.

Once connected, toggle which tools are enabled for your chat and the agent can call them alongside file, terminal, and Git tools.

## Built-in Playwright browser

Every workspace also includes a built-in browser tool powered by Playwright MCP so the agent can open your preview URL, inspect DOM state, take screenshots, and verify UI changes. On self-hosted installs, disable it with `BUILTIN_BROWSER_ENABLED=false`.

## Security controls (self-hosted instances)

By default (`REMOTE_ONLY_MCP=true`), users can only connect remote HTTP/SSE MCP servers. Local `stdio` MCP servers execute commands on the backend host, so only enable them on single-tenant instances where every user is trusted.

| Variable | Effect |
| --- | --- |
| `REMOTE_ONLY_MCP` | `false` allows local `stdio` servers (default `true`). |
| `MCP_URL_VALIDATION_ENABLED` | Validates server URLs before connecting (default `true`). |
| `MCP_ALLOW_PRIVATE_URLS` | Allows servers on private network addresses such as `10.x` or `192.168.x` (default `false`). |

> [!CAUTION]
> Enabling `MCP_ALLOW_PRIVATE_URLS` allows users to make the backend send requests into your internal network. Keep it `false` on shared instances.
