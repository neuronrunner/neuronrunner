#!/usr/bin/env bash
# Neuron Runner Desktop — One-command installer for macOS and Linux
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/desktop/install.sh | bash
# Optional environment variables:
#   NR_VERSION=desktop-v0.1.0        Install a specific release tag (default: latest desktop-v*)
#   NR_INSTALL_METHOD=appimage|deb   Force AppImage or .deb on Linux (default: auto)
#   NR_INSTALL_METHOD=dmg|pkg        Force .dmg or .pkg on macOS (default: dmg)

set -euo pipefail

REPO="${NR_REPO:-neuronrunner/neuronrunner}"
API_URL="https://api.github.com/repos/${REPO}/releases"

info()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()    { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn()  { printf '\033[1;33m==>\033[0m %s\n' "$*" >&2; }
die()   { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command '$1' is not installed."
}

need_cmd curl

TMP_DIR="$(mktemp -d)"
cleanup() {
  if [ -n "${MOUNT_POINT:-}" ] && [ -d "${MOUNT_POINT:-}" ]; then
    hdiutil detach "$MOUNT_POINT" -quiet 2>/dev/null || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

fetch_release_json() {
  local headers=(-H "Accept: application/vnd.github+json" -H "User-Agent: neuronrunner-desktop-installer")
  if [ -n "${NR_VERSION:-}" ]; then
    curl -fsSL "${headers[@]}" "${API_URL}/tags/${NR_VERSION}"
  else
    curl -fsSL "${headers[@]}" "${API_URL}?per_page=15"
  fi
}

parse_release_assets() {
  local json_file="$1"
  local pattern="$2"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$json_file" "$pattern" <<'PY'
import json, re, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = json.load(f)
releases = [data] if isinstance(data, dict) else data
desktop_releases = [
    r for r in releases
    if isinstance(r, dict) and not r.get("draft") and str(r.get("tag_name", "")).startswith("desktop-v")
]
rel = desktop_releases[0] if desktop_releases else (releases[0] if releases else None)
if not rel:
    sys.exit(0)
pat = re.compile(sys.argv[2], re.IGNORECASE)
tag = rel.get("tag_name", "")
sums_url = ""
match_name = ""
match_url = ""
for a in rel.get("assets", []):
    name = a.get("name", "")
    url = a.get("browser_download_url", "")
    if name == "SHA256SUMS.txt":
        sums_url = url
    if not match_url and pat.search(name):
        match_name = name
        match_url = url
print(f"{tag}\t{match_name}\t{match_url}\t{sums_url}")
PY
  elif command -v node >/dev/null 2>&1; then
    node - "$json_file" "$pattern" <<'NODE'
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const releases = Array.isArray(data) ? data : [data];
const desktop = releases.filter((r) => r && !r.draft && String(r.tag_name || "").startsWith("desktop-v"));
const rel = desktop[0] || releases[0];
if (!rel) process.exit(0);
const pat = new RegExp(process.argv[3], "i");
let sumsUrl = "";
let matchName = "";
let matchUrl = "";
for (const a of rel.assets || []) {
  if (a.name === "SHA256SUMS.txt") sumsUrl = a.browser_download_url || "";
  if (!matchUrl && pat.test(a.name || "")) {
    matchName = a.name;
    matchUrl = a.browser_download_url || "";
  }
}
process.stdout.write(`${rel.tag_name || ""}\t${matchName}\t${matchUrl}\t${sumsUrl}\n`);
NODE
  else
    die "Either 'python3' or 'node' is required to parse GitHub release metadata."
  fi
}

verify_sha256() {
  local file_path="$1"
  local file_name="$2"
  local sums_url="$3"
  [ -n "$sums_url" ] || return 0
  local sums_file="${TMP_DIR}/SHA256SUMS.txt"
  if ! curl -fsSL "$sums_url" -o "$sums_file" 2>/dev/null; then
    return 0
  fi
  local expected
  expected="$(awk -v target="$file_name" '$2 == target || $2 == ("*" target) { print $1; exit }' "$sums_file")"
  [ -n "$expected" ] || return 0

  local actual=""
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file_path" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file_path" | awk '{print $1}')"
  else
    return 0
  fi

  if [ "$actual" != "$expected" ]; then
    die "SHA-256 checksum mismatch for ${file_name} (expected ${expected}, got ${actual})."
  fi
  ok "Verified SHA-256 checksum for ${file_name}"
}

OS="$(uname -s)"
ARCH="$(uname -m)"

info "Checking latest Neuron Runner Desktop release (${OS}/${ARCH})..."
RELEASE_JSON="${TMP_DIR}/release.json"
fetch_release_json > "$RELEASE_JSON"

case "$OS" in
  Darwin)
    case "$ARCH" in
      arm64|aarch64) MAC_ARCH="arm64" ;;
      x86_64|amd64)  MAC_ARCH="x64" ;;
      *) die "Unsupported macOS architecture: ${ARCH}" ;;
    esac

    METHOD="${NR_INSTALL_METHOD:-dmg}"
    if [ "$METHOD" = "pkg" ]; then
      IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "${MAC_ARCH}.*\\.pkg$")
      if [ -z "${ASSET_URL:-}" ]; then
        IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "\\.pkg$")
      fi
    else
      IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "${MAC_ARCH}.*\\.dmg$")
      if [ -z "${ASSET_URL:-}" ]; then
        IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "\\.dmg$")
      fi
    fi

    if [ -z "${ASSET_URL:-}" ] && [ "$METHOD" = "dmg" ]; then
      METHOD="pkg"
      IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "${MAC_ARCH}.*\\.pkg$")
      if [ -z "${ASSET_URL:-}" ]; then
        IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "\\.pkg$")
      fi
    fi
    [ -n "${ASSET_URL:-}" ] || die "No macOS (${MAC_ARCH}) installer asset found in release ${TAG:-latest}. See https://github.com/${REPO}/releases"

    DOWNLOAD_PATH="${TMP_DIR}/${ASSET_NAME}"
    info "Downloading ${ASSET_NAME} (${TAG})..."
    curl -fL --progress-bar "$ASSET_URL" -o "$DOWNLOAD_PATH"
    verify_sha256 "$DOWNLOAD_PATH" "$ASSET_NAME" "${SUMS_URL:-}"

    if [ "$METHOD" = "pkg" ]; then
      info "Installing ${ASSET_NAME}..."
      if [ "$(id -u)" -eq 0 ]; then
        installer -pkg "$DOWNLOAD_PATH" -target /
      else
        sudo installer -pkg "$DOWNLOAD_PATH" -target /
      fi
      ok "Neuron Runner Desktop (${TAG}) installed to /Applications/Neuron Runner.app"
    else
      MOUNT_POINT="${TMP_DIR}/mnt"
      mkdir -p "$MOUNT_POINT"
      info "Mounting ${ASSET_NAME}..."
      hdiutil attach "$DOWNLOAD_PATH" -mountpoint "$MOUNT_POINT" -nobrowse -quiet
      APP_SRC="$(find "$MOUNT_POINT" -maxdepth 2 -name "*.app" -print -quit)"
      [ -n "$APP_SRC" ] || die "Could not find .app bundle inside ${ASSET_NAME}."
      APP_BASENAME="$(basename "$APP_SRC")"
      if [ -w "/Applications" ]; then
        DEST_DIR="/Applications"
      else
        DEST_DIR="${HOME}/Applications"
        mkdir -p "$DEST_DIR"
      fi
      info "Installing ${APP_BASENAME} to ${DEST_DIR}..."
      rm -rf "${DEST_DIR}/${APP_BASENAME}"
      cp -R "$APP_SRC" "${DEST_DIR}/${APP_BASENAME}"
      hdiutil detach "$MOUNT_POINT" -quiet || true
      MOUNT_POINT=""
      ok "Neuron Runner Desktop (${TAG}) installed to ${DEST_DIR}/${APP_BASENAME}"
      echo "Launch with: open -a \"Neuron Runner\""
    fi
    ;;

  Linux)
    case "$ARCH" in
      x86_64|amd64) ;;
      *) die "Unsupported Linux architecture: ${ARCH} (x86_64/amd64 is currently supported)." ;;
    esac

    METHOD="${NR_INSTALL_METHOD:-auto}"
    if [ "$METHOD" = "auto" ]; then
      if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1 && { [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; }; then
        METHOD="deb"
      else
        METHOD="appimage"
      fi
    fi

    if [ "$METHOD" = "deb" ]; then
      IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "\\.deb$")
      [ -n "${ASSET_URL:-}" ] || die "No Linux .deb package found in release ${TAG:-latest}. See https://github.com/${REPO}/releases"
      DOWNLOAD_PATH="${TMP_DIR}/${ASSET_NAME}"
      info "Downloading ${ASSET_NAME} (${TAG})..."
      curl -fL --progress-bar "$ASSET_URL" -o "$DOWNLOAD_PATH"
      verify_sha256 "$DOWNLOAD_PATH" "$ASSET_NAME" "${SUMS_URL:-}"
      info "Installing ${ASSET_NAME} via apt..."
      if [ "$(id -u)" -eq 0 ]; then
        apt-get update -qq
        apt-get install -y "$DOWNLOAD_PATH"
      else
        sudo apt-get update -qq
        sudo apt-get install -y "$DOWNLOAD_PATH"
      fi
      ok "Neuron Runner Desktop (${TAG}) installed! Launch from your app menu or run: neuronrunner-desktop"
    else
      IFS=$'\t' read -r TAG ASSET_NAME ASSET_URL SUMS_URL < <(parse_release_assets "$RELEASE_JSON" "\\.AppImage$")
      [ -n "${ASSET_URL:-}" ] || die "No Linux AppImage found in release ${TAG:-latest}. See https://github.com/${REPO}/releases"
      DOWNLOAD_PATH="${TMP_DIR}/${ASSET_NAME}"
      info "Downloading ${ASSET_NAME} (${TAG})..."
      curl -fL --progress-bar "$ASSET_URL" -o "$DOWNLOAD_PATH"
      verify_sha256 "$DOWNLOAD_PATH" "$ASSET_NAME" "${SUMS_URL:-}"

      BIN_DIR="${HOME}/.local/bin"
      APP_DIR="${HOME}/.local/share/applications"
      if [ "$(id -u)" -eq 0 ]; then
        BIN_DIR="/usr/local/bin"
        APP_DIR="/usr/share/applications"
      fi
      mkdir -p "$BIN_DIR" "$APP_DIR"
      TARGET_BIN="${BIN_DIR}/neuronrunner-desktop"
      install -m 0755 "$DOWNLOAD_PATH" "$TARGET_BIN"

      cat > "${APP_DIR}/neuronrunner-desktop.desktop" <<EOF
[Desktop Entry]
Name=Neuron Runner
Comment=Run AI coding agents locally, over SSH, or in the cloud
Exec=${TARGET_BIN} %U
Terminal=false
Type=Application
Categories=Development;IDE;
MimeType=x-scheme-handler/neuronrunner;
StartupWMClass=neuronrunner-desktop
EOF
      command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true

      ok "Neuron Runner Desktop (${TAG}) installed to ${TARGET_BIN}"
      case ":${PATH}:" in
        *":${BIN_DIR}:"*) echo "Launch with: neuronrunner-desktop" ;;
        *) warn "Add ${BIN_DIR} to your PATH, or launch directly with: ${TARGET_BIN}" ;;
      esac
    fi
    ;;

  *)
    die "Unsupported OS '${OS}'. For Windows, run in PowerShell: irm https://raw.githubusercontent.com/${REPO}/main/desktop/install.ps1 | iex"
    ;;
esac
