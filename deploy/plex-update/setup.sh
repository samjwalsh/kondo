#!/bin/bash
# One-time setup so Kondo can install Plex updates. Run on the Plex VM:
#   sudo bash ~/kondo/current/plex-update/setup.sh
#
# 1. Adds Plex's current apt repo (repo.plex.tv) and its signing key, checked by fingerprint.
# 2. Installs the upgrade helper root-owned at /usr/local/sbin/kondo-plex-update.
# 3. Lets the user who ran sudo run that helper, and only it, as root without a password.
# Undo: sudo rm /etc/sudoers.d/kondo-plex-update /usr/local/sbin/kondo-plex-update \
#   /etc/apt/kondo-plex.list /etc/apt/keyrings/kondo-plex.gpg
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run it with sudo." >&2; exit 1; }
USER_NAME="${SUDO_USER:?run it with sudo from your own account}"
HERE="$(cd "$(dirname "$0")" && pwd)"
FINGERPRINT=6EFFEB478A6559D75C7C4FE706C521790B9CFFDE
KEYRING=/etc/apt/keyrings/kondo-plex.gpg

echo "==> Plex's signing key"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL https://downloads.plex.tv/plex-keys/PlexSign.v2.key -o "$tmp/key.asc"
gpg --batch --dearmor <"$tmp/key.asc" >"$tmp/key.gpg"
got=$(gpg --batch --with-colons --show-keys "$tmp/key.gpg" 2>/dev/null | awk -F: '/^fpr/ {print $10; exit}')
if [ "$got" != "$FINGERPRINT" ]; then
  echo "The key's fingerprint is $got, expected $FINGERPRINT. Stopping." >&2
  exit 1
fi
install -d -m 0755 /etc/apt/keyrings
install -o root -g root -m 0644 "$tmp/key.gpg" "$KEYRING"

echo "==> Plex's apt repo (used only by the helper)"
echo "deb [arch=amd64 signed-by=$KEYRING] https://repo.plex.tv/deb/ public main" >/etc/apt/kondo-plex.list
chmod 0644 /etc/apt/kondo-plex.list

echo "==> Upgrade helper"
install -o root -g root -m 0755 "$HERE/kondo-plex-update" /usr/local/sbin/kondo-plex-update

echo "==> sudo rule for $USER_NAME"
rule="$USER_NAME ALL=(root) NOPASSWD: /usr/local/sbin/kondo-plex-update"
echo "$rule" >"$tmp/sudoers"
visudo -cf "$tmp/sudoers" >/dev/null
install -o root -g root -m 0440 "$tmp/sudoers" /etc/sudoers.d/kondo-plex-update

echo "==> Checking (dry run, changes nothing)"
apt-get -o Dir::Etc::sourcelist=/etc/apt/kondo-plex.list -o Dir::Etc::sourceparts=- \
  -o APT::Get::List-Cleanup=0 -q update >/dev/null
apt-get -o Dir::Etc::sourcelist=/etc/apt/kondo-plex.list -o Dir::Etc::sourceparts=- \
  -s install --only-upgrade --no-install-recommends plexmediaserver | grep -E '^(Inst|Remv)|upgraded' || true
echo "Done. Kondo will install Plex updates in its night window."
