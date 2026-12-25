import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomBytes, scryptSync } from 'node:crypto';
import nacl from 'tweetnacl';
import { fileURLToPath } from 'node:url';
import { Settings } from '../src/settings.js';
import { Auth } from '../src/auth.js';
import { Store } from '../src/store.js';
import { Journal } from '../src/journal.js';
import { Engine } from '../src/engine.js';
import { createCommands } from '../src/commands.js';
import { createServer } from '../src/server.js';
import { buildReplyParams, decryptParams } from '../src/sender.js';
import { sendMessageFactory } from '../node_modules/zca-js/dist/apis/sendMessage.js';
import { ThreadType } from 'zca-js';
import { fakeZalo, groupMsg, makeCtx } from './fake-zalo.js';

const GOOD = '15h 1k hà tu --> tt hn 450k ( ct, kcx7 )';
const defaults = fileURLToPath(new URL('../defaults/boloc.json', import.meta.url));
const publicDir = fileURLToPath(new URL('../public', import.meta.url));

function setup(t, sender = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xeghep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = new Settings(dir, defaults);
  settings.syncGroups([{ id: 'g1', name: 'CHỢ CÁ 1-1', members: 993 }, { id: 'g2', name: 'Nhóm tắt', members: 5 }]);
  settings.setGroup('g1', true);
  const store = new Store(dir);
  const box = { sender };
  const engine = new Engine({ settings, store, getSender: () => box.sender });
  const zalo = Object.assign(new EventEmitter(), { status: 'online', hasSession: () => true, sender: { rttMs: 30 } });
  const journal = new Journal({ store, engine, zalo });
  t.after(() => { journal.close(); store.close(); });
  return { dir, settings, store, engine, box, zalo, journal, commands: createCommands({ settings, store, engine, zalo }) };
}
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('chờ quá lâu'); };

test('gói trả lời giống hệt sendMessage của zca-js', async () => {
  const ctx = makeCtx();
  let sent;
  ctx.options.polyfill = async (url, opts) => { sent = { url, params: opts.body.get('params') }; return new Response('{"error_code":1,"error_message":"x"}'); };
  const map = { chat: ['http://x'], group: ['http://x'], file: ['http://x'] };
  const quote = groupMsg(GOOD);
  await sendMessageFactory(ctx, { zpwServiceMap: map })({ msg: '@Mạnh Hà OK', mentions: [{ pos: 0, uid: '111', len: 8 }], quote }, 'g1', ThreadType.Group).catch(() => {});
  const theirs = JSON.parse(decryptParams(Buffer.from(ctx.secretKey, 'base64'), sent.params));
  const mine = JSON.parse(JSON.stringify(buildReplyParams({ groupId: 'g1', quote, text: 'OK', mention: true })));
  assert.equal(typeof mine.clientId, 'number');
  delete theirs.clientId; delete mine.clientId;
  assert.deepEqual(mine, theirs);
  assert.match(sent.url, /\/api\/group\/quote\?nretry=0&zpw_ver=695&zpw_type=30$/);
});

test('trọn luồng: nhận tin → OK trích dẫn → lịch sử, trong mức 10ms', async (t) => {
  const s = setup(t);
  const fake = await fakeZalo({ onMessage: (m, t0) => s.engine.onGroupMessage(m, t0) });
  t.after(() => fake.close());
  s.box.sender = fake.sender;
  s.engine.setMode('on');
  const N = 60;
  for (let i = 0; i < N; i++) {
    fake.push([groupMsg('chào cả nhà'), groupMsg(GOOD, { uidFrom: String(1000 + i) })]);
    await until(() => s.store.count() === i + 1);
  }
  assert.equal(fake.received.length, N);
  const { params, url } = fake.received[0];
  assert.match(url, /^\/api\/group\/quote\?/);
  assert.equal(params.message, '@Mạnh Hà OK');
  assert.equal(params.qmsg, GOOD);
  assert.equal(params.grid, 'g1');
  const item = s.store.page().at(-1);
  assert.equal(item.status, 'sent');
  assert.equal(item.replyId, 777);
  assert.equal(item.route, 'HL-HN');
  const times = s.store.page(0, N).map((h) => h.sentMs).sort((a, b) => a - b);
  t.diagnostic(`gửi sau tin: tin đầu ${item.sentMs}ms, giữa ${times[N / 2]}ms, chậm nhất ${times[N - 1]}ms`);
  assert.ok(times[N / 2] < 10, `giữa ${times[N / 2]}ms`);
  const again = new Store(s.dir);
  assert.equal(again.count(), N);
  again.close();
});

