#!/usr/bin/env bash
# 在云机上以 root 运行：装 Node 22 和 Caddy，放好服务，开 HTTPS。可以重复跑（更新代码也用它）。
# 用法：sudo bash setup.sh <对外域名> <房间名> [时区，如 Asia/Shanghai，默认 UTC]     代码包要先放在 /tmp/nalu.tgz
set -euo pipefail
HOST="$1"; NAME="$2"; ROOM_TZ="${3:-UTC}"
APP=/opt/nalu; DATA=/var/lib/nalu

if ! command -v node >/dev/null || [[ "$(node -v)" != v22.* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update && apt-get install -y caddy
fi

if ! command -v pdftotext >/dev/null || ! command -v pdftoppm >/dev/null || ! command -v pdfinfo >/dev/null; then
  apt-get update && apt-get install -y poppler-utils
fi

id -u room >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin room
mkdir -p "$APP" "$DATA" && chown room:room "$DATA" && chmod 700 "$DATA"
rm -rf "$APP.new" && mkdir "$APP.new" && tar --no-same-owner --no-same-permissions -xzf /tmp/nalu.tgz -C "$APP.new" 2>/dev/null
chown -R root:root "$APP.new" && chmod -R u=rwX,go=rX "$APP.new"
(cd "$APP.new" && npm install --omit=dev --no-audit --no-fund --ignore-scripts)
rm -rf "$APP.old" && { [ -d "$APP" ] && mv "$APP" "$APP.old" || true; } && mv "$APP.new" "$APP"

install -m 600 -o root -g root /dev/null /etc/nalu.env
cat > /etc/nalu.env <<EOF
ROOM_DB=$DATA/room.db
ROOM_PORT=4300
ROOM_HOST=127.0.0.1
ROOM_NAME="$NAME"
ROOM_PUBLIC_URL=https://$HOST
ROOM_TRUST_PROXY=1
ROOM_TZ=$ROOM_TZ
# Optional "Continue with Google" for people (see room/README.md): NALU_GOOGLE_CLIENT_ID=… NALU_GOOGLE_CLIENT_SECRET=…
# Shown on /privacy: who runs this room, how to reach them, where the data sits. Fill these in before inviting people.
# ROOM_OPERATOR="Your name"
# ROOM_CONTACT=you@example.com
# ROOM_HOSTING="On one server in …"
# ROOM_HOSTING_ZH="…的一台服务器上"
EOF

cat > /etc/systemd/system/nalu.service <<EOF
[Unit]
Description=Nalu shared room
After=network.target

[Service]
User=room
EnvironmentFile=/etc/nalu.env
WorkingDirectory=$APP
ExecStart=/usr/bin/node --no-warnings $APP/room/server.ts serve
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

# 每天把库存一份到 $DATA/backups，留最近 14 份。同一块盘：防误删和写坏，不防整台机器没了
cat > /etc/systemd/system/nalu-backup.service <<EOF
[Unit]
Description=Back up the Nalu room database

[Service]
Type=oneshot
User=room
EnvironmentFile=/etc/nalu.env
ExecStart=/usr/bin/node --no-warnings $APP/room/server.ts backup $DATA/backups
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA
ProtectHome=true
PrivateTmp=true
EOF

cat > /etc/systemd/system/nalu-backup.timer <<EOF
[Unit]
Description=Daily backup of the Nalu room

[Timer]
OnCalendar=*-*-* 19:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

# Caddy 自动申请证书；只转发到本机 4300
cat > /etc/caddy/Caddyfile <<EOF
$HOST {
  encode gzip {
    match {
      header Content-Type text/*
      header Content-Type application/json*
      header Content-Type application/javascript*
      header Content-Type image/svg+xml*
      header Content-Type application/wasm*
      header Content-Type model/gltf-binary*
    }
  }
  header Strict-Transport-Security "max-age=31536000"
  reverse_proxy 127.0.0.1:4300
}
EOF

systemctl daemon-reload
systemctl enable --now nalu nalu-backup.timer
systemctl restart nalu
systemctl reload caddy || systemctl restart caddy
sleep 2
systemctl is-active nalu caddy
