#!/usr/bin/env bash
# Give one extra room (unit nalu-room-<name>) its own copy of the code, so it can run newer code than the main room.
# Run as root after deploy-room.sh uploads the code (its path is the second argument; each deploy has its own).
# The main room and other rooms are not touched.
# The room's code then lives in /opt/nalu-room-<name>-app.release-<time>; a drop-in points the unit at the current one.
# Not through a link: server.ts starts only when the path it was run as is its real path.
# update.sh still restarts this unit after a main-room deploy, but it keeps running its own copy.
set -euo pipefail
NAME="$1"; ARCHIVE="${2:-/tmp/nalu-room-$1.tgz}"
[[ "$NAME" =~ ^[a-z0-9-]{1,30}$ ]] || { echo "Room name must be lowercase letters, digits or -" >&2; exit 2; }
NEXT=""; DONE=false
# The upload always goes; a release that did not become the room's code goes too.
trap 'rm -f "$ARCHIVE"; [[ "$DONE" == true || -z "$NEXT" ]] || rm -rf -- "$NEXT"' EXIT
UNIT="nalu-room-$NAME"; APP="/opt/$UNIT-app"; DATA="/var/lib/$UNIT"; ENV="/etc/$UNIT.env"
# One deploy of a room at a time: a second one waits here instead of switching the same unit underneath the first.
exec 9>"/run/lock/$UNIT.deploy"
flock -w 600 9 || { echo "Another deploy of $UNIT is still running." >&2; exit 1; }
STAMP=$(date -u +%Y%m%dT%H%M%SZ); NEXT=$(mktemp -d "$APP.release-$STAMP-XXXX"); BACKUP="$DATA/deploy-backups/code-${NEXT##*release-}"
systemctl cat "$UNIT.service" >/dev/null
test -f "$ENV"
PORT=$(sed -n 's/^ROOM_PORT=//p' "$ENV"); DB=$(sed -n 's/^ROOM_DB=//p' "$ENV")
[[ "$PORT" =~ ^[0-9]+$ ]] && test -f "$DB"
OWNER=$(stat -c %u:%g "$DB")
mkdir -p -m 700 "$BACKUP"
chmod 755 "$NEXT"
tar --no-same-owner --no-same-permissions -xzf "$ARCHIVE" -C "$NEXT"
chown -R root:root "$NEXT"; chmod -R u=rwX,go=rX "$NEXT"
(cd "$NEXT" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
copy() {
  node --no-warnings --input-type=module - "$1" "$2" <<'JS'
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync(process.argv[2]);db.prepare('VACUUM INTO ?').run(process.argv[3]);db.close();
JS
}
# Try the new code on a copy of this room's database before touching the running room.
copy "$DB" "$BACKUP/preflight.db"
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
rm -f "$BACKUP/preflight.db"
DROPIN="/etc/systemd/system/$UNIT.service.d/code.conf"
PREV=$(sed -n 's/^WorkingDirectory=//p' "$DROPIN" 2>/dev/null || true)
point() {
  mkdir -p "$(dirname "$DROPIN")"
  printf '[Service]\nWorkingDirectory=%s\nExecStart=\nExecStart=/usr/bin/node --no-warnings %s/room/server.ts serve\n' "$1" "$1" > "$DROPIN"
}
healthy() { for attempt in {1..15}; do curl -fs "http://127.0.0.1:$PORT/" -o /dev/null && return 0; sleep 1; done; return 1; }
# Stopped means systemd says so: an error from systemctl is not taken as a stop.
stopped() {
  systemctl stop "$UNIT" || systemctl kill -s KILL "$UNIT" || true; sleep 1
  [[ "$(systemctl show -p ActiveState --value "$UNIT" 2>/dev/null)" =~ ^(inactive|failed)$ ]]
}
start() { systemctl daemon-reload && { systemctl reset-failed "$UNIT" 2>/dev/null || true; } && systemctl start "$UNIT" && healthy; }
# The backup is taken with the room stopped, so it holds everything written before the switch.
stopped || { echo "$UNIT did not stop; nothing changed." >&2; exit 1; }
if ! { copy "$DB" "$BACKUP/room.db" && chmod 600 "$BACKUP/room.db"; }; then
  systemctl start "$UNIT"; echo "Could not back up the database; $UNIT keeps its current code." >&2; exit 1
fi
# From here every step, the refused start included, either succeeds or reaches the rollback.
if ! { point "$NEXT" && start; }; then
  # Back to the previous release, or to the shared code if this room never had its own.
  if [[ -n "$PREV" ]]; then point "$PREV"; else rm -f "$DROPIN"; fi
  # The previous code on the data as the new code left it (a missing database would start empty: that is a failure).
  if stopped && [[ -f "$DB" ]] && start; then
    echo "New code failed to start or answer; $UNIT is back on its previous code, with its data." >&2
    exit 1
  fi
  # The previous code cannot open the database as the new code left it: put back the copy from just before the switch.
  # Anything written while the new code ran is lost then; the database it left is kept next to the backup.
  if stopped; then
    # VACUUM INTO reads the write-ahead log too, so nothing the new code committed is missing from this copy.
    [[ -f "$DB" ]] && { copy "$DB" "$BACKUP/left-by-new-code.db" || cp "$DB" "$DB-wal" "$BACKUP/" 2>/dev/null || true; }
    install -o "${OWNER%:*}" -g "${OWNER#*:}" -m 600 "$BACKUP/room.db" "$DB"; rm -f "$DB-wal" "$DB-shm"
    if start; then
      echo "New code failed; $UNIT is back on its previous code and its database from just before the switch." >&2
      exit 1
    fi
  fi
  echo "New code failed, and $UNIT did not come back on its previous code either. Database backup: $BACKUP/room.db" >&2
  exit 1
fi
systemctl is-active "$UNIT"
DONE=true
# Keep the five newest releases of this room's code.
mapfile -t old < <(find /opt -maxdepth 1 -type d -name "$UNIT-app.release-*" | sort | head -n -5)
for dir in "${old[@]}"; do [[ "$dir" != "$NEXT" && "$dir" != "$PREV" ]] && rm -rf -- "$dir"; done
printf '%s now runs %s (backup of its database: %s)\n' "$UNIT" "$NEXT" "$BACKUP"