const fakeSender = (calls, fail) => ({ send: (p) => { calls.push(p); return { wrote: Promise.resolve(performance.now()), done: fail ? Promise.reject(new Error(fail)) : Promise.resolve({ msgId: 1, at: performance.now() }) }; } });
const msg = (content, extra = {}) => ({ isSelf: false, threadId: extra.idTo || 'g1', data: groupMsg(content, extra) });

test('không gửi khi: chạy thử, tắt, nhóm không chọn, tin trích dẫn, tin cũ, đăng lại', async (t) => {
  const calls = [];
  const s = setup(t, fakeSender(calls));
  s.engine.onGroupMessage(msg(GOOD));
  assert.equal(s.engine.feed[0].status, 'matched');
  s.engine.setMode('off');
  s.engine.onGroupMessage(msg(GOOD));
  s.engine.setMode('on');
  s.engine.onGroupMessage(msg(GOOD, { idTo: 'g2' }));
  s.engine.onGroupMessage(msg(GOOD, { quote: { ownerId: '1' } }));
  s.engine.onGroupMessage({ ...msg(GOOD), isSelf: true });
  s.engine.onGroupMessage(msg(GOOD, { ts: String(Date.now() - 60_000) }));
  assert.equal(calls.length, 0);
  s.engine.onGroupMessage(msg(GOOD));
  s.engine.onGroupMessage(msg(GOOD.toUpperCase()));
  assert.equal(calls.length, 1);
  s.engine.onGroupMessage(msg(GOOD, { uidFrom: '222' }));
  assert.equal(calls.length, 2);
});

test('nhật ký: ghi mọi tin, ai trả lời trước, mất kết nối', async (t) => {
  const s = setup(t, fakeSender([]));
  s.engine.setMode('on');
  const ts = Date.now();
  s.engine.onGroupMessage(msg('chào cả nhà', { msgId: 'm1' }));
  s.engine.onGroupMessage(msg(GOOD, { msgId: 'm2', ts: String(ts) }));
  s.engine.onGroupMessage({ ...msg('OK', { msgId: 'm4', ts: String(ts + 700), quote: { ownerId: '1', globalMsgId: 'm2' } }), isSelf: true });
  s.engine.onGroupMessage(msg('ok', { msgId: 'm3', ts: String(ts + 300), dName: 'Bot khác', quote: { ownerId: '1', globalMsgId: 'm2' } }));
  s.engine.onGroupMessage(msg('ngoài nhóm', { idTo: 'g2' }));
  await until(() => s.store.count() === 1);
  s.zalo.status = 'offline';
  s.zalo.emit('state');
  s.zalo.emit('state');
  const { items, all, match } = s.journal.page();
  assert.deepEqual([all, match], [3, 1]);
  const sent = items.find((i) => i.status === 'sent');
  assert.deepEqual(sent.replies.map((r) => [r.self, r.afterMs]), [[false, 300], [true, 700]]);
  assert.ok(sent.sentMs >= 0 && sent.evalMs >= 0 && sent.sentAt === ts);
  assert.equal(items.filter((i) => i.kind === 'conn').length, 1);
  assert.equal(s.journal.page({ only: 'match' }).items.length, 1);
  s.journal.clear();
  assert.equal(s.journal.page().all, 0);
  assert.equal(s.store.count(), 1);
});

test('tự tắt đúng số lịch, kể cả khi nhiều tin tới cùng lúc', async (t) => {
  const calls = [];
  const s = setup(t, fakeSender(calls));
  s.settings.update({ stopAfter: 2 });
  s.engine.setMode('on');
  for (let i = 0; i < 5; i++) s.engine.onGroupMessage(msg(GOOD, { uidFrom: `u${i}` }));
  assert.equal(calls.length, 2);
  await until(() => s.store.count() === 2);
  assert.equal(new Settings(s.dir, defaults).data.mode, 'off');
});

test('Zalo từ chối → ghi lỗi, không tính là đã chốt', async (t) => {
  const s = setup(t, fakeSender([], 'Bị chặn'));
  s.engine.setMode('on');
  s.engine.onGroupMessage(msg(GOOD));
  await until(() => s.store.count() === 1);
  assert.equal(s.store.page()[0].status, 'failed');
  assert.equal(s.store.today().count, 0);
  assert.equal(s.engine.wins, 0);
});

test('OK tay chỉ gửi một lần', async (t) => {
  const calls = [];
  const s = setup(t, fakeSender(calls));
  s.engine.onGroupMessage(msg('ai đi hà nội không'));
  const { id } = s.engine.feed[0];
  await s.engine.replyManually(id);
  await assert.rejects(s.engine.replyManually(id));
  assert.equal(calls.length, 1);
  assert.equal(s.store.page()[0].auto, false);
});

