---
title: SSH Servers
description: Connect your own Linux, GPU, Hetzner, or AWS server via Desktop Control Center with Ed25519 keys, IDE launch, and localhost port forwarding.
badge: Desktop
keywords: ssh, byo server, remote server, ed25519, hetzner, aws, gpu, cursor, vscode, tunnel, port forwarding
---

> [!NOTE]
> SSH servers are configured inside **Neuron Runner Desktop** (separate from managed [Cloud VMs](./04-cloud-vms.md)). Neuron Runner charges `$0/hr` to connect your own server.

Use **SSH Servers** when you already have a dedicated Linux server, GPU machine, cloud VPS (Hetzner, AWS, DigitalOcean, RunPod), or office workstation and want to manage it alongside your local and cloud machines.

## Prerequisites

- [Neuron Runner Desktop](../01-getting-started/02-install-desktop.md) installed on macOS, Windows, or Linux.
- SSH access (`host`, `port`, `username`) to a remote Linux machine with `git` installed.

## Adding and verifying an SSH server

1. Open **Desktop Control Center** from the Desktop toolbar or status bar.
2. Go to the **SSH Servers** tab and click **Add SSH Server**.
3. Enter a label, hostname/IP, port (default `22`), and username.
4. **Authentication:** Choose an existing SSH key or let Desktop generate a dedicated **Ed25519** key pair automatically, then copy the public key into `~/.ssh/authorized_keys` on the remote host:

```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "<paste-your-public-key>" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

5. Click **Verify Connection** to confirm Desktop can authenticate and reach the remote shell.

## Opening remote folders in your IDE & forwarding ports

Once verified, your SSH server appears in the **SSH Servers** list in Control Center:

- **Open in IDE:** Click **Open in Cursor** / **Open in VS Code** (using your detected local IDEs) to open the remote folder directly over Remote-SSH without hand-editing `~/.ssh/config`.
- **Localhost port forwarding:** Open the **Port Forwarding** tab in Control Center, select **SSH Tunnel**, pick your SSH server, and map a remote port (for example `3000` or `8000`) to `127.0.0.1:<local-port>` so you can inspect private remote services in your local browser.

## Disconnects and reconnects

- Because your code runs on your own server, **long-running jobs stay alive on the remote host** (especially inside `tmux` or a background service) even if your laptop disconnects or sleeps.
- When your network returns, reopen or re-verify the SSH tunnel in Control Center to restore port forwarding and remote IDE sessions.

## Features not applicable to SSH Servers

- **No managed XFCE/noVNC desktop:** Unlike [Cloud VMs](./04-cloud-vms.md), SSH servers do not provision a Neuron Runner-managed noVNC desktop.
- **Desktop required for active tunnels:** SSH keys stay on your computer in Desktop, so active SSH port tunnels require Desktop to be running on your machine.

## Expected result & common issues

**Expected result:** **Verify Connection** turns green, the server appears ready in Control Center, **Open in IDE** launches directly into the remote directory, and forwarded ports respond on `127.0.0.1`.

- **`Permission denied (publickey)`:** Confirm the public key was appended to `~/.ssh/authorized_keys` for the exact SSH username, and check permissions (`chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys`). See [SSH troubleshooting](../09-troubleshooting/01-troubleshooting.md#ssh-connection-failed-or-disconnected).
- **`Connection timed out` or `Connection refused`:** Verify the server IP/port (`22` or custom SSH port), firewall rules (`ufw` / security group), and VPN/Tailscale connectivity if the server is private.
