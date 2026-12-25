import { GUEST_KINDS, parsePrice, parseTime, toMinutes } from './filter.js';
import { clean } from './text.js';

export const COMMANDS = [
  ['/bat', 'Bật tự trả lời'],
  ['/thu', 'Chạy thử: báo tin đúng, không gửi'],
  ['/tat', 'Tắt bot'],
  ['/trangthai', 'Xem bot đang thế nào'],
  ['/lichsu 5', '5 lịch chốt gần nhất'],
  ['/gia 450-900', 'Khoảng giá cho mọi loại khách, cả hai chiều; /gia 450 là từ 450k, không giới hạn trên. Riêng từng loại: /gia 2k 900-1000. Riêng một chiều: /gia HL-HN 1k 450-600'],
  ['/gio 6:00-22:00', 'Khung giờ nhận cả hai chiều; một chiều: /gio HN-HL 13:00-20:00'],
  ['/chieu HL-HN tat', 'Bật hoặc tắt một chiều'],
  ['/cam <từ>', 'Thêm từ cấm; bỏ: /bocam <từ>'],
  ['/kiemtra <tin>', 'Thử một tin với bộ lọc'],
];

const MODE_TEXT = { on: '🟢 Đang bật, tự trả lời', test: '🟡 Chạy thử, không gửi', off: '⚪ Đang tắt' };
const STATUS_TEXT = { online: 'đã kết nối', offline: 'mất kết nối, đang thử lại', logged_out: 'chưa đăng nhập', logging_in: 'đang đăng nhập', qr: 'chờ quét QR', scanned: 'chờ xác nhận trên điện thoại', kicked: 'bị ngắt vì nick mở ở nơi khác' };
const fmtTime = (ts) => new Date(ts).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

const priceText = ({ min, max }) => (max === null ? `từ ${min}k` : `${min}k-${max}k`);

export function describeResult(r) {
  return r.ok ? `✅ Đúng bộ lọc: ${r.route} · ${r.price}k · ${r.now ? `đi ngay (${r.bucket})` : `${r.time} (${r.bucket})`}\nĐón: ${r.from} · Trả: ${r.to} · Khách: ${r.guest}` : `❌ Không nhận: ${r.detail}`;
}

export function createCommands({ settings, store, engine, zalo }) {
  const saveFilter = (change) => {
    const f = structuredClone(settings.filter);
    change(f);
    settings.setFilter(f);
    engine.reload();
    engine.emit('state');
  };
  const splitRoute = (arg) => {
    const m = /^(hl|hn)\s*-\s*(hl|hn)\s+(.+)$/i.exec(arg);
    return m ? [(r) => r.from === m[1].toUpperCase() && r.to === m[2].toUpperCase(), m[3].trim(), `${m[1]}-${m[2]}`.toUpperCase()] : [() => true, arg, 'cả hai chiều'];
  };

  return function run(input) {
    const text = String(input || '').trim();
    const [, name = '', rest = ''] = /^\/?(\S+)\s*([\s\S]*)$/.exec(text) || [];
    const arg = rest.trim();
    switch (clean(name)) {
      case 'bat': case 'thu': case 'tat': {
        const mode = { bat: 'on', thu: 'test', tat: 'off' }[clean(name)];
        engine.setMode(mode);
        return MODE_TEXT[mode];
      }
      case 'trangthai': {
        const t = store.today();
        const groups = Object.values(settings.groups).filter((g) => g.enabled).length;
        return `${MODE_TEXT[settings.data.mode]}\nZalo: ${STATUS_TEXT[zalo.status] || zalo.status}\nĐang theo dõi: ${groups} nhóm\nHôm nay đã OK: ${t.count} lịch, ${t.total}k\n` +
          settings.filter.routes.map((r) => `${r.from}-${r.to}: ${r.enabled ? `${Object.entries(GUEST_KINDS).map(([k, name]) => `${name} ${priceText(r.prices[k])}`).join(', ')}, ${r.hourFrom}-${r.hourTo}` : 'tắt'}`).join('\n');
      }
      case 'lichsu': {
        const list = store.page(0, Math.min(20, Math.max(1, Number(arg) || 5)));
        return list.map((h) => `${h.status === 'sent' ? '✅' : '❌'} ${fmtTime(h.at)} · ${h.group}\n${h.text}`).join('\n\n') || 'Chưa có lịch nào.';
      }
      case 'gia': {
        const [match, value, label] = splitRoute(arg);
        const m = /^(?:(1k|2k|bh)\s+)?(\S.*)$/i.exec(value);
        const kinds = m?.[1] ? [{ '1k': 'one', '2k': 'two', bh: 'row' }[m[1].toLowerCase()]] : Object.keys(GUEST_KINDS);
        const amounts = (m?.[2] || '').split(/\s*-\s*/).map((v) => (/^\d+$/.test(v) ? Number(v) : parsePrice(clean(v))));
        if (amounts.length > 2 || amounts.includes(null)) return '❌ Ghi giá, VD: /gia 450-900';
        const range = { min: amounts[0], max: amounts[1] ?? null };
        if (range.max !== null && range.max < range.min) return '❌ Giá sau phải lớn hơn hoặc bằng giá trước';
        saveFilter((f) => f.routes.filter(match).forEach((r) => { for (const k of kinds) r.prices[k] = { ...range }; }));
        return `✅ Nhận giá ${priceText(range)} (${kinds.map((k) => GUEST_KINDS[k]).join(', ')}; ${label})`;
      }
      case 'gio': {
        const [match, value, label] = splitRoute(arg);
        const ends = value.split(/\s*-\s*/).map((v) => (/^\d{1,2}$/.test(v) ? { hour: Number(v), minute: 0 } : parseTime(v)));
        const hhmm = ends.map((t) => t && `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`);
        if (hhmm.length !== 2 || hhmm.some((t) => !t || toMinutes(t) === null)) return '❌ Ghi khung giờ, VD: /gio 6:00-22:00';
        saveFilter((f) => f.routes.filter(match).forEach((r) => { [r.hourFrom, r.hourTo] = hhmm; }));
        return `✅ Nhận lịch từ ${hhmm[0]} đến ${hhmm[1]} (${label})`;
      }
      case 'chieu': {
        const [match, value, label] = splitRoute(arg);
        const on = { bat: true, tat: false }[clean(value)];
        if (on === undefined || label === 'cả hai chiều') return '❌ VD: /chieu HL-HN tat';
        saveFilter((f) => f.routes.filter(match).forEach((r) => { r.enabled = on; }));
        return `✅ Đã ${on ? 'bật' : 'tắt'} chiều ${label}`;
      }
      case 'cam': {
        if (!arg) return '❌ Ghi từ cần cấm, VD: /cam sân bay';
        saveFilter((f) => { f.banned.push(arg); });
        return `✅ Đã cấm: ${arg}`;
      }
      case 'bocam': {
        const key = clean(arg).trim();
        const had = settings.filter.banned.some((t) => clean(t).trim() === key);
        if (!had) return `❌ Không có từ cấm "${arg}"`;
        saveFilter((f) => { f.banned = f.banned.filter((t) => clean(t).trim() !== key); });
        return `✅ Đã bỏ từ cấm: ${arg}`;
      }
      case 'kiemtra':
        return arg ? describeResult(engine.evaluate(arg)) : '❌ Dán tin cần thử sau lệnh, VD: /kiemtra 15h 1k hà tu - tt hn 450k';
      default:
        return `Các lệnh:\n${COMMANDS.map(([c, d]) => `${c} : ${d}`).join('\n')}`;
    }
  };
}
