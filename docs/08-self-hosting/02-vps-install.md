---
title: Install on a VPS
description: One command to run Neuron Runner on your own server, with HTTPS, backups, and sandbox isolation.
badge: 5 min
keywords: vps, install, caddy, https, backup, restore, doctor, firewall, ollama, vllm, sslip, adduser, smtp
---

The installer sets up everything for a single server: Docker, the application, HTTPS certificates, a firewall rule set for the sandboxes, daily backups, and a first admin account. You do not edit any `.env` file.

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh | sudo bash
```

Prefer to read it first? Download, check, and run it:

```bash
curl -fsSL -o install.sh https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh
less install.sh
sudo bash install.sh
```

## What you need

| | |
| --- | --- |
| Server | A fresh Ubuntu 22.04/24.04 or Debian 12 VPS, 2 GB RAM or more (4 GB is comfortable), 20 GB disk. |
| Access | Root (or `sudo`). Ports **80** and **443** open to the internet. |
| Domain | Optional. Without one the installer uses a free `<ip>.sslip.io` name, which still gets real HTTPS. |

> [!WARNING]
> Use a server that is dedicated to Neuron Runner. The backend starts sandboxes through the Docker daemon, which is root-equivalent on that machine.

## What the installer does

1. Installs Docker if it is missing and fetches Neuron Runner into `/opt/neuronrunner`.
2. Asks for a domain (press Enter to use the `sslip.io` name) and checks that DNS points at the server.
3. Generates the secrets (`SECRET_KEY`, the key that encrypts stored provider keys, the database password) and writes `/opt/neuronrunner/deploy/.env`.
4. Creates an isolated Docker network for sandboxes and firewall rules so sandbox code can reach the internet but **not** the host, your private network, cloud metadata, or other users' sandboxes (only the preview proxy may connect to a sandbox). A systemd unit re-applies them after a reboot.
5. Pulls the prebuilt images (or builds them if none are published for your version), starts the stack, and waits until it is healthy.
6. Creates the admin account and prints the password once.
7. Schedules a daily backup at 03:17 that keeps the last seven.

Only Caddy listens on the public ports. PostgreSQL, Redis, the API, and the preview proxy are reachable only inside Docker.

## Use your own domain

Point three A records (or one wildcard `*.example.com`) at the server, then run the installer with your domain:

```text
example.com          A  203.0.113.10
api.example.com      A  203.0.113.10
preview.example.com  A  203.0.113.10
```

```bash
curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh \
  | sudo bash -s -- --domain example.com --email you@example.com --admin-email you@example.com
