#!/usr/bin/env bash
# Run on your computer: deploy the code in this checkout to ONE extra room (unit nalu-room-<name>), leaving the main
# room and the other rooms on their code. Usage: bash room/deploy/deploy-room.sh <instance> <zone> <room name, e.g. dev>
set -euo pipefail
VM="$1"; ZONE="$2"; NAME="$3"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE" "$STAGE.tgz"' EXIT
mkdir -p "$STAGE/room" "$STAGE/web"
cp "$REPO"/room/*.ts "$STAGE/room/"
cp -R "$REPO/room/web" "$STAGE/room/web"
cp "$REPO/web/avatar.js" "$STAGE/web/"
node -e '
  const p = require(process.argv[1]);
  const dependencies = Object.fromEntries(["@modelcontextprotocol/sdk", "zod", "three"].map(k => [k, p.dependencies[k]]));
  console.log(JSON.stringify({ name: "nalu", private: true, type: "module", dependencies }, null, 2));
' "$REPO/package.json" > "$STAGE/package.json"
cp "$REPO/package-lock.json" "$STAGE/package-lock.json"
(cd "$STAGE" && npm install --package-lock-only --offline --ignore-scripts --no-audit --no-fund)
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$STAGE.tgz" -C "$STAGE" .
gcloud compute scp --zone "$ZONE" --tunnel-through-iap "$STAGE.tgz" "$VM:/tmp/nalu-room-$NAME.tgz"
gcloud compute scp --zone "$ZONE" --tunnel-through-iap "$REPO/room/deploy/update-room.sh" "$VM:/tmp/nalu-room-update.sh"
gcloud compute ssh "$VM" --zone "$ZONE" --tunnel-through-iap --command "sudo bash /tmp/nalu-room-update.sh '$NAME'"
