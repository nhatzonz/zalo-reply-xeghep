import { clean, tokenize, tokensOf } from './text.js';

export const SIDES = ['HL', 'HN'];
const VN_OFFSET_MS = 7 * 3_600_000;

function variants(tokens) {
  const out = [tokens];
  const m = tokens.length === 1 && tokens[0].match(/^([a-z]{2,})(\d+)$/);
  if (m) out.push([m[1], m[2]]);
  if (tokens.length === 2 && /^[a-z]{2,}$/.test(tokens[0]) && /^\d+$/.test(tokens[1])) out.push([tokens[0] + tokens[1]]);
  return out;
}

function buildIndex(lists) {
  const index = new Map();
  for (const [tag, terms] of lists) {
    for (const term of terms) {
      const base = tokensOf(term);
      if (!base.length) continue;
      for (const tokens of variants(base)) {
        if (!index.has(tokens[0])) index.set(tokens[0], []);
        index.get(tokens[0]).push({ tokens, tag, term });
      }
    }
  }
  for (const arr of index.values()) arr.sort((a, b) => b.tokens.length - a.tokens.length);
  return index;
}

const matchesAt = (tokens, i, entry) => {
  for (let k = 1; k < entry.tokens.length; k++) if (tokens[i + k] !== entry.tokens[k]) return false;
  return true;
};

function find(index, tokens, longest) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const entries = index.get(tokens[i]);
    if (!entries) continue;
    for (const e of entries) {
      if (!matchesAt(tokens, i, e)) continue;
      out.push({ start: i, end: i + e.tokens.length, tag: e.tag, term: e.term });
      if (longest) { i += e.tokens.length - 1; break; }
    }
  }
  return out;
}

const isAccident = (ban, places) => places.some((p) => {
  const overlap = ban.start < p.end && p.start < ban.end;
  const banInside = p.start <= ban.start && ban.end <= p.end;
  const placeInside = ban.start <= p.start && p.end <= ban.end;
  if (banInside) return p.end - p.start > ban.end - ban.start;
  return overlap && !placeInside && p.end - p.start >= ban.end - ban.start;
});

const NOT_FARE = /(?:free|ck|coc|phi|hh|hoa hong|chiet khau|cat)\s*[:=]?\s*$/;

export function parsePrice(cleaned) {
  const found = [];
  const take = (re, value) => {
    for (const m of cleaned.matchAll(re)) {
      const v = value(m);
      if (v >= 50 && !NOT_FARE.test(cleaned.slice(Math.max(0, m.index - 16), m.index))) found.push(v);
    }
  };
  take(/(?<![\d.,])(\d{1,2})(?:[.,](\d{1,2}))?\s*(?:tr|trieu)(\d{1,3})?(?![a-z0-9])/g, (m) => Number(m[1]) * 1000 + Number(`0.${m[2] || m[3] || 0}`) * 1000);
  take(/(?<!\d)(\d{2,5})\s*k(?![a-z0-9])/g, (m) => Number(m[1]));
  take(/(?<!\d)(\d{2,4})000(?!\d)/g, (m) => Number(m[1]));
  if (!found.length) {
    take(/(?<![\d/:.a-z])(?<!(?:so|sn|ngo|ngach|cot|duong|phong|bv)\s)([2-9]\d0|[12]\d{2}0)(?![\d/:h]|\s*[a-z]*\d)/g, (m) => Number(m[1]));
  }
  return found.length ? Math.round(Math.min(...found)) : null;
}

export function bucketOf(hour) {
  if (hour >= 5 && hour <= 10) return 'Sáng';
  if (hour >= 11 && hour <= 13) return 'Trưa';
  if (hour >= 14 && hour <= 17) return 'Chiều';
  if (hour >= 18 && hour <= 21) return 'Tối';
  return 'Đêm';
}

