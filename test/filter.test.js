import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileFilter, normalizeFilter, parsePrice, parseTime, filterConflicts } from '../src/filter.js';
import { clean } from '../src/text.js';

const base = () => normalizeFilter(JSON.parse(fs.readFileSync(new URL('../defaults/boloc.json', import.meta.url), 'utf8')));
const run = compileFilter(base());
const at = (hhmm) => Date.parse(`2026-12-25T${hhmm}:00+07:00`);
const ok = (text, expect = {}) => { const r = run(text, at('13:44')); assert.equal(r.ok, true, `${text} → ${r.detail}`); for (const k in expect) assert.equal(r[k], expect[k], `${text}: ${k}`); };
const no = (text, reason) => { const r = run(text, at('13:44')); assert.equal(r.reason, reason, `${text} → ${JSON.stringify(r)}`); };

test('ba tin đã chốt trong ảnh mẫu', () => {
  ok('15h 1k hà tu --> tt hn 450k ( ct, kcx7 )', { route: 'HL-HN', price: 450, time: '15h', bucket: 'Chiều' });
  ok('15h. Đón 1k ghép Hồ Tùng Mậu, Hà Nội =>>> Hà Trung, Hạ Long 450k', { route: 'HN-HL', price: 450, time: '15h' });
  ok("Csct - 30'     1k\nHòn gai HL - Tôn đức thắng HN\n450k", { route: 'HL-HN', price: 450, time: '13h', bucket: 'Trưa' });
});

test('nhiều cách viết', () => {
  ok('2 khách Bãi Cháy về Mỹ Đình 900K 7h tối', { route: 'HL-HN', price: 900, bucket: 'Tối' });
  ok('16h30 2ghep cot5 - royal city 1tr', { price: 1000, time: '16h30' });
  ok('1kghép cột 8 đi Cầu Giấy 450.000đ', { price: 450 });
  ok('Trả HN, đón Hạ Long 1k 500k', { route: 'HL-HN' });
  ok('8h sáng bao hàng ghế sau times city hn -> vinhomes hl 1tr3', { route: 'HN-HL', price: 1300 });
  ok('1k Nguyễn Trãi HL -> HN 450k', { route: 'HL-HN' });
});

test('từ chối đúng lý do', () => {
  no('15h hà tu -> hn 450k', 'no_guest');
  no('15h 3k hà tu -> hn 1tr350', 'no_guest');
  no('bao xe hà tu -> hn 1k 900k', 'banned');
  no('1k hạ long - hải phòng - hn 500k', 'banned');
  no('1k hl - hn 1.100k', 'banned');
  no('1k hl - bv bạch mai cs 2 hn 500k', 'banned');
  no('1k hà tu -> hạ long 450k', 'no_route');
  no('1k hà tu -> hn 400k', 'low_price');
  no('1k hà tu -> hn giá tốt', 'no_price');
  no('1k hl - hn 450k\n1k hn - hl 450k', 'many_legs');
  no('1k hl - hn 450k\n2k bãi cháy - cầu giấy 900k', 'many_legs');
  no('Mạnh Hà ok', 'no_guest');
});

test('từ cấm do hai địa danh đứng cạnh nhau ghép thành thì không tính', () => {
  ok('1k Nguyễn Chí Thanh Hà Nội - Hạ Long 450k');
  ok('1k Hạ Long - Thanh Xuân Mai Dịch 450k');
  no('1k Hạ Long - Thanh Hà HN 450k', 'banned');
  no('1k Hạ Long - Xuân Mai HN 450k', 'banned');
});

test('"1k 3h" không thành địa danh k3', () => no('1k 3h chiều hạ long 450k', 'no_route'));

