---
title: Troubleshooting
description: Fast fixes for common issues organized by symptom and exact error message across macOS, Windows, Linux, Cloud VMs, and self-hosting.
badge: Reference
keywords: troubleshooting, errors, docker daemon, 502 bad gateway, permission denied, publickey, oom, exit code 137, oauth, login, fuse, bwrap, ssh timeout, ajan başlamıyor, docker bulunamıyor, önizleme açılmıyor
---

Find your issue by the symptom or exact error message you see. You can also press `⌘K` (or `Ctrl+K`) and paste any error text directly into search.

## Agent won't start or no usable model

**Affected platforms:** All (Desktop, Cloud VM, Self-hosted)

**Symptoms:**
- Chat composer warns that no model/provider is configured or redirects to `/hello`.
- A CLI agent (**Claude Code**, **Codex**, **OpenCode**, **Antigravity**) fails immediately with an auth or sign-in error.

**Fixes:**
1. Open **Settings → Provider Keys** and verify at least one API key is saved, or select **OpenCode** to use built-in free models without a key.
2. If you switched machines (for example **Local Docker** → **Cloud VM**), sign in to the CLI agent again — CLI tokens live inside each machine's home directory and are not copied across machines.
3. For **Antigravity** or local CLI agents on Desktop, confirm the CLI is signed in on your computer, then refresh the agent selector.
4. For custom local models (Ollama / vLLM) on a self-hosted server, replace `localhost` with `http://host.docker.internal:11434/v1` and click **Test**.

## Docker not found or daemon not running

**Affected platforms:** Desktop (macOS, Windows, Linux) and Self-hosted

**Exact errors:**
- `Cannot connect to the Docker daemon at unix:///var/run/docker.sock`
- `permission denied while trying to connect to the Docker daemon socket`
- `docker: command not found`

**Fixes:**

```bash tab="macOS"
# Start Docker Desktop (or OrbStack / Colima), then verify:
docker info
```

```powershell tab="Windows (PowerShell)"
# Start Docker Desktop with WSL 2 backend enabled, then verify:
docker info
```

```bash tab="Linux"
# Start the Docker daemon and grant your user socket access:
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
# Log out and back in (or run `newgrp docker`), then verify:
docker info
```

After `docker info` succeeds, click **Refresh** in Desktop Control Center. If you cannot install Docker right now, switch to [Local Folder](../02-environments/03-local-folder.md) or a [Cloud VM](../02-environments/04-cloud-vms.md).

## Preview does not open or returns 502

**Affected platforms:** Local Docker, Cloud VM, Self-hosted

**Exact errors:**
- `502 Bad Gateway` on the preview URL
- Blank page or `ERR_CONNECTION_REFUSED` when opening a forwarded port

**Fixes:**
1. **Bind to `0.0.0.0`, not `127.0.0.1`:** Inside a Docker container or Cloud VM, frameworks like Vite or Next.js often default to `localhost` (`127.0.0.1`), which prevents the preview proxy from connecting:

```bash
# Examples:
npm run dev -- --host 0.0.0.0 --port 5173
python manage.py runserver 0.0.0.0:8000
uvicorn main:app --host 0.0.0.0 --port 8000
```

2. **Verify the process is still running:** Check the **Terminal** tab. On a Cloud VM, if the machine went to sleep after idle timeout, background servers stop — restart the dev server after waking the VM.
3. **Self-hosted reverse proxy:** Confirm `PREVIEW_PROXY_BASE_URL` points to a separate origin/port (default `:8090`) and `run_preview_proxy` is running (`sudo neuronrunner doctor` on VPS installs).

## SSH connection failed or disconnected

**Affected platforms:** Desktop (macOS, Windows, Linux)

**Exact errors:**
- `Permission denied (publickey)`
- `Connection timed out` / `Connection refused`
- `Host key verification failed`

**Fixes:**
1. **Public key mismatch:** Copy the Desktop-generated Ed25519 public key into `~/.ssh/authorized_keys` for the exact remote username and fix permissions on the server:

```bash
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
```

2. **Firewall or port blocked:** Test directly from your local terminal (`ssh -v -p 22 user@host`) to verify port reachability, `ufw` / cloud security group rules, or VPN/Tailscale status.
3. **Tunnel dropped after sleep:** Reopen **Desktop Control Center → SSH Servers / Port Forwarding** and click **Verify Connection** to restore the tunnel.

## Sign-in, OAuth, and session issues

**Affected platforms:** Web, Desktop, Self-hosted

**Exact errors:**
- Sign-in email code never arrives
- `redirect_uri_mismatch` during GitHub or Google OAuth
- Desktop opens a different account or asks to sign in repeatedly

**Fixes:**
1. **Self-hosted email code not arriving:** By default, Docker Compose uses the console email backend — view the code in `docker compose logs -f backend`. On VPS installs, run `sudo neuronrunner smtp` or create accounts directly with `sudo neuronrunner adduser user@example.com`.
2. **OAuth `redirect_uri_mismatch`:** Verify `FRONTEND_BASE_URL` and `GITHUB_REDIRECT_URI` match your exact HTTPS domain and callback path.
3. **Desktop Keychain / browser handoff:** Ensure your system browser allows redirecting back to Neuron Runner Desktop, and check that OS Keychain / Credential Manager is unlocked.

## Out of memory (`Killed` / exit code `137`) or slow builds

**Affected platforms:** Cloud VM, Local Docker

**Symptoms:**
- Build tools (`vite build`, `next build`, `cargo build`, `pip`) abort with `Killed`, `JavaScript heap out of memory`, or exit code `137`.

**Fixes:**
1. **Cloud VM:** Increase machine size to **Large (16 GB)** or **Ultra (32 GB)** in machine settings and restart the VM.
2. **Local Docker (macOS / Windows):** Increase the memory allocation in Docker Desktop (**Settings → Resources → Memory**) to at least `6–8 GB`.
3. **Node.js builds:** Pass `NODE_OPTIONS=--max-old-space-size=4096` if Node's default heap cap is lower than available RAM.

## Linux AppImage won't launch (`dlopen(): error loading libfuse.so.2`)

**Affected platforms:** Linux Desktop

Install FUSE 2 or use the `.deb` package on Debian/Ubuntu:

```bash tab="Debian / Ubuntu (.deb recommended)"
sudo apt install ./neuron-runner-*.deb
```

```bash tab="Enable FUSE 2 for AppImage"
sudo apt update && sudo apt install -y libfuse2
chmod +x NeuronRunner-*.AppImage
./NeuronRunner-*.AppImage
```
