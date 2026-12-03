#!/usr/bin/env bash
# 在本机运行：把房间需要的文件打包传到云机，再在云机上跑 setup.sh。
# 用法：bash room/deploy/deploy.sh <实例名> <区> <房间名>
set -euo pipefail
VM="$1"; ZONE="$2"; NAME="$3"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/room" "$STAGE/web"
cp "$REPO"/room/*.ts "$STAGE/room/"  # every server module, so a new file cannot be left out
cp -R "$REPO/room/web" "$STAGE/room/web"
cp "$REPO/web/avatar.js" "$STAGE/web/"
node -e '
  const p = require(process.argv[1]);
  const dependencies = Object.fromEntries(["@modelcontextprotocol/sdk", "zod", "three"].map(k => [k, p.dependencies[k]]));
  console.log(JSON.stringify({ name: "nalu", private: true, type: "module", dependencies }, null, 2));
' "$REPO/package.json" > "$STAGE/package.json"
cp "$REPO/package-lock.json" "$STAGE/package-lock.json"
(cd "$STAGE" && npm install --package-lock-only --offline --ignore-scripts --no-audit --no-fund)
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$STAGE.tgz" -C "$STAGE" . || exit 1

IP="$(gcloud compute instances describe "$VM" --zone "$ZONE" --format='value(networkInterfaces[0].accessConfigs[0].natIP)')"
HOST="${IP//./-}.sslip.io"
gcloud compute scp --zone "$ZONE" --tunnel-through-iap "$STAGE.tgz" "$VM:/tmp/nalu.tgz" || exit 1
gcloud compute scp --zone "$ZONE" --tunnel-through-iap "$REPO/room/deploy/setup.sh" "$VM:/tmp/nalu-setup.sh" || exit 1
gcloud compute scp --zone "$ZONE" --tunnel-through-iap "$REPO/room/deploy/update.sh" "$VM:/tmp/nalu-update.sh"
gcloud compute ssh "$VM" --zone "$ZONE" --tunnel-through-iap --command "if sudo test -f /opt/nalu/room/server.ts; then sudo bash /tmp/nalu-update.sh; else sudo bash /tmp/nalu-setup.sh '$HOST' '$NAME'; fi" || exit 1
rm -f "$STAGE.tgz"
echo "https://$HOST"
