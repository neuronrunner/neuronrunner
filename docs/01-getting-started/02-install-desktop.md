---
title: Install Desktop
description: Install Neuron Runner Desktop on macOS, Windows, or Linux to run agents locally at $0/hr, forward ports, and connect SSH servers.
badge: 2 min
keywords: install, download, macos, windows, linux, dmg, pkg, exe, deb, appimage, curl, powershell, auto-update
---

Neuron Runner Desktop lets you run **Local Docker** containers, **Local Folder** projects, **SSH servers**, **localhost port forwarding**, and **Live Cloud Sync** from macOS, Windows, or Linux.

> [!NOTE]
> If you only plan to run agents on managed [Cloud VMs](../02-environments/04-cloud-vms.md), you can skip Desktop installation and open Neuron Runner directly in your browser.

## One-line install

Run the installer command for your operating system. It detects your platform and installs the latest release from GitHub Releases.

```bash tab="macOS / Linux"
curl -fsSL https://neuronrunner.com/install.sh | bash
```

```powershell tab="Windows (PowerShell)"
irm https://neuronrunner.com/install.ps1 | iex
```

## Manual installers by platform

Prefer a graphical installer or portable binary? Download directly from the [Download page](/download) or [GitHub Releases](https://github.com/neuronrunner/neuronrunner/releases).

| Platform | Package | Notes |
| --- | --- | --- |
| **macOS (Apple Silicon)** | `.dmg` or `.pkg` | macOS 13 (Ventura) or newer. The `.pkg` installer can set up Docker automatically. |
| **macOS (Intel)** | `.dmg` or `.pkg` | Dedicated `x86_64` build for Intel Macs. |
| **Windows 10 / 11** | `.exe` (64-bit) | Standard installer with Start menu shortcut and background auto-updates. |
| **Linux (Debian / Ubuntu)** | `.deb` (`amd64`) | Install via `sudo apt install ./neuron-runner-*.deb`. |
| **Linux (Other distros)** | `.AppImage` (`x86_64`) | Make executable with `chmod +x NeuronRunner-*.AppImage` and launch. |

### Installing `.deb` or `.AppImage` on Linux

```bash tab="Debian / Ubuntu (.deb)"
sudo apt install ./neuron-runner-*.deb
```

```bash tab="Portable (.AppImage)"
chmod +x NeuronRunner-*.AppImage
./NeuronRunner-*.AppImage
```

## Optional: Docker for isolated local containers

To use [Local Docker](../02-environments/02-local-docker.md) containers (`$0/hr`), make sure Docker is installed and running:

- **macOS:** Docker Desktop, OrbStack, or Colima (the `.pkg` installer offers automatic Docker setup).
- **Windows:** Docker Desktop with the WSL 2 backend enabled.
- **Linux:** Docker Engine with your user in the `docker` group (`sudo usermod -aG docker $USER`, then sign out and back in).

Without Docker, you can still use **Local Folder** mode, **SSH servers**, and **Cloud VMs**.

## First sign-in and updates

1. Launch **Neuron Runner Desktop**.
2. Sign in through your system browser (OAuth / email code). Your session tokens are stored encrypted in your operating system's Keychain / Credential Manager.
3. Desktop checks GitHub Releases automatically and downloads updates in the background.

## Expected result & common issues

**Expected result:** You see your workspace with the **Machine switcher** in the left sidebar showing **This Computer** (Docker / Folder) alongside any Cloud VMs in your workspace.

- **Docker shows as unavailable:** Start Docker Desktop / the `docker` service and click refresh in the Control Center. See [Docker not found](../09-troubleshooting/01-troubleshooting.md#docker-not-found-or-daemon-not-running).
- **macOS Gatekeeper warning or Linux AppImage FUSE error:** On macOS, right-click the app and choose **Open** once. On Ubuntu 22.04+, install `libfuse2` (`sudo apt install libfuse2`) or use the `.deb` package instead.

## Next step

You are ready to connect an agent and run [Your first task](./03-first-task.md).
