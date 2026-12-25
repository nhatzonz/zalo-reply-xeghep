import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { CookieJar } from 'tough-cookie';
import { Listener } from '../node_modules/zca-js/dist/apis/listen.js';
import { FastSender, decryptParams, encryptParams } from '../src/sender.js';
import { stampArrival, arrivedAt } from '../src/zalo.js';

export const makeCtx = () => ({
  API_VERSION: 695, API_TYPE: 30, uid: '999', imei: 'imei', userAgent: 'test', secretKey: randomBytes(16).toString('base64'),
  cookie: new CookieJar(), options: { selfListen: false, logging: false, polyfill: fetch },
  settings: { features: { socket: { retries: {}, ping_interval: 60_000, close_and_retry_codes: [], rotate_error_codes: [] }, sharefile: { max_file: 50 } } },
});

export async function fakeZalo({ onMessage, reply }) {
  const ctx = makeCtx();
  const key = Buffer.from(ctx.secretKey, 'base64');
  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.method === 'GET') { res.statusCode = 404; return res.end(); }
    received.push({ url: req.url, params: JSON.parse(decryptParams(key, new URLSearchParams(body).get('params'))) });
    const inner = reply?.() ?? { error_code: 0, data: { msgId: 777 } };
    res.end(JSON.stringify({ error_code: 0, data: encodeURIComponent(encryptParams(key, JSON.stringify(inner))) }));
  });
  const wss = new WebSocketServer({ server });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const sender = new FastSender({ baseUrl: `http://127.0.0.1:${port}`, ctx });
  await sender.start();
  const listener = new Listener(ctx, [`ws://127.0.0.1:${port}/`]);
  const socket = new Promise((r) => wss.once('connection', r));
  const ready = new Promise((r) => listener.once('connected', r));
  listener.on('connected', () => stampArrival(listener.ws));
  listener.on('error', (e) => { throw e; });
  listener.on('message', (m) => onMessage(m, arrivedAt()));
  listener.start();
  await ready;
  const ws = await socket;
  return {
    ctx, key, sender, received,
    push(msgs) {
      const payload = Buffer.from(JSON.stringify({ encrypt: 0, data: JSON.stringify({ data: { groupMsgs: msgs } }) }));
      ws.send(Buffer.concat([Buffer.from([1, 521 & 255, 521 >> 8, 0]), payload]));
    },
    async close() {
      sender.stop();
      listener.stop();
      wss.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

let n = 0;
export const groupMsg = (content, extra = {}) => ({
  msgId: `m${++n}`, cliMsgId: `c${n}`, msgType: 'webchat', uidFrom: '111', idTo: 'g1', dName: 'Mạnh Hà', ts: String(Date.now()), ttl: 0, content,
  propertyExt: { color: 0, size: 0, type: 0, subType: 0, ext: '{"shouldParseLinkOrContact":0}' }, ...extra,
});
