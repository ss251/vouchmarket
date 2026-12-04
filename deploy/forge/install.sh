#!/usr/bin/env bash
# Installs or updates VouchMarket's signing services on a Linux host, as their own unprivileged user:
# vouch-reporter (prices), vouch-keeper (test-stock pools) and vouch-fleet (the agents' loop). They
# sign with the role keys in /etc/vouch/keys and need no inbound network. The public API runs on
# Railway (deploy/railway); this script removes the API and the Cloudflare tunnels the host ran before.
# Run with sudo from a directory holding app.tar (git archive of the commit to serve).
#
#   git archive main > app.tar && scp app.tar deploy/forge/* host:vouch-deploy/
#   ssh host 'cd vouch-deploy && sudo ./install.sh'
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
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

for retired in vouch-api vouch-tunnel vouch-quicktunnel; do
  if [ -f "/etc/systemd/system/$retired.service" ]; then
    systemctl disable --now "$retired.service" || true
    rm -f "/etc/systemd/system/$retired.service"
  fi
done
rm -f /etc/vouch/api.env /etc/vouch/tunnel.token /opt/vouch/bin/cloudflared

services="vouch-reporter vouch-keeper vouch-fleet"
for s in $services; do install -m 644 "$here/$s.service" /etc/systemd/system/; done
systemctl daemon-reload
for s in $services; do
  systemctl enable "$s.service"
  systemctl restart "$s.service"
done
for s in $services; do printf '%s: %s\n' "$s" "$(systemctl is-active "$s.service")"; done
