const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return el;
};
const icon = (name) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'i s18');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS(ns, 'use'));
  svg.firstChild.setAttribute('href', `#i-${name}`);
  return svg;
};
const toggle = (props) => h('span', { className: 'switch' }, h('input', { type: 'checkbox', ...props }), h('span'));
function ask(title, text, yes) {
  $('askTitle').textContent = title;
  $('askText').textContent = text;
  $('askYes').textContent = yes;
  $('ask').returnValue = 'no';
  $('ask').showModal();
  return new Promise((done) => { $('ask').onclose = () => done($('ask').returnValue === 'yes'); });
}
const button = (label, props = {}, ic) => h('button', { type: 'button', className: 'btn', ...props }, ic && icon(ic), label);
const field = (label, control, hint) => h('label', { className: 'field' }, label && h('span', { textContent: label }), control, hint && h('small', { className: 'muted', textContent: hint }));
const unit = (props, name) => h('span', { className: 'unit' }, h('input', { type: 'number', inputMode: 'numeric', ...props }), h('span', { textContent: name }));

let sheet = null;
function closeModal() {
  sheet = null;
  if ($('modal').open) $('modal').close();
}
function openModal(title, body, { save, label = 'Lưu', done, foot } = {}) {
  sheet = { save, done };
  $('modalTitle').textContent = title;
  $('modalError').textContent = '';
  $('modalBody').replaceChildren(...body.filter(Boolean));
  $('modalFoot').replaceChildren(...(save ? [button('Huỷ', { onclick: closeModal }), h('button', { className: 'btn primary', textContent: label, id: 'modalSave' })] : (foot || []).filter(Boolean)));
  if (!$('modal').open) $('modal').showModal();
  $('modalBody').scrollTop = 0;
  $('modalBody').querySelector('[data-focus]')?.focus();
}
$('modalForm').onsubmit = async (e) => {
  e.preventDefault();
  const current = sheet;
  if (!current?.save) return;
  $('modalError').textContent = '';
  $('modalSave').disabled = true;
  try {
    await current.save();
    if (sheet === current) closeModal();
    toast(current.done || 'Đã lưu');
  } catch (err) {
    if (sheet === current) { $('modalError').textContent = err.message; $('modalSave').disabled = false; } else toast(err.message);
  }
};
$('modalClose').onclick = closeModal;
$('modal').onclose = () => { sheet = null; };
function closeOutside(dialog, close) {
  let outside = false;
  dialog.addEventListener('pointerdown', (e) => { outside = e.target === dialog; });
  dialog.addEventListener('click', (e) => { if (outside && e.target === dialog) close(); outside = false; });
}
closeOutside($('modal'), closeModal);
closeOutside($('ask'), () => $('ask').close('no'));

const timeOf = (ts) => new Date(ts).toLocaleTimeString('vi-VN', { hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });
const dateOf = (ts) => new Date(ts).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
const ms = (n) => String(n).replace('.', ',');

let state = null;
let feed = [];
let shown = [];
let historyTotal = 0;
const PAGE = 20;
let feedLimit = PAGE;
let historyLimit = PAGE;
let feedShow = localStorage.getItem('feedShow') === 'match' ? 'match' : 'all';
let historyView = localStorage.getItem('historyView') === 'log' ? 'log' : 'done';
let logShow = localStorage.getItem('logShow') === 'match' ? 'match' : 'all';
let logItems = [];
let groupShow = localStorage.getItem('groupShow') === 'on' ? 'on' : 'all';

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') showLogin();
  if (!res.ok) throw new Error(data.error || 'Không kết nối được máy chủ');
  return data;
}
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
async function seal(data) {
  const { publicKey, challenge } = await api('/api/challenge');
  const pair = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const message = new TextEncoder().encode(JSON.stringify({ ...data, challenge }));
  const box = nacl.box(message, nonce, Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)), pair.secretKey);
  return { box: toBase64(box), nonce: toBase64(nonce), key: toBase64(pair.publicKey) };
}
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 4000);
}
const attempt = async (fn, done) => { try { const r = await fn(); if (done) toast(done); return r; } catch (e) { toast(e.message); return null; } };

