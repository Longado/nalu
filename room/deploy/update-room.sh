#!/usr/bin/env bash
# Give one extra room (unit nalu-room-<name>) its own copy of the code, so it can run newer code than the main room.
# Run as root after deploy-room.sh uploads /tmp/nalu-room-<name>.tgz. The main room and other rooms are not touched.
# The room's code then lives in /opt/nalu-room-<name>-app.release-<time>; a drop-in points the unit at the current one.
# Not through a link: server.ts starts only when the path it was run as is its real path.
# update.sh still restarts this unit after a main-room deploy, but it keeps running its own copy.
set -euo pipefail
NAME="$1"
[[ "$NAME" =~ ^[a-z0-9-]{1,30}$ ]] || { echo "Room name must be lowercase letters, digits or -" >&2; exit 2; }
UNIT="nalu-room-$NAME"; APP="/opt/$UNIT-app"; DATA="/var/lib/$UNIT"; ENV="/etc/$UNIT.env"
STAMP=$(date -u +%Y%m%dT%H%M%SZ); NEXT="$APP.release-$STAMP"; BACKUP="$DATA/deploy-backups/code-$STAMP"
systemctl cat "$UNIT.service" >/dev/null
test -f "$ENV"
PORT=$(sed -n 's/^ROOM_PORT=//p' "$ENV"); DB=$(sed -n 's/^ROOM_DB=//p' "$ENV")
[[ "$PORT" =~ ^[0-9]+$ ]] && test -f "$DB"
mkdir -p -m 700 "$BACKUP"
mkdir "$NEXT"
tar --no-same-owner --no-same-permissions -xzf "/tmp/$UNIT.tgz" -C "$NEXT"
chown -R root:root "$NEXT"; chmod -R u=rwX,go=rX "$NEXT"
(cd "$NEXT" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
# Try the new code on a copy of this room's database before touching the running room.
node --no-warnings --input-type=module - "$DB" "$BACKUP/room.db" <<'JS'
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync(process.argv[2]);db.prepare('VACUUM INTO ?').run(process.argv[3]);db.close();
JS
cp "$BACKUP/room.db" "$BACKUP/preflight.db"
(cd "$NEXT" && node --no-warnings --input-type=module - "$BACKUP/preflight.db" <<'JS'
import assert from 'node:assert/strict';
import {Room} from './room/store.ts';
import {createRoomServer} from './room/server.ts';
const room=new Room(process.argv[2]);
const server=createRoomServer(room,{name:'Deployment check',publicUrl:'http://localhost',trustProxy:false});await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{const base=`http://127.0.0.1:${server.address().port}`;assert.equal((await fetch(base)).status,200);assert.equal((await fetch(base+'/install.md')).status,200);console.log('Candidate opens this room\'s data and answers.');}
finally{await new Promise(r=>server.close(r));room.db.close();}
JS
)
rm -f "$BACKUP/preflight.db"; chmod 600 "$BACKUP/room.db"
DROPIN="/etc/systemd/system/$UNIT.service.d/code.conf"
PREV=$(sed -n 's/^WorkingDirectory=//p' "$DROPIN" 2>/dev/null || true)
point() {
  mkdir -p "$(dirname "$DROPIN")"
  printf '[Service]\nWorkingDirectory=%s\nExecStart=\nExecStart=/usr/bin/node --no-warnings %s/room/server.ts serve\n' "$1" "$1" > "$DROPIN"
}
point "$NEXT"
systemctl daemon-reload
systemctl restart "$UNIT"
healthy=false
for attempt in {1..15}; do
  if curl -fs "http://127.0.0.1:$PORT/" -o /dev/null; then healthy=true; break; fi
  sleep 1
done
if [[ "$healthy" != true ]]; then
  # Back to the previous release, or to the shared code if this room never had its own.
  if [[ -n "$PREV" ]]; then point "$PREV"; else rm -f "$DROPIN"; fi
  systemctl daemon-reload; systemctl restart "$UNIT"
  echo "New code failed the health check; $UNIT is back on its previous code, database untouched." >&2
  exit 1
fi
systemctl is-active "$UNIT"
# Keep the five newest releases of this room's code.
mapfile -t old < <(find /opt -maxdepth 1 -type d -name "$UNIT-app.release-*" | sort | head -n -5)
for dir in "${old[@]}"; do [[ "$dir" != "$NEXT" && "$dir" != "$PREV" ]] && rm -rf -- "$dir"; done
rm -f "/tmp/$UNIT.tgz"
printf '%s now runs %s (backup of its database: %s)\n' "$UNIT" "$NEXT" "$BACKUP"
