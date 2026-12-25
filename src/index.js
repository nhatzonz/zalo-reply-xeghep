import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ThreadType } from 'zca-js';
import { Settings } from './settings.js';
import { Auth } from './auth.js';
import { Store } from './store.js';
import { Journal } from './journal.js';
import { Engine } from './engine.js';
import { ZaloClient } from './zalo.js';
import { createCommands } from './commands.js';
import { createServer } from './server.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const dataDir = path.resolve(root, env.DATA_DIR || 'data');
const port = Number(env.PORT) || 3100;
const host = env.HOST || '127.0.0.1';
const admins = (env.ADMIN_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);

const settings = new Settings(dataDir, path.join(root, 'defaults', 'boloc.json'));
const store = new Store(dataDir);
const auth = new Auth(dataDir);
const zalo = new ZaloClient({ dataDir, settings });
const engine = new Engine({ settings, store, getSender: () => (zalo.status === 'online' ? zalo.sender : null) });
const journal = new Journal({ store, engine, zalo });
const commands = createCommands({ settings, store, engine, zalo });

zalo.on('group_message', (msg, t0) => engine.onGroupMessage(msg, t0));
zalo.on('user_message', (msg) => {
  const text = msg.data.content;
  if (msg.isSelf || typeof text !== 'string' || !text.startsWith('/')) return;
  const uid = String(msg.data.uidFrom);
  const answer = text.trim() === '/id' ? `UID của bạn: ${uid}` : admins.includes(uid) ? commands(text) : null;
  if (answer) zalo.api.sendMessage({ msg: answer }, msg.threadId, ThreadType.User).catch((e) => console.warn('Trả lời lệnh lỗi:', e.message));
});

process.on('unhandledRejection', (e) => console.error('Lỗi chưa xử lý:', e));

const server = createServer({ publicDir: path.join(root, 'public'), auth, settings, store, engine, zalo, commands, journal });
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `❌ Cổng ${port} đang được dùng, đổi PORT trong .env` : e);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`🌐 Mở web: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && auth.isDefault) console.warn('⚠️ Máy khác trong mạng mở được web mà mật khẩu vẫn là mặc định. Hãy đổi trong Cài đặt.');
  if (zalo.hasSession()) zalo.connect({ allowQR: false });
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    zalo.close();
    journal.close();
    store.close();
    process.exit(0);
  });
}
