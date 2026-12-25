import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const KEEP_OTHERS = 1000;
const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const DONE = "status IN ('sent', 'failed')";

export class Store {
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'xeghep.db');
    this.db = new DatabaseSync(file);
    fs.chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, status TEXT NOT NULL, price INTEGER, data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS messages_at ON messages (at);`);
    const q = (sql) => this.db.prepare(sql);
    this.sql = {
      save: q('INSERT OR REPLACE INTO messages (id, at, status, price, data) VALUES (?, ?, ?, ?, ?)'),
      trim: q(`DELETE FROM messages WHERE NOT ${DONE} AND id NOT IN (SELECT id FROM messages WHERE NOT ${DONE} ORDER BY at DESC, rowid DESC LIMIT ${KEEP_OTHERS})`),
      recent: q('SELECT data FROM messages ORDER BY at DESC, rowid DESC LIMIT ?'),
      page: q(`SELECT data FROM messages WHERE ${DONE} ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`),
      count: q(`SELECT count(*) AS n FROM messages WHERE ${DONE}`),
      today: q("SELECT count(*) AS count, coalesce(sum(price), 0) AS total FROM messages WHERE status = 'sent' AND at >= ?"),
      remove: q('DELETE FROM messages WHERE id = ?'),
      clearDone: q(`DELETE FROM messages WHERE ${DONE}`),
      clearOthers: q(`DELETE FROM messages WHERE NOT ${DONE}`),
    };
    this.saves = 0;
    this.sql.trim.run();
  }

  save(item) {
    try {
      this.sql.save.run(item.id, item.at, item.status, item.price ?? null, JSON.stringify(item));
      if (++this.saves % 200 === 0) this.sql.trim.run();
    } catch (e) {
      console.error('Không lưu được dữ liệu:', e.message);
    }
  }

  recent(limit) { return this.sql.recent.all(limit).map((r) => JSON.parse(r.data)); }
  page(offset = 0, limit = 50) { return this.sql.page.all(limit, offset).map((r) => JSON.parse(r.data)); }
  count() { return this.sql.count.get().n; }

  today(now = Date.now()) {
    const midnight = Math.floor((now + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS;
    return { ...this.sql.today.get(midnight) };
  }

  remove(id) { return this.sql.remove.run(id).changes > 0; }
  clear(scope) { return Number(this.sql[scope === 'history' ? 'clearDone' : 'clearOthers'].run().changes); }
  close() { this.db.close(); }
}