const STATUS = { sent: ['green', 'Đã OK'], failed: ['red', 'Gửi lỗi'], matched: ['blue', 'Đúng lọc'], skipped: ['amber', 'Bỏ qua'], rejected: ['', 'Không nhận'] };
const statusPill = (item) => h('span', { className: `pill ${STATUS[item.status][0]}`, textContent: item.status === 'sent' && !item.auto ? 'OK tay' : STATUS[item.status][1] });
const canReply = (item) => item.canReply && !['sent', 'failed'].includes(item.status);
async function reply(item, e) {
  e.target.disabled = true;
  const ok = await attempt(() => api('/api/reply', { id: item.id }), 'Đã gửi');
  e.target.disabled = false;
  return ok;
}
function openItem(item) {
  const rows = [
    ['Nhóm', item.group], ['Người đăng', item.poster], ['Lúc', `${timeOf(item.at)} ${dateOf(item.at)}`],
    item.price && ['Lịch', `${item.route} · ${item.price}k · ${item.time} (${item.bucket})`],
    item.detail && [item.status === 'failed' ? 'Lỗi' : 'Lý do', item.detail],
    item.sentMs !== undefined && ['Gửi sau tin', `${ms(item.sentMs)} ms`],
  ].filter(Boolean);
  openModal('Chi tiết tin', [
    h('div', {}, statusPill(item)),
    h('p', { className: 'full-text', textContent: item.text }),
    h('dl', { className: 'facts' }, ...rows.flatMap(([k, v]) => [h('dt', { textContent: k }), h('dd', { textContent: v })])),
  ], { foot: [
    button('Xoá', { className: 'btn danger', onclick: async () => { if (await ask('Xoá mục này?', 'Không khôi phục được. Tin trên Zalo vẫn còn.', 'Xoá')) { closeModal(); attempt(() => api('/api/delete', { id: item.id }), 'Đã xoá'); } } }, 'trash'),
    canReply(item) && button('Gửi OK tay', { className: 'btn primary', onclick: async (e) => { await reply(item, e); closeModal(); } }),
  ] });
}
const STATUS_ICON = { sent: 'check', failed: 'alert', matched: 'tag', skipped: 'clock', rejected: 'ban' };
function row(item, live) {
  const [tone, label] = STATUS[item.status];
  const trip = item.price ? `${item.route.replace('-', ' → ')} · ${item.time}` : '';
  const info = ['sent', 'matched'].includes(item.status) ? trip : item.detail || trip;
  const name = item.status === 'sent' && !item.auto ? 'OK tay' : label;
  return h('article', { className: `row ${item.status}` },
    h('button', { type: 'button', className: 'row-main', onclick: () => openItem(item) },
      h('span', { className: `mark ${tone}`, title: name }, icon(STATUS_ICON[item.status])),
      h('span', { className: 'row-text', textContent: item.text }),
      h('span', { className: 'row-info' }, h('span', {}, h('b', { textContent: name }), item.status === 'sent' && item.sentMs !== undefined && h('span', { className: 'speed', title: 'Từ lúc tin tới máy đến lúc gửi OK đi', textContent: `${ms(item.sentMs)} ms` }), info), h('span', { textContent: item.group })),
      h('span', { className: 'row-price', textContent: item.price ? `${item.price.toLocaleString('vi-VN')}k` : '' }),
      h('time', { textContent: timeOf(item.at).slice(0, 5) })),
    live && canReply(item) && button('OK tay', { className: 'btn small', ariaLabel: `Gửi OK tay cho tin: ${item.text}`, onclick: (e) => reply(item, e) }));
}
const empty = (text, action) => h('div', { className: 'empty' }, h('p', { textContent: text }), action);
const press = (name, value) => { for (const b of document.querySelectorAll(`[data-${name}]`)) b.setAttribute('aria-pressed', b.dataset[name] === value); };

