---
title: Cloud VMs
description: How cloud machines start and stop, what they cost, what is kept between sessions, and what to expect in Neuron Runner Cloud.
keywords: cloud vm, sprites, pricing, small, large, ultra, auto-suspend, idle, sleep, vnc, desktop, oom
---

> [!NOTE]
> This page describes Neuron Runner Cloud. Self-hosted installs run in local Docker sandboxes instead — see [Server Sandboxes](../08-self-hosting/04-sandbox.md).

On Neuron Runner Cloud, each workspace runs in its own isolated Linux virtual machine with a terminal, a browser, and a live XFCE desktop. It starts when you use it, keeps running even if you close your laptop, and stops when you are done.

## Starting and stopping

The machine stays on while a terminal, desktop, or Files tab is open, or while an agent is running. After the idle timeout (about 90 seconds of inactivity by default, configurable when provisioning a VM), it stops: running processes end and the machine goes to sleep. The next time you open the terminal, desktop, or Files panel, or send a message, it wakes up again in seconds.

## Machine sizes and pricing

| Size | Physical cores | Memory | Disk | Included in plan quota | After the quota |
| --- | --- | --- | --- | --- | --- |
| Small | 2 | 8 GB | 100 GB | $0.24/hour ($0.004/min) | $0.36/hour |
| Large | 4 | 16 GB | 100 GB | $0.48/hour ($0.008/min) | $0.72/hour |
| Ultra | 8 | 32 GB | 100 GB | $1.44/hour ($0.024/min) | $2.16/hour |

Compute is billed per second, only while the machine is running; a stopped machine costs `$0.00`. Usage is taken from your plan's monthly quota first, then from your prepaid balance at the after-quota rate. The Free plan runs Small machines; Pro, Max, and Team can use every size. See [Pricing](https://neuronrunner.com/pricing) for the plans.

You can change a machine's size in its settings. The new size applies the next time the machine starts.

## What is kept between sessions

The machine has its own persistent disk, so stopping it does not lose anything that was written to disk:

- **Your files:** everything in `/workspace`, including uncommitted edits, untracked files, and unpushed commits.
- **Your home directory:** CLI agent sign-ins (Claude Code, Codex, Gemini), SSH keys, Git config, shell history, and tool settings.
- **Installed tools:** packages installed with Homebrew (`brew install ...`), which is set up in every machine, and language packages such as `npm` or `pip` packages in your project.
- **Secrets:** workspace and environment secrets are stored encrypted and loaded into every session.

## What starts fresh

- **Running processes:** open terminals, dev servers, and other background processes end when the machine stops. Use your project's **Setup script** (see [Projects & Setup Scripts](../04-workspace/01-environments.md)) for anything that should run again when work starts.

> [!WARNING]
> Treat Git (GitHub / GitLab) as your source of truth and push your work regularly. The disk is kept between sessions, but it is not a backup.

## Unused machines

A machine that has been stopped for 30 days in a workspace without a paid plan or prepaid balance is deleted, together with its disk. Starting it again creates a fresh, empty machine. Workspaces on a paid plan, or with money in their balance, keep their machines.

## Cloud VM limits

- **No Docker:** nested Docker containers are not supported inside cloud VMs. Use [Local Docker](./02-local-docker.md) or an [SSH Server](./05-ssh-servers.md) when your project needs `docker compose` or nested containers.
- **Out of memory:** when the machine is about to run out of memory, its largest process is stopped so the machine keeps working. Pick a larger size for memory-heavy builds.
- **Occasional restarts:** machines may occasionally restart for maintenance; files on disk are kept, running processes stop as on a normal shutdown.
- **Network access:** the machine can reach the internet. It cannot reach other users' machines.

## Expected result & common issues

**Expected result:** Selecting your Cloud VM wakes it in seconds, loads `/workspace` in **Files**, and connects **Terminal** and **Desktop (VNC)** without any local setup.

- **Build process killed unexpectedly (`Killed` / exit code `137`):** The VM hit its RAM limit. Switch to **Large (16 GB)** or **Ultra (32 GB)** in machine settings and restart.
- **Dev server stopped after stepping away:** The VM auto-slept after idle timeout. Waking it preserves all files; re-run your dev server or put startup commands in the project's **Setup script**.