test('giá', () => {
  const p = (s) => parsePrice(clean(s));
  assert.equal(p('1tr2'), 1200);
  assert.equal(p('1tr250'), 1250);
  assert.equal(p('1.2tr'), 1200);
  assert.equal(p('1,250k'), 1250);
  assert.equal(p('450.000'), 450);
  assert.equal(p('1k 500k free 50k'), 500);
  assert.equal(p('200k Free'), 200);
  assert.equal(p('1k 450k, 2k 800k'), 450);
  assert.equal(p('hl hn 450'), 450);
  assert.equal(p('bv 108 lh 0987 654 320'), null);
  assert.equal(p('15h30,450k'), 450);
  assert.equal(p('25/4 c5,450k'), 450);
});

test('giờ', () => {
  const t = (s) => { const r = parseTime(s); return r && r.hour * 100 + r.minute; };
  assert.equal(t('15h30'), 1530);
  assert.equal(t('15:30 hl'), 1530);
  assert.equal(t('3h chiều'), 1500);
  assert.equal(t('chiều nay 3h'), 1500);
  assert.equal(t('7h tối'), 1900);
  assert.equal(t('7h tới HN'), 700);
  assert.equal(t('15h1k'), 1500);
  assert.equal(t('15h 450k'), 1500);
  assert.equal(t('1k 2 hl'), null);
  assert.equal(t('11h đêm'), 2300);
});

test('khung giờ, kể cả qua đêm, và tắt chiều', () => {
  const f = base();
  Object.assign(f.routes[0], { hourFrom: '22:00', hourTo: '05:00' });
  f.routes[1].enabled = false;
  const e = compileFilter(f);
  assert.equal(e('23h 1k hl - hn 450k').ok, true);
  assert.equal(e('4h 1k hl - hn 450k').ok, true);
  assert.equal(e('15h 1k hl - hn 450k').reason, 'out_of_hours');
  assert.equal(e('1k hl - hn 450k', at('23:30')).ok, true);
  assert.equal(e('23h 1k hn - hl 450k').reason, 'route_off');
});

test('bộ lọc gốc: từng địa danh nhận ra được, từng từ cấm chặn được', () => {
  const f = base();
  assert.deepEqual(filterConflicts(f), []);
  for (const t of f.places.HL) { const r = run(`1k đón ${t} --> hà nội 460k`); if (!r.ok) assert.fail(`HL ${t}: ${r.detail}`); }
  for (const t of f.places.HN) { const r = run(`1k đón ${t} --> hạ long 460k`); if (!r.ok) assert.fail(`HN ${t}: ${r.detail}`); }
  for (const t of f.banned) assert.equal(run(`1k hạ long --> hà nội 460k (${t})`).reason, 'banned', t);
});

test('khoảng giá riêng cho 1 khách, 2 khách, bao hàng ghế', () => {
  const f = base();
  f.routes[0].prices = { one: { min: 450, max: 600 }, two: { min: 900, max: 1000 }, row: { min: 1300, max: null } };
  const e = compileFilter(normalizeFilter(f));
  assert.equal(e('1k hl - hn 449k').reason, 'low_price');
  assert.equal(e('1k hl - hn 450k').ok, true);
  assert.equal(e('1k hl - hn 600k').ok, true);
  assert.equal(e('1k hl - hn 601k').reason, 'high_price');
  assert.equal(e('2k hl - hn 500k').reason, 'low_price');
  assert.equal(e('2 khách hl - hn 900k').ok, true);
  assert.equal(e('bao hàng ghế sau hl - hn 1tr').reason, 'low_price');
  assert.equal(e('bh hl - hn 2tr').ok, true);
  assert.equal(e('2k hn - hl 500k').ok, true);
  for (const two of [{ min: null, max: 900 }, { min: -1, max: null }, { min: 900, max: 450 }]) {
    f.routes[0].prices.two = two;
    assert.throws(() => normalizeFilter(f), /2 khách/);
  }
});

test('"tc" là tổng cộng, không phải Tuần Châu', () => {
  no('1k mỹ đình - hn 450k tc 450k', 'no_route');
  ok('1k hl - hn 450k tc 450k', { route: 'HL-HN' });
  ok('1k tuần châu - hn 450k', { route: 'HL-HN' });
});
