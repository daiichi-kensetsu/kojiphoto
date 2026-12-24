'use strict';
/* 画面の部品：お知らせ、下から出る小窓（シート）、確認や入力の小窓、進み具合 */

let toastTimer = null;
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
let bigLabelTimer = null;
function bigLabel(text) {
  const b = $('#bigLabel');
  b.textContent = text;
  b.classList.add('show');
  clearTimeout(bigLabelTimer);
  bigLabelTimer = setTimeout(() => b.classList.remove('show'), 1100);
  if (navigator.vibrate) { try { navigator.vibrate(20); } catch (e) { /* 無視 */ } }
}
function openSheet({ title, body, footer = [], onClose, wide }) {
  let ov;
  const close = () => (onClose ? onClose() : closeSheet(ov));
  const panel = el('div', { class: 'sheet-panel' + (wide ? ' wide' : '') },
    el('div', { class: 'sheet-head' }, el('h2', {}, title), el('button', { class: 'icon-btn', type: 'button', 'aria-label': '閉じる', onclick: close }, '✕')),
    el('div', { class: 'sheet-body' }, body),
    footer.length ? el('div', { class: 'sheet-foot' }, footer) : null);
  ov = el('div', { class: 'overlay' }, panel);
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  document.body.append(ov);
  S.sheets.push(ov);
  return ov;
}
function closeSheet(ov) {
  if (!ov) return;
  ov.remove();
  S.sheets = S.sheets.filter(s => s !== ov);
}

/* 答えを待つ小窓。make(fin) で中身を作り、fin(値) で閉じて答えを返す。外側を押す・✕ は null */
function askSheet(make) {
  return new Promise(resolve => {
    let done = false, sh = null;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    sh = openSheet({ onClose: () => fin(null), ...make(fin) });
  });
}
const sheetBtn = (label, onclick, cls = '') => el('button', { class: 'btn ' + cls, type: 'button', onclick }, label);
const ask = (title, message, buttons) => askSheet(fin => ({
  title, body: el('p', { class: 'dialog-msg' }, message),
  footer: buttons.map(b => sheetBtn(b.label, () => fin(b.value), b.cls)),
}));
const alertDlg = (title, msg) => ask(title, msg, [{ label: 'OK', value: true, cls: 'primary' }]);
const confirmDlg = (title, msg, ok = 'OK', cls = 'primary') =>
  ask(title, msg, [{ label: 'キャンセル', value: false }, { label: ok, value: true, cls }]).then(v => !!v);
function inputDlg(title, value = '') {
  return askSheet(fin => {
    const inp = el('input', { class: 'input', type: 'text' });
    inp.value = value;
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') fin(inp.value); });
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
    return { title, body: inp, footer: [sheetBtn('キャンセル', () => fin(null)), sheetBtn('決定', () => fin(inp.value), 'primary')] };
  });
}
function openProgress(title) {
  const txt = el('p', { class: 'dialog-msg' }, '準備中…');
  const inner = el('div', { class: 'progress-in' });
  const sh = openSheet({ title, body: el('div', {}, txt, el('div', { class: 'progress' }, inner)), onClose: () => toast('終わるまでお待ちください') });
  return { set(msg, done, total) { txt.textContent = msg; inner.style.width = (total ? done / total * 100 : 0) + '%'; }, close: () => closeSheet(sh) };
}
function field(label, input) {
  return el('label', { class: 'form-field' }, el('span', { class: 'ff-label' }, label), input);
}
const fieldRow = (label, val, empty, onclick) => el('button', { class: 'field-row', type: 'button', onclick },
  el('span', { class: 'f-label' }, label), el('span', { class: 'f-value' + (val ? '' : ' empty') }, val || empty), el('span', { class: 'f-arrow' }, '›'));
function menuBtn(label, sub, fn) {
  return el('button', { class: 'menu-btn', type: 'button', onclick: fn },
    el('span', { class: 'mb-main' }, label), el('span', { class: 'mb-sub' }, sub), el('span', { class: 'f-arrow' }, '›'));
}
function stat(label, num, cls) {
  return el('div', { class: 'stat ' + (cls || '') }, el('div', { class: 'st-label' }, label), el('div', { class: 'st-num' }, num));
}
function emptyCard(msg, btnLabel, fn) {
  return el('div', { class: 'card' }, el('p', { class: 'empty-msg' }, msg),
    btnLabel ? el('button', { class: 'btn primary big', type: 'button', onclick: fn }, btnLabel) : null);
}
function pickFile(accept) {
  return new Promise(resolve => {
    const i = el('input', { type: 'file', accept });
    i.style.display = 'none';
    document.body.append(i);
    i.addEventListener('change', () => { resolve(i.files[0] || null); i.remove(); });
    i.addEventListener('cancel', () => { resolve(null); i.remove(); });
    i.click();
  });
}
function downloadBlob(blob, name) {
  const u = URL.createObjectURL(blob);
  const a = el('a', { href: u, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
async function shareOrDownload(file) {
  if (navigator.canShare && navigator.share) {
    let ok = false;
    try { ok = navigator.canShare({ files: [file] }); } catch (e) { ok = false; }
    if (ok) {
      try { await navigator.share({ files: [file], title: file.name }); return 'shared'; }
      catch (e) { if (e.name === 'AbortError') return null; }
    }
  }
  downloadBlob(file, file.name);
  return 'downloaded';
}
function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}
function canvasToBlob(c, type, q) {
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('画像を作れませんでした'))), type, q));
}
