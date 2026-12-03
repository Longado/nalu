#!/usr/bin/env bash
# Open one more room on a machine that already runs the main room: its own database, port, host name and daily backup.
# Run as root on the server:  bash add-room.sh <name> <host name> <room name>
#   <name>       short id, lowercase letters, digits and dashes; the unit becomes nalu-room-<name>
#   <host name>  must already resolve to this machine, so that Caddy can get its certificate
# Prints a one-time invite link for the first person. Operator, contact and time zone are copied from the main room.
# Each room runs as its own system user with the limits in isolation.conf (kept next to this script), so one room
# cannot read another's data, reach the private network or use up the machine.
set -euo pipefail
NAME="$1"; HOST="$2"; TITLE="$3"
[[ "$NAME" =~ ^[a-z0-9][a-z0-9-]{0,21}$ ]] || { echo "name: up to 22 lowercase letters, digits and dashes" >&2; exit 2; }
[[ "$HOST" =~ ^[a-z0-9.-]+$ ]] || { echo "host name looks wrong" >&2; exit 2; }
[[ "$TITLE" != *'"'* && "$TITLE" != *'$'* && "$TITLE" != *'`'* && "$TITLE" != *$'\n'* ]] || { echo "room name: no quotes, dollar signs, backticks or line breaks" >&2; exit 2; }
APP=/opt/nalu; MAIN=nalu; UNIT="nalu-room-$NAME"; D="/var/lib/$UNIT"
test -f "/etc/$MAIN.env"
ISOLATION="$(dirname "$0")/isolation.conf"; test -f "$ISOLATION" || { echo "isolation.conf must sit next to this script" >&2; exit 1; }
test ! -e "/etc/$UNIT.env" || { echo "$UNIT already exists" >&2; exit 1; }
! grep -qF "$HOST" /etc/caddy/Caddyfile || { echo "$HOST is already in the Caddyfile" >&2; exit 1; }
# The lowest port from 4301 that no room's env file has taken.
PORT=4301; while grep -qsx "ROOM_PORT=$PORT" /etc/$MAIN.env /etc/nalu-room-*.env; do PORT=$((PORT + 1)); done

id -u "$UNIT" >/dev/null 2>&1 || useradd --system --home-dir "$D" --no-create-home --shell /usr/sbin/nologin "$UNIT"
install -d -m 700 -o "$UNIT" -g "$UNIT" "$D"
install -m 600 -o root -g root /dev/null "/etc/$UNIT.env"
grep -E '^(ROOM_TZ|ROOM_OPERATOR|ROOM_CONTACT|ROOM_HOSTING|ROOM_HOSTING_ZH)=' "/etc/$MAIN.env" > "/etc/$UNIT.env" || true
cat >> "/etc/$UNIT.env" <<ENV
ROOM_DB=$D/room.db
ROOM_PORT=$PORT
ROOM_HOST=127.0.0.1
ROOM_NAME="$TITLE"
ROOM_PUBLIC_URL=https://$HOST
ROOM_TRUST_PROXY=1
ENV

swap() { sed -e "s#^Description=.*#Description=$1#" -e "s#^User=.*#User=$UNIT#" -e "s#/etc/$MAIN.env#/etc/$UNIT.env#" -e "s#^ReadWritePaths=.*#ReadWritePaths=$D#" "$2"; }
swap "Nalu room $NAME" "/etc/systemd/system/$MAIN.service" > "/etc/systemd/system/$UNIT.service"
swap "Back up the Nalu room $NAME" "/etc/systemd/system/$MAIN-backup.service" | sed "s#/var/lib/$MAIN/backups#$D/backups#" > "/etc/systemd/system/$UNIT-backup.service"
install -d -m 755 "/etc/systemd/system/$UNIT.service.d"
install -m 644 "$ISOLATION" "/etc/systemd/system/$UNIT.service.d/isolation.conf"
# A few minutes after the main room's backup, each room at its own minute.
sed -e "s#$MAIN#$UNIT#g" -e "s#^OnCalendar=.*#OnCalendar=*-*-* 19:$((10 + (PORT - 4301) % 50)):00#" "/etc/systemd/system/$MAIN-backup.timer" > "/etc/systemd/system/$UNIT-backup.timer"

cp -p /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-$UNIT"
python3 - "$HOST" "$PORT" <<'PY'
import sys
from pathlib import Path
host, port = sys.argv[1], sys.argv[2]
s = Path('/etc/caddy/Caddyfile').read_text()
# The main room's block is the first one; the new site is the same block on another port.
start = s.index('{'); depth = 0
for i in range(start, len(s)):
    depth += s[i] == '{'; depth -= s[i] == '}'
    if depth == 0:
        end = i + 1; break
block = s[start:end].replace('127.0.0.1:4300', f'127.0.0.1:{port}')
assert f'127.0.0.1:{port}' in block
Path('/etc/caddy/Caddyfile.room-add').write_text(s.rstrip() + f"\n\n{host} {block}\n")
PY
caddy validate --config /etc/caddy/Caddyfile.room-add --adapter caddyfile >/dev/null 2>&1 || { rm -rf /etc/caddy/Caddyfile.room-add "/etc/$UNIT.env" "/etc/systemd/system/$UNIT"*; echo "Caddy rejected the new site; nothing was changed" >&2; exit 1; }
mv /etc/caddy/Caddyfile.room-add /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable --now "$UNIT.service" "$UNIT-backup.timer" >/dev/null 2>&1
systemctl reload caddy
sleep 2
systemctl is-active --quiet "$UNIT" || { echo "$UNIT did not start: journalctl -u $UNIT" >&2; exit 1; }
echo "Room \"$TITLE\" is up at https://$HOST (unit $UNIT, port $PORT, data $D)."
echo "First invite link, usable once:"
( set -a; . "/etc/$UNIT.env"; set +a; cd "$APP" && runuser -u "$UNIT" -- /usr/bin/node --no-warnings room/server.ts link )
