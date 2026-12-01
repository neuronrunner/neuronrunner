#!/usr/bin/env bash
# Neuron Runner installer for a fresh Ubuntu/Debian VPS.
#
#   curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/deploy/install.sh | sudo bash
#
# With options (domain, no prompts):
#   curl -fsSL .../install.sh | sudo bash -s -- --domain nr.example.com --admin-email me@example.com --yes
#
# Read it first if you like: it installs Docker if missing, clones the repo to
# /opt/neuronrunner, then runs `neuronrunner setup`. Everything else lives there.
set -Eeuo pipefail

NR_HOME="${NR_HOME:-/opt/neuronrunner}"
NR_REPO="${NR_REPO:-https://github.com/neuronrunner/neuronrunner.git}"
NR_REF="${NR_REF:-main}"

say()  { printf '\033[32m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
fail() { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || fail "Linux only."
[ "$(id -u)" -eq 0 ] || fail "Run as root:  curl -fsSL <url> | sudo bash"

case "$(uname -m)" in x86_64|amd64|aarch64|arm64) ;; *) fail "Unsupported CPU architecture: $(uname -m)" ;; esac

if [ -r /etc/os-release ]; then
  . /etc/os-release
  case "${ID:-}${ID_LIKE:-}" in
    *debian*|*ubuntu*) ;;
    *) printf 'Warning: tested on Ubuntu/Debian; %s may need manual steps.\n' "${PRETTY_NAME:-this OS}" >&2 ;;
  esac
fi

say "Installing prerequisites"
if command -v apt-get >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq git curl ca-certificates openssl iptables cron >/dev/null
fi
for c in git curl openssl; do command -v "$c" >/dev/null || fail "'$c' is required but missing."; done

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker (official script from get.docker.com)"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true
docker info >/dev/null 2>&1 || fail "Docker is installed but the daemon is not reachable."

say "Fetching Neuron Runner ($NR_REF) into $NR_HOME"
if [ -d "$NR_HOME/.git" ]; then
  [ -z "$(git -C "$NR_HOME" status --porcelain --untracked-files=no)" ] \
    || fail "$NR_HOME has local changes. Commit or discard them (git -C $NR_HOME status), then re-run."
  git -C "$NR_HOME" fetch --tags --quiet origin || fail "git fetch failed in $NR_HOME"
  git -C "$NR_HOME" checkout --quiet "$NR_REF" || fail "Could not check out $NR_REF"
  if [ -n "$(git -C "$NR_HOME" symbolic-ref -q HEAD || true)" ]; then
    git -C "$NR_HOME" pull --ff-only --quiet origin "$NR_REF" || fail "Could not fast-forward $NR_HOME to $NR_REF (diverged history?)"
  fi
else
  [ ! -e "$NR_HOME" ] || [ -z "$(ls -A "$NR_HOME" 2>/dev/null)" ] || fail "$NR_HOME exists and is not a Neuron Runner checkout."
  git clone --quiet --depth 1 --branch "$NR_REF" "$NR_REPO" "$NR_HOME"
fi

# Release tags (v1.2.3) pin the image version; branches use :latest.
case "$NR_REF" in v[0-9]*) export NR_VERSION="${NR_REF#v}" ;; esac

exec "$NR_HOME/deploy/neuronrunner" setup "$@"
