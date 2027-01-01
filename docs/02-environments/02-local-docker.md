---
title: Local Docker
description: Run AI coding agents inside isolated Docker containers on your own computer at $0/hr, with optional GPU passthrough.
badge: $0/hr
keywords: local docker, container, gpu, nvidia, docker desktop, orbstack, colima, desktop
---

Local Docker runs each workspace project inside an isolated Linux container on your own machine through **Neuron Runner Desktop**. You get sandboxed command execution, terminal access, and port previews at **`$0/hr`** cloud compute cost.

## Prerequisites

- [Neuron Runner Desktop](../01-getting-started/02-install-desktop.md) installed and signed in.
- A running Docker daemon:
  - **macOS:** Docker Desktop, OrbStack, or Colima.
  - **Windows:** Docker Desktop with WSL 2 enabled.
  - **Linux:** Docker Engine (`systemctl status docker`) with your user in the `docker` group.

## Creating and starting a Local Docker container

1. Open the **Machine switcher** in the left sidebar and click **New machine → Local Docker** (or create a project directly from **Projects → +**).
2. Name your container and pick a repository to clone, create a new project, or attach an existing folder.
3. **Optional GPU access:** On supported Linux/Windows hosts with NVIDIA Container Toolkit, toggle **Enable GPU access** when creating a new container so training scripts and local models can use your GPU.
4. Selecting a stopped Local Docker container from the sidebar automatically starts it.

## What is isolated and what is kept

- **Isolated:** Commands, system packages installed inside the container, and running processes stay inside the container instead of modifying your host OS.
- **Kept between restarts:** Your project files and Git history remain persisted on disk when you stop and later restart the container.
- **Independent chats per machine:** Switching between Local Docker containers and Cloud VMs isolates each machine's projects and chat context so commands never run against the wrong target.

## Unsupported or host-dependent behavior

- **Laptop sleep:** When your computer sleeps, Docker pauses the container and any running local agent pauses until your machine wakes up. Use a [Cloud VM](./04-cloud-vms.md) for unattended overnight runs.
- **GPU passthrough on macOS:** macOS Docker VMs do not expose Apple Silicon Metal GPUs to Linux containers; use [Local Folder](./03-local-folder.md) if a task needs native macOS GPU/Metal acceleration.

## Expected result & common issues

**Expected result:** The container shows a green running indicator in the **Machine switcher**, live CPU/RAM telemetry appears in the sidebar, and opening the **Terminal** tab drops you into the container shell.

- **`Cannot connect to the Docker daemon` / Docker not found:** Start Docker Desktop (macOS/Windows) or run `sudo systemctl start docker` (Linux), then click refresh in Desktop Control Center. See [Docker troubleshooting](../09-troubleshooting/01-troubleshooting.md#docker-not-found-or-daemon-not-running).
- **Permission denied on `/var/run/docker.sock` (Linux):** Add your user to the `docker` group with `sudo usermod -aG docker $USER`, then log out and log back in.
