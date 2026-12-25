import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { Zalo, ThreadType, LoginQRCallbackEventType as QR } from 'zca-js';
import { ConnectionKeeper } from './connection.js';
import { writeJsonAtomic, readJsonSafe } from './fsutil.js';
import { FastSender } from './sender.js';

const arrival = new AsyncLocalStorage();

export function stampArrival(ws) {
  const handler = ws.onmessage;
  ws.onmessage = (event) => arrival.run(performance.now(), handler, event);
}
export const arrivedAt = () => arrival.getStore() ?? performance.now();

export class ZaloClient extends EventEmitter {
  constructor({ dataDir, settings }) {
    super();
    this.credsFile = path.join(dataDir, 'credentials.json');
    this.settings = settings;
    this.status = 'logged_out';
    this.qr = null;
    this.account = null;
    this.error = null;
    this.sender = null;
    this.busy = false;
  }

  set(status, extra = {}) {
    Object.assign(this, { status, qr: null, error: null }, extra);
    this.emit('state');
  }

  hasSession() {
    return fs.existsSync(this.credsFile);
  }

  async connect({ allowQR = true } = {}) {
    if (this.busy) return;
    this.busy = true;
    try {
      this.close();
      this.set('logging_in');
      const zalo = new Zalo({ selfListen: true, logging: false, checkUpdate: false });
      const creds = readJsonSafe(this.credsFile, null);
      let api = null;
      if (creds) {
        try {
          api = await zalo.login(creds);
        } catch (e) {
          console.warn('Không dùng được phiên đã lưu:', e.message);
          if (!allowQR) return this.set('logged_out', { error: `Không đăng nhập được bằng phiên đã lưu: ${e.message}` });
        }
      }
      if (!api) {
        if (!allowQR) return this.set('logged_out');
        api = await this.loginQR(zalo);
      }
      await this.attach(api);
    } catch (e) {
      console.error('Đăng nhập Zalo lỗi:', e.message);
      this.close();
      this.set('logged_out', { error: `Đăng nhập lỗi: ${e.message}` });
    } finally {
      this.busy = false;
    }
  }

  loginQR(zalo) {
    let codes = 0;
    return zalo.loginQR({}, (ev) => {
      if (ev.type === QR.QRCodeGenerated) {
        codes++;
        this.set('qr', { qr: ev.data.image });
      } else if (ev.type === QR.QRCodeScanned) this.set('scanned');
      else if (ev.type === QR.QRCodeExpired) codes < 5 ? ev.actions.retry() : ev.actions.abort();
      else if (ev.type === QR.QRCodeDeclined) ev.actions.abort();
    });
  }

  async attach(api) {
    const ctx = await api.getContext();
    this.api = api;
    this.saveSession(ctx);
    this.uid = String(ctx.uid);
    const sender = new FastSender({ baseUrl: api.zpwServiceMap.group[0], ctx });
    await sender.start();
    this.sender = sender;
    const { listener } = api;
    listener.on('error', (e) => console.warn('[kết nối]', e?.message || e));
    listener.on('connected', () => {
      stampArrival(listener.ws);
      if (this.api === api) this.set('online');
    });
    listener.on('closed', () => { if (this.api === api && this.status === 'online') this.set('offline'); });
    listener.on('message', (msg) => {
      if (msg.type === ThreadType.Group) this.emit('group_message', msg, arrivedAt());
      else this.emit('user_message', msg);
    });
    this.keeper = new ConnectionKeeper({
      listener,
      probe: () => sender.warm(),
      log: (m) => console.log(`[kết nối] ${m}`),
      onRestored: () => {},
      onKicked: () => {
        if (this.api !== api) return;
        this.close();
        this.set('kicked', { error: 'Zalo ngắt bot vì nick này vừa mở ở Zalo Web hoặc một bot khác. Đóng nơi đó rồi bấm Kết nối lại.' });
      },
    });
    this.keeper.start();
    this.account = { uid: this.uid, name: this.uid };
    api.fetchAccountInfo().then((info) => {
      const name = (info?.profile || info)?.displayName;
      if (name) this.account = { uid: this.uid, name };
      this.emit('state');
    }).catch(() => {});
    this.refreshGroups().catch((e) => console.warn('Không lấy được danh sách nhóm:', e.message));
  }

  saveSession(ctx) {
    const jar = ctx.cookie.toJSON();
    writeJsonAtomic(this.credsFile, { cookie: jar.cookies, imei: ctx.imei, userAgent: ctx.userAgent });
    fs.chmodSync(this.credsFile, 0o600);
  }

  async refreshGroups() {
    if (!this.api) throw new Error('Chưa kết nối Zalo');
    const ids = Object.keys((await this.api.getAllGroups()).gridVerMap || {});
    const list = [];
    for (let i = 0; i < ids.length; i += 50) {
      const info = await this.api.getGroupInfo(ids.slice(i, i + 50));
      for (const [id, g] of Object.entries(info.gridInfoMap || {})) list.push({ id, name: g.name, members: g.totalMember || 0 });
    }
    if (ids.length && !list.length) throw new Error('Zalo không trả về thông tin nhóm');
    this.settings.syncGroups(list);
    this.emit('state');
  }

  close() {
    if (this.keeper) {
      this.keeper.stopped = true;
      clearInterval(this.keeper.ticker);
      clearTimeout(this.keeper.retryTimer);
      clearTimeout(this.keeper.confirmTimer);
    }
    const { api } = this;
    this.api = null;
    this.keeper = null;
    this.sender?.stop();
    this.sender = null;
    try { api?.listener.stop(); } catch {}
  }

  logout() {
    if (this.busy) throw new Error('Đang đăng nhập, chờ xong rồi thử lại');
    this.close();
    fs.rmSync(this.credsFile, { force: true });
    this.account = null;
    this.set('logged_out');
  }
}