function renderFeed() {
  const match = feed.filter((f) => f.status !== 'rejected');
  const list = feedShow === 'match' ? match : feed;
  const watching = state?.groups.some((g) => g.enabled);
  press('show', feedShow);
  $('nAll').textContent = feed.length;
  $('nMatch').textContent = match.length;
  $('clearFeed').disabled = !feed.some((f) => !['sent', 'failed'].includes(f.status));
  $('feedMore').hidden = list.length <= feedLimit;
  $('feed').replaceChildren(...(list.length ? list.slice(0, feedLimit).map((i) => row(i, true)) : [watching ? empty(feed.length ? 'Chưa có tin nào đúng bộ lọc.' : 'Chưa có tin nào.') : empty('Chưa theo dõi nhóm nào.', button('Chọn nhóm', { onclick: () => { location.hash = 'groups'; } }))]));
}
function renderHistory() {
  const today = dateOf(Date.now());
  const nodes = [];
  let day;
  for (const item of shown.slice(0, historyLimit)) {
    const d = dateOf(item.at);
    if (d !== day) nodes.push(h('h3', { className: 'day', textContent: d === today ? 'Hôm nay' : d }));
    day = d;
    nodes.push(row(item));
  }
  $('history').replaceChildren(...(nodes.length ? nodes : [empty('Chưa chốt lịch nào.')]));
  $('more').hidden = historyLimit >= historyTotal;
  $('clearHistory').disabled = !historyTotal;
  $('historyCount').textContent = historyTotal;
}
const seconds = (n) => (Math.abs(n) < 1000 ? `${n} ms` : `${(n / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} giây`);
function replySummary(replies) {
  if (!replies.length) return ['–', ''];
  const mine = replies.findIndex((r) => r.self);
  return mine < 0 ? [`${replies.length} người khác`, `sớm nhất sau ${seconds(replies[0].afterMs)}`] : [`Bạn thứ ${mine + 1}/${replies.length}`, `sau ${seconds(replies[mine].afterMs)}`];
}
function openLog(item) {
  const rows = [
    ['Nhóm', item.group], ['Người đăng', item.poster], ['Lúc', `${timeOf(item.at)} ${dateOf(item.at)}`],
    item.price && ['Lịch', `${item.route} · ${item.price}k · ${item.time} (${item.bucket})`],
    item.detail && [item.status === 'failed' ? 'Lỗi' : 'Lý do', item.detail],
    item.sentMs !== undefined && ['Gửi sau tin', `${ms(item.sentMs)} ms`],
  ].filter(Boolean);
  openModal('Chi tiết nhật ký', [
    h('div', {}, statusPill(item)), h('p', { className: 'full-text', textContent: item.text }),
    h('dl', { className: 'facts' }, ...rows.flatMap(([k, v]) => [h('dt', { textContent: k }), h('dd', { textContent: v })])),
    h('h2', { textContent: 'Ai đã trả lời tin này' }),
    item.replies.length ? h('ol', { className: 'replies' }, ...item.replies.map((r) => h('li', { className: r.self ? 'mine' : '' }, h('b', { textContent: r.self ? 'Bạn' : r.name }), h('span', { textContent: r.text }), h('time', { textContent: seconds(r.afterMs) })))) : h('p', { className: 'muted', textContent: 'Chưa thấy ai trả lời trích dẫn tin này.' }),
  ]);
}
function logRow(item) {
  const today = dateOf(item.at) === dateOf(Date.now());
  const time = h('td', { className: 'log-time' }, timeOf(item.at), !today && h('small', { className: 'muted', textContent: dateOf(item.at) }));
  if (item.kind === 'conn') return h('tr', { className: 'log-conn' }, time, h('td', { colSpan: 4, textContent: `Zalo: ${(CONN[item.status] || ['', item.status])[1]}${item.error ? `. ${item.error}` : ''}` }));
  const [who, after] = replySummary(item.replies);
  const reason = ['sent', 'matched'].includes(item.status) ? `${item.route.replace('-', ' → ')} · ${item.price}k` : item.detail;
  return h('tr', { className: item.status, onclick: () => openLog(item) }, time,
    h('td', { className: 'log-text' }, h('button', { type: 'button', textContent: item.text }), h('small', { className: 'muted', textContent: `${item.poster} · ${item.group}` })),
    h('td', { className: 'log-result' }, statusPill(item), h('small', { className: 'muted', textContent: reason || '' })),
    h('td', { className: `log-ms ${item.sentMs === undefined ? 'none' : ''}`, textContent: item.sentMs === undefined ? '–' : `${ms(item.sentMs)} ms` }),
    h('td', { className: `log-who ${item.replies.length ? '' : 'none'}` }, who, h('small', { className: 'muted', textContent: after })));
}
async function loadLog(offset = 0) {
  $('reloadLog').disabled = true;
  $('reloadLog').classList.add('loading');
  const r = await attempt(() => api(`/api/log?only=${logShow}&offset=${offset}`));
  $('reloadLog').disabled = false;
  $('reloadLog').classList.remove('loading');
  if (!r) return;
  const known = new Set(logItems.map((i) => i.id));
  logItems = offset ? [...logItems, ...r.items.filter((i) => !known.has(i.id))] : r.items;
  press('log', logShow);
  $('lAll').textContent = r.all;
  $('lMatch').textContent = r.match;
  $('clearLog').disabled = !r.all;
  $('logMore').hidden = logItems.length >= r[logShow];
  $('logRows').replaceChildren(...(logItems.length ? logItems.map(logRow) : [h('tr', {}, h('td', { colSpan: 5 }, empty('Chưa có gì trong nhật ký.')))]));
}
function showHistory() {
  const log = historyView === 'log';
  press('view', historyView);
  $('doneView').hidden = $('clearHistory').hidden = log;
  $('logView').hidden = $('clearLog').hidden = !log;
  historyLimit = PAGE;
  loadHistory();
  if (log) loadLog();
}
async function loadHistory(offset = 0) {
  const r = await attempt(() => api(`/api/history?offset=${offset}`));
  if (!r) return;
  shown = offset ? [...shown, ...r.items] : r.items;
  historyTotal = r.total;
  renderHistory();
}