```

`--email` is the contact address for Let's Encrypt. The installer refuses to continue while DNS is wrong, because certificates could not be issued. Use `--skip-dns-check` if you know better (for example behind a proxy).

> [!TIP]
> Port previews run untrusted code. For the strongest isolation serve them from a different registrable domain: `--preview-host nr-preview.example.net`.

### Options

| Option | Meaning |
| --- | --- |
| `--domain D` | Domain to serve on. `app` is `D`, the API is `api.D`, previews are `preview.D`. |
| `--email E` | Contact address for Let's Encrypt. |
| `--admin-email E` | E-mail for the first admin (default `admin@D`). |
| `--preview-host H` | Serve previews from another host. |
| `--yes` | Never prompt; use defaults. |
| `--build` | Build images from source instead of pulling them. |
| `--no-admin` | Do not create an admin account. |
| `--http-port N`, `--https-port N` | Publish Caddy on other ports (testing). |
| `--local-certs` | Self-signed certificates, for trying it without a public domain. |

Environment variables work too: `NR_DOMAIN`, `NR_EMAIL`, `NR_ADMIN_EMAIL`, `NR_REF` (a branch or a release tag such as `v1.2.3`), `NR_HOME`.

## First sign-in

Open your address and sign in with the e-mail and password the installer printed (they are also saved in `/opt/neuronrunner/deploy/.admin-credentials`; delete that file once you have stored the password). On the **Hello** page connect a model: an API key, a subscription, or your own server.

### Use a local model (Ollama, vLLM, llama.cpp)

Add a custom model with an OpenAI-compatible base URL. The request is made by the backend container, so `localhost` would point at the container itself. Use the special name below for a server on the same machine:

```text
http://host.docker.internal:11434/v1     # Ollama on this server
```

Make the server listen on all interfaces (`OLLAMA_HOST=0.0.0.0`), and if you run a host firewall such as `ufw`, allow the Docker bridge to reach it (`sudo ufw allow from 172.16.0.0/12 to any port 11434`). Click **Test** before saving.

A GPU machine elsewhere works the same way: point the base URL at it. Put both machines on a private network such as WireGuard or Tailscale rather than exposing the model server to the internet.

## Add people

Sign-in codes are sent by e-mail. Until you configure SMTP, create accounts yourself:

```bash
sudo neuronrunner adduser teammate@example.com           # prints a password
sudo neuronrunner adduser boss@example.com --admin
sudo neuronrunner adduser john@other.com --username john2   # when the e-mail's local part is taken
```

To let people sign themselves up and invite teammates, configure outgoing mail (use port 587, which uses STARTTLS):

```bash
sudo neuronrunner smtp --host smtp.example.com --port 587 --user you@example.com --from "Neuron Runner <you@example.com>"
```

## Day-two commands

```bash
sudo neuronrunner status            # containers and addresses
sudo neuronrunner logs backend      # follow logs (omit the name for all)
sudo neuronrunner doctor            # checks DNS, HTTPS, services, firewall
sudo neuronrunner update            # backs up, pulls the new version, restarts
sudo neuronrunner domain new.example.com   # move domains without a rebuild
sudo neuronrunner backup            # database + workspaces + keys -> deploy/backups/
sudo neuronrunner restore deploy/backups/neuronrunner-YYYYmmdd-HHMMSS.tar.gz
sudo neuronrunner uninstall         # remove containers (keeps data); add --purge to delete it
```

> [!IMPORTANT]
> A backup contains your encryption keys and secrets. Backups are written to the **same disk** as the data, so they do not protect you from losing the server: copy them off (for example `rsync`, `scp`, or `rclone` from a cron job). Without the keys from `.env`, stored provider keys cannot be decrypted.

`restore` validates the archive first, takes a safety backup of the current state, restores workspaces and then the database (in one transaction), and tells you where the safety backup is if anything fails. It removes the running sandbox containers and recreates them on demand; files in `/workspace` come back, but system packages installed inside a sandbox do not.

## Updating and versions

`neuronrunner update` follows the branch you installed. To pin a release install with `NR_REF=v1.2.3` and move later with `sudo neuronrunner update v1.3.0`. The database is migrated automatically on start. `update` takes a backup first and stops if it fails (override with `--skip-backup`).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| The installer stops at "DNS is not ready" | Create the A records for the app, `api.`, and `preview.` hosts, wait a minute, run it again. |
| Browser shows a certificate warning | Certificates are issued on the first request; wait a minute. `sudo neuronrunner logs caddy` shows why when it fails (usually DNS or a closed port 80/443). |
| `502` from the preview address | The server inside the sandbox is not listening yet, or on `127.0.0.1` only when it should accept connections from other containers. |
| A custom model cannot be reached | See the local-model section: use `host.docker.internal`, listen on `0.0.0.0`, allow the Docker subnet in your host firewall. |
| The installer says the images could not be pulled | The prebuilt images are published to GitHub Container Registry. If the packages are still private, the installer falls back to building from source (5-10 minutes, about 3 GB of RAM or swap). |
| Let's Encrypt refuses to issue for `<ip>.sslip.io` | sslip.io is shared by many users and can hit Let's Encrypt rate limits. Use your own domain, or retry later. |
| Sign-in code never arrives | SMTP is not configured: use `neuronrunner adduser` or `neuronrunner smtp`. |
| Not sure what is wrong | `sudo neuronrunner doctor` |

## Where things live

| Path | Contents |
| --- | --- |
| `/opt/neuronrunner/deploy/.env` | Your configuration and secrets (mode 600). |
| `/opt/neuronrunner/deploy/data/workspaces` | Workspace files, mounted into the sandboxes. |
| `/opt/neuronrunner/deploy/backups` | Backups. |
| Docker volumes `neuronrunner_*` | PostgreSQL, Redis, and the certificates. |