export function parseTime(text) {
  const s = clean(String(text).normalize('NFC').replace(/tới/gi, 'đến'));
  const m = /(?<![\d.,/])([01]?\d|2[0-4])\s*(?:(?:h|gio)(?![a-z])\s*([0-5]\d(?![\dk]|\s*k))?|:([0-5]\d)(?!\d))/.exec(s);
  if (!m) return null;
  let hour = Number(m[1]) % 24;
  const minute = Number(m[2] ?? m[3] ?? 0);
  const after = /^['p\s,.]*(sang|trua|chieu|toi|dem)\b/.exec(s.slice(m.index + m[0].length));
  const before = /\b(sang|trua|chieu|toi|dem)(?:\s+(?:nay|mai))?[\s,:.]*$/.exec(s.slice(0, m.index));
  const part = after?.[1] || before?.[1];
  if (part === 'trua' && hour < 5) hour += 12;
  if (part === 'chieu' && hour < 12) hour += 12;
  if (part === 'toi') hour = hour === 12 ? 0 : hour >= 4 && hour < 12 ? hour + 12 : hour;
  if (part === 'dem') hour = hour === 12 ? 0 : hour >= 8 && hour < 12 ? hour + 12 : hour;
  return { hour, minute };
}

export const toMinutes = (hhmm) => {
  const m = /^([01]?\d|2[0-4]):([0-5]\d)$/.exec(String(hhmm));
  return m ? Math.min(1440, Number(m[1]) * 60 + Number(m[2])) : null;
};
const inHours = (t, from, to) => (from <= to ? t >= from && t <= to : t >= from || t <= to);

const CITY = new Map([...['hl', 'ha long', 'hlong', 'halong', 'tp ha long', 'tt ha long', 'tthl'].map((t) => [t, 'HL']),
  ...['hn', 'ha noi', 'tthn', 'tt hn', 'tt ha noi', 'trung tam hn'].map((t) => [t, 'HN'])]);
const cityOf = (p, tokens) => CITY.get(tokens.slice(p.start, p.end).join(' '));

function legsOf(places, tokens) {
  const collapse = (sides) => sides.filter((p, i) => i === 0 || p.tag !== sides[i - 1].tag);
  const legs = collapse(places);
  if (legs.length <= 2) return legs;
  return collapse(places.map((p, i) => {
    const next = places[i + 1];
    const city = next && next.start === p.end && !cityOf(p, tokens) && cityOf(next, tokens);
    return city ? { ...p, tag: city } : p;
  }));
}

export const GUEST_KINDS = { one: '1 khách', two: '2 khách', row: 'bao hàng ghế' };
const guestKind = (term) => {
  const n = parseInt(tokensOf(term)[0], 10);
  return Number.isNaN(n) ? 'row' : n > 1 ? 'two' : 'one';
};

export const REASONS = {
  no_guest: 'không có số khách ghép',
  banned: 'có từ cấm',
  no_route: 'không đủ hai đầu tuyến',
  many_legs: 'nhiều chặng hoặc nhiều lịch trong một tin',
  route_off: 'chiều này đang tắt',
  no_price: 'không thấy giá',
  low_price: 'giá thấp hơn mức nhận',
  high_price: 'giá cao hơn mức nhận',
  out_of_hours: 'ngoài khung giờ',
};

export function compileFilter(filter) {
  const placeIndex = buildIndex(SIDES.map((s) => [s, filter.places[s]]));
  const guestIndex = buildIndex([['guest', filter.guests]]);
  const banIndex = buildIndex([['ban', filter.banned]]);
  const routes = new Map(filter.routes.map((r) => [`${r.from}-${r.to}`, { ...r, fromMin: toMinutes(r.hourFrom), toMin: toMinutes(r.hourTo) }]));

  return function evaluate(text, now = Date.now()) {
    const cleaned = clean(text);
    const tokens = tokenize(cleaned);
    const no = (reason, detail) => ({ ok: false, reason, detail: detail ? `${REASONS[reason]}: ${detail}` : REASONS[reason] });

    const guest = find(guestIndex, tokens, true)[0];
    if (!guest) return no('no_guest');
    const places = find(placeIndex, tokens, true);
    const ban = find(banIndex, tokens, false).find((b) => !isAccident(b, places));
    if (ban) return no('banned', ban.term);

    const legs = legsOf(places, tokens);
    if (legs.length < 2) return no('no_route', legs[0] && `chỉ thấy ${legs[0].tag} (${legs[0].term})`);
    if (legs.length > 2) return no('many_legs');
    let [from, to] = legs;
    if (['ve', 'den', 'toi', 'tra'].includes(tokens[from.start - 1]) && ['tu', 'don'].includes(tokens[to.start - 1])) [from, to] = [to, from];

    const name = `${from.tag}-${to.tag}`;
    const route = routes.get(name);
    if (!route?.enabled) return no('route_off', name);

    const price = parsePrice(cleaned);
    if (price === null) return no('no_price');
    const kind = guestKind(guest.term);
    const { min, max } = route.prices[kind];
    if (max !== null && price > max) return no('high_price', `${price}k > ${max}k (${GUEST_KINDS[kind]})`);
    if (price < min) return no('low_price', `${price}k < ${min}k (${GUEST_KINDS[kind]})`);

    const at = parseTime(text);
    const vn = new Date(now + VN_OFFSET_MS);
    const hour = at ? at.hour : vn.getUTCHours();
    const minute = at ? at.minute : vn.getUTCMinutes();
    const time = `${hour}h${minute && at ? String(minute).padStart(2, '0') : ''}`;
    if (!inHours(hour * 60 + minute, route.fromMin, route.toMin)) return no('out_of_hours', time);

    return { ok: true, route: name, price, time, bucket: bucketOf(hour), now: !at, from: from.term, to: to.term, guest: guest.term };
  };
}

const cleanTerms = (v, name) => {
  if (!Array.isArray(v)) throw new Error(`${name}: danh sách không hợp lệ`);
  const seen = new Set();
  return v.map((t) => String(t).trim()).filter((t) => {
    const key = tokensOf(t).join(' ');
    if (!key || t.length > 80 || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 3000);
};

export function normalizeFilter(f) {
  const places = Object.fromEntries(SIDES.map((s) => [s, cleanTerms(f?.places?.[s], s)]));
  const routes = [['HL', 'HN'], ['HN', 'HL']].map(([from, to]) => {
    const r = f?.routes?.find((x) => x.from === from && x.to === to) || {};
    const prices = Object.fromEntries(Object.entries(GUEST_KINDS).map(([kind, name]) => {
      const { min = 450, max = null } = r.prices?.[kind] ?? {};
      const valid = (v) => Number.isInteger(v) && v >= 0 && v <= 100_000;
      if (!valid(min) || (max !== null && !valid(max))) throw new Error(`Giá ${name} chiều ${from}-${to} phải là số nguyên, đơn vị nghìn đồng`);
      if (max !== null && max < min) throw new Error(`Giá ${name} chiều ${from}-${to}: mức "đến" phải lớn hơn hoặc bằng mức "từ"`);
      return [kind, { min, max }];
    }));
    const hourFrom = r.hourFrom || '00:00';
    const hourTo = r.hourTo || '23:59';
    if (toMinutes(hourFrom) === null || toMinutes(hourTo) === null) throw new Error(`Khung giờ ${from}-${to} phải dạng 06:00`);
    return { from, to, enabled: r.enabled !== false, prices, hourFrom, hourTo };
  });
  return { places, guests: cleanTerms(f.guests, 'Số khách'), banned: cleanTerms(f.banned, 'Từ cấm'), routes };
}

export function filterConflicts(f) {
  const key = (t) => tokensOf(t).join(' ');
  const sets = { 'Hạ Long': new Set(f.places.HL.map(key)), 'Hà Nội': new Set(f.places.HN.map(key)), 'Từ cấm': new Set(f.banned.map(key)) };
  const names = Object.keys(sets);
  const out = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    for (const k of sets[names[i]]) if (sets[names[j]].has(k)) out.push({ term: k, lists: [names[i], names[j]] });
  }
  return out;
}
