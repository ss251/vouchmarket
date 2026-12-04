#!/usr/bin/env bash
# Installs or updates the VouchMarket API on a Linux host as its own unprivileged user, behind an
# outbound-only Cloudflare tunnel. Run with sudo from a directory holding app.tar (git archive of
# the commit to serve). The tunnel unit starts only once /etc/vouch/tunnel.token exists.
#
#   git archive main > app.tar && scp app.tar deploy/forge/* host:vouch-deploy/
#   ssh host 'cd vouch-deploy && sudo ./install.sh'
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
CLOUDFLARED_VERSION="${CLOUDFLARED_VERSION:-2026.12.0}"
BUN_VERSION="${BUN_VERSION:-1.4.5}"

id vouch >/dev/null 2>&1 || useradd --system --home-dir /var/lib/vouch --create-home --shell /usr/sbin/nologin vouch
chmod 750 /var/lib/vouch
install -d -m 755 /opt/vouch/bin
install -d -m 750 -o root -g vouch /etc/vouch

if [ ! -x /opt/vouch/bin/bun ]; then
  tmp="$(mktemp -d)"
  base="https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION"
  curl -fsSL -o "$tmp/bun-linux-x64.zip" "$base/bun-linux-x64.zip"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  (cd "$tmp" && grep ' bun-linux-x64.zip$' SHASUMS256.txt | sha256sum -c -)
  (cd "$tmp" && unzip -q bun-linux-x64.zip)
  install -m 755 "$tmp/bun-linux-x64/bun" /opt/vouch/bin/bun
  rm -rf "$tmp"
fi
if [ ! -x /opt/vouch/bin/cloudflared ]; then
  tmp="$(mktemp -d)"
  base="https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION"
  curl -fsSL -o "$tmp/cloudflared" "$base/cloudflared-linux-amd64"
  want="$(curl -fsSL "https://api.github.com/repos/cloudflare/cloudflared/releases/tags/$CLOUDFLARED_VERSION" | grep -o 'cloudflared-linux-amd64: [0-9a-f]\{64\}' | head -1 | cut -d' ' -f2)"
  [ -n "$want" ] || { echo "no published checksum for cloudflared $CLOUDFLARED_VERSION" >&2; exit 1; }
  echo "$want  $tmp/cloudflared" | sha256sum -c -
  install -m 755 "$tmp/cloudflared" /opt/vouch/bin/cloudflared
  rm -rf "$tmp"
fi

[ -f /etc/vouch/api.env ] || install -m 640 -o root -g vouch "$here/api.env.example" /etc/vouch/api.env
[ -f /etc/vouch/fleet.env ] || install -m 640 -o root -g vouch "$here/fleet.env.example" /etc/vouch/fleet.env
install -d -m 700 -o vouch -g vouch /etc/vouch/keys

rm -rf /var/lib/vouch/app.new
install -d -o vouch -g vouch /var/lib/vouch/app.new
tar -x -C /var/lib/vouch/app.new -f "$here/app.tar"
chown -R vouch:vouch /var/lib/vouch/app.new
(cd /var/lib/vouch/app.new && sudo -u vouch env HOME=/var/lib/vouch /opt/vouch/bin/bun install --frozen-lockfile --production)
rm -rf /var/lib/vouch/app.old
[ -d /var/lib/vouch/app ] && mv /var/lib/vouch/app /var/lib/vouch/app.old
mv /var/lib/vouch/app.new /var/lib/vouch/app

services="vouch-api vouch-reporter vouch-keeper vouch-fleet"
for s in $services vouch-tunnel vouch-quicktunnel; do install -m 644 "$here/$s.service" /etc/systemd/system/; done
systemctl daemon-reload
systemctl enable vouch-tunnel.service
for s in $services; do
  systemctl enable "$s.service"
  systemctl restart "$s.service"
done
if [ -f /etc/vouch/tunnel.token ]; then systemctl restart vouch-tunnel.service && systemctl disable --now vouch-quicktunnel.service; else echo "tunnel waits for /etc/vouch/tunnel.token"; fi
for s in $services; do printf '%s: %s\n' "$s" "$(systemctl is-active "$s.service")"; done