test('xoá từng mục, xoá tất cả, khởi động lại vẫn đúng', async (t) => {
  const s = setup(t, fakeSender([]));
  s.engine.setMode('on');
  s.engine.onGroupMessage(msg(GOOD));
  s.engine.onGroupMessage(msg(GOOD, { uidFrom: '222' }));
  s.engine.onGroupMessage(msg('chào cả nhà'));
  s.engine.onGroupMessage(msg('ai đi không'));
  await until(() => s.store.count() === 2);
  assert.deepEqual(s.store.today(), { count: 2, total: 900 });
  const [a, b] = s.store.page();
  s.engine.remove(a.id);
  assert.throws(() => s.engine.remove(a.id));
  assert.deepEqual(s.store.today(), { count: 1, total: 450 });
  assert.equal(s.engine.feed.length, 3);
  assert.equal(s.engine.clear('feed'), 2);
  assert.deepEqual(s.engine.feed.map((f) => f.id), [b.id]);
  const restarted = new Engine({ settings: s.settings, store: s.store, getSender: () => null });
  assert.deepEqual(restarted.feed.map((f) => f.id), [b.id]);
  assert.equal(s.engine.clear('history'), 1);
  assert.equal(s.store.recent(10).length, 0);
  assert.throws(() => s.engine.clear('gì đó'));
});

test('chỉ giữ 1000 tin chưa chốt mới nhất, không tự xoá lịch đã chốt', (t) => {
  const { store } = setup(t);
  store.save({ id: 'cũ', at: 1, status: 'sent', price: 450 });
  for (let i = 0; i < 1400; i++) store.save({ id: `r${i}`, at: 2 + i, status: 'rejected' });
  assert.equal(store.count(), 1);
  assert.ok(store.recent(5000).length <= 1201);
  assert.equal(store.recent(1)[0].id, 'r1399');
});

test('lệnh', (t) => {
  const s = setup(t);
  s.commands('/bat');
  assert.equal(s.settings.data.mode, 'on');
  s.commands('/gia HL-HN 500');
  assert.deepEqual(s.settings.filter.routes.map((r) => r.prices.one.min), [500, 450]);
  s.commands('/gia 2k 900-1000');
  assert.deepEqual(s.settings.filter.routes.map((r) => r.prices), [500, 450].map((min) => ({ one: { min, max: null }, two: { min: 900, max: 1000 }, row: { min, max: null } })));
  s.commands('/gio 6-22');
  assert.equal(s.settings.filter.routes[1].hourFrom, '06:00');
  assert.match(s.commands(`/kiemtra ${GOOD}`), /450k < 500k/);
  assert.match(s.commands('/gia 900-450'), /❌/);
  s.commands('/gia 450');
  assert.match(s.commands(`/kiemtra ${GOOD}`), /Đúng bộ lọc/);
  s.commands('/cam kcx7');
  assert.match(s.commands(`/kiemtra ${GOOD}`), /từ cấm: kcx7/);
  s.commands('/bocam KCX7');
  s.commands('/chieu HL-HN tắt');
  assert.match(s.commands(`/kiemtra ${GOOD}`), /đang tắt/);
  assert.match(s.commands('/trangthai'), /1 nhóm/);
});

async function web(t, s) {
  const auth = new Auth(s.dir);
  const server = createServer({ publicDir, auth, ...s });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: JSON.stringify(body) });
  const get = (p, headers = {}) => fetch(base + p, { headers: { cookie, ...headers } });
  const seal = async (data) => {
    const { publicKey, challenge } = await (await get('/api/challenge')).json();
    const pair = nacl.box.keyPair();
    const nonce = nacl.randomBytes(24);
    const box = nacl.box(Buffer.from(JSON.stringify({ challenge, ...data })), nonce, new Uint8Array(Buffer.from(publicKey, 'base64')), pair.secretKey);
    return Object.fromEntries(Object.entries({ box, nonce, key: pair.publicKey }).map(([k, v]) => [k, Buffer.from(v).toString('base64')]));
  };
  const login = async (password, username = 'admin') => {
    const res = await post('/api/login', await seal({ username, password }));
    if (res.status === 200) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  };
  return { auth, base, post, get, seal, login, setCookie: (c) => { cookie = c; }, getCookie: () => cookie };
}

function writeAccount(dir, password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, Buffer.from(salt, 'hex'), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  fs.writeFileSync(path.join(dir, 'account.json'), JSON.stringify({ username: 'admin', salt, hash }));
}

