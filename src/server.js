import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterConflicts } from './filter.js';
import { COMMANDS, describeResult } from './commands.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2' };
const NACL_FILE = fileURLToPath(import.meta.resolve('tweetnacl/nacl-fast.min.js'));
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createServer({ publicDir, auth, settings, store, engine, zalo, commands, journal }) {
  const clients = new Map();

  const state = () => ({
    username: auth.username,
    zalo: { status: zalo.status, qr: zalo.qr, error: zalo.error, account: zalo.account, rttMs: zalo.sender?.rttMs ?? null, hasSession: zalo.hasSession() },
    settings: settings.data,
    filter: settings.filter,
    conflicts: filterConflicts(settings.filter),
    groups: Object.entries(settings.groups).map(([id, g]) => ({ id, ...g })),
    today: store.today(),
    wins: engine.wins,
    commands: COMMANDS,
  });

  const broadcast = (event, data) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients.keys()) res.write(chunk);
  };
  let pending = false;
  const pushState = () => {
    if (pending) return;
    pending = true;
    setImmediate(() => { pending = false; if (clients.size) broadcast('state', state()); });
  };
  zalo.on('state', pushState);
  engine.on('state', pushState);
  engine.on('feed', (item) => broadcast('feed', engine.view(item)));
  engine.on('deleted', () => { broadcast('deleted', {}); pushState(); });
  engine.on('history', (item) => { broadcast('history', item); pushState(); });
  const heartbeat = setInterval(() => { for (const res of clients.keys()) res.write(': ping\n\n'); }, 25_000);
  heartbeat.unref();

  const cookieToken = (req) => /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
  const sessionCookie = (token, maxAge) => ({ 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}` });
  const dropClients = () => { for (const [res, token] of clients) if (!auth.check(token)) res.end(); };

  async function readJson(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Cần gửi JSON');
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 512 * 1024) throw new HttpError(413, 'Dữ liệu quá lớn');
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') || {}; } catch { throw new HttpError(400, 'JSON không hợp lệ'); }
  }

  const posts = {
    '/api/settings': (b) => {
      const { mode, ...rest } = b;
      settings.update(rest);
      if (mode !== undefined) engine.setMode(mode);
      pushState();
    },
    '/api/filter': (b) => { settings.setFilter(b); engine.reload(); pushState(); return { filter: settings.filter }; },
    '/api/filter/reset': () => { settings.setFilter(settings.defaultFilter()); engine.reload(); pushState(); return { filter: settings.filter }; },
    '/api/groups': (b) => { settings.setGroup(String(b.id), b.enabled); pushState(); },
    '/api/groups/refresh': () => zalo.refreshGroups(),
    '/api/reply': async (b) => ({ item: await engine.replyManually(String(b.id)) }),
    '/api/delete': (b) => engine.remove(String(b.id)),
    '/api/clear': (b) => ({ removed: engine.clear(b.scope) }),
    '/api/log/clear': () => { journal.clear(); },
    '/api/command': (b) => ({ output: commands(b.text) }),
    '/api/test': (b) => { const r = engine.evaluate(String(b.text || '')); return { ok: r.ok, output: describeResult(r) }; },
    '/api/zalo/connect': () => { zalo.connect(); },
    '/api/zalo/logout': () => zalo.logout(),
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY, ...headers });
      res.end(JSON.stringify(body));
    };
    const host = req.headers.host || '';
    if (req.method === 'POST' && req.headers.origin && new URL(req.headers.origin).host !== host) throw new HttpError(403, 'Không được phép');

    if (req.method === 'GET' && url.pathname === '/api/challenge') return json(200, auth.challenge());
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const token = await auth.login(await readJson(req), req.socket.remoteAddress);
      return json(200, { ok: true }, sessionCookie(token, 2592000));
    }

    if (url.pathname.startsWith('/api/')) {
      const token = cookieToken(req);
      if (!auth.check(token)) throw new HttpError(401, 'Cần đăng nhập');
      if (req.method === 'GET' && url.pathname === '/api/state') return json(200, { ...state(), feed: engine.feed.map((i) => engine.view(i)) });
      if (req.method === 'GET' && url.pathname === '/api/history') {
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
        return json(200, { items: store.page(offset, 50), total: store.count() });
      }
      if (req.method === 'GET' && url.pathname === '/api/log') {
        return json(200, journal.page({ offset: Math.max(0, Number(url.searchParams.get('offset')) || 0), only: url.searchParams.get('only') }));
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', ...SECURITY });
        res.write('retry: 2000\n\n');
        clients.set(res, token);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/logout') {
        await readJson(req);
        auth.logout(token);
        dropClients();
        return json(200, { ok: true }, sessionCookie('', 0));
      }
      if (req.method === 'POST' && url.pathname === '/api/password') {
        await auth.changePassword(await readJson(req), req.socket.remoteAddress, token);
        dropClients();
        return json(200, { ok: true });
      }
      const post = req.method === 'POST' && Object.hasOwn(posts, url.pathname) && posts[url.pathname];
      if (!post) throw new HttpError(404, 'Không có');
      const body = await readJson(req);
      try { return json(200, { ok: true, ...(await post(body)) }); } catch (e) { throw new HttpError(400, e.message); }
    }

    if (req.method !== 'GET') throw new HttpError(405, 'Không hỗ trợ');
    if (url.pathname === '/nacl.js') {
      res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache', ...SECURITY });
      return res.end(await fs.promises.readFile(NACL_FILE));
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^(fonts\/)?[\w-]+\.(html|js|css|png|woff2)$/.test(name)) throw new HttpError(404, 'Không có');
    let data;
    try { data = await fs.promises.readFile(path.join(publicDir, name)); } catch { throw new HttpError(404, 'Không có'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)], 'Cache-Control': 'no-cache', ...SECURITY });
    res.end(data);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!e.status) console.error('[web]', e);
      if (res.headersSent) return res.end();
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY });
      res.end(JSON.stringify({ error: e.status ? e.message : 'Lỗi máy chủ' }));
    });
  });
  server.on('close', () => clearInterval(heartbeat));
  return server;
}