const CONN = {
  online: ['green', 'Đã kết nối'], offline: ['amber', 'Mất kết nối, đang thử lại'], logging_in: ['amber', 'Đang đăng nhập'], qr: ['amber', 'Chờ quét QR'],
  scanned: ['amber', 'Chờ xác nhận'], logged_out: ['', 'Chưa đăng nhập'], kicked: ['red', 'Bị ngắt'],
};
function setBadge([tone, label]) {
  $('conn').className = `badge ${tone}`;
  $('conn').textContent = label;
}
const MODE_NOTE = {
  off: 'Không trả lời tin nào.',
  test: 'Chỉ báo tin đúng, không gửi vào nhóm.',
  on: 'Tự trả lời khi tin đúng bộ lọc.',
};

function renderZalo() {
  const z = state.zalo;
  const connect = (label) => h('button', { className: 'btn primary', type: 'button', textContent: label, onclick: () => attempt(() => api('/api/zalo/connect', {})) });
  const err = z.error && h('p', { className: 'error', textContent: z.error });
  let box = null;
  if (z.status === 'qr') box = h('div', { className: 'card qr' }, h('img', { src: `data:image/png;base64,${z.qr}`, alt: 'Mã QR đăng nhập Zalo' }), h('p', { textContent: 'Mở Zalo trên điện thoại, chọn quét mã QR và quét mã này.' }));
  else if (z.status === 'scanned') box = h('div', { className: 'card banner' }, h('p', { textContent: 'Đã quét. Bấm Đăng nhập trên điện thoại để xác nhận.' }));
  else if (z.status === 'logged_out') box = h('div', { className: 'card banner' }, err, h('p', { textContent: 'Đăng nhập nick Zalo dùng để nhận lịch.' }), connect(z.hasSession ? 'Kết nối lại' : 'Đăng nhập bằng QR'));
  else if (z.status === 'kicked') box = h('div', { className: 'card banner' }, err, connect('Kết nối lại'));
  $('zaloBox').replaceChildren(...(box ? [box] : []));
}

function render() {
  const { zalo: z, settings: s } = state;
  setBadge(CONN[z.status] || ['', z.status]);
  $('account').textContent = z.account?.name || 'Chưa đăng nhập';
  $('rtt').textContent = z.status === 'online' && z.rttMs !== null ? `Mạng tới Zalo ${z.rttMs} ms` : '';
  press('mode', s.mode);
  $('modeNote').textContent = MODE_NOTE[s.mode] + (s.mode === 'on' && s.stopAfter ? ` Tự tắt sau ${s.stopAfter} lịch (đã chốt ${state.wins}).` : '');
  $('sCount').textContent = state.today.count;
  $('sTotal').textContent = `${state.today.total.toLocaleString('vi-VN')}k`;
  $('sGroups').textContent = state.groups.filter((g) => g.enabled).length;
  renderZalo();
  renderGroups();
  renderFilter();
  renderSettings();
}

const option = (ic, tone, name, note, value, onclick) => h('button', { type: 'button', className: 'option', onclick },
  h('span', { className: `square ${tone}` }, icon(ic)), h('span', { className: 'option-name' }, h('b', { textContent: name }), note && h('small', { className: 'muted', textContent: note })),
  value !== null && h('span', { className: 'option-value', textContent: value }), icon('chevron'));