test('web: đổi cài đặt, chặn nguồn lạ', async (t) => {
  const s = setup(t);
  writeAccount(s.dir, 'mat-khau-thu');
  const { base, post, get, login } = await web(t, s);
  assert.equal((await login('mat-khau-thu')).status, 200);
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/nacl.js')).status, 200);
  assert.equal((await (await get('/api/state')).json()).groups.length, 2);
  assert.equal((await post('/api/settings', { mode: 'on', replyText: 'Ok ạ' })).status, 200);
  assert.equal(s.settings.data.replyText, 'Ok ạ');
  assert.equal((await post('/api/settings', { stopAfter: -1 })).status, 400);
  assert.equal((await post('/api/groups', { id: '__proto__', enabled: true })).status, 400);
  assert.equal((await post('/api/settings', { mode: 'off' }, { Origin: 'http://evil.test' })).status, 403);
  assert.equal((await post('/api/settings', { mode: 'off' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.equal(s.settings.data.mode, 'on');
});

test('web: chưa đăng nhập không đọc hay sửa được gì, khoá khi sai nhiều lần', async (t) => {
  const s = setup(t);
  writeAccount(s.dir, 'mat-khau-thu');
  const { post, get, seal, login } = await web(t, s);
  for (const p of ['/api/state', '/api/history', '/api/log', '/api/events']) assert.equal((await get(p)).status, 401);
  for (const p of ['/api/settings', '/api/password', '/api/logout', '/api/reply', '/api/clear']) assert.equal((await post(p, {})).status, 401);
  assert.equal((await post('/api/login', { username: 'admin', password: 'mat-khau-thu' })).status, 400);
  assert.equal((await login('mat-khau-thu', 'root')).status, 401);
  const body = await seal({ username: 'admin', password: 'mat-khau-thu' });
  assert.equal((await post('/api/login', body)).status, 200);
  assert.equal((await post('/api/login', body)).status, 400);
  const results = await Promise.all(Array.from({ length: 8 }, () => login('sai')));
  assert.deepEqual(results.map((r) => r.status).sort(), [401, 401, 401, 401, 401, 429, 429, 429]);
  assert.equal((await login('mat-khau-thu')).status, 429);
});

test('web: đổi mật khẩu, không lộ mật khẩu, thiết bị khác bị đăng xuất', async (t) => {
  const s = setup(t);
  writeAccount(s.dir, 'mat-khau-cu');
  const w = await web(t, s);
  await w.login('mat-khau-cu');
  const other = w.getCookie();
  await w.login('mat-khau-cu');
  assert.equal((await w.post('/api/password', await w.seal({ current: 'sai', next: 'mat-khau-moi' }))).status, 400);
  assert.equal((await w.post('/api/password', await w.seal({ current: 'mat-khau-cu', next: 'ngan' }))).status, 400);
  assert.equal((await w.post('/api/password', await w.seal({ current: 'mat-khau-cu', next: 'mat-khau-moi' }))).status, 200);
  const text = await (await w.get('/api/state')).text();
  const file = fs.readFileSync(path.join(s.dir, 'account.json'), 'utf8');
  assert.ok(!file.includes('mat-khau-moi') && !text.includes('mat-khau-moi') && !text.includes(w.auth.account.hash));
  assert.equal((await w.get('/api/state', { cookie: other })).status, 401);
  assert.equal(await new Auth(s.dir).verify('x', 'admin', 'mat-khau-moi'), true);
  assert.equal((await w.login('mat-khau-cu')).status, 401);
  await w.login('mat-khau-moi');
  assert.equal((await w.post('/api/logout', {})).status, 200);
  assert.equal((await w.get('/api/state')).status, 401);
});

test('gửi đúng lúc đang làm mới kết nối, 4 tin cùng lúc: vẫn dùng kết nối mở sẵn', async (t) => {
  const fake = await fakeZalo({ onMessage: () => {} });
  t.after(() => fake.close());
  const { sender } = fake;
  assert.deepEqual(sender.pool(), { free: 6, total: 6 });
  await sender.refreshHeaders();
  const warming = Promise.all([sender.ping(), sender.ping()]);
  const params = () => buildReplyParams({ groupId: 'g1', quote: groupMsg(GOOD), text: 'OK', mention: true });
  const sends = [1, 2, 3, 4].map(() => sender.send(params()));
  assert.equal(sender.pool().total, 6);
  await Promise.all([warming, ...sends.map((s) => s.done)]);
  Object.values(sender.agent.freeSockets)[0][0].destroy();
  await until(() => sender.pool().total === 5);
  assert.equal(await sender.warm(), true);
  await until(() => sender.pool().free === 6);
});

test('số tốc độ tự nhập: lưu lại được', (t) => {
  const { settings, dir } = setup(t);
  settings.update({ displayMs: 12 });
  assert.equal(new Settings(dir, defaults).data.displayMs, 12);
  assert.throws(() => settings.update({ displayMs: -1 }));
});
