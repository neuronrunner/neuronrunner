#!/bin/bash
set -e

if type update-alternatives 2>/dev/null >&1; then
    # Remove previous link if it doesn't use update-alternatives
    if [ -L '/usr/bin/${executable}' -a -e '/usr/bin/${executable}' -a "`readlink '/usr/bin/${executable}'`" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# Configure Chromium/Electron sandbox for Ubuntu 24.04+ (AppArmor userns restriction)
# and systems without unprivileged user namespaces:
# 1. Always set root:root 4755 on chrome-sandbox so SUID fallback works instead of SIGTRAP
#    (note: testing `unshare --user true` inside postinst runs as root and gives a false positive
#    on Ubuntu 24.04+ where kernel.apparmor_restrict_unprivileged_userns=1 blocks normal users).
if [ -f '/opt/${sanitizedProductName}/chrome-sandbox' ]; then
    chown root:root '/opt/${sanitizedProductName}/chrome-sandbox' || true
    chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
fi

# 2. On AppArmor 4.0+ systems (Ubuntu 24.04+), also register a userns profile so Electron
#    can use modern unprivileged user namespaces natively.
if [ -f /etc/apparmor.d/abi/4.0 ] && [ -d /etc/apparmor.d ] && command -v apparmor_parser >/dev/null 2>&1; then
    cat > /etc/apparmor.d/neuronrunner-desktop <<'AAEOF'
abi <abi/4.0>,
include <tunables/global>

profile neuronrunner-desktop "/opt/${sanitizedProductName}/${executable}" flags=(unconfined) {
  userns,

  include if exists <local/neuronrunner-desktop>
}
AAEOF
    apparmor_parser -r -T -W /etc/apparmor.d/neuronrunner-desktop 2>/dev/null || rm -f /etc/apparmor.d/neuronrunner-desktop || true
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# ─── Neuron Runner: Configure Docker dependency ─────────────────────────────
# Ensure the docker group exists and grant access to the installing desktop user
if command -v groupadd >/dev/null 2>&1; then
    groupadd -f docker || true
fi

TARGET_USER=""
if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
    TARGET_USER="${SUDO_USER}"
elif [ -n "${PKEXEC_UID:-}" ] && [ "${PKEXEC_UID}" != "0" ]; then
    TARGET_USER="$(getent passwd "${PKEXEC_UID}" | cut -d: -f1 || true)"
fi

if [ -n "${TARGET_USER}" ] && id "${TARGET_USER}" >/dev/null 2>&1; then
    usermod -aG docker "${TARGET_USER}" 2>/dev/null || true
fi

# Enable and start Docker Engine so local containers work right after install
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    if systemctl list-unit-files docker.service >/dev/null 2>&1; then
        systemctl enable docker.service >/dev/null 2>&1 || true
        systemctl start docker.service >/dev/null 2>&1 || true
    fi
elif command -v service >/dev/null 2>&1; then
    service docker start >/dev/null 2>&1 || true
fi

# Grant immediate socket ACL for the current desktop session (so Docker works without re-login)
if [ -n "${TARGET_USER}" ] && id "${TARGET_USER}" >/dev/null 2>&1 && command -v setfacl >/dev/null 2>&1; then
    for _i in 1 2 3 4 5; do
        [ -S /var/run/docker.sock ] && break
        sleep 1
    done
    if [ -S /var/run/docker.sock ]; then
        setfacl -m "u:${TARGET_USER}:rw" /var/run/docker.sock 2>/dev/null || true
    fi
fi
