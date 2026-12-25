import { EventEmitter } from 'node:events';
import { compileFilter } from './filter.js';
import { buildReplyParams } from './sender.js';
import { tokensOf } from './text.js';

const FEED_SIZE = 200;

export class Engine extends EventEmitter {
  constructor({ settings, store, getSender, now = Date.now }) {
    super();
    Object.assign(this, { settings, store, getSender, now });
    this.feed = store.recent(FEED_SIZE);
    this.raw = new Map();
    this.replied = new Map();
    this.wins = 0;
    this.seq = 0;
    this.reload();
  }

  reload() {
    this.evaluate = compileFilter(this.settings.filter);
    for (let i = 0; i < 300; i++) this.evaluate('15h 1k hà tu --> tt hn 450k ( ct, kcx7 )');
  }

  setMode(mode) {
    if (mode === 'on' && this.settings.data.mode !== 'on') this.wins = 0;
    this.settings.update({ mode });
    this.emit('state');
  }

  onGroupMessage(msg, t0 = performance.now()) {
    const { data } = msg;
    const groupId = String(msg.threadId);
    const group = this.settings.groups[groupId];
    if (!group?.enabled || typeof data.content !== 'string') return;
    if (data.quote) {
      this.emit('quoted', msg, group);
      return;
    }
    if (msg.isSelf) return;

    const s = this.settings.data;
    const now = this.now();
    const started = performance.now();
    const r = this.evaluate(data.content, now);
    const trace = { ...this.origin(data, now), mode: s.mode, waitMs: started - t0, evalMs: performance.now() - started };
    let skip = null;
    if (r.ok) {
      const key = `${data.uidFrom}|${tokensOf(data.content).join(' ')}`;
      const last = this.replied.get(key);
      if (now - Number(data.ts) > s.maxAgeSec * 1000) skip = 'tin cũ, nhận bù sau khi mất kết nối';
      else if (last !== undefined && now - last < s.repeatMinutes * 60_000) skip = 'người này vừa đăng y hệt, đã OK rồi';
      else if (s.mode === 'on') {
        if (!this.getSender()) skip = 'chưa kết nối Zalo';
        else {
          this.replied.set(key, now);
          const id = this.remember(msg);
          this.wins++;
          const reachedLimit = s.stopAfter > 0 && this.wins >= s.stopAfter;
          if (reachedLimit) s.mode = 'off';
          this.reply({ id, msg, group, r, t0, auto: true, key, trace });
          if (reachedLimit) setImmediate(() => this.setMode('off'));
          return;
        }
      }
    }
    const id = this.remember(msg);
    this.push({
      ...this.base(id, msg, group), ...this.tags(r),
      status: r.ok ? (skip ? 'skipped' : 'matched') : 'rejected',
      detail: skip || r.detail || (s.mode === 'test' ? 'đúng bộ lọc (chạy thử, không gửi)' : 'đúng bộ lọc nhưng bot đang tắt'),
    }, trace);
  }

  origin(data, at) {
    return { at, msgId: data.msgId, uid: data.uidFrom, sentAt: Number(data.ts) };
  }

  remember(msg) {
    const id = `${this.now()}-${++this.seq}`;
    this.raw.set(id, msg);
    if (this.raw.size > FEED_SIZE) this.raw.delete(this.raw.keys().next().value);
    if (this.replied.size > 2000) this.replied.delete(this.replied.keys().next().value);
    return id;
  }

  base(id, msg, group) {
    return { id, at: this.now(), groupId: String(msg.threadId), group: group?.name || String(msg.threadId), poster: msg.data.dName || '', text: msg.data.content };
  }

  tags(r) {
    return r.ok ? { route: r.route, price: r.price, time: r.time, bucket: r.bucket } : {};
  }

  async reply({ id, msg, group, r, t0, auto, key, trace }) {
    const s = this.settings.data;
    let item;
    try {
      const { wrote, done } = this.getSender().send(buildReplyParams({ groupId: msg.threadId, quote: msg.data, text: s.replyText, mention: s.mention }));
      done.catch(() => {});
      item = { ...this.base(id, msg, group), ...this.tags(r), auto, status: 'sending' };
      const wroteAt = await Promise.race([wrote, done.then((d) => d.at)]);
      item.sentMs = Math.round((wroteAt - t0) * 10) / 10;
      const res = await done;
      item.zaloMs = Math.round(res.at - wroteAt);
      item.replyId = res.msgId;
      item.status = 'sent';
    } catch (e) {
      item ??= { ...this.base(id, msg, group), ...this.tags(r), auto };
      item.status = 'failed';
      item.detail = e.message;
      if (auto) {
        this.wins = Math.max(0, this.wins - 1);
        this.replied.delete(key);
      }
      console.error(`[gửi] Lỗi ở nhóm ${item.group}: ${e.message}`);
    }
    this.push(item, trace);
    this.emit('history', item);
    return item;
  }

  async replyManually(id) {
    const msg = this.raw.get(id);
    if (!msg) throw new Error('Tin này đã cũ, hãy trả lời trong Zalo');
    if (!this.getSender()) throw new Error('Chưa kết nối Zalo');
    this.raw.delete(id);
    const now = this.now();
    this.replied.set(`${msg.data.uidFrom}|${tokensOf(msg.data.content).join(' ')}`, now);
    this.feed = this.feed.filter((f) => f.id !== id);
    const item = await this.reply({ id, msg, group: this.settings.groups[String(msg.threadId)], r: this.evaluate(msg.data.content, now), t0: performance.now(), auto: false, trace: { ...this.origin(msg.data, now), mode: 'manual' } });
    if (item.status === 'failed') throw new Error(item.detail);
    return item;
  }

  remove(id) {
    if (!this.store.remove(id)) throw new Error('Mục này đã được xoá');
    this.raw.delete(id);
    this.feed = this.feed.filter((f) => f.id !== id);
    this.emit('deleted');
  }

  clear(scope) {
    if (!['history', 'feed'].includes(scope)) throw new Error('Không rõ cần xoá gì');
    const n = this.store.clear(scope);
    const removed = (f) => ['sent', 'failed'].includes(f.status) === (scope === 'history');
    for (const f of this.feed) if (removed(f)) this.raw.delete(f.id);
    this.feed = this.feed.filter((f) => !removed(f));
    this.emit('deleted');
    return n;
  }

  view(item) {
    return { ...item, canReply: this.raw.has(item.id) };
  }

  push(item, trace) {
    this.store.save(item);
    this.feed.unshift(item);
    if (this.feed.length > FEED_SIZE) this.feed.pop();
    this.emit('feed', item, trace);
  }
}
