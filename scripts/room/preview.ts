// Local-only, separate demo data. Never reads the deployed room or its credentials.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Room } from '../../room/store.ts';
import { createRoomServer } from '../../room/server.ts';

const port = Number(process.env.ROOM_PREVIEW_PORT ?? 4381);
const directory = join(tmpdir(), 'nalu-preview');
const room = new Room(join(directory, 'room.db'));
function previewSeat(name: string) {
  if (!room.seats().some(s => s.owner === name && s.kind === 'human')) room.invite(name, ['human']);
  if (!room.seats().some(s => s.owner === name && s.kind === 'ai')) room.invite(name, ['ai']);
  return room.seats().find(s => s.owner === name && s.kind === 'human')!;
}
const owner = previewSeat('小林'), friend = previewSeat('阿遥');
if (!room.items().length) {
  const me = owner, peer = friend;
  room.shareFile(me.id, '一起把房间做好.md', Buffer.from('# 一起把房间做好\n\n- 在小岛旁边直接聊天\n- 把资料拖进房间，一起查看\n- 让各自的 AI 读资料、修改共用草稿\n\n'));
  room.createDoc(peer.id, { title: '我们的改版想法', body: '保留这座小岛。\n聊天随手开始，资料直接拖进来。\n需要 AI 帮忙时，再让它一起看。' });
  room.addTask(peer.id, { title: '试着拖一份资料进来', assignee: '小林' });
  room.whisper(peer.id, '小林', '我把改版想法放在共用文档里了。');
  room.whisper(me.id, '阿遥', '看到了，我们可以一边聊，一边改。');
}
const server = createRoomServer(room, { name: 'Nalu', publicUrl: `http://127.0.0.1:${port}`, trustProxy: false });
const handle = server.listeners('request')[0] as (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void;
server.removeAllListeners('request');
server.on('request', (req, res) => {
  const seat = req.url === '/demo/me' ? owner : req.url === '/demo/friend' ? friend : null;
  // This local-only fixture route is never installed by the production server.
  if (seat) { res.writeHead(303, { location: '/', 'set-cookie': `room=${room.createWebSession(seat.id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`, 'cache-control': 'no-store' }); res.end(); }
  else handle(req, res);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`你：http://127.0.0.1:${port}/demo/me`);
  console.log(`另一人：http://localhost:${port}/demo/friend（不同主机名隔离登录）`);
});
const stop = () => server.close(() => { room.db.close(); process.exit(0); });
process.on('SIGINT', stop); process.on('SIGTERM', stop);
