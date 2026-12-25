import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './fsutil.js';
import { normalizeFilter } from './filter.js';

export const MODES = ['off', 'test', 'on'];
const DEFAULTS = {
  mode: 'test',
  replyText: 'OK',
  mention: true,
  stopAfter: 0,
  repeatMinutes: 10,
  displayMs: 15,
  maxAgeSec: 20,
};

const int = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} phải là số nguyên từ ${min} đến ${max}`);
  return n;
};

export class Settings {
  constructor(dataDir, defaultFilterFile) {
    this.file = path.join(dataDir, 'settings.json');
    this.filterFile = path.join(dataDir, 'boloc.json');
    this.defaultFilterFile = defaultFilterFile;
    const saved = readJsonSafe(this.file, {}) || {};
    this.data = { ...DEFAULTS, ...saved.settings };
    this.groups = saved.groups || {};
    this.filter = normalizeFilter(readJsonSafe(this.filterFile, null) || this.defaultFilter());
  }

  defaultFilter() {
    return JSON.parse(fs.readFileSync(this.defaultFilterFile, 'utf8'));
  }

  save() {
    writeJsonAtomic(this.file, { settings: this.data, groups: this.groups }, true);
  }

  update(patch) {
    const d = { ...this.data };
    if ('mode' in patch) {
      if (!MODES.includes(patch.mode)) throw new Error('Chế độ không hợp lệ');
      d.mode = patch.mode;
    }
    if ('replyText' in patch) {
      d.replyText = String(patch.replyText).trim();
      if (!d.replyText || d.replyText.length > 200) throw new Error('Câu trả lời phải có từ 1 đến 200 ký tự');
    }
    if ('mention' in patch) d.mention = Boolean(patch.mention);
    if ('stopAfter' in patch) d.stopAfter = int(patch.stopAfter, 0, 1000, 'Số lịch tự tắt');
    if ('repeatMinutes' in patch) d.repeatMinutes = int(patch.repeatMinutes, 0, 1440, 'Số phút chống trùng');
    if ('maxAgeSec' in patch) d.maxAgeSec = int(patch.maxAgeSec, 5, 600, 'Tuổi tin tối đa');
    if ('displayMs' in patch) d.displayMs = int(patch.displayMs, 0, 9999, 'Tốc độ hiển thị');
    this.data = d;
    this.save();
  }

  setFilter(f) {
    this.filter = normalizeFilter(f);
    writeJsonAtomic(this.filterFile, this.filter, true);
  }

  setGroup(id, enabled) {
    if (!Object.hasOwn(this.groups, id)) throw new Error('Không có nhóm này');
    this.groups[id].enabled = Boolean(enabled);
    this.save();
  }

  syncGroups(list) {
    this.groups = Object.fromEntries(list.map((g) => [g.id, { name: g.name, members: g.members, enabled: this.groups[g.id]?.enabled ?? false }]));
    this.save();
  }
}
