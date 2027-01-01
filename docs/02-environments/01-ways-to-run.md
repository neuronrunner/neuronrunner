---
title: Ways to run
description: Compare Local Docker, Local Folder, Cloud VMs, and SSH servers by file location, cost, disconnect behavior, and permissions.
keywords: comparison, ways to run, local docker, local folder, cloud vm, ssh, pricing, isolation, sleep, offline
---

Every task in Neuron Runner runs on a **machine**. You can switch machines per project from the left **Machine switcher**, or copy a project from one machine to another.

## Compare all four environments

| Dimension | Local Docker | Local Folder | Cloud VM | SSH Server |
| --- | --- | --- | --- | --- |
| **Requires Desktop?** | Yes | Yes | No (works in browser & Desktop) | Yes |
| **Where files live** | Isolated container volume on your computer | Directly in your chosen host folder | Persistent disk (`/workspace`) on a cloud Linux VM | Directly on your remote server |
| **Compute cost** | `$0/hr` (your hardware) | `$0/hr` (your hardware) | Per-second while running (`$0.00` when stopped) | `$0/hr` from Neuron Runner (your server bill) |
| **Isolation & permissions** | Containerized Linux sandbox; optional GPU passthrough | Runs on host (with `bwrap` sandbox on Linux where available) | Dedicated isolated Linux VM; no nested Docker | Your SSH user's permissions on the remote host |
| **When laptop sleeps / disconnects** | Container and local agent pause when laptop sleeps | Local agent stops if laptop sleeps | Agent keeps running in the cloud; auto-sleeps after idle timeout | Remote server stays up; reconnect SSH tunnel when back online |
| **Live desktop (noVNC) & browser** | Available when using desktop-enabled sandbox image | Uses your host browser directly | Built-in XFCE live desktop + Playwright browser | Terminal, files, Git, IDE launch & SSH port forwarding (no managed noVNC) |
| **Watch / cancel from phone** | Yes (via Desktop Live Sync while laptop is awake) | Yes (via Desktop Live Sync while laptop is awake) | Yes (direct web access anytime) | View synced history; active SSH tunnel requires Desktop online |

## Which one should you pick?

- **Start with [Local Docker](./02-local-docker.md)** if you have a Mac, Windows, or Linux computer and want isolated, zero-cost (`$0/hr`) agent runs with full package freedom and optional GPU access.
- **Pick [Local Folder](./03-local-folder.md)** if you already have an existing repo with local databases, Xcode/native toolchains, or host-only services you do not want to containerize.
- **Pick a [Cloud VM](./04-cloud-vms.md)** if you want zero local setup, want agents to keep running after you close your laptop, or want to work straight from your browser or phone.
- **Pick an [SSH Server](./05-ssh-servers.md)** if you already rent a GPU box, Hetzner/AWS server, or lab workstation and want to connect it with Ed25519 keys and open remote folders directly in Cursor or VS Code.

## Moving projects between machines

You are not locked into one choice. In Desktop, open a project's menu and choose **Copy project to machine** to transfer saved files and Git history between **This Computer**, a **Local Docker** container, and a **Cloud VM**. Local `.env` files, dependency caches, Git hooks, and chat history stay behind for safety.
