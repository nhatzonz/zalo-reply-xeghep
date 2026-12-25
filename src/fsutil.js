import fs from 'node:fs';
import path from 'node:path';

export function writeJsonAtomic(file, data, pretty = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, pretty ? 2 : 0));
  fs.renameSync(tmp, file);
}

export function readJsonSafe(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try { fs.renameSync(file, backup); } catch {}
    console.error(`⚠️ File ${file} bị hỏng (${e.message}). Đã cất sang ${backup}, chạy tiếp với dữ liệu trống.`);
    return fallback;
  }
}
