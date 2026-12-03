#!/usr/bin/env bash
# Close a room opened with add-room.sh. Its data is kept, moved aside under a dated name; delete it by hand when sure.
# Run as root on the server:  bash remove-room.sh <name>
set -euo pipefail
NAME="$1"; UNIT="nalu-room-$NAME"; D="/var/lib/$UNIT"
[[ "$NAME" =~ ^[a-z0-9][a-z0-9-]{0,21}$ ]] || { echo "name: lowercase letters, digits and dashes only" >&2; exit 2; }
test -f "/etc/$UNIT.env" || { echo "no room named $NAME" >&2; exit 1; }
HOST="$(sed -n 's#^ROOM_PUBLIC_URL=https://##p' "/etc/$UNIT.env")"
systemctl disable --now "$UNIT.service" "$UNIT-backup.timer" >/dev/null 2>&1 || true
cp -p /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-removing-$UNIT"
python3 - "$HOST" <<'PY'
import sys
from pathlib import Path
host = sys.argv[1]
s = Path('/etc/caddy/Caddyfile').read_text()
at = s.find(f'\n{host} {{')
if at >= 0:
    start = s.index('{', at); depth = 0
    for i in range(start, len(s)):
        depth += s[i] == '{'; depth -= s[i] == '}'
        if depth == 0:
            end = i + 1; break
    s = s[:at].rstrip() + '\n' + s[end:].lstrip('\n')
Path('/etc/caddy/Caddyfile.room-remove').write_text(s)
PY
caddy validate --config /etc/caddy/Caddyfile.room-remove --adapter caddyfile >/dev/null 2>&1
mv /etc/caddy/Caddyfile.room-remove /etc/caddy/Caddyfile
systemctl reload caddy
rm -rf "/etc/systemd/system/$UNIT.service" "/etc/systemd/system/$UNIT.service.d" "/etc/systemd/system/$UNIT-backup.service" "/etc/systemd/system/$UNIT-backup.timer"
systemctl daemon-reload
KEPT="$D.removed-$(date -u +%Y%m%dT%H%M%SZ)"
mv "$D" "$KEPT"; mv "/etc/$UNIT.env" "$KEPT/room.env"
# The kept files stay owned by root from here on; the room's own user goes away with the room.
chown -R root:root "$KEPT"; chmod 700 "$KEPT"
! id -u "$UNIT" >/dev/null 2>&1 || userdel "$UNIT" >/dev/null 2>&1 || true
echo "Room $NAME is closed. Its data and settings are kept in $KEPT."
