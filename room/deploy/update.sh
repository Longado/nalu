#!/usr/bin/env bash
# Update an existing room without replacing its environment, identities or data.
# Run as root after deploy.sh uploads /tmp/nalu.tgz.
set -euo pipefail
APP=/opt/nalu
DATA=/var/lib/nalu
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
NEXT="$APP.release-$STAMP"
BACKUP="$DATA/deploy-backups/full-$STAMP"
test -f "$APP/room/server.ts"
test -f "$DATA/room.db"
mkdir -m 700 "$BACKUP"
# The env file holds secrets; only root (systemd) needs to read it.
chmod 600 /etc/nalu.env
cp -p /etc/nalu.env /etc/caddy/Caddyfile /etc/systemd/system/nalu.service "$BACKUP/"
if ! command -v pdftotext >/dev/null || ! command -v pdftoppm >/dev/null || ! command -v pdfinfo >/dev/null; then
  apt-get update
  apt-get install -y poppler-utils
fi
mkdir "$NEXT"
tar --no-same-owner --no-same-permissions -xzf /tmp/nalu.tgz -C "$NEXT"
chown -R root:root "$NEXT"
chmod -R u=rwX,go=rX "$NEXT"
(cd "$NEXT" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
node --no-warnings --input-type=module - "$DATA/room.db" "$BACKUP/preflight.db" <<'JS'
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync(process.argv[2]);db.prepare('VACUUM INTO ?').run(process.argv[3]);db.close();
JS
# Exercise the actual new server on an isolated database copy before interrupting users.
(cd "$NEXT" && node --no-warnings --input-type=module - "$BACKUP/preflight.db" <<'JS'
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Room} from './room/store.ts';
import {createRoomServer} from './room/server.ts';
const old=new DatabaseSync(process.argv[2]);
const quote=s=>'"'+s.replaceAll('"','""')+'"';
// File bytes are compared by length and sha256 column, not loaded whole: the VM has 1 GB of memory.
const snapshots=old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(({name})=>{const columns=old.prepare(`PRAGMA table_info(${quote(name)})`).all().map(c=>c.type.toUpperCase()==='BLOB'?`length(${quote(c.name)})`:quote(c.name));return {name,columns,rows:old.prepare(`SELECT ${columns.join(',')} FROM ${quote(name)}`).all().map(r=>JSON.stringify(r)).sort()};});old.close();
const room=new Room(process.argv[2]);
for(const {name,columns,rows} of snapshots)assert.deepEqual(room.db.prepare(`SELECT ${columns.join(',')} FROM ${quote(name)}`).all().map(r=>JSON.stringify(r)).sort(),rows,`Existing rows changed in ${name}`);
const server=createRoomServer(room,{name:'Deployment check',publicUrl:'http://localhost',trustProxy:false});await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{const base=`http://127.0.0.1:${server.address().port}`;assert.equal((await fetch(base)).status,200);assert.equal((await fetch(base+'/api/room')).status,401);
const seat=room.seats().find(s=>s.kind==='human');assert.ok(seat);const cookie='room='+room.createWebSession(seat.id);
for(const path of ['/api/room','/harbor','/wardrobe.js','/live/island.glb','/vendor/three.module.js'])assert.equal((await fetch(base+path,{headers:{cookie}})).status,200,path);
console.log('Candidate loads all static files; existing rows preserved; authenticated room and harbor respond.');
}finally{await new Promise(r=>server.close(r));room.db.close();}
JS
)
# Include GLB in compression; Caddy's default MIME matcher excludes models.
python3 - <<'PYCFG'
from pathlib import Path
p=Path('/etc/caddy/Caddyfile')
s=p.read_text()
if 'model/gltf-binary*' not in s:
    if '  encode gzip\n' not in s: raise SystemExit('Review the existing Caddy encoding rule before updating it')
    s=s.replace('  encode gzip\n', '  encode gzip {\n    match {\n      header Content-Type text/*\n      header Content-Type application/json*\n      header Content-Type application/javascript*\n      header Content-Type image/svg+xml*\n      header Content-Type application/wasm*\n      header Content-Type model/gltf-binary*\n    }\n  }\n')
Path('/etc/caddy/Caddyfile.room-next').write_text(s)
PYCFG
caddy validate --config /etc/caddy/Caddyfile.room-next --adapter caddyfile
mv /etc/caddy/Caddyfile.room-next /etc/caddy/Caddyfile
systemctl reload caddy
systemctl stop nalu
# Capture the final database after all requests have stopped; do not restore it for code rollback.
node --no-warnings --input-type=module - "$DATA/room.db" "$BACKUP/room.db" <<'JS'
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync(process.argv[2]);db.prepare('VACUUM INTO ?').run(process.argv[3]);db.close();
JS
mv "$APP" "$BACKUP/app"
mv "$NEXT" "$APP"
systemctl start nalu
healthy=false
for attempt in {1..15}; do
  if curl -fsS http://127.0.0.1:4300/ -o /dev/null; then healthy=true; break; fi
  sleep 1
done
if [[ "$healthy" != true ]]; then
  systemctl stop nalu
  mv "$APP" "$BACKUP/failed-app"
  mv "$BACKUP/app" "$APP"
  systemctl start nalu
  echo 'New code failed health check; previous code restored, database preserved.' >&2
  exit 1
fi
chmod 600 "$BACKUP"/*.db "$BACKUP/nalu.env"
systemctl is-active nalu caddy
# Other rooms on this machine run the same code from their own database (units named nalu-room-<name>, see room/README.md):
# restart them so they pick the new code up.
for unit in $(systemctl list-units --type=service --state=active --no-legend 'nalu-room-*.service' | awk '{print $1}' | grep -v -- '-backup' || true); do
  systemctl restart "$unit"
done
# Keep only the newest deploy backups (each holds a whole app with node_modules). Only after a healthy
# deploy, so a failed one never removes a known-good rollback. Names sort by UTC time.
KEEP_DEPLOY_BACKUPS=${KEEP_DEPLOY_BACKUPS:-10}
mapfile -t old_backups < <(find "$DATA/deploy-backups" -mindepth 1 -maxdepth 1 -type d -name 'full-*' | sort | head -n "-$KEEP_DEPLOY_BACKUPS")
for dir in "${old_backups[@]}"; do rm -rf -- "$dir"; done
printf 'Pruned %s old deploy backups\n' "${#old_backups[@]}"
printf 'BACKUP=%s\n' "$BACKUP"
