import http from 'node:http';
import https from 'node:https';
import { createCipheriv, createDecipheriv } from 'node:crypto';

const IV = Buffer.alloc(16);
const WARM_MS = 5_000;
const POOL = 6;
const PER_WARM = 2;

export function encryptParams(key, data) {
  const c = createCipheriv(`aes-${key.length * 8}-cbc`, key, IV);
  return c.update(data, 'utf8', 'base64') + c.final('base64');
}

export function decryptParams(key, data) {
  const d = createDecipheriv(`aes-${key.length * 8}-cbc`, key, IV);
  return d.update(decodeURIComponent(data), 'base64', 'utf8') + d.final('utf8');
}

let lastClientId = 0;
const nextClientId = () => (lastClientId = Math.max(Date.now(), lastClientId + 1));

export function buildReplyParams({ groupId, quote, text, mention }) {
  const name = String(quote.dName || '').trim();
  const tag = mention && name && quote.uidFrom ? `@${name}` : '';
  return {
    grid: String(groupId),
    message: tag ? `${tag} ${text}` : text,
    clientId: nextClientId(),
    mentionInfo: tag ? JSON.stringify([{ pos: 0, uid: String(quote.uidFrom), len: tag.length, type: 0 }]) : undefined,
    qmsgOwner: quote.uidFrom,
    qmsgId: quote.msgId,
    qmsgCliId: quote.cliMsgId,
    qmsgType: 1,
    qmsgTs: quote.ts,
    qmsg: quote.content,
    visibility: 0,
    qmsgAttach: JSON.stringify(quote.propertyExt),
    qmsgTTL: quote.ttl,
    ttl: 0,
  };
}

export class FastSender {
  constructor({ baseUrl, ctx, warmMs = WARM_MS, timeoutMs = 10_000 }) {
    const url = new URL(`${baseUrl}/api/group/quote`);
    url.search = new URLSearchParams({ nretry: 0, zpw_ver: ctx.API_VERSION, zpw_type: ctx.API_TYPE }).toString();
    this.url = url;
    this.ctx = ctx;
    this.key = Buffer.from(ctx.secretKey, 'base64');
    this.lib = url.protocol === 'http:' ? http : https;
    this.agent = new this.lib.Agent({ keepAlive: true, maxSockets: 20, maxFreeSockets: POOL, scheduling: 'fifo' });
    this.warmMs = warmMs;
    this.timeoutMs = timeoutMs;
    this.rttMs = null;
  }

  async start() {
    await this.refreshHeaders();
    encryptParams(this.key, 'x'.repeat(600));
    await this.warm();
    this.timer = setInterval(() => this.warm(), this.warmMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.agent.destroy();
  }

  async refreshHeaders() {
    this.headers = {
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: await this.ctx.cookie.getCookieString(this.url.origin),
      Origin: 'https://chat.zalo.me',
      Referer: 'https://chat.zalo.me/',
      'User-Agent': this.ctx.userAgent,
    };
  }

  pool() {
    const count = (o) => Object.values(o).reduce((n, list) => n + list.length, 0);
    const free = count(this.agent.freeSockets);
    return { free, total: free + count(this.agent.sockets) };
  }

  async warm() {
    try {
      await this.refreshHeaders();
      const { free, total } = this.pool();
      const missing = POOL - total;
      const rtts = await Promise.all(Array.from({ length: missing > 0 ? free + missing : PER_WARM }, () => this.ping()));
      this.rttMs = Math.round(Math.min(...rtts));
      return true;
    } catch {
      this.rttMs = null;
      return false;
    }
  }

  ping() {
    return new Promise((resolve, reject) => {
      const t = performance.now();
      const req = this.lib.request(this.url.origin, { agent: this.agent, headers: { 'User-Agent': this.ctx.userAgent }, timeout: 8000 }, (res) => {
        res.resume();
        res.on('end', () => resolve(performance.now() - t));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('Quá thời gian')));
      req.on('error', reject);
      req.end();
    });
  }

  send(params) {
    const body = `params=${encodeURIComponent(encryptParams(this.key, JSON.stringify(params)))}`;
    let markWrote;
    const wrote = new Promise((r) => { markWrote = r; });
    const attempt = (canRetry) => new Promise((resolve, reject) => {
      const req = this.lib.request(this.url, { method: 'POST', agent: this.agent, headers: { ...this.headers, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const at = performance.now();
          this.saveCookies(res.headers['set-cookie']);
          try { resolve({ ...this.parse(res.statusCode, Buffer.concat(chunks).toString('utf8')), at }); } catch (e) { reject(e); }
        });
      });
      req.setTimeout(this.timeoutMs, () => req.destroy(new Error('Zalo không trả lời, chưa rõ tin đã gửi được chưa')));
      req.on('finish', () => markWrote(performance.now()));
      req.on('error', (e) => {
        if (canRetry && req.reusedSocket && ['ECONNRESET', 'EPIPE'].includes(e.code)) attempt(false).then(resolve, reject);
        else reject(e);
      });
      req.end(body);
    });
    return { wrote, done: attempt(true) };
  }

  parse(status, text) {
    if (status !== 200) throw new Error(`Zalo trả về mã ${status}`);
    const outer = JSON.parse(text);
    if (outer.error_code) throw new Error(`${outer.error_message || 'Zalo từ chối'} (mã ${outer.error_code})`);
    const inner = JSON.parse(decryptParams(this.key, outer.data));
    if (inner.error_code) throw new Error(`${inner.error_message || 'Zalo từ chối'} (mã ${inner.error_code})`);
    return { msgId: inner.data?.msgId ?? null };
  }

  saveCookies(list) {
    for (const c of list || []) Promise.resolve(this.ctx.cookie.setCookie(c, this.url.origin)).catch(() => {});
  }
}
