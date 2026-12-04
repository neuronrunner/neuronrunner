#!/bin/sh
# Writes /config.js from container environment so the same image serves any domain.
set -eu

js_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

API_URL_ESC=$(js_escape "${API_URL:-}")
GOOGLE_ESC=$(js_escape "${GOOGLE_CLIENT_ID:-}")
TURNSTILE_ESC=$(js_escape "${TURNSTILE_SITE_KEY:-}")

cat > /usr/share/nginx/html/config.js <<JS
window.__NR_CONFIG__ = {
  API_URL: "${API_URL_ESC}",
  GOOGLE_CLIENT_ID: "${GOOGLE_ESC}",
  TURNSTILE_SITE_KEY: "${TURNSTILE_ESC}"
};
JS
echo "40-runtime-config: wrote /config.js (API_URL=${API_URL:-<build default>})"
