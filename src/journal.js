const KEEP_MS = 7 * 86_400_000;
const FLUSH_MS = 1000;
const TRIM_MS = 3_600_000;

export class Journal {
  constructor({ store, engine, zalo, now = Date.now }) {
    this.db = store.db;
    this.now = now;
    this.rows = [];
    this.trimmedAt = 0;
    this.db.exec(`CREATE TABLE IF NOT EXISTS log (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT, msg_id TEXT, ref_id TEXT, data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS log_at ON log (at);
      CREATE INDEX IF NOT EXISTS log_ref ON log (ref_id) WHERE ref_id IS NOT NULL;`);
    const q = (sql) => this.db.prepare(sql);
    const shown = "kind IN ('post', 'conn')";
    const match = "kind = 'post' AND status <> 'rejected'";
    this.sql = {
      add: q('INSERT INTO log (at, kind, status, msg_id, ref_id, data) VALUES (?, ?, ?, ?, ?, ?)'),
      all: q(`SELECT id, at, kind, status, msg_id, data FROM log WHERE ${shown} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`),
      match: q(`SELECT id, at, kind, status, msg_id, data FROM log WHERE ${match} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`),
      countAll: q(`SELECT count(*) AS n FROM log WHERE ${shown}`),
      countMatch: q(`SELECT count(*) AS n FROM log WHERE ${match}`),
      replies: q('SELECT data FROM log WHERE ref_id = ?'),
      trim: q('DELETE FROM log WHERE at < ?'),
      clear: q('DELETE FROM log'),
    };
    engine.on('feed', (item, trace) => {
      if (!trace) return;
      const { id, at, canReply, status, ...rest } = item;
      this.add(trace.at, 'post', { ...rest, ...trace, rttMs: zalo.sender?.rttMs ?? null }, { status, msgId: trace.msgId });
    });
    engine.on('quoted', (msg, group) => {
      const { data } = msg;
      this.add(this.now(), 'reply', { group: group.name, name: data.dName || '', uid: data.uidFrom, self: msg.isSelf, text: data.content, sentAt: Number(data.ts) }, { msgId: data.msgId, refId: data.quote.globalMsgId });
    });
    let last = null;
    zalo.on('state', () => {
      if (zalo.status === last) return;
      last = zalo.status;
      this.add(this.now(), 'conn', { error: zalo.error || undefined }, { status: last });
    });
    this.timer = setInterval(() => this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  add(at, kind, data, { status = null, msgId, refId } = {}) {
    this.rows.push([at, kind, status, msgId ? String(msgId) : null, refId ? String(refId) : null, JSON.stringify(data)]);
  }

  flush() {
    const now = this.now();
    const trim = now - this.trimmedAt > TRIM_MS;
    if (!this.rows.length && !trim) return;
    const rows = this.rows;
    this.rows = [];
    try {
      this.db.exec('BEGIN');
      for (const r of rows) this.sql.add.run(...r);
      if (trim) this.sql.trim.run(now - KEEP_MS);
      this.db.exec('COMMIT');
      this.trimmedAt = trim ? now : this.trimmedAt;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      console.error('Không ghi được nhật ký:', e.message);
    }
  }

  page({ offset = 0, limit = 50, only = 'all' } = {}) {
    this.flush();
    const items = this.sql[only === 'match' ? 'match' : 'all'].all(limit, offset).map(({ id, at, kind, status, msg_id: msgId, data }) => {
      const item = { id, at, kind, status, ...JSON.parse(data) };
      if (kind === 'post') item.replies = msgId ? this.replies(msgId, item.sentAt) : [];
      return item;
    });
    return { items, all: this.sql.countAll.get().n, match: this.sql.countMatch.get().n };
  }

  replies(msgId, postedAt) {
    return this.sql.replies.all(msgId).map((r) => JSON.parse(r.data)).map(({ name, self, text, sentAt }) => ({ name, self, text, afterMs: sentAt - postedAt })).sort((a, b) => a.afterMs - b.afterMs);
  }

  clear() {
    this.rows = [];
    this.sql.clear.run();
  }

  close() {
    clearInterval(this.timer);
    this.flush();
  }
}
