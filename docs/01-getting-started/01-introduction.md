---
title: Run your first agent
description: Choose where your code runs, give an AI coding agent a small task, and review the result.
badge: Start here
keywords: getting started, overview, local docker, cloud vm, ssh, first agent, desktop, self-host
---

Neuron Runner is a workspace for running AI coding agents — **Claude Code**, **OpenAI Codex**, **OpenCode**, and **Antigravity** — alongside a terminal, file editor, Git diff viewer, and live preview.

The first decision is **where your code runs**. Every path leads to the same workspace and the same [first task](./03-first-task.md).

## Choose where your code runs

| Choice | First step | Next step |
| --- | --- | --- |
| **On this computer** (`$0/hr`) | [Install Neuron Runner Desktop](./02-install-desktop.md) | Pick a [Local Docker](../02-environments/02-local-docker.md) container or [Local Folder](../02-environments/03-local-folder.md) |
| **In the cloud** | Sign in on the web and pick a [Cloud VM](../02-environments/04-cloud-vms.md) | Connect a repository and start your first task (no download required) |
| **On your own server** | Open Desktop **Control Center → SSH** | Verify your [SSH server](../02-environments/05-ssh-servers.md) and open a project |

> [!TIP]
> **Using Cloud VMs only?** You can skip installing Desktop and start straight in your browser. Install Desktop later if you want free local Docker runs, localhost port forwarding, or SSH server access.

## Running locally vs. self-hosting the platform

These are two separate choices:

- **Run agents on your computer (most users):** Install [Neuron Runner Desktop](./02-install-desktop.md). It runs a single isolated Docker container or local folder on your machine at `$0/hr` — no PostgreSQL, Redis, or Docker Compose stack needed.
- **Self-host the full platform (teams & ops):** Run the entire open-source Neuron Runner server (PostgreSQL, Redis, backend API, preview proxy, and web app) on your own infrastructure using [Self-host with Docker Compose](../08-self-hosting/01-quickstart.md) or [Install on a VPS](../08-self-hosting/02-vps-install.md).

## Inside the workspace

Every workspace shares the same layout regardless of which machine runs your code:

- **Machine switcher (left sidebar):** Switch between **Local Docker**, **Local Folder**, **Cloud VMs**, and connected machines, and see live CPU/RAM status.
- **Agent chat (center):** Pick your agent or model, describe the task, follow tool calls live, and approve or cancel execution at any point.
- **Tools panel (right / split tabs):** Inspect **Files** in the editor, run commands in the **Terminal**, review staged/unstaged changes in **Git**, preview web servers in the **Browser**, or open a live **Desktop (VNC)** on Cloud VMs.

## What to do next

1. **Need local execution or SSH?** Follow [Install Desktop](./02-install-desktop.md) (`2 min`).
2. **Already signed in with a machine ready?** Jump straight to [Your first task](./03-first-task.md) to run a safe, verifiable edit and inspect the diff.
3. **Not sure which runtime fits your workflow?** Read [Ways to run](../02-environments/01-ways-to-run.md) to compare file locations, costs, sleep behavior, and permissions.
4. **Want to run the open-source server yourself?** Go to [Self-host with Docker Compose](../08-self-hosting/01-quickstart.md) or [Install on a VPS](../08-self-hosting/02-vps-install.md).
