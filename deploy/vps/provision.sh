#!/usr/bin/env bash
# provision.sh - turn a fresh Ubuntu 22.04/24.04 machine into a Pairly server.
#
# Run this ON the VPS, as root:
#   bash provision.sh
#
# It is idempotent: running it twice is safe and does not duplicate anything.
#
# What it sets up:
#   - Node 22 (NodeSource)
#   - a system user, with the database outside the code directory
#   - systemd unit so the API survives reboots and crashes
#   - Caddy reverse proxy with an automatic Let's Encrypt certificate
#   - ufw allowing only 22/80/443
set -euo pipefail

DOMAIN="${PAIRLY_DOMAIN:-}"
APP_DIR=/opt/pairly
DATA_DIR=/var/lib/pairly

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "run this as root (sudo bash provision.sh)" >&2
  exit 1
fi

say "1/7 base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg ufw >/dev/null

say "2/7 Node.js 22"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -c2- | cut -d. -f1)" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node -v

say "3/7 service account and directories"
id -u pairly >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin pairly
mkdir -p "$APP_DIR" "$DATA_DIR"
chown -R pairly: "$DATA_DIR"

say "4/7 application files"
# server/ and package.json are expected next to this script (scp'd by deploy.sh).
if [ ! -f "$APP_DIR/server/index.js" ]; then
  if [ -d "./app/server" ]; then
    cp -r ./app/server "$APP_DIR/"
    cp ./app/package.json "$APP_DIR/" 2>/dev/null || true
  else
    echo "missing application files: expected ./app/server/index.js" >&2
    exit 1
  fi
fi

say "5/7 systemd unit"
cat > /etc/systemd/system/pairly.service <<'UNIT'
[Unit]
Description=Pairly location sharing API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=pairly
WorkingDirectory=/opt/pairly
Environment=PAIRLY_HOST=0.0.0.0
Environment=PAIRLY_PORT=8787
Environment=PAIRLY_DB=/var/lib/pairly/pairly.db
Environment=NODE_ENV=production
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=3
StateDirectory=pairly
ReadWritePaths=/var/lib/pairly
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=true
MemoryDenyWriteExecute=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now pairly
sleep 2
systemctl is-active --quiet pairly && echo "pairly service active" || {
  echo "service failed to start:" >&2
  journalctl -u pairly -n 30 --no-pager >&2
  exit 1
}

say "6/7 firewall"
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | head -8

say "7/7 HTTPS reverse proxy"
if [ -n "$DOMAIN" ]; then
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https >/dev/null
  if ! command -v caddy >/dev/null 2>&1; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy >/dev/null
  fi
  cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	reverse_proxy 127.0.0.1:8787
	encode gzip
}
CADDY
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
  echo "public URL: https://$DOMAIN"
else
  warn "no PAIRLY_DOMAIN given: skipping HTTPS."
  warn "the API is reachable on http://<this-ip>:8787"
  warn "to add HTTPS later: PAIRLY_DOMAIN=your.domain bash provision.sh"
fi

say "done"
systemctl is-active pairly
curl -s "http://127.0.0.1:8787/healthz" || warn "health check failed"
echo