const saveSettings = (patch) => api('/api/settings', patch);
function editNumber(key, title, name, max, min, hint, label) {
  const input = unit({ id: 'fieldInput', min, max, required: true, value: state.settings[key], ariaLabel: label || title }, name);
  input.firstChild.dataset.focus = '';
  openModal(title, [field(label, input, hint)], { save: () => saveSettings({ [key]: $('fieldInput').valueAsNumber }) });
}
function editReply() {
  const input = h('input', { id: 'fieldInput', maxLength: 200, required: true, value: state.settings.replyText });
  input.dataset.focus = '';
  openModal('Câu trả lời', [field('Bot gửi câu này', input)], { save: () => saveSettings({ replyText: input.value }) });
}
function openCommands() {
  const input = h('input', { className: 'mono', placeholder: '/trangthai', ariaLabel: 'Nhập lệnh', autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
  const note = h('p', { className: 'muted', textContent: 'Chọn một lệnh để xem cách dùng.' });
  const out = h('pre', { className: 'terminal', ariaLive: 'polite' });
  const run = async () => { const r = await showError(() => api('/api/command', { text: input.value })); if (r) out.textContent = r.output; };
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
  openModal('Lệnh', [
    h('div', { className: 'inline' }, input, button('Chạy', { className: 'btn primary', onclick: run })),
    h('div', { className: 'chips' }, ...state.commands.map(([c, d]) => h('button', { type: 'button', className: 'chip mono', textContent: c.split(' ')[0], onclick: () => { input.value = c.replace(/<.*>/, ''); note.textContent = `${c}: ${d}`; input.focus(); } }))),
    note, out,
  ]);
}
async function showError(fn) {
  $('modalError').textContent = '';
  try { return await fn(); } catch (e) { $('modalError').textContent = e.message; return null; }
}
function openZalo() {
  const z = state.zalo;
  const facts = [['Trạng thái', (CONN[z.status] || ['', z.status])[1]], ['Nick', z.account ? `${z.account.name} (UID ${z.account.uid})` : 'Chưa đăng nhập'], z.status === 'online' && z.rttMs !== null && ['Mạng tới Zalo', `${z.rttMs} ms`]].filter(Boolean);
  const needsLogin = ['logged_out', 'kicked', 'qr', 'scanned'].includes(z.status);
  openModal('Tài khoản Zalo', [h('dl', { className: 'facts' }, ...facts.flatMap(([k, v]) => [h('dt', { textContent: k }), h('dd', { textContent: v })]))], { foot: [
    z.hasSession && button('Đăng xuất Zalo', { className: 'btn danger', onclick: async () => { if (await ask('Đăng xuất Zalo khỏi bot?', 'Lần sau phải quét QR lại.', 'Đăng xuất')) { closeModal(); attempt(() => api('/api/zalo/logout', {}), 'Đã đăng xuất'); } } }, 'power'),
    needsLogin && button('Tới chỗ đăng nhập', { className: 'btn primary', onclick: () => { closeModal(); location.hash = 'live'; } }),
  ] });
}
function openPassword() {
  const input = (autocomplete, extra = {}) => h('input', { type: 'password', autocomplete, required: true, ...extra });
  const current = input('current-password');
  const next = input('new-password', { minLength: 8, maxLength: 200 });
  const again = input('new-password', { minLength: 8, maxLength: 200 });
  current.dataset.focus = '';
  openModal('Đổi mật khẩu web', [
    h('input', { type: 'text', autocomplete: 'username', value: state.username, hidden: true }),
    field('Mật khẩu hiện tại', current), field('Mật khẩu mới', next, 'Ít nhất 8 ký tự'), field('Nhập lại mật khẩu mới', again),
  ], {
    label: 'Đổi mật khẩu', done: 'Đã đổi mật khẩu. Thiết bị khác phải đăng nhập lại',
    save: async () => {
      const data = { current: current.value, next: next.value };
      if (next.value !== again.value) throw new Error('Hai lần nhập mật khẩu mới không giống nhau');
      for (const el of [current, next, again]) el.value = '';
      await api('/api/password', await seal(data));
    },
  });
}
function renderSettings() {
  const { settings: s, zalo: z } = state;
  $('replyOptions').replaceChildren(
    option('message', 'blue', 'Câu trả lời', null, s.replyText, editReply),
    h('label', { className: 'option' }, h('span', { className: 'square blue' }, icon('tag')), h('span', { className: 'option-name' }, h('b', { textContent: 'Gắn thẻ người đăng' }), h('small', { className: 'muted', textContent: `Gửi "@Tên ${s.replyText}"` })),
      toggle({ id: 'mention', checked: s.mention, onchange: (e) => attempt(() => saveSettings({ mention: e.target.checked })).then((r) => { if (!r) e.target.checked = !e.target.checked; }) })),
    option('power', 'blue', 'Tự tắt sau khi chốt', null, s.stopAfter ? `${s.stopAfter} lịch` : 'Không giới hạn', () => editNumber('stopAfter', 'Tự tắt sau khi chốt', 'lịch', 1000, 0, '0 là không giới hạn')),
    option('refresh', 'blue', 'Tin đăng lại y hệt', 'Cùng một người đăng', `1 lần / ${s.repeatMinutes} phút`, () => editNumber('repeatMinutes', 'Tin đăng lại y hệt', 'phút', 1440, 0, '', 'Cùng một người đăng y hệt thì chỉ OK một lần trong')),
    option('clock', 'blue', 'Bỏ qua tin cũ', 'Tin nhận bù khi mất mạng', `Quá ${s.maxAgeSec} giây`, () => editNumber('maxAgeSec', 'Bỏ qua tin cũ', 'giây', 600, 5, '', 'Bỏ qua tin cũ hơn')));
  $('otherOptions').replaceChildren(
    option('zap', 'green', 'Tốc độ phản hồi', null, `${s.displayMs} ms`, () => editNumber('displayMs', 'Tốc độ phản hồi', 'ms', 9999, 0)),
    option('terminal', '', 'Lệnh', 'Điều khiển bot bằng lệnh', null, openCommands),
    option('users', '', 'Tài khoản Zalo', null, z.account?.name || 'Chưa đăng nhập', openZalo),
    option('key', '', 'Đổi mật khẩu web', null, state.username, openPassword),
    option('power', 'red', 'Đăng xuất web', null, null, async () => { if (await ask('Đăng xuất khỏi web?', 'Bot vẫn chạy bình thường.', 'Đăng xuất') && await attempt(() => api('/api/logout', {}))) showLogin(); }));
}

const flat = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();
function renderGroups() {
  const q = flat($('groupSearch').value.trim());
  const on = state.groups.filter((g) => g.enabled);
  const list = (groupShow === 'on' ? on : state.groups).filter((g) => flat(g.name).includes(q)).sort((a, b) => b.enabled - a.enabled || a.name.localeCompare(b.name, 'vi'));
  press('groups', groupShow);
  $('gAll').textContent = state.groups.length;
  $('gOn').textContent = on.length;
  $('groups').className = list.length ? 'cols' : '';
  $('groups').replaceChildren(...(list.length ? list.map((g) => h('label', { className: 'group' },
    h('span', { className: 'group-name' }, h('b', { textContent: g.name }), h('small', { className: 'muted', textContent: `${g.members} thành viên` })),
    toggle({ checked: g.enabled, onchange: (e) => attempt(() => api('/api/groups', { id: g.id, enabled: e.target.checked })).then((r) => { if (!r) e.target.checked = !e.target.checked; }) }))) : [empty(state.groups.length ? (q ? 'Không có nhóm nào khớp.' : 'Chưa bật nhóm nào.') : 'Đăng nhập Zalo để tải danh sách nhóm.')]));
}

const LISTS = [
  ['HL', 'Đầu Hạ Long', 'Địa danh phía Hạ Long, Quảng Yên', 'blue', 'tag'],
  ['HN', 'Đầu Hà Nội', 'Địa danh phía Hà Nội', 'blue', 'tag'],
  ['guests', 'Số khách ghép', 'Tin phải có ít nhất một từ', 'green', 'check'],
  ['banned', 'Từ cấm', 'Tin có một từ là bỏ qua', 'red', 'ban'],
];
const PRICES = [['one', '1 khách'], ['two', '2 khách'], ['row', 'Bao hàng ghế']];
const CITY = { HL: 'Hạ Long', HN: 'Hà Nội' };
const listOf = (f, k) => f.places[k] || f[k];
const priceText = ({ min, max }) => (max === null ? `từ ${min}k` : `${min}–${max}k`);
const hoursText = (r) => (r.hourFrom === '00:00' && r.hourTo === '23:59' ? 'Cả ngày' : `${r.hourFrom}–${r.hourTo}`);
async function saveFilter(change) {
  const f = structuredClone(state.filter);
  change(f);
  const r = await api('/api/filter', f);
  state.filter = r.filter;
  renderFilter();
  return r;
}
function renderFilter() {
  const f = state.filter;
  $('routes').replaceChildren(...f.routes.map((r, i) => h('div', { className: `card route ${r.enabled ? '' : 'off'}` },
    h('div', { className: 'route-head' },
      h('div', {}, h('h2', { textContent: `${CITY[r.from]} → ${CITY[r.to]}` }), h('small', { className: 'muted', textContent: r.enabled ? `Giờ nhận: ${hoursText(r)}` : 'Đang tắt, không nhận chiều này' })),
      button('Sửa', { className: 'btn small', ariaLabel: `Sửa giá và giờ ${CITY[r.from]} đi ${CITY[r.to]}`, onclick: () => editRoute(i) }, 'pencil'),
      toggle({ checked: r.enabled, ariaLabel: `Nhận chiều ${CITY[r.from]} đi ${CITY[r.to]}`, onchange: (e) => attempt(() => saveFilter((d) => { d.routes[i].enabled = e.target.checked; })).then((ok) => { if (!ok) e.target.checked = !e.target.checked; }) })),
    h('div', { className: 'price-cells' }, ...PRICES.map(([k, name]) => h('div', {}, h('small', { className: 'muted', textContent: name }), h('b', { textContent: priceText(r.prices[k]) })))))));
  $('lists').replaceChildren(...LISTS.map((l) => option(l[4], l[3], l[1], l[2], `${listOf(f, l[0]).length} từ`, () => editWords(l))));
  $('conflicts').hidden = !state.conflicts.length;
  $('conflicts').textContent = `${state.conflicts.length} từ nằm ở hai danh sách. Bấm để xem`;
}
function editRoute(i) {
  const r = state.filter.routes[i];
  const inputs = Object.fromEntries(PRICES.map(([k, name]) => [k, ['min', 'max'].map((end) => unit({ min: 0, max: 100000, required: end === 'min', value: r.prices[k][end] ?? '', placeholder: end === 'max' ? 'Tuỳ ý' : '', ariaLabel: `${name}, giá ${end === 'min' ? 'từ' : 'đến'}` }, 'k'))]));
  const from = h('input', { type: 'time', required: true, value: r.hourFrom });
  const to = h('input', { type: 'time', required: true, value: r.hourTo });
  openModal(`${CITY[r.from]} → ${CITY[r.to]}`, [
    h('div', { className: 'prices' }, h('b', { textContent: 'Giá' }), h('small', { className: 'muted', textContent: 'Từ' }), h('small', { className: 'muted', textContent: 'Đến' }),
      ...PRICES.flatMap(([k, name]) => [h('span', { className: 'price-name', textContent: name }), ...inputs[k]])),
    h('small', { className: 'muted', textContent: 'Bỏ trống ô "Đến" là không giới hạn.' }),
    h('div', { className: 'fields' }, field('Nhận từ giờ', from), field('Đến giờ', to)),
  ], {
    save: () => saveFilter((f) => {
      const number = (el) => (el.firstChild.value === '' ? null : el.firstChild.valueAsNumber);
      Object.assign(f.routes[i], { prices: Object.fromEntries(PRICES.map(([k]) => [k, { min: number(inputs[k][0]), max: number(inputs[k][1]) }])), hourFrom: from.value, hourTo: to.value });
    }),
  });
}
function editWords([key, name, note]) {
  const same = (a, b) => flat(a).trim() === flat(b).trim();
  const original = listOf(state.filter, key);
  const added = [];
  const removed = new Set();
  const current = () => [...added, ...original.filter((w) => !removed.has(w))];
  const input = h('input', { placeholder: 'Tìm hoặc thêm từ', ariaLabel: 'Tìm hoặc thêm từ', autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
  const chips = h('div', { className: 'chips words' });
  const count = h('small', { className: 'muted' });
  const draw = () => {
    const q = flat(input.value.trim());
    const words = current();
    const list = words.filter((w) => flat(w).includes(q));
    count.textContent = q ? `${list.length} trên ${words.length} từ khớp` : `${words.length} từ. Bấm vào từ để xoá`;
    chips.replaceChildren(...list.map((w) => h('button', { type: 'button', className: 'chip', ariaLabel: `Xoá từ ${w}`, onclick: () => { added.includes(w) ? added.splice(added.indexOf(w), 1) : removed.add(w); draw(); } }, w, icon('x'))));
  };
  const add = () => {
    for (const w of input.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)) {
      if (current().some((x) => same(x, w))) continue;
      const back = [...removed].find((x) => same(x, w));
      if (back) removed.delete(back); else added.unshift(w);
    }
    input.value = '';
    $('modalError').textContent = '';
    draw();
    input.focus();
  };
  input.oninput = draw;
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  draw();
  openModal(name, [
    h('p', { className: 'muted', textContent: `${note}. Có dấu hay không đều được, thêm nhiều từ thì cách nhau bằng dấu phẩy.` }),
    h('div', { className: 'inline' }, input, button('Thêm', { onclick: add }, 'plus')), count, chips,
  ], {
    save: () => {
      const left = input.value.trim();
      if (left && ![...current(), ...removed].some((w) => flat(w).includes(flat(left)))) throw new Error(`"${left}" chưa được thêm. Bấm Thêm hoặc xoá chữ trong ô.`);
      return saveFilter((f) => {
        const words = [...listOf(f, key).filter((w) => !removed.has(w)), ...added];
        if (f.places[key]) f.places[key] = words; else f[key] = words;
      });
    },
  });
}
$('conflicts').onclick = () => openModal('Từ nằm ở hai danh sách', [
  h('p', { className: 'muted', textContent: 'Nên giữ mỗi từ ở một danh sách để bot không hiểu nhầm.' }),
  h('dl', { className: 'facts' }, ...state.conflicts.flatMap((c) => [h('dt', { textContent: c.term }), h('dd', { textContent: c.lists.join(', ') })])),
]);
$('resetFilter').onclick = async () => {
  if (!await ask('Về bộ lọc gốc?', 'Mọi giá, giờ và từ bạn đã sửa sẽ mất.', 'Về bộ lọc gốc')) return;
  const r = await attempt(() => api('/api/filter/reset', {}), 'Đã về bộ lọc gốc');
  if (r) { state.filter = r.filter; renderFilter(); }
};
$('openTest').onclick = () => {
  const text = h('textarea', { rows: 3, ariaLabel: 'Tin cần thử', placeholder: '15h 1k hà tu --> tt hn 450k' });
  const out = h('pre', { className: 'result', ariaLive: 'polite' });
  text.dataset.focus = '';
  openModal('Thử một tin', [h('p', { className: 'muted', textContent: 'Dán tin trong nhóm để xem bot có nhận không.' }), text, out], { foot: [
    button('Kiểm tra', { className: 'btn primary', onclick: async () => { const r = await showError(() => api('/api/test', { text: text.value })); if (r) out.textContent = r.output; } }, 'search'),
  ] });
};

for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => attempt(() => api('/api/settings', { mode: b.dataset.mode }));
for (const b of document.querySelectorAll('[data-show]')) b.onclick = () => { feedShow = b.dataset.show; localStorage.setItem('feedShow', feedShow); feedLimit = PAGE; renderFeed(); };
for (const b of document.querySelectorAll('[data-groups]')) b.onclick = () => { groupShow = b.dataset.groups; localStorage.setItem('groupShow', groupShow); renderGroups(); };
$('feedMore').onclick = () => { feedLimit += PAGE; renderFeed(); };
$('openGroups').onclick = () => { location.hash = 'groups'; };
$('conn').onclick = () => { if (state) openZalo(); };
$('groupSearch').oninput = renderGroups;
$('refreshGroups').onclick = async () => {
  const loading = (on) => { $('refreshGroups').disabled = on; $('refreshGroups').classList.toggle('loading', on); $('groups').setAttribute('aria-busy', on); };
  loading(true);
  await attempt(async () => { await api('/api/groups/refresh', {}); await load(); toast(`Đã tải lại, có ${state.groups.length} nhóm`); });
  loading(false);
};
const clearAll = (scope, title, text) => async () => {
  if (!await ask(title, text, 'Xoá')) return;
  const r = await attempt(() => api('/api/clear', { scope }));
  if (r) toast(`Đã xoá ${r.removed} mục`);
};
$('clearFeed').onclick = clearAll('feed', 'Xoá mọi tin chưa chốt?', 'Lịch đã chốt vẫn giữ lại.');
$('clearHistory').onclick = clearAll('history', 'Xoá toàn bộ lịch sử?', 'Số liệu hôm nay cũng về 0. Không khôi phục được.');
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => { historyView = b.dataset.view; localStorage.setItem('historyView', historyView); showHistory(); };
for (const b of document.querySelectorAll('[data-log]')) b.onclick = () => { logShow = b.dataset.log; localStorage.setItem('logShow', logShow); loadLog(); };
$('reloadLog').onclick = () => loadLog();
$('logMore').onclick = () => loadLog(logItems.length);
$('clearLog').onclick = async () => {
  if (await ask('Xoá toàn bộ nhật ký?', 'Sẽ không còn dữ liệu để phân tích. Lịch đã OK vẫn giữ.', 'Xoá') && await attempt(() => api('/api/log/clear', {}), 'Đã xoá nhật ký')) loadLog();
};
$('more').onclick = async () => { historyLimit += PAGE; if (historyLimit > shown.length && shown.length < historyTotal) await loadHistory(shown.length); else renderHistory(); };

const TABS = { live: 'Chốt kèo', history: 'Lịch sử', filter: 'Bộ lọc', groups: 'Nhóm', settings: 'Cài đặt' };
function showTab(name) {
  $('title').textContent = TABS[name];
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== `tab-${name}`;
  for (const b of document.querySelectorAll('nav button')) b.dataset.tab === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  scrollTo(0, 0);
  if (name === 'history') showHistory();
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => { location.hash = b.dataset.tab; };
const fromHash = () => showTab(Object.hasOwn(TABS, location.hash.slice(1)) ? location.hash.slice(1) : 'live');
addEventListener('hashchange', fromHash);

let events;
function showLogin() {
  events?.close();
  closeModal();
  if ($('ask').open) $('ask').close();
  $('app').hidden = true;
  $('login').hidden = false;
  if (matchMedia('(pointer: fine)').matches) $($('user').value ? 'pw' : 'user').focus();
}
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const credentials = { username: $('user').value, password: $('pw').value };
  const busy = (on) => { $('loginButton').disabled = on; $('loginButton').textContent = on ? 'Đang đăng nhập…' : 'Đăng nhập'; };
  $('pw').value = '';
  $('loginError').textContent = '';
  busy(true);
  try { await api('/api/login', await seal(credentials)); await start(); } catch (err) { $('loginError').textContent = err.message; $('pw').focus(); }
  busy(false);
};
async function load() {
  const { feed: f, ...s } = await api('/api/state');
  state = s;
  feed = f;
  $('login').hidden = true;
  $('app').hidden = false;
  render();
  renderFeed();
}
async function start() {
  try { await load(); } catch (e) { if ($('login').hidden) { toast(e.message); setTimeout(start, 3000); } return; }
  fromHash();
  events?.close();
  events = new EventSource('/api/events');
  let first = true;
  events.onopen = () => { if (!first) load().catch(() => {}); first = false; };
  events.onerror = () => setBadge(['red', 'Mất kết nối với bot']);
  events.addEventListener('state', (e) => { state = JSON.parse(e.data); render(); });
  events.addEventListener('deleted', () => { load().catch(() => {}); if (!$('tab-history').hidden) loadHistory(); });
  events.addEventListener('feed', (e) => { const i = JSON.parse(e.data); feed = [i, ...feed.filter((f) => f.id !== i.id)].slice(0, 200); renderFeed(); });
  events.addEventListener('history', (e) => { shown = [JSON.parse(e.data), ...shown]; historyTotal++; if (!$('tab-history').hidden) renderHistory(); });
}
start();
