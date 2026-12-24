'use strict';
/* =========================================================
   工事写真 v011 — 黒板付き撮影 PWA（外部ライブラリなし）
   データはこの端末のブラウザ内（IndexedDB）に保存する。
   v002：黒板セット（左右スワイプで切替）・測点送り（上下スワイプ）・撮影直後の取り消し
   v003：横向き撮影・4:3固定・Googleドライブ自動バックアップ（GAS経由）
   v004：撮影後の黒板の修正（撮影時と同じ位置に描き直す）
   v005：縦向きでも撮影（写真は横長4:3のまま）・黒板は右下に固定・黒板の候補と黒板セットを工事ごとに持つ
   v006：黒板の大きさを「中・小」から選べる（端末ごと。最初は中）
   v007：ZIPの取り込み（複数の端末の写真を1つの工事にまとめる）・写真の整理（写真帳の選択・並べ替え・工種などの一括変更）
   v008：ドライブから写真を取り込む（スマホ→ドライブ→パソコンの一方通行。送信済みの写真の黒板は、パソコンで直す）。ZIPの取り込みはやめた
   v009：パソコンで直した内容（黒板の文字・写真帳に使わない・並び順・削除）をドライブに記録し、どのパソコンでも続きができる
   v010：写真を7つの分類（着手前・完成／施工状況／安全管理…）の順に自動で並べる。ドライブに記録済みの写真は「未書き出し」に数えない
   v011：写真帳（PDF・Excel）を作る。着手前と完成は左右に並べる
   ========================================================= */

const APP_VERSION = 'v011';
// 黒板は写真の右下の隅に固定（v005）。幅は写真の幅に対する割合、高さはその3/4
// v006：大きさは端末ごとに「中（33%）」「小（27%）」から選ぶ。v005までは40%
const BOARD_SIZES = { mid: { w: 0.33, label: '中' }, small: { w: 0.27, label: '小' } };
const BOARD_SIZE_DEFAULT = 'mid';
const BOARD_MARGIN = 0.012;
function boardW() { return (BOARD_SIZES[S.boardSize] || BOARD_SIZES[BOARD_SIZE_DEFAULT]).w; }
function fixedBoardPos() {
  const bw = boardW();
  const hf = bw * 0.75 * (4 / 3); // 写真の高さに対する黒板の高さの割合（写真は4:3）
  return { x: 1 - bw - BOARD_MARGIN, y: 1 - hf - BOARD_MARGIN * (4 / 3), w: bw };
}
async function setBoardSize(key) {
  if (!BOARD_SIZES[key]) return;
  S.boardSize = key;
  await kvSet('boardSize', key);
  S.boardPos = fixedBoardPos();
  layoutStage();
  renderBoardPreview();
}
const ASPECT = 4 / 3;              // 写真の比率（横:縦）
const SYNC_DELAY_AFTER_SHOT = 8000; // 撮影後、取り消しの猶予（6秒）が過ぎてから送る
const SYNC_INTERVAL = 120000;       // 2分ごとに未送信を確認
const PRESET_KEYS = ['kousyu', 'syubetsu', 'saibetsu', 'contractor', 'note']; // 黒板セットに含める項目（測点は別に送る）
const BOARD_RATIO = 0.75;   // 黒板の 高さ / 幅
const OUT_LONG = 1600;      // 保存画像の長辺(px)
const THUMB_LONG = 320;     // サムネイルの長辺(px)
const JPEG_Q = 0.88;
const WARN_DAYS = 3;        // 未書き出しの警告を出す日数
const FIELD_LABELS = { kousyu: '工種', syubetsu: '種別', saibetsu: '細別', sokuten: '測点', contractor: '施工者', note: '備考' };
const LEVEL_NAMES = ['工種', '種別', '細別'];
const HEADER_WORDS = ['工種', '種別', '細別', '測点', '施工者', '備考', '名前', '値', '項目'];

const S = {
  db: null, projects: [], photos: [], currentId: null,
  masters: null, board: null, boardPos: null, lastExportAt: 0,
  view: 'camera', stream: null, camStarting: false, torch: false,
  mode: 'live', still: null, stillUrl: null, stillDate: null,
  busy: false, sheets: [], thumbCache: new Map(), photoFilter: '',
  presets: [], presetIdx: -1, autoNext: false,
  dropped: [], gasOld: false, // ドライブ取り込み（v008）：取り込み後に削除した写真のid／GASが古い版か
  shareChain: Promise.resolve(), shareTimer: null, shareErr: '', later: new Set(), // 直した内容の共有（v009）
  organize: false, sel: new Set(), drag: null, // 写真の整理（v007）
  backup: { url: '', key: '', enabled: false }, settingsDirty: false, syncing: false, syncTimer: null,
  syncState: { text: '未設定', cls: '', detail: '' }, lastSyncAt: 0,
};

/* ---------------- 小物 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}
const pad = (n, l = 2) => String(n).padStart(l, '0');
const fmtDate = d => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
const fmtDateTime = d => `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function fmtSize(b) {
  if (b == null) return '不明';
  if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + ' KB';
  if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
  return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}
let toastTimer = null;
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ---------------- データベース（IndexedDB） ---------------- */
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('kojiphoto', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) {
        const s = db.createObjectStore('photos', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('別のタブでこのアプリが開かれています。閉じてから開き直してください。'));
  });
}
function txRun(stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = S.db.transaction(stores, mode);
    let out;
    const r = fn(tx);
    if (r && typeof r === 'object' && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存が中断されました（容量不足の可能性があります）'));
  });
}
const dbGet = (store, key) => txRun(store, 'readonly', tx => tx.objectStore(store).get(key));
const dbAll = store => txRun(store, 'readonly', tx => tx.objectStore(store).getAll());
const dbPut = (store, val, key) => txRun(store, 'readwrite', tx => key === undefined ? tx.objectStore(store).put(val) : tx.objectStore(store).put(val, key));
const kvGet = k => dbGet('kv', k);
const kvSet = (k, v) => dbPut('kv', v, k);

/* ---------------- 初期データ ---------------- */
function defaultMasters() {
  const t = (name, ...children) => ({ name, children: children.map(c => typeof c === 'string' ? { name: c, children: [] } : c) });
  return {
    kousyu: [
      t('着工前・完成', '着工前', '完成'),
      t('道路土工', t('掘削工', '掘削', '運搬'), t('路体盛土工', '盛土', '締固め'), '路床盛土工'),
      t('舗装工', '舗装準備工', t('アスファルト舗装工', '下層路盤工', '上層路盤工', '表層工')),
      t('排水構造物工', '側溝工', '集水桝工', '管渠工'),
      t('構造物撤去工', '構造物取壊し工', '運搬処理工'),
      t('仮設工', '交通管理工', '仮囲い'),
      t('安全管理', '安全訓練', 'KY活動'),
    ],
    sokuten: ['No.0', 'No.1', 'No.2', 'No.3', 'No.4', 'No.5'],
    contractor: [],
    note: ['着工前', '施工中', '完成', '出来形確認', '品質確認', '材料検収'],
  };
}
const emptyBoard = () => ({ kousyu: '', syubetsu: '', saibetsu: '', sokuten: '', contractor: '', note: '' });
function normalizeTree(arr, depth = 0) {
  return (Array.isArray(arr) ? arr : [])
    .filter(n => n && n.name)
    .map(n => ({ name: String(n.name), children: depth < 2 ? normalizeTree(n.children, depth + 1) : [] }));
}
function normalizeMasters(m) {
  m = m || {};
  const list = a => (Array.isArray(a) ? a : []).map(String).filter(Boolean);
  return { kousyu: normalizeTree(m.kousyu), sokuten: list(m.sokuten), contractor: list(m.contractor), note: list(m.note) };
}
function findNode(tree, names) {
  let arr = tree, node = null;
  for (const n of names) {
    node = (arr || []).find(x => x.name === n);
    if (!node) return null;
    arr = node.children;
  }
  return node;
}
const countNodes = arr => (arr || []).reduce((s, n) => s + 1 + countNodes(n.children), 0);
async function saveMasters() {
  await kvSet('masters', S.masters);
  const p = currentProject();
  if (p) { p.masters = S.masters; await dbPut('projects', p); } // 工事ごとに持つ（v005）
  renderBoardPreview(); renderCamBars(); markSettingsDirty();
}
async function saveBoard() { await kvSet('board', S.board); }
const currentProject = () => S.projects.find(p => p.id === S.currentId) || null;

/* ---------------- 工事ごとの黒板（v005） ----------------
   黒板の候補（工種・種別・細別、測点、施工者、備考）と黒板セットは、工事の記録（projects）の中に持つ。
   S.masters / S.presets は「今選んでいる工事」のものを指す。工事がないときだけ、端末共通（kv）を使う。 */
const emptyMasters = () => ({ kousyu: [], sokuten: [], contractor: [], note: [] });
const clone = o => JSON.parse(JSON.stringify(o));
function loadProjectBoard() {
  const p = currentProject();
  if (!p || !p.masters) return;
  S.masters = normalizeMasters(p.masters);
  S.presets = normalizePresets(p.presets);
  S.presetIdx = typeof p.presetIdx === 'number' && p.presetIdx < S.presets.length ? p.presetIdx : -1;
}
// v004以前の端末共通の候補を、すべての工事に写す（BL）。元の共通データは消さずに残し、ドライブにも控えを送る
async function migrateToProjectBoards() {
  const todo = S.projects.filter(p => !p.masters);
  if (!todo.length) return false;
  await kvSet('preMigration', { sent: false, data: {
    app: 'kojiphoto', type: 'settings', version: 1, appVersion: 'v004', exportedAt: new Date().toISOString(),
    masters: S.masters, presets: S.presets,
    projects: S.projects.map(p => ({ id: p.id, name: p.name, place: p.place, contractor: p.contractor, createdAt: p.createdAt })),
  } });
  for (const p of todo) {
    p.masters = clone(S.masters);
    p.presets = clone(S.presets);
    p.presetIdx = S.presetIdx;
    await dbPut('projects', p);
  }
  return true;
}

/* ---------------- 起動 ---------------- */
async function init() {
  try {
    S.db = await openDB();
  } catch (e) {
    document.body.innerHTML = '<p style="padding:20px;font-size:18px">データを開けません：' + (e.message || e) + '</p>';
    return;
  }
  const m = await kvGet('masters');
  S.masters = m ? normalizeMasters(m) : defaultMasters();
  if (!m) await kvSet('masters', S.masters);
  S.board = Object.assign(emptyBoard(), (await kvGet('board')) || {});
  const bs = await kvGet('boardSize');
  S.boardSize = BOARD_SIZES[bs] ? bs : BOARD_SIZE_DEFAULT;
  S.boardPos = fixedBoardPos();
  S.lastExportAt = (await kvGet('lastExportAt')) || 0;
  S.presets = normalizePresets(await kvGet('presets'));
  const pi = await kvGet('presetIdx');
  S.presetIdx = typeof pi === 'number' && pi < S.presets.length ? pi : -1;
  S.autoNext = !!(await kvGet('autoNext'));
  S.backup = Object.assign({ url: '', key: '', enabled: false }, (await kvGet('backup')) || {});
  S.settingsDirty = !!(await kvGet('settingsDirty'));
  S.lastSyncAt = (await kvGet('lastSyncAt')) || 0;
  S.dropped = (await kvGet('dropped')) || [];
  S.deviceName = await kvGet('deviceName');
  if (!S.deviceName) {
    S.deviceName = '端末' + Math.random().toString(36).slice(2, 5).toUpperCase();
    await kvSet('deviceName', S.deviceName);
  }
  S.projects = (await dbAll('projects')).sort((a, b) => a.createdAt - b.createdAt);
  S.photos = await dbAll('photos');
  S.currentId = await kvGet('currentId');
  if (!currentProject()) S.currentId = S.projects[0] ? S.projects[0].id : null;
  const migrated = await migrateToProjectBoards();
  loadProjectBoard();

  bindUI();
  renderTop();
  showView('camera');
  const linked = await handleSetupLink();
  if (!S.projects.length && !linked) openProjectEditor(null, true);
  if (migrated) markSettingsDirty();
  startSyncLoop();
  startShareLoop();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

function bindUI() {
  document.querySelectorAll('#tabbar .tab').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));
  $('#projectBtn').addEventListener('click', openProjectPicker);
  $('#pendingBtn').addEventListener('click', () => showView('export'));
  $('#backupBtn').addEventListener('click', () => showView('settings'));
  $('#warnBanner').addEventListener('click', () => showView(backupReady() ? 'settings' : 'export'));
  $('#shutterBtn').addEventListener('click', capture);
  $('#editBoardBtn').addEventListener('click', openBoardEditor);
  $('#lastThumbBtn').addEventListener('click', () => showView('photos'));
  $('#fileCamBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', onFileChosen);
  $('#stillCancel').addEventListener('click', exitStill);
  $('#torchBtn').addEventListener('click', toggleTorch);
  $('#video').addEventListener('loadedmetadata', layoutStage);
  $('#video').addEventListener('resize', layoutStage);
  window.addEventListener('resize', layoutStage);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if (S.view === 'camera') startCamera();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => layoutStage()).observe($('#camStage'));
  setupBoardDrag();
  setupStageSwipe();
  $('#presetPrev').addEventListener('click', () => stepPreset(-1));
  $('#presetNext').addEventListener('click', () => stepPreset(1));
  $('#presetMain').addEventListener('click', openPresetPicker);
  $('#sokuPrev').addEventListener('click', () => stepSokuten(-1));
  $('#sokuNext').addEventListener('click', () => stepSokuten(1));
  $('#sokuMain').addEventListener('click', () => pickField('sokuten'));
  const an = $('#autoNext');
  an.checked = S.autoNext;
  an.addEventListener('change', async () => {
    S.autoNext = an.checked;
    await kvSet('autoNext', S.autoNext);
    toast(S.autoNext ? '撮影するたびに次の測点へ進みます' : '測点は自動で進みません');
  });
  $('#undoBtn').addEventListener('click', () => { if (S.undo) S.undo(); });
  renderCamBars();
}

/* ---------------- 黒板セット・測点送り（v002） ---------------- */
function normalizePresets(arr) {
  return (Array.isArray(arr) ? arr : []).filter(p => p && p.name).map(p => ({
    id: p.id || uid(), name: String(p.name),
    board: Object.fromEntries(PRESET_KEYS.map(k => [k, String((p.board && p.board[k]) || '')])),
  }));
}
function autoPresetName(b) {
  return [b.kousyu, b.saibetsu || b.syubetsu, b.note].filter(Boolean).join('・') || '（空の黒板）';
}
// 備考が空の黒板セットは、備考（撮影内容）を問わない。備考は撮るたびに選ぶため（v005）
const presetMatches = p => !!p && PRESET_KEYS.every(k => (k === 'note' && !p.board.note) || (p.board[k] || '') === (S.board[k] || ''));
function currentPresetIndex() {
  if (presetMatches(S.presets[S.presetIdx])) return S.presetIdx;
  return S.presets.findIndex(presetMatches);
}
async function savePresets() {
  await kvSet('presets', S.presets);
  await kvSet('presetIdx', S.presetIdx);
  const p = currentProject();
  if (p) { p.presets = S.presets; p.presetIdx = S.presetIdx; await dbPut('projects', p); } // 工事ごとに持つ（v005）
  markSettingsDirty();
}
function renderCamBars() {
  if (!S.board) return;
  const n = S.presets.length;
  const ci = currentPresetIndex();
  const pt = $('#presetText');
  if (!n) { pt.textContent = '未登録（タップして登録）'; pt.classList.add('off'); }
  else if (ci < 0) { pt.textContent = 'セット外（手入力）'; pt.classList.add('off'); }
  else { pt.textContent = `${ci + 1}/${n}　${S.presets[ci].name}`; pt.classList.remove('off'); }
  $('#presetPrev').disabled = n === 0;
  $('#presetNext').disabled = n === 0;
  const st = $('#sokuText');
  st.textContent = S.board.sokuten || '未選択（タップして選ぶ）';
  st.classList.toggle('off', !S.board.sokuten);
  const sn = S.masters.sokuten.length === 0;
  $('#sokuPrev').disabled = sn;
  $('#sokuNext').disabled = sn;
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
async function applyPreset(i) {
  const n = S.presets.length;
  if (!n) return;
  i = ((i % n) + n) % n;
  S.presetIdx = i;
  const p = S.presets[i];
  PRESET_KEYS.forEach(k => { if (k === 'note' && !p.board.note) return; S.board[k] = p.board[k] || ''; }); // 備考が空のセットは今の備考を残す
  await saveBoard();
  await kvSet('presetIdx', i);
  const cp = currentProject();
  if (cp) { cp.presetIdx = i; await dbPut('projects', cp); }
  renderBoardPreview();
  renderCamBars();
  bigLabel(`黒板セット ${i + 1}/${n}\n${p.name}`);
}
function stepPreset(d) {
  if (!S.presets.length) { openPresetPicker(); return; }
  const ci = currentPresetIndex();
  applyPreset(ci < 0 ? (d > 0 ? 0 : -1) : ci + d);
}
async function stepSokuten(d, quiet = false) {
  const list = S.masters.sokuten;
  if (!list.length) { if (!quiet) toast('測点の候補がありません。「設定」→「測点」で登録してください', 3200); return false; }
  let i = list.indexOf(S.board.sokuten);
  if (i < 0) i = d > 0 ? 0 : list.length - 1;
  else {
    i += d;
    if (i < 0 || i >= list.length) { if (!quiet) bigLabel(d > 0 ? '最後の測点です' : '最初の測点です'); return false; }
  }
  S.board.sokuten = list[i];
  await saveBoard();
  renderBoardPreview();
  renderCamBars();
  if (!quiet) bigLabel('測点\n' + list[i]);
  return true;
}
/* 黒板の外を左右／上下にスワイプして切り替える */
function setupStageSwipe() {
  const st = $('#camStage');
  let s = null;
  st.addEventListener('pointerdown', e => {
    if (e.target.closest('#boardBox, button, .undo-card, .still-bar')) return;
    s = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  st.addEventListener('pointerup', e => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    s = null;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if (ax > 50 && ax > ay * 1.3) stepPreset(dx < 0 ? 1 : -1);      // 左へ払う＝次
    else if (ay > 50 && ay > ax * 1.3) stepSokuten(dy < 0 ? 1 : -1); // 上へ払う＝次
  });
  st.addEventListener('pointercancel', () => { s = null; });
}
function openPresetPicker() {
  let sh = null;
  const body = el('div', {});
  body.append(el('div', { class: 'preset-tools' },
    el('button', { class: 'btn primary', type: 'button', onclick: async () => { closeSheet(sh); await registerPreset(); } }, '＋ 今の黒板を登録'),
    el('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(sh); openPresetEditor(); } }, '✎ 並べ替え・削除')));
  const list = el('div', { class: 'pick-list' });
  if (!S.presets.length) {
    list.append(el('p', { class: 'muted' }, 'よく使う黒板（工種・種別・細別・施工者・備考の組み合わせ）を登録しておくと、撮影画面で左右にスワイプするだけで切り替えられます。\n\n① 黒板入力で内容を選ぶ\n② 「＋ 今の黒板を登録」を押す'));
  }
  const ci = currentPresetIndex();
  S.presets.forEach((p, i) => list.append(el('button', {
    class: 'pick-item' + (i === ci ? ' selected' : ''), type: 'button',
    onclick: async () => { closeSheet(sh); await applyPreset(i); },
  }, el('div', { class: 'pi-main' }, `${i + 1}. ${p.name}`),
  el('div', { class: 'pi-sub' }, [p.board.kousyu, p.board.syubetsu, p.board.saibetsu].filter(Boolean).join(' › ') + (p.board.note ? `　備考：${p.board.note}` : '')))));
  body.append(list);
  sh = openSheet({ title: '黒板セットを選ぶ', body, footer: [el('button', { class: 'btn', type: 'button', onclick: () => closeSheet(sh) }, '閉じる')] });
}
async function registerPreset() {
  if (!PRESET_KEYS.some(k => S.board[k])) { toast('先に黒板入力で工種などを選んでください', 3000); openBoardEditor(); return false; }
  const ex = S.presets.findIndex(presetMatches);
  if (ex >= 0) { toast(`同じ内容のセット「${S.presets[ex].name}」がすでにあります`, 3000); return false; }
  const r = await inputDlg('黒板セットの名前（そのままでOK）', autoPresetName(S.board));
  if (r == null) return false;
  const name = r.trim() || autoPresetName(S.board);
  S.presets.push({ id: uid(), name, board: Object.fromEntries(PRESET_KEYS.map(k => [k, S.board[k] || ''])) });
  S.presetIdx = S.presets.length - 1;
  await savePresets();
  renderCamBars();
  rerenderView();
  toast(`「${name}」を登録しました（全 ${S.presets.length} 件）`);
  return true;
}
function openPresetEditor() {
  let sh = null;
  const body = el('div', {});
  const render = () => {
    body.innerHTML = '';
    body.append(el('p', { class: 'muted' }, '撮影画面で左右にスワイプすると、この順番で切り替わります。名前をタップすると名前を変えられます。'));
    if (!S.presets.length) body.append(el('p', { class: 'empty-msg' }, 'まだありません。'));
    S.presets.forEach((p, i) => body.append(el('div', { class: 'list-row' },
      el('button', { class: 'list-main', type: 'button', onclick: () => rename(i) },
        el('div', {}, `${i + 1}. ${p.name}`),
        el('div', { class: 'sub' }, [p.board.kousyu, p.board.syubetsu, p.board.saibetsu].filter(Boolean).join(' › ') || '—')),
      el('button', { class: 'mini-btn', type: 'button', 'aria-label': '上へ', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
      el('button', { class: 'mini-btn', type: 'button', 'aria-label': '下へ', disabled: i === S.presets.length - 1, onclick: () => move(i, 1) }, '↓'),
      el('button', { class: 'mini-btn danger', type: 'button', 'aria-label': '削除', onclick: () => remove(i) }, '🗑'))));
    body.append(el('div', { style: 'margin-top:12px' },
      el('button', { class: 'btn primary', type: 'button', onclick: async () => { if (await registerPreset()) render(); } }, '＋ 今の黒板を登録')));
  };
  const keepCurrent = id => { S.presetIdx = S.presets.findIndex(p => p.id === id); };
  const rename = async i => {
    const r = await inputDlg('黒板セットの名前', S.presets[i].name);
    if (r == null || !r.trim()) return;
    S.presets[i].name = r.trim();
    await savePresets(); renderCamBars(); render();
  };
  const move = async (i, d) => {
    const j = i + d;
    if (j < 0 || j >= S.presets.length) return;
    const curId = S.presets[S.presetIdx] ? S.presets[S.presetIdx].id : null;
    [S.presets[i], S.presets[j]] = [S.presets[j], S.presets[i]];
    keepCurrent(curId);
    await savePresets(); renderCamBars(); render();
  };
  const remove = async i => {
    if (!await confirmDlg('黒板セットの削除', `「${S.presets[i].name}」を削除します。\n撮影済みの写真には影響しません。`, '削除する', 'danger')) return;
    const curId = S.presets[S.presetIdx] ? S.presets[S.presetIdx].id : null;
    S.presets.splice(i, 1);
    keepCurrent(curId);
    await savePresets(); renderCamBars(); render();
  };
  render();
  const close = () => { closeSheet(sh); rerenderView(); };
  sh = openSheet({ title: '黒板セット', body, wide: true, footer: [el('button', { class: 'btn primary', type: 'button', onclick: close }, '閉じる')], onClose: close });
}
let undoTimer = null;
function showUndoCard(meta, thumbBlob, prevSokuten, advanced) {
  const card = $('#undoCard');
  const img = $('#undoThumb');
  if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
  const u = URL.createObjectURL(thumbBlob);
  img.src = u;
  img.dataset.url = u;
  $('#undoTitle').textContent = `写真 ${meta.seq} を保存しました`;
  $('#undoSub').textContent = advanced ? `次の測点：${S.board.sokuten}` : [meta.kousyu, meta.sokuten].filter(Boolean).join('　');
  card.classList.remove('hidden');
  S.undo = async () => {
    S.undo = null;
    card.classList.add('hidden');
    await undoPhoto(meta, prevSokuten, advanced);
  };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { card.classList.add('hidden'); S.undo = null; }, 6000);
}
async function undoPhoto(meta, prevSokuten, advanced) {
  await txRun(['photos', 'images', 'thumbs'], 'readwrite', tx => {
    tx.objectStore('photos').delete(meta.id);
    tx.objectStore('images').delete(meta.id);
    tx.objectStore('thumbs').delete(meta.id);
  });
  dropThumb(meta.id);
  S.photos = S.photos.filter(x => x.id !== meta.id);
  const proj = S.projects.find(p => p.id === meta.projectId);
  if (proj && proj.nextSeq === meta.seq + 1) { proj.nextSeq = meta.seq; await dbPut('projects', proj); }
  if (advanced) { S.board.sokuten = prevSokuten; await saveBoard(); renderBoardPreview(); renderCamBars(); }
  renderTop();
  bigLabel(`写真 ${meta.seq} を取り消しました`);
}

function showView(name) {
  S.view = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + name));
  document.querySelectorAll('#tabbar .tab').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  $('#main').classList.toggle('cam-mode', name === 'camera');
  if (name === 'camera') { startCamera(); layoutStage(); } else stopCamera();
  if (name === 'photos') renderPhotos();
  if (name === 'export') renderExport();
  if (name === 'settings') renderSettings();
  $('#main').scrollTop = 0;
}
function rerenderView() {
  if (S.view === 'photos') renderPhotos();
  else if (S.view === 'export') renderExport();
  else if (S.view === 'settings') renderSettings();
}

function renderTop() {
  const p = currentProject();
  $('#projectName').textContent = p ? p.name : '未登録（タップして登録）';
  $('#camProject').textContent = p ? p.name : '工事 未登録';
  if (!S.syncing) refreshSyncState(); else renderPending();
  updateLastThumb();
}
/* スマホでドライブへの自動バックアップが使えるときは、書き出し（ZIP）を隠し、ドライブへの未送信だけを見せる（v008）
   ドライブが未設定・停止中のスマホとパソコンでは、今までどおり未書き出しを見せる
   パソコンでは、ドライブに残っている写真は数えない（v010） */
const driveOnly = () => isPhone() && backupReady();
const notSaved = m => (driveOnly() ? !m.backedUp : shared(m) ? unsavedText(m) : backupReady() ? !m.backedUp : !m.exported);
const notSavedWord = () => (driveOnly() ? 'ドライブへ送って' : backupReady() ? 'ドライブに記録して' : '書き出して');
function renderPending() {
  const phone = driveOnly();
  const pend = S.photos.filter(notSaved);
  const n = pend.length;
  document.querySelector('#tabbar .tab[data-view="export"]').classList.toggle('hidden', phone);
  const drive = !phone && backupReady(); // ドライブにつながるパソコン：記録できていない写真があるときだけ出す
  $('#pendingBtn').classList.toggle('hidden', phone || (drive && !n));
  $('#pendingLabel').textContent = drive ? '未記録' : '未書き出し';
  if (phone && S.view === 'export') showView('camera');
  $('#pendingCount').textContent = n;
  $('#pendingBtn').classList.toggle('has', n > 0);
  $('#camStatus').textContent = `☁ ${S.syncState.text}` + (phone || (drive && !n) ? '' : `　${drive ? '未記録' : '未書出'} ${n}`);
  const tb = $('#tabBadge');
  tb.textContent = n;
  tb.classList.toggle('hidden', n === 0);
  const wb = $('#warnBanner');
  wb.classList.add('hidden');
  if (!n) return;
  const days = Math.floor((Date.now() - pend.reduce((a, x) => Math.min(a, x.takenAt), Infinity)) / 86400000);
  if (days < WARN_DAYS) return;
  wb.textContent = phone
    ? `⚠ ドライブへ送っていない写真が ${n} 枚あります（いちばん古い写真は ${days} 日前）。スマホが壊れると消えます。Wi-Fiにつなぐか、ここをタップして送ってください。`
    : drive ? `⚠ ドライブに記録できていない写真が ${n} 枚あります（いちばん古い写真は ${days} 日前）。この端末が壊れると消えます。ネットにつなぎ、ここをタップして送ってください。`
    : `⚠ 書き出していない写真が ${n} 枚あります（いちばん古い写真は ${days} 日前）。${isPhone() ? 'スマホ' : 'この端末'}が壊れると消えます。ここをタップして書き出してください。`;
  wb.classList.remove('hidden');
}
async function thumbUrl(id) {
  if (S.thumbCache.has(id)) return S.thumbCache.get(id);
  const b = await dbGet('thumbs', id);
  if (!b) return null;
  const u = URL.createObjectURL(b);
  S.thumbCache.set(id, u);
  return u;
}
function dropThumb(id) {
  const u = S.thumbCache.get(id);
  if (u) { URL.revokeObjectURL(u); S.thumbCache.delete(id); }
}
async function updateLastThumb() {
  const p = currentProject();
  const img = $('#lastThumb');
  const list = p ? S.photos.filter(x => x.projectId === p.id && !x.imported) : [];
  if (!list.length) { img.removeAttribute('src'); return; }
  const last = list.reduce((a, b) => (a.seq > b.seq ? a : b));
  const url = await thumbUrl(last.id);
  if (url) img.src = url; else img.removeAttribute('src');
}

/* ---------------- シート・ダイアログ ---------------- */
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
function ask(title, message, buttons) {
  return new Promise(resolve => {
    let done = false, sh = null;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    sh = openSheet({
      title, body: el('p', { class: 'dialog-msg' }, message),
      footer: buttons.map(b => el('button', { class: 'btn ' + (b.cls || ''), type: 'button', onclick: () => fin(b.value) }, b.label)),
      onClose: () => fin(null),
    });
  });
}
const confirmDlg = (title, msg, ok = 'OK', cls = 'primary') =>
  ask(title, msg, [{ label: 'キャンセル', value: false }, { label: ok, value: true, cls }]).then(v => !!v);
function inputDlg(title, value = '') {
  return new Promise(resolve => {
    let done = false, sh = null;
    const inp = el('input', { class: 'input', type: 'text' });
    inp.value = value;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') fin(inp.value); });
    sh = openSheet({
      title, body: inp,
      footer: [el('button', { class: 'btn', type: 'button', onclick: () => fin(null) }, 'キャンセル'),
        el('button', { class: 'btn primary', type: 'button', onclick: () => fin(inp.value) }, '決定')],
      onClose: () => fin(null),
    });
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
  });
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
function field(label, input) {
  return el('label', { class: 'form-field' }, el('span', { class: 'ff-label' }, label), input);
}
function emptyCard(msg, btnLabel, fn) {
  return el('div', { class: 'card' }, el('p', { class: 'empty-msg' }, msg),
    btnLabel ? el('button', { class: 'btn primary big', type: 'button', onclick: fn }, btnLabel) : null);
}

/* ---------------- 工事 ---------------- */
function openProjectPicker() {
  let sh = null;
  const body = el('div', { class: 'pick-list' });
  if (!S.projects.length) body.append(el('p', { class: 'empty-msg' }, 'まだ工事がありません。'));
  S.projects.forEach(p => {
    const cnt = S.photos.filter(x => x.projectId === p.id).length;
    body.append(el('button', {
      class: 'pick-item' + (p.id === S.currentId ? ' selected' : ''), type: 'button',
      onclick: async () => { closeSheet(sh); await setCurrent(p.id); toast('「' + p.name + '」に切り替えました'); },
    }, el('div', { class: 'pi-main' }, p.name), el('div', { class: 'pi-sub' }, `写真 ${cnt} 枚${p.place ? '　' + p.place : ''}`)));
  });
  sh = openSheet({
    title: '工事を選ぶ', body,
    footer: [el('button', { class: 'btn primary', type: 'button', onclick: () => { closeSheet(sh); openProjectEditor(null); } }, '＋ 新しい工事を登録')],
  });
}
async function setCurrent(id) {
  S.currentId = id;
  await kvSet('currentId', id);
  S.photoFilter = '';
  S.organize = false;
  S.sel.clear();
  loadProjectBoard(); // 工事を切り替えると、黒板の候補と黒板セットもその工事のものになる（v005）
  renderBoardPreview();
  renderCamBars();
  renderTop();
  layoutStage();
  rerenderView();
  scheduleShare(300);
}
function openProjectEditor(proj, first = false) {
  const p = proj ? { ...proj } : { id: uid(), name: '', place: '', contractor: '', createdAt: Date.now(), nextSeq: 1 };
  const iName = el('input', { class: 'input', type: 'text', placeholder: '例：町道〇〇線 舗装補修工事' });
  const iPlace = el('input', { class: 'input', type: 'text', placeholder: '例：みやこ町〇〇地内' });
  const iCon = el('input', { class: 'input', type: 'text', placeholder: '例：〇〇建設株式会社' });
  iName.value = p.name || '';
  iPlace.value = p.place || '';
  iCon.value = p.contractor || '';
  // 新しい工事の黒板の候補：ほかの工事から写す／空から始める（v005・BN）
  let iFrom = null;
  if (!proj) {
    iFrom = el('select', { class: 'input' });
    const cur = currentProject();
    S.projects.forEach(x => iFrom.append(el('option', { value: 'p:' + x.id }, `「${x.name}」から写す`)));
    if (!S.projects.length) iFrom.append(el('option', { value: 'sample' }, '見本の候補から始める'));
    iFrom.append(el('option', { value: 'empty' }, '空から始める'));
    iFrom.value = cur ? 'p:' + cur.id : (S.projects.length ? 'empty' : 'sample');
  }
  let sh = null;
  const save = async () => {
    const name = iName.value.trim();
    if (!name) { toast('工事名を入力してください'); iName.focus(); return; }
    p.name = name;
    p.place = iPlace.value.trim();
    p.contractor = iCon.value.trim();
    if (iFrom) {
      const v = iFrom.value;
      const src = v.startsWith('p:') ? S.projects.find(x => x.id === v.slice(2)) : null;
      if (src) { p.masters = clone(src.masters || S.masters); p.presets = clone(src.presets || []); }
      else if (v === 'sample') { p.masters = defaultMasters(); p.presets = []; }
      else { p.masters = emptyMasters(); p.presets = []; }
      p.presetIdx = -1;
    }
    const live = S.projects.find(x => x.id === p.id);
    if (live) { p.nextSeq = live.nextSeq; p.masters = live.masters; p.presets = live.presets; p.presetIdx = live.presetIdx; p.share = live.share; p.driveFolder = live.driveFolder; } // 編集中に撮影・候補の変更をしても上書きしないように
    await dbPut('projects', p);
    const i = S.projects.findIndex(x => x.id === p.id);
    if (i >= 0) S.projects[i] = p; else S.projects.push(p);
    markSettingsDirty();
    closeSheet(sh);
    if (!proj || !S.currentId) await setCurrent(p.id);
    else { renderTop(); layoutStage(); rerenderView(); }
    toast('工事を保存しました');
  };
  iName.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  const body = el('div', {},
    first ? el('p', { class: 'notice' }, '最初に工事を登録してください。工事名は黒板の「工事名」になります。') : null,
    field('工事名（必須）', iName), field('工事場所', iPlace), field('施工者（黒板に出る既定値）', iCon),
    iFrom ? field('黒板の候補（工種・測点・黒板セットなど）', iFrom) : null);
  sh = openSheet({
    title: proj ? '工事の編集' : '工事の登録', body,
    footer: [el('button', { class: 'btn', type: 'button', onclick: () => closeSheet(sh) }, 'キャンセル'),
      el('button', { class: 'btn primary', type: 'button', onclick: save }, '保存')],
  });
  setTimeout(() => iName.focus(), 120);
}
async function deleteProject(p) {
  const list = S.photos.filter(x => x.projectId === p.id);
  const pend = list.filter(notSaved).length;
  const ok = await confirmDlg('工事の削除',
    `「${p.name}」を削除します。\nこの工事の写真 ${list.length} 枚もこの端末から消えます${pend ? `（うち ${pend} 枚はまだ${notSavedWord()}いません）` : ''}。\n${list.some(shared) ? 'ほかのパソコンとドライブからは消えません。ドライブへ送った写真は、もう一度取り込めます。' : '元に戻せません。'}`,
    '削除する', 'danger');
  if (!ok) return;
  await txRun(['projects', 'photos', 'images', 'thumbs'], 'readwrite', tx => {
    tx.objectStore('projects').delete(p.id);
    for (const m of list) {
      tx.objectStore('photos').delete(m.id);
      tx.objectStore('images').delete(m.id);
      tx.objectStore('thumbs').delete(m.id);
    }
  });
  list.forEach(m => dropThumb(m.id));
  S.photos = S.photos.filter(x => x.projectId !== p.id);
  S.projects = S.projects.filter(x => x.id !== p.id);
  markSettingsDirty();
  if (S.currentId === p.id) {
    S.currentId = S.projects[0] ? S.projects[0].id : null;
    await kvSet('currentId', S.currentId);
  }
  renderTop();
  layoutStage();
  rerenderView();
  toast('削除しました');
}

/* ---------------- カメラ ---------------- */
function showCamMsg(t) { const m = $('#camMsg'); m.textContent = t; m.classList.remove('hidden'); }
function hideCamMsg() { $('#camMsg').classList.add('hidden'); }

async function startCamera() {
  if (S.mode === 'still' || S.stream || S.camStarting) return;
  if (!window.isSecureContext) {
    showCamMsg('カメラを使うには HTTPS で開く必要があります。\n下の「標準カメラで撮る／写真を選ぶ」なら黒板を合成できます。');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showCamMsg('このブラウザではカメラを使えません。\n下の「標準カメラで撮る／写真を選ぶ」を使ってください。');
    return;
  }
  S.camStarting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    if (S.view !== 'camera' || document.hidden || S.mode === 'still') {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    S.stream = stream;
    const v = $('#video');
    v.srcObject = stream;
    try { await v.play(); } catch (e) { /* 自動再生不可でも続行 */ }
    hideCamMsg();
    setupTorch();
    layoutStage();
  } catch (e) {
    let m;
    if (e.name === 'NotAllowedError') m = 'カメラの使用が許可されていません。\nアドレスバー左のアイコン →「権限」→ カメラを「許可」にしてください。';
    else if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') m = 'カメラが見つかりません。\n下の「標準カメラで撮る／写真を選ぶ」を使ってください。';
    else if (e.name === 'NotReadableError') m = 'カメラを他のアプリが使っています。\n他のカメラアプリを閉じてから、下のタブの「撮影」を押してください。';
    else m = 'カメラを起動できません（' + e.name + '）';
    showCamMsg(m);
  } finally {
    S.camStarting = false;
  }
}
function stopCamera() {
  if (S.stream) {
    S.stream.getTracks().forEach(t => t.stop());
    S.stream = null;
    $('#video').srcObject = null;
  }
  S.torch = false;
  $('#torchBtn').classList.remove('on');
  $('#torchBtn').classList.add('hidden');
}
function setupTorch() {
  const btn = $('#torchBtn');
  const track = S.stream && S.stream.getVideoTracks()[0];
  let caps = {};
  try { caps = (track && track.getCapabilities) ? track.getCapabilities() : {}; } catch (e) { caps = {}; }
  btn.classList.toggle('hidden', !caps.torch);
  S.torch = false;
  btn.classList.remove('on');
}
async function toggleTorch() {
  const track = S.stream && S.stream.getVideoTracks()[0];
  if (!track) return;
  try {
    await track.applyConstraints({ advanced: [{ torch: !S.torch }] });
    S.torch = !S.torch;
    $('#torchBtn').classList.toggle('on', S.torch);
  } catch (e) { toast('ライトを点けられません'); }
}

/* 元の映像（または写真）と、その中から切り出す4:3の範囲 */
function mediaSource() {
  if (S.mode === 'still' && S.still) return { el: S.still, w: S.still.naturalWidth, h: S.still.naturalHeight };
  const v = $('#video');
  if (S.stream && v.videoWidth) return { el: v, w: v.videoWidth, h: v.videoHeight };
  return null;
}
function cropRect(w, h) {
  if (w / h > ASPECT) { const cw = h * ASPECT; return { x: (w - cw) / 2, y: 0, w: cw, h }; } // 16:9などは左右を切る
  const ch = w / ASPECT;
  return { x: 0, y: (h - ch) / 2, w, h: ch };                                             // 縦長は上下を切る
}
/* 画面上の4:3の枠（ステージの中央にできるだけ大きく） */
function mediaRect() {
  const st = $('#camStage');
  const W = st.clientWidth, H = st.clientHeight;
  if (!W || !H) return null;
  const s = Math.min(W / ASPECT, H);
  const w = s * ASPECT, h = s;
  return { left: (W - w) / 2, top: (H - h) / 2, width: w, height: h };
}
/* 映像を枠に合わせて配置（切り出し範囲が枠にぴったり入るように） */
function layoutMedia(r) {
  const box = $('#mediaBox');
  box.style.left = r.left + 'px';
  box.style.top = r.top + 'px';
  box.style.width = r.width + 'px';
  box.style.height = r.height + 'px';
  const src = mediaSource();
  if (!src) return;
  const c = cropRect(src.w, src.h);
  const k = r.width / c.w;
  src.el.style.width = (src.w * k) + 'px';
  src.el.style.height = (src.h * k) + 'px';
  src.el.style.left = (-c.x * k) + 'px';
  src.el.style.top = (-c.y * k) + 'px';
}
function clampPos(r) {
  const p = S.boardPos;
  p.w = Math.min(Math.max(p.w, 0.15), 0.95);
  let hf = p.w * r.width * BOARD_RATIO / r.height;
  if (hf > 0.95) { p.w = 0.95 * r.height / (r.width * BOARD_RATIO); hf = 0.95; }
  p.x = Math.min(Math.max(p.x, 0), 1 - p.w);
  p.y = Math.min(Math.max(p.y, 0), 1 - hf);
}
function layoutStage() {
  if (S.view !== 'camera') return;
  const r = mediaRect();
  if (!r) return;
  layoutMedia(r);
  S.boardPos = fixedBoardPos(); // 黒板は右下に固定（v005）
  const p = currentProject();
  $('#camProject').textContent = p ? p.name : '工事 未登録';
  renderPending();
  const bb = $('#boardBox');
  const w = S.boardPos.w * r.width, h = w * BOARD_RATIO;
  bb.style.left = (r.left + S.boardPos.x * r.width) + 'px';
  bb.style.top = (r.top + S.boardPos.y * r.height) + 'px';
  bb.style.width = w + 'px';
  bb.style.height = h + 'px';
  renderBoardPreview(w, h);
}
const previewDate = () => (S.mode === 'still' && S.stillDate ? S.stillDate : new Date());
function renderBoardPreview(w, h) {
  if (!S.board) return;
  const bb = $('#boardBox');
  w = w || bb.clientWidth;
  h = h || bb.clientHeight;
  if (!w || !h) return;
  const c = $('#boardCanvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  drawBoard(ctx, 0, 0, w, h, boardRows(previewDate()));
}
function boardContractor() { return S.board.contractor || (currentProject() ? currentProject().contractor : '') || ''; }
function boardRows(date) {
  const b = S.board, p = currentProject();
  return [
    ['工事名', p ? p.name : ''], ['工種', b.kousyu], ['種別', b.syubetsu], ['細別', b.saibetsu],
    ['測点', b.sokuten], ['撮影日', fmtDate(date)], ['施工者', boardContractor()], ['備考', b.note],
  ];
}
/* 黒板の描画（プレビューと保存画像で同じ関数を使う＝見たまま保存） */
function drawBoard(ctx, x, y, w, h, rows) {
  ctx.save();
  ctx.fillStyle = '#1f4d33';
  ctx.fillRect(x, y, w, h);
  const lw = Math.max(1, w * 0.006);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = lw * 2;
  ctx.strokeRect(x + lw, y + lw, w - lw * 2, h - lw * 2);
  const pd = w * 0.03;
  const ix = x + pd, iy = y + pd, iw = w - pd * 2, ih = h - pd * 2;
  const rh = ih / rows.length;
  const colW = iw * 0.22;
  ctx.lineWidth = lw;
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.strokeRect(ix, iy, iw, ih);
  ctx.beginPath();
  for (let i = 1; i < rows.length; i++) { const yy = iy + rh * i; ctx.moveTo(ix, yy); ctx.lineTo(ix + iw, yy); }
  ctx.moveTo(ix + colW, iy);
  ctx.lineTo(ix + colW, iy + ih);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  rows.forEach(([label, val], i) => {
    const cy = iy + rh * i + rh / 2;
    fitText(ctx, label, ix + colW / 2, cy, colW - pd * 0.6, rh, 'center');
    fitText(ctx, val || '', ix + colW + pd * 0.6, cy, iw - colW - pd * 1.2, rh, 'left');
  });
  ctx.restore();
}
function fitText(ctx, text, x, y, maxW, rh, align) {
  if (!text) return;
  const font = s => `bold ${s}px "Noto Sans JP","Hiragino Sans","Yu Gothic","Meiryo",sans-serif`;
  let size = rh * 0.58;
  const min = rh * 0.34;
  ctx.textAlign = align;
  ctx.font = font(size);
  let wd = ctx.measureText(text).width;
  if (wd > maxW) {
    size = Math.max(min, size * maxW / wd);
    ctx.font = font(size);
    wd = ctx.measureText(text).width;
  }
  let t = text;
  if (wd > maxW) {
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    t += '…';
  }
  ctx.fillText(t, x, y);
}

/* 黒板の移動・拡大縮小（指・マウス両対応） */
// v005：黒板は右下に固定。動かしたり大きさを変えたりはできず、タップで黒板入力を開く
function setupBoardDrag() {
  const bb = $('#boardBox');
  let st = null;
  bb.addEventListener('pointerdown', e => {
    e.preventDefault();
    bb.setPointerCapture(e.pointerId);
    st = { x: e.clientX, y: e.clientY };
  });
  bb.addEventListener('pointerup', e => {
    if (!st) return;
    const moved = Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) > 12;
    st = null;
    if (!moved) openBoardEditor();
  });
  bb.addEventListener('pointercancel', () => { st = null; });
}

/* ---------------- 撮影・保存 ---------------- */
function canvasToBlob(c, type, q) {
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('画像を作れませんでした'))), type, q));
}
async function makeThumb(src) {
  const s = Math.min(1, THUMB_LONG / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * s);
  c.height = Math.round(src.height * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return canvasToBlob(c, 'image/jpeg', 0.72);
}
function flash() {
  const f = $('#flash');
  f.classList.add('on');
  setTimeout(() => f.classList.remove('on'), 60);
}
async function capture() {
  if (S.busy) return;
  const proj = currentProject();
  if (!proj) { toast('先に工事を登録してください'); openProjectEditor(null, true); return; }
  const ms = mediaSource();
  if (!ms) { toast('カメラの準備ができていません。「標準カメラで撮る」も使えます'); return; }
  const src = ms.el;
  const crop = cropRect(ms.w, ms.h); // 画面の枠と同じ4:3の範囲だけを保存する
  const sw = crop.w, sh = crop.h;
  S.busy = true;
  $('#shutterBtn').classList.add('busy');
  flash();
  const prevSeq = proj.nextSeq || 1;
  try {
    const takenAt = S.mode === 'still' && S.stillDate ? S.stillDate : new Date();
    const scale = Math.min(1, OUT_LONG / Math.max(sw, sh));
    const W = Math.round(sw * scale), H = Math.round(sh * scale);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, W, H);
    const p = S.boardPos;
    const bw = p.w * W;
    drawBoard(ctx, p.x * W, p.y * H, bw, bw * BOARD_RATIO, boardRows(takenAt));
    const blob = await canvasToBlob(c, 'image/jpeg', JPEG_Q);
    const thumb = await makeThumb(c);
    const seq = prevSeq;
    proj.nextSeq = seq + 1;
    const b = S.board;
    const meta = {
      id: uid(), projectId: proj.id, seq, takenAt: takenAt.getTime(),
      kousyu: b.kousyu, syubetsu: b.syubetsu, saibetsu: b.saibetsu, sokuten: b.sokuten,
      contractor: boardContractor(), note: b.note,
      width: W, height: H, size: blob.size, exported: false, exportedAt: 0, source: S.mode === 'still' ? 'file' : 'camera',
      backedUp: false, backedUpAt: 0,
      board: { x: p.x, y: p.y, w: p.w }, // 黒板の位置と大きさ（後から同じ位置に描き直すため）
    };
    await txRun(['photos', 'images', 'thumbs', 'projects'], 'readwrite', tx => {
      tx.objectStore('photos').put(meta);
      tx.objectStore('images').put(blob, meta.id);
      tx.objectStore('thumbs').put(thumb, meta.id);
      tx.objectStore('projects').put(proj);
    });
    S.photos.push(meta);
    if (navigator.vibrate) { try { navigator.vibrate(40); } catch (e) { /* 無視 */ } }
    renderTop();
    const prevSokuten = S.board.sokuten;
    const advanced = S.autoNext ? await stepSokuten(1, true) : false;
    showUndoCard(meta, thumb, prevSokuten, advanced);
    requestPersist();
    scheduleSync(SYNC_DELAY_AFTER_SHOT);
    if (S.mode === 'still') exitStill();
  } catch (e) {
    proj.nextSeq = prevSeq;
    await ask('保存できませんでした', (e && e.message ? e.message : String(e)) + `\n\n空き容量が足りない場合は、${driveOnly() ? 'ドライブへ送信済み' : '書き出し済み'}の写真を削除してください。`, [{ label: 'OK', value: true, cls: 'primary' }]);
  } finally {
    S.busy = false;
    $('#shutterBtn').classList.remove('busy');
  }
}
async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch (e) { /* 対応していない端末は無視 */ }
}

/* 標準カメラ／保存済み写真に黒板を合成 */
function onFileChosen(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (S.stillUrl) URL.revokeObjectURL(S.stillUrl);
  const url = URL.createObjectURL(f);
  const img = $('#stillImg');
  img.onload = () => {
    S.mode = 'still';
    S.still = img;
    S.stillUrl = url;
    S.stillDate = new Date(f.lastModified || Date.now());
    stopCamera();
    hideCamMsg();
    img.classList.remove('hidden');
    $('#video').classList.add('hidden');
    $('#stillBar').classList.remove('hidden');
    if (S.view !== 'camera') showView('camera');
    layoutStage();
    toast('黒板の位置を合わせて、シャッターで保存');
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('この画像は読み込めません'); };
  img.src = url;
}
function exitStill() {
  if (S.stillUrl) URL.revokeObjectURL(S.stillUrl);
  S.stillUrl = null;
  S.still = null;
  S.stillDate = null;
  S.mode = 'live';
  const img = $('#stillImg');
  img.onload = null;
  img.removeAttribute('src');
  img.classList.add('hidden');
  $('#video').classList.remove('hidden');
  $('#stillBar').classList.add('hidden');
  if (S.view === 'camera') startCamera();
  layoutStage();
}

/* ---------------- 黒板入力 ---------------- */
// 入力中の黒板：ふだんは撮影用の黒板、写真の黒板を修正している間はその写真の内容（v004）
// スマホでは、ドライブへ送った写真の黒板を直せない（直すのはパソコンだけ。どちらが正しいか分からなくなるのを防ぐ）（v008）
const isPhone = () => (navigator.userAgentData ? navigator.userAgentData.mobile : /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent));
const boardLocked = m => isPhone() && !m.imported && !!(m.backedUp || m.drivePath);
const LOCK_MSG = 'ドライブへ送った写真の黒板は、パソコンで直してください。\nパソコンの「☁ ドライブから取り込む」で取り込むと直せます。';
const curB = () => S.editBoard || S.board;
function optionsFor(k) {
  const b = curB();
  if (k === 'kousyu') return S.masters.kousyu.map(n => n.name);
  if (k === 'syubetsu') { const n = findNode(S.masters.kousyu, [b.kousyu]); return n ? n.children.map(x => x.name) : []; }
  if (k === 'saibetsu') { const n = findNode(S.masters.kousyu, [b.kousyu, b.syubetsu]); return n ? n.children.map(x => x.name) : []; }
  return S.masters[k] || [];
}
function openBoardEditor() {
  const fields = ['kousyu', 'syubetsu', 'saibetsu', 'sokuten', 'contractor', 'note'];
  const body = el('div', { class: 'field-list' });
  let sh = null;
  const render = () => {
    body.innerHTML = '';
    const p = currentProject();
    body.append(el('div', { class: 'preset-tools' },
      el('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(sh); openPresetPicker(); } }, '📋 黒板セットから選ぶ'),
      el('button', { class: 'btn', type: 'button', onclick: async () => { if (await registerPreset()) render(); } }, '⭐ 今の内容をセットに登録')));
    body.append(el('button', { class: 'field-row', type: 'button', onclick: () => { closeSheet(sh); openProjectPicker(); } },
      el('span', { class: 'f-label' }, '工事名'),
      el('span', { class: 'f-value' + (p ? '' : ' empty') }, p ? p.name : '未登録'),
      el('span', { class: 'f-arrow' }, '›')));
    for (const k of fields) {
      const val = k === 'contractor' ? boardContractor() : S.board[k];
      body.append(el('button', { class: 'field-row', type: 'button', onclick: () => pickField(k).then(render) },
        el('span', { class: 'f-label' }, FIELD_LABELS[k]),
        el('span', { class: 'f-value' + (val ? '' : ' empty') }, val || 'タップして選ぶ'),
        el('span', { class: 'f-arrow' }, '›')));
    }
    body.append(el('div', { class: 'field-row static' }, el('span', { class: 'f-label' }, '撮影日'),
      el('span', { class: 'f-value' }, fmtDate(previewDate()) + '（自動）')));
  };
  render();
  sh = openSheet({
    title: '黒板の入力', body,
    footer: [el('button', { class: 'btn', type: 'button', onclick: async () => {
      if (await confirmDlg('黒板を空にする', '工種〜備考の入力を消します（工事名は残ります）。', '空にする', 'danger')) {
        S.board = emptyBoard(); await saveBoard(); renderBoardPreview(); renderCamBars(); render();
      }
    } }, '入力を消す'),
    el('button', { class: 'btn primary', type: 'button', onclick: () => closeSheet(sh) }, '決定して撮影へ')],
  });
}
async function pickField(k) {
  const B = curB();
  const v = await openPicker({ title: FIELD_LABELS[k] + 'を選ぶ', options: optionsFor(k), value: B[k], kind: k });
  if (v === null) return;
  B[k] = v;
  let next = null;
  if (k === 'kousyu') {
    const node = findNode(S.masters.kousyu, [v]);
    if (!node || !node.children.some(n => n.name === B.syubetsu)) { B.syubetsu = ''; B.saibetsu = ''; }
    if (node && node.children.length && v) next = 'syubetsu';
  } else if (k === 'syubetsu') {
    const node = findNode(S.masters.kousyu, [B.kousyu, v]);
    if (!node || !node.children.some(n => n.name === B.saibetsu)) B.saibetsu = '';
    if (node && node.children.length && v) next = 'saibetsu';
  }
  if (!S.editBoard) { // 写真の修正中は、撮影用の黒板を変えない
    await saveBoard();
    renderBoardPreview();
    renderCamBars();
  }
  if (next) await pickField(next); // 工種→種別→細別を続けて選べる
}
function openPicker({ title, options, value, kind }) {
  return new Promise(resolve => {
    let done = false, sh = null;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    const list = el('div', { class: 'pick-list' });
    const search = options.length > 8 ? el('input', { type: 'search', class: 'input', placeholder: '🔍 絞り込み（文字を入れる）' }) : null;
    const renderList = () => {
      const q = search ? search.value.trim() : '';
      list.innerHTML = '';
      const f = options.filter(o => !q || o.includes(q));
      if (!f.length) {
        list.append(el('p', { class: 'muted' }, options.length ? '該当する候補がありません。' :
          '候補がありません。下の欄に直接入力するか、「設定」→「黒板の選択肢」で候補を登録してください。'));
      }
      f.forEach(o => list.append(el('button', { class: 'pick-item' + (o === value ? ' selected' : ''), type: 'button', onclick: () => fin(o) }, o)));
    };
    if (search) search.addEventListener('input', renderList);
    const free = el('input', { type: 'text', class: 'input', placeholder: '直接入力' });
    free.value = options.includes(value) ? '' : (value || '');
    free.addEventListener('keydown', e => { if (e.key === 'Enter') fin(free.value.trim()); });
    const addChk = el('input', { type: 'checkbox' });
    const B = curB();
    const canSave = kind && (kind !== 'syubetsu' || findNode(S.masters.kousyu, [B.kousyu])) && (kind !== 'saibetsu' || findNode(S.masters.kousyu, [B.kousyu, B.syubetsu]));
    const decideFree = async () => {
      const v = free.value.trim();
      if (v && addChk.checked && canSave) await addOption(kind, v);
      fin(v);
    };
    renderList();
    sh = openSheet({
      title,
      body: el('div', {}, search, list,
        el('div', { class: 'section-label' }, '候補にないときは直接入力'),
        el('div', { class: 'free-row' }, free, el('button', { class: 'btn primary', type: 'button', onclick: decideFree }, '決定')),
        canSave ? el('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:8px;font-size:15px' }, addChk, '入力した内容を候補に追加する') : null),
      footer: [el('button', { class: 'btn', type: 'button', onclick: () => fin('') }, '空欄にする'),
        el('button', { class: 'btn', type: 'button', onclick: () => fin(null) }, 'キャンセル')],
      onClose: () => fin(null),
    });
  });
}
async function addOption(kind, v) {
  let arr;
  if (kind === 'kousyu') arr = S.masters.kousyu;
  else if (kind === 'syubetsu') arr = findNode(S.masters.kousyu, [curB().kousyu]).children;
  else if (kind === 'saibetsu') arr = findNode(S.masters.kousyu, [curB().kousyu, curB().syubetsu]).children;
  else {
    if (!S.masters[kind].includes(v)) S.masters[kind].push(v);
    await saveMasters();
    return;
  }
  if (!arr.some(n => n.name === v)) arr.push({ name: v, children: [] });
  await saveMasters();
}

/* ---------------- 写真一覧 ---------------- */
const groupKey = m => JSON.stringify([m.kousyu || '未分類', m.syubetsu || '', m.saibetsu || '']);
/* ---------------- 写真の分類（v010） ----------------
   m.cat＝パソコンで選んだ分類（1〜7）。なければ、黒板の備考などの言葉から自動で決める。0＝未分類（最後に並べる） */
const CATS = ['未分類', '着手前・完成', '施工状況', '安全管理', '使用材料', '品質管理', '出来形管理', 'その他'];
const SAFETY_WORDS = [/標識/, /保安/, /誘導員/, /安全/];
function autoCat(m) {
  const note = String(m.note || '').trim();
  const all = [m.kousyu, m.syubetsu, m.saibetsu, note].join(' ');
  if (/災害|事故|補償|環境/.test(all)) return 7;
  if (SAFETY_WORDS.some(w => w.test(all))) return 3;
  if (!note) return 0;
  if (/^(着手前|着工前|施工前|完成|完了|竣工)/.test(note)) return 1; // 「撤去前」「設置完了」などは施工状況
  if (/作動確認|試験|品質/.test(note)) return 5;
  if (/出来形|厚さ|膜厚|段数|(^|[^拡])幅/.test(note)) return 6;
  if (/材料|銘板|塗料缶|搬入|荷下ろし/.test(note)) return 4;
  return 2;
}
const catOf = m => (m.cat >= 1 && m.cat <= 7 ? m.cat : autoCat(m));
/* 写真が入る組：分類ごとに、工種・種別・細別で分ける。着手前・完成だけは工種で分け、同じ測点の着手前と完成を隣に並べる */
const placeNames = m => (catOf(m) === 1 ? [m.kousyu || '工種なし'] : [m.kousyu || '工種なし', m.syubetsu || '', m.saibetsu || '']);
const placeKey = m => JSON.stringify([catOf(m), placeNames(m)]);
/* 手で決めた並び順。v009までは工種・種別・細別の中の順番なので、並べ方が変わる「着手前・完成」「出来形管理」では使わない。
   v010で決めた順番は 1001 から付けて見分ける */
const ORDER_BASE = 1000;
const ordOf = m => (typeof m.order === 'number' && (m.order > ORDER_BASE || ![1, 6].includes(catOf(m))) ? m.order : 1e9);
/* 分類 → 工種（黒板の候補の順） → 分類ごとの決まった並べ方 */
function photoGroups(list) {
  const map = new Map();
  for (const m of list) {
    const key = placeKey(m);
    if (!map.has(key)) map.set(key, { key, cat: catOf(m), names: placeNames(m), items: [] });
    map.get(key).items.push(m);
  }
  const rank = names => {
    let arr = S.masters.kousyu;
    return [0, 1, 2].map(k => {
      const n = names[k];
      if (!n) return -1;
      const i = (arr || []).findIndex(x => x.name === n);
      arr = i >= 0 ? arr[i].children : [];
      return i >= 0 ? i : 1e6;
    });
  };
  const at = (arr, v) => { const i = v ? arr.indexOf(v) : -1; return i >= 0 ? i : v ? 1e6 : 1e7; }; // 候補の順 → 候補にないもの → 空欄
  const byList = (arr, k) => (a, b) => at(arr, a[k]) - at(arr, b[k]) || String(a[k] || '').localeCompare(String(b[k] || ''), 'ja', { numeric: true });
  const point = byList(S.masters.sokuten, 'sokuten'), note = byList(S.masters.note, 'note');
  const time = (a, b) => a.takenAt - b.takenAt || a.seq - b.seq;
  const safety = m => { const i = SAFETY_WORDS.findIndex(w => w.test([m.kousyu, m.syubetsu, m.saibetsu, m.note].join(' '))); return i < 0 ? 9 : i; };
  const rules = {
    1: (a, b) => point(a, b) || phaseOf(a) - phaseOf(b),
    3: (a, b) => safety(a) - safety(b),
    5: (a, b) => note(a, b) || point(a, b),
    6: (a, b) => point(a, b),
  };
  const groups = [...map.values()];
  groups.forEach(g => {
    g.rank = [g.cat || 99, ...rank(g.names)];
    g.label = g.names.filter(Boolean).join(' ／ ');
    const rule = rules[g.cat] || (() => 0);
    g.items.sort((a, b) => ordOf(a) - ordOf(b) || rule(a, b) || time(a, b));
  });
  return groups.sort((a, b) => a.rank.map((v, i) => v - b.rank[i]).find(d => d) || 0);
}
function renderPhotos() {
  const v = $('#view-photos');
  const scroll = $('#main').scrollTop;
  v.innerHTML = '';
  const proj = currentProject();
  if (!proj) { S.organize = false; v.append(emptyCard('工事が登録されていません。', '工事を登録', () => openProjectEditor(null)), importCard()); return; }
  const all = S.photos.filter(x => x.projectId === proj.id);
  const groupsAll = photoGroups(all);
  const cats = [...new Set(groupsAll.map(g => g.cat))];
  const kinds = [...new Set(groupsAll.map(g => g.names[0]))];
  const hit = (g, f) => (f.startsWith('c:') ? g.cat === +f.slice(2) : g.names[0] === f.slice(2));
  if (S.photoFilter && !groupsAll.some(g => hit(g, S.photoFilter))) S.photoFilter = '';
  const sel = el('select', { class: 'input select', 'aria-label': '分類・工種で絞り込み' });
  sel.append(el('option', { value: '' }, `すべての写真（${all.length}枚）`));
  const count = f => groupsAll.filter(g => hit(g, f)).reduce((n, g) => n + g.items.length, 0);
  sel.append(el('optgroup', { label: '分類' }, cats.map(c => el('option', { value: 'c:' + c }, `${CATS[c]}（${count('c:' + c)}枚）`))),
    el('optgroup', { label: '工種' }, kinds.map(k => el('option', { value: 'k:' + k }, `${k}（${count('k:' + k)}枚）`))));
  sel.value = S.photoFilter;
  sel.addEventListener('change', () => { S.photoFilter = sel.value; S.sel.clear(); renderPhotos(); });
  v.append(el('div', { class: 'ph-toolbar' }, el('h2', { class: 'view-title' }, '写真'), sel,
    all.length && !S.organize ? el('button', { class: 'btn', type: 'button', onclick: () => setOrganize(true) }, '☑ 整理する') : null));
  if (!all.length) { S.organize = false; v.append(emptyCard('まだ写真がありません。', '📷 撮影する', () => showView('camera')), importCard()); return; }
  const ids = new Set(all.map(m => m.id));
  [...S.sel].forEach(id => { if (!ids.has(id)) S.sel.delete(id); });
  const groups = S.photoFilter ? groupsAll.filter(g => hit(g, S.photoFilter)) : groupsAll;
  if (S.organize) v.append(organizeBar(groups));
  const io = ('IntersectionObserver' in window) ? new IntersectionObserver(ents => {
    ents.forEach(en => {
      if (!en.isIntersecting) return;
      const img = en.target;
      io.unobserve(img);
      thumbUrl(img.dataset.id).then(u => { if (u) img.src = u; });
    });
  }, { rootMargin: '300px' }) : null;
  let shown = null;
  for (const g of groups) {
    if (g.cat !== shown) { // 分類の見出し
      shown = g.cat;
      v.append(el('h3', { class: 'cat-head' + (g.cat ? '' : ' none') }, `${g.cat ? g.cat + '　' : '⚠ '}${CATS[g.cat]}（${groups.filter(x => x.cat === g.cat).reduce((n, x) => n + x.items.length, 0)}枚）`));
      if (!g.cat && !isPhone()) v.append(el('p', { class: 'muted' }, '備考が空のため、分類が決まっていません。「☑ 整理する」→ 写真を選ぶ →「分類を変える」で決めてください。'));
    }
    const grid = el('div', { class: 'grid' });
    g.items.forEach(m => {
      const img = el('img', { class: 'ph-img', alt: '', 'data-id': m.id, draggable: 'false' });
      if (io) io.observe(img); else thumbUrl(m.id).then(u => { if (u) img.src = u; });
      const item = el('button', { class: 'ph-item' + (m.skip ? ' skip' : ''), type: 'button', 'data-pid': m.id,
        onclick: () => (S.organize ? toggleSelect(m.id) : openViewer(m)) },
        img,
        notSaved(m) ? el('span', { class: 'badge-new' }, driveOnly() ? '未送信' : backupReady() ? '未記録' : '未書出') : null,
        m.skip ? el('span', { class: 'badge-skip' }, '写真帳に使わない') : null,
        S.organize ? el('span', { class: 'sel-mark' }, '✔') : null,
        el('div', { class: 'ph-cap' }, `写真${m.seq}${m.device ? `（${m.device}）` : ''}　${m.sokuten || ''}`),
        el('div', { class: 'ph-cap sub' }, `${m.note ? m.note + '　' : ''}${fmtDateTime(new Date(m.takenAt))}`));
      if (S.organize) setupPhotoDrag(item, m, g);
      grid.append(item);
    });
    const used = g.items.filter(m => !m.skip).length;
    v.append(el('div', { class: 'group' },
      el('h3', {}, el('span', {}, `${g.label}（${g.items.length}枚${used < g.items.length ? `・写真帳 ${used}枚` : ''}）`),
        S.organize ? el('button', { class: 'btn small', type: 'button', onclick: () => {
          const on = !g.items.every(m => S.sel.has(m.id));
          g.items.forEach(m => (on ? S.sel.add(m.id) : S.sel.delete(m.id)));
          refreshSelection();
        } }, 'この組を選ぶ') : null), grid));
  }
  if (S.organize) refreshSelection();
  $('#main').scrollTop = scroll;
}

/* ---------------- 写真の整理（v007） ----------------
   m.skip＝写真帳に使わない／m.order＝組の中の並び順（決めた組だけに付く） */
function setOrganize(on) {
  S.organize = on;
  S.sel.clear();
  renderPhotos();
}
function organizeBar(groups) {
  const act = (label, fn, cls = '') => el('button', { class: 'btn small need-sel ' + cls, type: 'button', onclick: fn }, label);
  return el('div', { class: 'org-bar' },
    el('div', { class: 'org-row' },
      el('b', { id: 'selCount' }, '0枚を選択中'),
      el('button', { class: 'btn small', type: 'button', onclick: () => { groups.forEach(g => g.items.forEach(m => S.sel.add(m.id))); refreshSelection(); } }, '全部選ぶ'),
      el('button', { class: 'btn small primary', type: 'button', onclick: () => setOrganize(false) }, '終わる'),
      act('選択をやめる', () => { S.sel.clear(); refreshSelection(); })),
    el('div', { class: 'org-row' },
      act('写真帳に使う', () => setSkip(false)), act('写真帳に使わない', () => setSkip(true)),
      act('◀ 前へ', () => moveSelected(-1)), act('後へ ▶', () => moveSelected(1)),
      driveOnly() ? null : act('🏷 分類を変える', openCatPicker), // スマホで変えてもパソコンに伝わらないので、パソコンだけで変える
      driveOnly() ? null : act('⇔ 着手前と完成を組にする', setPair),
      driveOnly() ? null : act('組を自動に戻す', clearPair),
      act('✎ 工種などをまとめて変更', openBulkEditor)),
    el('div', { class: 'muted' }, '写真をタップして選びます。パソコンでは、写真をドラッグしても並べ替えられます（同じ組の中）。'));
}
function toggleSelect(id) {
  if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id);
  refreshSelection();
}
function refreshSelection() {
  document.querySelectorAll('#view-photos .ph-item').forEach(b => {
    const on = S.sel.has(b.dataset.pid);
    b.classList.toggle('selected', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const c = $('#selCount');
  if (c) c.textContent = `${S.sel.size}枚を選択中`;
  document.querySelectorAll('#view-photos .need-sel').forEach(b => { b.disabled = !S.sel.size; });
}
const selectedPhotos = () => S.photos.filter(m => S.sel.has(m.id));
async function putPhotos(list) {
  await txRun('photos', 'readwrite', tx => { const st = tx.objectStore('photos'); list.forEach(m => st.put(m)); });
}
async function setSkip(skip) {
  const list = selectedPhotos();
  if (!canMark(list)) return;
  list.forEach(m => { if (skip) m.skip = true; else delete m.skip; });
  markChanged(list, 'skip');
  await putPhotos(list);
  renderPhotos();
  toast(`${list.length}枚を写真帳に${skip ? '使わない' : '使う'}ようにしました`);
}
/* 選んだ写真の分類を手で決める（v010）。「自動に戻す」で、備考の言葉からの判定に戻る */
function openCatPicker() {
  const list = selectedPhotos();
  if (!list.length || !canMark(list)) return;
  let sh = null;
  const now = new Set(list.map(catOf));
  const pick = async c => { closeSheet(sh); await setCat(list.filter(m => S.photos.includes(m)), c); };
  const examples = ['', '着手前、完成', '工事をしている様子', '標識、保安施設、誘導員、安全訓練', '材料、寸法、銘板、搬入', '試験、作動確認', '厚さ、幅、膜厚などの測定', '災害、事故、補償、環境対策'];
  sh = openSheet({
    title: `分類を変える（${list.length}枚）`,
    body: el('div', { class: 'pick-list' },
      CATS.slice(1).map((c, i) => el('button', { class: 'pick-item' + (now.size === 1 && now.has(i + 1) ? ' selected' : ''), type: 'button', onclick: () => pick(i + 1) },
        el('div', { class: 'pi-main' }, `${i + 1}　${c}`), el('div', { class: 'pi-sub' }, examples[i + 1]))),
      el('button', { class: 'pick-item', type: 'button', onclick: () => pick(0) },
        el('div', { class: 'pi-main' }, '自動に戻す'), el('div', { class: 'pi-sub' }, '黒板の備考の言葉から決めます'))),
    footer: [el('button', { class: 'btn', type: 'button', onclick: () => closeSheet(sh) }, 'キャンセル')],
  });
}
async function setCat(list, c) {
  if (!list.length || !canMark(list)) return;
  const moved = [];
  for (const m of list) {
    const before = placeKey(m);
    if (c) m.cat = c; else delete m.cat;
    if (placeKey(m) !== before && m.order !== undefined) { delete m.order; moved.push(m); } // 組が変わったら、手で決めた順番は使わない
  }
  markChanged(list, 'cat');
  markChanged(moved, 'order');
  await putPhotos(list);
  S.sel.clear();
  renderPhotos();
  toast(c ? `${list.length}枚を「${CATS[c]}」にしました` : `${list.length}枚の分類を自動に戻しました`);
}
async function saveOrder(items) {
  if (!canMark(items)) return;
  const moved = items.filter((m, i) => m.order !== ORDER_BASE + i + 1);
  items.forEach((m, i) => { m.order = ORDER_BASE + i + 1; });
  markChanged(moved, 'order');
  await putPhotos(items);
}
async function moveSelected(dir) {
  const groups = photoGroups(S.photos.filter(x => x.projectId === S.currentId));
  for (const g of groups) {
    const a = g.items, on = m => S.sel.has(m.id);
    if (!a.some(on)) continue;
    if (dir < 0) { for (let i = 1; i < a.length; i++) if (on(a[i]) && !on(a[i - 1])) [a[i - 1], a[i]] = [a[i], a[i - 1]]; }
    else { for (let i = a.length - 2; i >= 0; i--) if (on(a[i]) && !on(a[i + 1])) [a[i + 1], a[i]] = [a[i], a[i + 1]]; }
    await saveOrder(a);
  }
  renderPhotos();
}
function setupPhotoDrag(item, m, g) {
  item.draggable = true;
  item.addEventListener('dragstart', e => { S.drag = { id: m.id, key: g.key }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', m.id); });
  item.addEventListener('dragend', () => { S.drag = null; });
  const after = e => { const r = item.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
  const clear = () => item.classList.remove('drop-before', 'drop-after');
  item.addEventListener('dragover', e => {
    if (!S.drag || S.drag.key !== g.key) return; // 別の組へは動かせない（黒板の内容が変わるため）
    e.preventDefault();
    clear();
    item.classList.add(after(e) ? 'drop-after' : 'drop-before');
  });
  item.addEventListener('dragleave', clear);
  item.addEventListener('drop', async e => {
    if (!S.drag || S.drag.key !== g.key) return;
    e.preventDefault();
    clear();
    const id = S.drag.id;
    const moving = g.items.filter(x => (S.sel.has(id) ? S.sel.has(x.id) : x.id === id)); // 選んだ写真をつかんだら、まとめて動かす
    if (moving.includes(m)) return;
    const rest = g.items.filter(x => !moving.includes(x));
    rest.splice(rest.indexOf(m) + (after(e) ? 1 : 0), 0, ...moving);
    await saveOrder(rest);
    renderPhotos();
  });
}
/* 選んだ写真の工種・種別・細別をまとめて変え、黒板も描き直す */
async function openBulkEditor() {
  if (!await latestBeforeEdit(selectedPhotos())) return;
  const list = selectedPhotos();
  if (!list.length) return;
  const locked = list.filter(boardLocked).length;
  if (locked) { ask('スマホでは修正できません', `選んだ写真のうち ${locked} 枚は送信済みです。\n${LOCK_MSG}`, [{ label: 'OK', value: true, cls: 'primary' }]); return; }
  const can = list.filter(m => m.board);
  const none = list.length - can.length;
  if (!can.length) { ask('変更できません', '選んだ写真は v003 以前に撮影したため、黒板を描き直せません。', [{ label: 'OK', value: true, cls: 'primary' }]); return; }
  const bases = new Map(can.map(m => [m.id, m.sn || 0])); // 直し始めたときの状態（v009）
  const keys = ['kousyu', 'syubetsu', 'saibetsu'];
  const mixed = new Set(can.map(groupKey)).size > 1;
  S.editBoard = Object.fromEntries(keys.map(k => [k, mixed ? '' : can[0][k] || '']));
  const body = el('div', { class: 'field-list' });
  let sh = null;
  const close = () => { S.editBoard = null; closeSheet(sh); };
  const render = () => {
    body.innerHTML = '';
    body.append(el('p', { class: 'muted' }, `選んだ ${can.length} 枚を、下の工種・種別・細別にそろえ、写真の黒板も描き直します（元の黒板は残りません）。測点・施工者・備考・撮影日は変わりません。` +
      (none ? `\n⚠ ほかの ${none} 枚は v003 以前の写真で、黒板を描き直せないため変えません。` : '') +
      (mixed ? '\n今は写真ごとに工種などが違います。' : '')));
    keys.forEach(k => {
      const val = S.editBoard[k];
      body.append(el('button', { class: 'field-row', type: 'button', onclick: () => pickField(k).then(() => { if (S.editBoard) render(); }) },
        el('span', { class: 'f-label' }, FIELD_LABELS[k]), el('span', { class: 'f-value' + (val ? '' : ' empty') }, val || '空欄（タップして選ぶ）'), el('span', { class: 'f-arrow' }, '›')));
    });
  };
  render();
  sh = openSheet({
    title: '工種などをまとめて変更', body, onClose: close,
    footer: [el('button', { class: 'btn', type: 'button', onclick: close }, 'キャンセル'),
      el('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const nb = { ...S.editBoard };
        if (!nb.kousyu) { toast('工種を選んでください'); return; }
        if (S.busy) return;
        close();
        await bulkChange(can, nb, bases);
      } }, `${can.length}枚を変更する`)],
  });
}
async function bulkChange(list, nb, bases = new Map()) {
  const target = list.filter(m => ['kousyu', 'syubetsu', 'saibetsu'].some(k => (m[k] || '') !== nb[k]));
  if (!target.length) { toast('変わるところがありません'); return; }
  S.busy = true;
  const pg = openProgress('黒板を描き直しています');
  const failed = [];
  let other = 0; // ほかのパソコンの内容を残した・決めなかった枚数
  try {
    const online = target.filter(shared), local = target.filter(m => !shared(m));
    if (online.length) {
      pg.set('ドライブに記録しています', 0, 1);
      try {
        const r = await saveText(online.map(m => ({ m, v: { ...textOf(m), ...nb }, base: bases.get(m.id) || 0 })), (i, n) => pg.set(`${i} / ${n} 枚`, i, n));
        failed.push(...r.failed);
        if (r.other) other = r.other;
      } catch (e) { failed.push(`${online.length}枚：${e.message || e}`); }
    }
    for (let i = 0; i < local.length; i++) {
      const m = local[i];
      pg.set(`${i + 1} / ${local.length} 枚`, i + 1, local.length);
      try { await redrawPhotoBoard(m, { ...m, ...nb }, true); } catch (e) { failed.push(`写真${m.seq}：${e.message || e}`); }
    }
  } finally {
    S.busy = false;
    pg.close();
    S.sel.clear();
    renderTop();
    rerenderView();
    scheduleSync(3000);
  }
  if (failed.length) await ask('一部の写真を変更できませんでした', failed.slice(0, 10).join('\n'), [{ label: 'OK', value: true, cls: 'primary' }]);
  else toast(`${target.length - other}枚を変更しました` + (other ? `（${other}枚は変えていません）` : ''));
}
async function openViewer(m) {
  const blob = await dbGet('images', m.id);
  if (!blob) { toast('画像が見つかりません'); return; }
  const url = URL.createObjectURL(blob);
  const rows = [
    ['写真番号', String(m.seq)], ['端末', m.device || 'この端末'], ['工種', m.kousyu], ['種別', m.syubetsu], ['細別', m.saibetsu], ['測点', m.sokuten],
    ['撮影日時', fmtDateTime(new Date(m.takenAt))], ['施工者', m.contractor], ['備考', m.note],
    ['分類', `${CATS[catOf(m)]}（${m.cat ? '手で変更' : '自動'}）`],
    ['写真帳', m.skip ? '使わない' : '使う'],
    ['状態', boardLocked(m) ? 'ドライブへ送信済み（黒板の修正はパソコンで）' : shared(m) ? (m.editBy ? `「${m.editBy}」が黒板を修正（${recorded(m) ? 'ドライブに記録済み' : 'まだ記録していません'}）` : 'ドライブの写真（黒板は撮影したときのまま）') : driveOnly() ? 'まだドライブへ送っていません' : m.exported ? '書き出し済み' : 'まだ書き出していません'], ['画像', `${m.width}×${m.height}　${fmtSize(m.size)}`],
  ];
  let sh = null;
  const close = () => { URL.revokeObjectURL(url); closeSheet(sh); };
  sh = openSheet({
    title: `写真 ${m.seq}`, wide: true,
    body: el('div', {}, el('img', { class: 'viewer-img', src: url, alt: '' }),
      el('table', { class: 'meta-table' }, rows.map(([k, val]) => el('tr', {}, el('th', {}, k), el('td', {}, val || '—'))))),
    footer: [
      el('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await deletePhoto(m)) close(); } }, '🗑 削除'),
      el('button', { class: 'btn', type: 'button', onclick: () => shareOrDownload(new File([blob], photoFileName(m), { type: 'image/jpeg' })) }, '↗ 共有'),
      el('button', { class: 'btn', type: 'button', onclick: async () => { if (await openPhotoBoardEditor(m)) { close(); if (S.photos.includes(m)) openViewer(m); } } }, '✎ 黒板を修正'),
      el('button', { class: 'btn primary', type: 'button', onclick: close }, '閉じる'),
    ],
    onClose: close,
  });
}

/* ---------------- 撮影後の黒板の修正（v004） ----------------
   撮影時の黒板の位置・大きさ（m.board）に、直した黒板をそのまま上から描き直す。
   黒板は不透明なので、古い黒板は完全に隠れる。写真番号・撮影日時は変えない。 */
function photoRows(m, b) {
  const p = S.projects.find(x => x.id === m.projectId);
  return [
    ['工事名', p ? p.name : ''], ['工種', b.kousyu], ['種別', b.syubetsu], ['細別', b.saibetsu],
    ['測点', b.sokuten], ['撮影日', fmtDate(new Date(m.takenAt))], ['施工者', b.contractor], ['備考', b.note],
  ];
}
async function openPhotoBoardEditor(m) {
  if (boardLocked(m)) {
    ask('スマホでは修正できません', LOCK_MSG, [{ label: 'OK', value: true, cls: 'primary' }]);
    return Promise.resolve(false);
  }
  if (!m.board) {
    ask('黒板を修正できません', 'この写真は v003 以前に撮影したため、黒板の位置が記録されていません。\nv004 以降に撮影した写真だけ修正できます。', [{ label: 'OK', value: true, cls: 'primary' }]);
    return Promise.resolve(false);
  }
  if (!await latestBeforeEdit([m])) return false;
  if (!S.photos.includes(m)) { toast('この写真は、ほかのパソコンで削除されました', 4000); return true; }
  const base = m.sn || 0; // 直し始めたときの状態（v009）
  const keys = ['kousyu', 'syubetsu', 'saibetsu', 'sokuten', 'contractor', 'note'];
  S.editBoard = Object.fromEntries(keys.map(k => [k, m[k] || '']));
  return new Promise(resolve => {
    let done = false, sh = null;
    const body = el('div', { class: 'field-list' });
    const fin = v => { if (done) return; done = true; S.editBoard = null; closeSheet(sh); resolve(v); };
    const render = () => {
      body.innerHTML = '';
      body.append(el('p', { class: 'muted' }, `写真 ${m.seq} の黒板を直します。保存すると、写真の黒板が描き直されます（元の黒板は残りません）。`));
      body.append(el('button', { class: 'btn', type: 'button', style: 'margin-bottom:8px', onclick: async () => {
        const p = await pickPresetOnly();
        if (!p) return;
        PRESET_KEYS.forEach(k => { if (k === 'note' && !p.board.note) return; S.editBoard[k] = p.board[k] || ''; });
        render();
      } }, '📋 黒板セットから選ぶ'));
      for (const k of keys) {
        const val = S.editBoard[k];
        body.append(el('button', { class: 'field-row', type: 'button', onclick: () => pickField(k).then(render) },
          el('span', { class: 'f-label' }, FIELD_LABELS[k]),
          el('span', { class: 'f-value' + (val ? '' : ' empty') }, val || 'タップして選ぶ'),
          el('span', { class: 'f-arrow' }, '›')));
      }
      body.append(el('div', { class: 'field-row static' }, el('span', { class: 'f-label' }, '撮影日'),
        el('span', { class: 'f-value' }, fmtDate(new Date(m.takenAt)) + '（変わりません）')));
    };
    render();
    sh = openSheet({
      title: `写真 ${m.seq} の黒板を修正`, body,
      footer: [
        el('button', { class: 'btn', type: 'button', onclick: () => fin(false) }, 'キャンセル'),
        el('button', { class: 'btn primary', type: 'button', onclick: async () => {
          const nb = S.editBoard;
          if (!nb || S.busy) return;
          if (keys.every(k => (nb[k] || '') === (m[k] || ''))) { fin(false); return; }
          S.busy = true;
          try {
            if (shared(m)) {
              toast('ドライブに記録しています…', 60000);
              const r = await saveText([{ m, v: { ...nb }, base }]);
              renderTop();
              rerenderView();
              if (!S.photos.includes(m)) { toast(r.failed[0], 4000); fin(true); return; } // 先に削除されていた
              if (r.failed.length) throw new Error(r.failed[0]);
              if (r.later) { toast('保存していません'); return; }
              toast(r.other ? 'ほかのパソコンの内容にしました' : `写真 ${m.seq} の黒板を直しました`);
              fin(true);
              return;
            }
            await redrawPhotoBoard(m, nb);
            toast(`写真 ${m.seq} の黒板を直しました`);
            fin(true);
          } catch (e) {
            toast('直せませんでした：' + (e.message || e), 4000);
          } finally { S.busy = false; }
        } }, '保存'),
      ],
      onClose: () => fin(false),
    });
  });
}
/* 黒板セットの一覧から1つ選ぶだけ（撮影用の黒板は変えない） */
function pickPresetOnly() {
  if (!S.presets.length) { toast('黒板セットが登録されていません'); return Promise.resolve(null); }
  return new Promise(resolve => {
    let done = false, sh = null;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    const list = el('div', { class: 'pick-list' }, S.presets.map((p, i) => el('button', { class: 'pick-item', type: 'button', onclick: () => fin(p) },
      el('div', { class: 'pi-main' }, `${i + 1}. ${p.name}`),
      el('div', { class: 'pi-sub' }, [p.board.kousyu, p.board.syubetsu, p.board.saibetsu].filter(Boolean).join(' › ')))));
    sh = openSheet({ title: '黒板セットから選ぶ', body: list, footer: [el('button', { class: 'btn', type: 'button', onclick: () => fin(null) }, 'キャンセル')], onClose: () => fin(null) });
  });
}
/* 写真の黒板の位置に、nb の文字の黒板を上から描く */
async function drawOnPhoto(blob, m, nb) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  if (bmp.close) bmp.close();
  const W = c.width, H = c.height, p = m.board;
  const bw = p.w * W;
  drawBoard(ctx, p.x * W, p.y * H, bw, bw * BOARD_RATIO, photoRows(m, nb));
  return { out: await canvasToBlob(c, 'image/jpeg', JPEG_Q), thumb: await makeThumb(c) };
}
async function redrawPhotoBoard(m, nb, quiet = false) {
  if (boardLocked(m)) throw new Error('ドライブへ送った写真なので、パソコンで直してください');
  const blob = await dbGet('images', m.id);
  if (!blob) throw new Error('画像が見つかりません');
  const { out, thumb } = await drawOnPhoto(blob, m, nb);
  const viaDrive = shared(m); // ドライブに記録する写真は、原本を差し替えない（v009）
  // ドライブに送ってあれば、次の送信で古いファイルと置き換える
  const oldKey = placeKey(m);
  if (!viaDrive && !m.imported && (m.backedUp || m.drivePath)) {
    if (!m.driveOld) m.driveOld = { project: m.driveProject || '', path: m.drivePath || drivePath(m) };
  }
  for (const k of ['kousyu', 'syubetsu', 'saibetsu', 'sokuten', 'contractor', 'note']) m[k] = nb[k] || '';
  if (placeKey(m) !== oldKey) delete m.order; // 組が変わったら、手で決めた順番は使わない
  m.size = out.size;
  m.rev = (m.rev || 0) + 1;
  if (viaDrive || m.imported) m.editedAt = Date.now(); // 写真そのものは送り直さない
  else m.backedUp = false;
  m.exported = false; // 書き出し済みでも、直した写真をもう一度書き出せるように
  await txRun(['photos', 'images', 'thumbs'], 'readwrite', tx => {
    tx.objectStore('photos').put(m);
    tx.objectStore('images').put(out, m.id);
    tx.objectStore('thumbs').put(thumb, m.id);
  });
  dropThumb(m.id);
  if (quiet) return; // まとめて変更するときは、最後に1回だけ画面を直す
  renderTop();
  rerenderView();
  scheduleSync(3000);
}
async function deletePhoto(m) {
  const viaDrive = shared(m);
  if (viaDrive && !canMark([m])) return false;
  const ok = await confirmDlg('写真の削除', viaDrive
    ? `写真 ${m.seq} を削除します。\nほかのパソコンからも消えます。\n\nドライブの原本は残ります。「☁ ドライブから取り込む」で戻せます。`
    : `写真 ${m.seq} を削除します。${notSaved(m) ? `\n⚠ この写真はまだ${notSavedWord()}いません。` : ''}\n元に戻せません。`, '削除する', 'danger');
  if (!ok) return false;
  if (viaDrive) {
    try { await inShare(() => sendEdits(projectOf(m), [{ id: m.id, del: true }])); }
    catch (e) { await ask('削除できませんでした', `${e.message || e}\n写真はそのまま残っています。`, [{ label: 'OK', value: true, cls: 'primary' }]); return false; }
  }
  await removeLocal(m);
  if (!viaDrive && m.imported && !S.dropped.includes(m.id)) { S.dropped.push(m.id); await kvSet('dropped', S.dropped); } // 次の取り込みで勝手に戻らないように
  renderTop();
  rerenderView();
  toast('削除しました');
  return true;
}

/* ---------------- 書き出し（ZIP） ---------------- */
function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, '').slice(0, 60);
}
function photoFileName(m) {
  const parts = [pad(m.seq, 4)];
  if (m.sokuten) parts.push(safeName(m.sokuten));
  parts.push(stamp(new Date(m.takenAt)));
  if (m.device) parts.push(safeName(m.device)); // 取り込んだ写真は、番号が重なるので端末名を付ける（v007）
  return parts.join('_') + '.jpg';
}
function photoPath(m) {
  const dirs = [safeName(m.kousyu) || '未分類'];
  if (safeName(m.syubetsu)) dirs.push(safeName(m.syubetsu));
  if (safeName(m.saibetsu)) dirs.push(safeName(m.saibetsu));
  return dirs.join('/') + '/' + photoFileName(m);
}
function stat(label, num, cls) {
  return el('div', { class: 'stat ' + (cls || '') }, el('div', { class: 'st-label' }, label), el('div', { class: 'st-num' }, num));
}
function renderExport() {
  const v = $('#view-export');
  v.innerHTML = '';
  v.append(el('h2', { class: 'view-title' }, '書き出し・取り込み'));
  const proj = currentProject();
  if (!proj) { v.append(emptyCard('工事が登録されていません。', '工事を登録', () => openProjectEditor(null)), importCard()); return; }
  const all = S.photos.filter(x => x.projectId === proj.id);
  v.append(importCard()); // 最初にすることなので、いちばん上に置く（パソコンだけ）
  v.append(el('div', { class: 'card' },
    el('div', { class: 'muted' }, '工事'),
    el('div', { class: 'big-name' }, proj.name),
    el('div', { class: 'stat-grid' }, stat('写真', all.length, ''), stat('未分類', all.filter(m => !catOf(m)).length, all.some(m => !catOf(m)) ? 'warn' : 'ok')),
    el('div', { class: 'muted' }, '最後の書き出し：' + (S.lastExportAt ? fmtDateTime(new Date(S.lastExportAt)) : 'まだありません'))));
  const album = albumCard(proj, all);
  if (album) v.append(album);
  const area = el('div', { id: 'exportArea' });
  v.append(el('div', { class: 'card' },
    el('div', { class: 'btn-col' },
      el('button', { class: 'btn primary big', type: 'button', disabled: all.length === 0, onclick: () => doExport(proj, all) }, `📤 この工事の全写真を書き出す（${all.length}枚）`)),
    area));
  const others = S.projects.filter(p => p.id !== proj.id)
    .map(p => ({ p, n: S.photos.filter(x => x.projectId === p.id && notSaved(x)).length })).filter(o => o.n > 0);
  if (others.length) {
    const c = el('div', { class: 'card' }, el('h3', {}, backupReady() ? 'ほかの工事に、ドライブへ記録できていない写真があります' : 'ほかの工事にも未書き出しがあります'));
    others.forEach(o => c.append(el('div', { class: 'list-row' },
      el('div', { class: 'list-main' }, o.p.name, el('div', { class: 'sub' }, `${backupReady() ? '未記録' : '未書き出し'} ${o.n} 枚`)),
      el('button', { class: 'btn small', type: 'button', onclick: () => setCurrent(o.p.id) }, 'この工事へ'))));
    v.append(c);
  }
  v.append(el('div', { class: 'card' }, el('h3', {}, 'ZIPの中身'),
    el('div', { class: 'tree-text' }, `${safeName(proj.name)}_日付-時刻/\n  写真一覧.csv   （Excelで開けます）\n  data.json      （写真の情報の控え）\n  1_着手前・完成/\n    001_工種_測点_備考.jpg\n  2_施工状況/\n    …（並び順の番号）`),
    el('p', { class: 'muted' }, backupReady() ? '「写真」の画面と同じ順番で入ります。仕上がった写真の控えとして保存してください。' : '書き出すまで、写真はこの端末の中にしかありません。こまめに書き出して、パソコンやGoogleドライブに保存してください。')));
}
/* ---------------- 写真帳（v011） ----------------
   ページ割り（albumPages）を1つ作り、PDFとExcelの両方をそこから作る。寸法は mm、用紙はA4縦
   ・着手前・完成：左右に並べて3組　・ほかの分類：写真3枚と説明欄　・分類が変わるところでページを変える */
const AL = {
  x: 14.5, y: 13, w: 181, head: 9,
  sub: 7.5, title: 7, photoRow: 67, cap: 7, gap: 2, col: 89, mid: 3, pw: 86.6, ph: 64.95,  // 横並び
  top: 2.5, row: 10.2, gap3: 3, c1: 108.5, c2: 2.5, c3: 19, c4: 51, pw3: 106, ph3: 79.5,   // 3枚
};
const AL_FONT = 'BIZ UDPゴシック';
const phaseOf = m => (/前/.test(m.note || '') ? 0 : /^(完成|完了|竣工)/.test(m.note || '') ? 2 : 1); // 0＝着手前、2＝完成、1＝備考からは分からない
/* 着手前と完成の組。手で決めた組（完成側の m.pair＝着手前側の写真の番号） → 種別・細別まで同じ → 工種と測点が同じ、の順で決める */
function pairRows(items) {
  const byId = new Map(items.map(m => [m.id, m])), partner = new Map(), used = new Set();
  const join = (l, r) => { partner.set(l.id, r); used.add(l.id); used.add(r.id); };
  for (const r of items) {
    const l = r.pair && byId.get(r.pair);
    if (l && l !== r && !used.has(l.id) && !used.has(r.id)) join(l, r);
  }
  const keys = [m => JSON.stringify([m.kousyu, m.sokuten, m.syubetsu, m.saibetsu]), m => JSON.stringify([m.kousyu, m.sokuten])];
  for (const key of keys) {
    for (const l of items) {
      if (used.has(l.id) || phaseOf(l) !== 0) continue;
      const r = items.find(x => !used.has(x.id) && phaseOf(x) === 2 && key(x) === key(l));
      if (r) join(l, r);
    }
  }
  const rows = [];
  for (const m of items) {
    if (partner.has(m.id)) rows.push([m, partner.get(m.id)]);
    else if (!used.has(m.id)) rows.push(phaseOf(m) === 0 ? [m, null] : [null, m]);
  }
  return rows;
}
function albumPages(proj, list) {
  const pages = [{ type: 'cover' }];
  const groups = photoGroups(list.filter(m => !m.skip));
  let no = 0;
  for (const cat of [...new Set(groups.map(g => g.cat))]) {
    const items = groups.filter(g => g.cat === cat).flatMap(g => g.items);
    const title = cat ? `${cat}　${CATS[cat]}` : CATS[0];
    const cells = cat === 1 ? pairRows(items).map(r => r.map(m => m && { m, no: ++no })) : items.map(m => ({ m, no: ++no }));
    for (let i = 0; i < cells.length; i += 3) pages.push({ type: cat === 1 ? 'pair' : 'three', cat, title, cells: cells.slice(i, i + 3) });
  }
  return pages;
}
const albumDate = m => fmtDate(new Date(m.takenAt));
const albumCover = proj => [['工事名', proj.name], ['工事場所', proj.place || ''], ['工期', ''], ['発注者', ''], ['施工者', proj.contractor || '']];
const albumInfo = c => [['番号', `No.${c.no}`], ['工種', c.m.kousyu], ['種別', c.m.syubetsu], ['細別', c.m.saibetsu], ['測点', c.m.sokuten], ['撮影日', albumDate(c.m)], ['備考', c.m.note], ['記入欄', '']];
const albumPairTitle = row => { const m = (row[0] || row[1]).m; return `${m.kousyu || '工種なし'}　測点：${m.sokuten || '—'}`; };
const albumCaption = c => `No.${c.no}　${c.m.note || ''}　撮影日 ${albumDate(c.m)}`;
const albumEmpty = side => (side ? '（完成の写真がありません）' : '（着手前の写真がありません）');
/* 写真帳に入れる写真。印刷にちょうどよい大きさに縮める（約290dpi） */
async function albumPhoto(m) {
  const blob = await dbGet('images', m.id);
  if (!blob) return null;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.fillRect(0, 0, 1200, 900);
  const k = Math.min(1200 / bmp.width, 900 / bmp.height);
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, (1200 - bmp.width * k) / 2, (900 - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  bmp.close();
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  if (!out) throw new Error('写真を縮められませんでした');
  return new Uint8Array(await out.arrayBuffer());
}
const albumCells = pages => pages.flatMap(p => (p.cells || []).flat()).filter(Boolean);

/* ---- PDF：文字と線は1ページ1枚の白黒の絵（300dpi）にし、写真はその上に置く。どの端末でも同じ見た目になる */
async function buildAlbumPdf(proj, pages, photos, onPage) {
  const parts = [], offsets = [], enc = new TextEncoder();
  let size = 0;
  const put = d => { const u = typeof d === 'string' ? enc.encode(d) : d; parts.push(u); size += u.length; };
  const begin = n => { offsets[n] = size; put(`${n} 0 obj\n`); };
  const stream = (n, dict, data) => { begin(n); put(`<<${dict}/Length ${data.length}>>\nstream\n`); put(data); put('\nendstream\nendobj\n'); };
  let next = 3;
  const imgObj = new Map(), pageObjs = [], D = 300 / 25.4, K = 72 / 25.4, W = 2480, H = 3508;
  put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  for (const c of albumCells(pages)) {
    const data = photos.get(c.m.id);
    if (!data) continue;
    imgObj.set(c.m.id, next);
    stream(next++, '/Type/XObject/Subtype/Image/Width 1200/Height 900/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode', data);
  }
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d', { willReadFrequently: true });
  for (let i = 0; i < pages.length; i++) {
    x.fillStyle = '#fff';
    x.fillRect(0, 0, W, H);
    const placed = drawAlbumPage(x, D, proj, pages[i], `${i + 1} ／ ${pages.length}`, id => imgObj.has(id));
    const rgba = x.getImageData(0, 0, W, H).data, gray = new Uint8Array(W * H);
    for (let k = 0; k < gray.length; k++) gray[k] = rgba[k * 4];
    const z = new Uint8Array(await new Response(new Blob([gray]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const layer = next++, content = next++, page = next++;
    stream(layer, `/Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode`, z);
    const n = v => v.toFixed(2);
    stream(content, '', enc.encode(`q ${n(210 * K)} 0 0 ${n(297 * K)} 0 0 cm /T Do Q\n` +
      placed.map((p, k) => `q ${n(p.w * K)} 0 0 ${n(p.h * K)} ${n(p.x * K)} ${n((297 - p.y - p.h) * K)} cm /P${k} Do Q\n`).join('')));
    begin(page);
    put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(210 * K)} ${n(297 * K)}]/Contents ${content} 0 R/Resources<</XObject<</T ${layer} 0 R${placed.map((p, k) => `/P${k} ${imgObj.get(p.id)} 0 R`).join('')}>>>>>>\nendobj\n`);
    pageObjs.push(page);
    if (onPage) onPage(i + 1);
    await new Promise(r => setTimeout(r, 0));
  }
  begin(1);
  put('<</Type/Catalog/Pages 2 0 R>>\nendobj\n');
  begin(2);
  put(`<</Type/Pages/Count ${pageObjs.length}/Kids[${pageObjs.map(o => `${o} 0 R`).join(' ')}]>>\nendobj\n`);
  const xref = size;
  put(`xref\n0 ${next}\n0000000000 65535 f \n` + Array.from({ length: next - 1 }, (_, i) => `${String(offsets[i + 1]).padStart(10, '0')} 00000 n \n`).join(''));
  put(`trailer\n<</Size ${next}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
/* 1ページ分の文字と線を描き、写真を置く場所を返す。D＝1mmあたりの点の数 */
function drawAlbumPage(x, D, proj, pg, pageNo, hasPhoto) {
  const placed = [];
  const line = (x1, y1, x2, y2, w, color = '#000') => { x.strokeStyle = color; x.lineWidth = w * D; x.beginPath(); x.moveTo(x1 * D, y1 * D); x.lineTo(x2 * D, y2 * D); x.stroke(); };
  const box = (l, t, w, h, fill) => { if (fill) { x.fillStyle = fill; x.fillRect(l * D, t * D, w * D, h * D); } x.strokeStyle = '#808080'; x.lineWidth = 0.25 * D; x.strokeRect(l * D, t * D, w * D, h * D); };
  const text = (s, l, t, w, h, pt, o = {}) => { // 枠より長い文字は、入る大きさまで縮める
    s = String(s || '').replace(/\s+/g, m => (m.includes('　') ? m : ' '));
    if (!s) return;
    const font = z => `${o.bold ? 'bold ' : ''}${z * D * 25.4 / 72}px "${AL_FONT}","BIZ UDPGothic","Yu Gothic","Meiryo","Noto Sans JP",sans-serif`;
    x.font = font(pt);
    const wd = x.measureText(s).width;
    if (wd > w * D) x.font = font(pt * w * D / wd * 0.99);
    x.fillStyle = o.color || '#000';
    x.textBaseline = 'middle';
    x.textAlign = o.align || 'left';
    x.fillText(s, (o.align === 'center' ? l + w / 2 : o.align === 'right' ? l + w : l) * D, (t + h / 2) * D);
  };
  const photo = (c, l, t, w, h) => { if (hasPhoto(c.m.id)) placed.push({ id: c.m.id, x: l, y: t, w, h }); else text('（写真の本体が、この端末にありません）', l, t, w, h, 10, { align: 'center', color: '#808080' }); };
  text(pageNo, AL.x, 284, AL.w, 6, 9, { align: 'center' });
  if (pg.type === 'cover') {
    text('工　事　写　真　帳', AL.x, 73, AL.w, 24, 28, { bold: true, align: 'center' });
    albumCover(proj).forEach(([a, b], i) => {
      const t = 115 + i * 14;
      box(AL.x, t, 42, 14, '#f2f2f2'); box(AL.x + 42, t, AL.w - 42, 14);
      text(a, AL.x + 2, t, 38, 14, 12, { bold: true, align: 'center' });
      text(b, AL.x + 46, t, AL.w - 50, 14, 13);
    });
    return placed;
  }
  text(pg.title, AL.x + 1, AL.y, 90, AL.head, 13, { bold: true });
  text(proj.name, AL.x + 92, AL.y, AL.w - 93, AL.head, 9, { align: 'right' });
  line(AL.x, AL.y + AL.head, AL.x + AL.w, AL.y + AL.head, 0.6);
  let t = AL.y + AL.head;
  if (pg.type === 'pair') {
    const xs = [AL.x, AL.x + AL.col + AL.mid];
    ['着　手　前', '完　成'].forEach((s, k) => { box(xs[k], t + 0.4, AL.col, AL.sub - 0.4, '#f2f2f2'); text(s, xs[k], t, AL.col, AL.sub, 11, { bold: true, align: 'center' }); });
    t += AL.sub;
    for (const row of pg.cells) {
      text(albumPairTitle(row), AL.x + 1, t, AL.w - 2, AL.title, 10.5, { bold: true });
      row.forEach((c, k) => {
        box(xs[k], t + AL.title, AL.col, AL.photoRow);
        box(xs[k], t + AL.title + AL.photoRow, AL.col, AL.cap);
        if (c) {
          photo(c, xs[k] + 1.2, t + AL.title + 1, AL.pw, AL.ph);
          text(albumCaption(c), xs[k] + 1, t + AL.title + AL.photoRow, AL.col - 2, AL.cap, 9.5, { align: 'center' });
        } else text(albumEmpty(k), xs[k], t + AL.title, AL.col, AL.photoRow, 10, { align: 'center', color: '#808080' });
      });
      t += AL.title + AL.photoRow + AL.cap + AL.gap;
    }
    return placed;
  }
  t += AL.top;
  for (const c of pg.cells) {
    box(AL.x, t, AL.c1, AL.row * 8);
    photo(c, AL.x + 1.2, t + 1, AL.pw3, AL.ph3);
    const l = AL.x + AL.c1 + AL.c2;
    albumInfo(c).forEach(([a, b], j) => {
      box(l, t + j * AL.row, AL.c3, AL.row, '#f2f2f2'); box(l + AL.c3, t + j * AL.row, AL.c4, AL.row);
      text(a, l + 1, t + j * AL.row, AL.c3 - 2, AL.row, 9.5, { bold: true, align: 'center' });
      text(b, l + AL.c3 + 3.5, t + j * AL.row, AL.c4 - 5, AL.row, 10.5);
    });
    t += AL.row * 8 + AL.gap3;
  }
  return placed;
}

/* ---- Excel：分類ごとにシートを分ける。セルの結合はしない */
function buildAlbumXlsx(proj, pages, photos) {
  const enc = new TextEncoder(), now = new Date(), files = [];
  const esc = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const add = (name, data) => files.push({ name, data: typeof data === 'string' ? enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + data) : data, date: now });
  // 書式：同じものは1つにまとめて番号で使う
  const reg = first => { const a = [...first]; return { a, id: s => { let i = a.indexOf(s); if (i < 0) i = a.push(s) - 1; return i; } }; };
  // 標準の文字は「ＭＳ ゴシック 12」にする。数字の幅がちょうど8点になり、画面と印刷で列の幅が変わらない（ほかの文字だと印刷で約6%広がる）
  const fonts = reg(['<font><sz val="12"/><name val="ＭＳ ゴシック"/><family val="3"/><charset val="128"/></font>']);
  const fills = reg(['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']);
  const borders = reg(['<border><left/><right/><top/><bottom/><diagonal/></border>']);
  const xfs = reg(['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']);
  const side = (n, s) => (s ? `<${n} style="${s}"><color rgb="FF${s === 'medium' ? '000000' : '808080'}"/></${n}>` : `<${n}/>`);
  const style = ({ pt = 10, bold, color = '000000', gray, bd = '', h = 'left', indent, shrink } = {}) => {
    const f = fonts.id(`<font>${bold ? '<b/>' : ''}<sz val="${pt}"/><color rgb="FF${color}"/><name val="${AL_FONT}"/><family val="3"/><charset val="128"/></font>`);
    const l = fills.id(gray ? '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>' : fills.a[0]);
    const b = borders.id(`<border>${side('left', bd.includes('l') && 'thin')}${side('right', bd.includes('r') && 'thin')}${side('top', bd.includes('t') && 'thin')}${side('bottom', bd.includes('B') ? 'medium' : bd.includes('b') && 'thin')}<diagonal/></border>`);
    return xfs.id(`<xf numFmtId="49" fontId="${f}" fillId="${l}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="center"${indent ? ' indent="1"' : ''}${shrink ? ' shrinkToFit="1"' : ''}/></xf>`);
  };
  const st = {
    head: style({ pt: 13, bold: true, bd: 'B' }), headR: style({ pt: 9, bd: 'B', h: 'right' }), headM: style({ bd: 'B' }),
    sub: style({ pt: 11, bold: true, gray: true, bd: 'lrtb', h: 'center' }), pair: style({ pt: 10.5, bold: true }),
    frame: style({ color: '808080', bd: 'lrtb', h: 'center' }), cap: style({ pt: 9.5, bd: 'lrtb', h: 'center', shrink: true }),
    label: style({ pt: 9.5, bold: true, gray: true, bd: 'lrtb', h: 'center' }), val: style({ pt: 10.5, bd: 'lrtb', indent: true, shrink: true }),
    pT: style({ bd: 'lrt' }), pM: style({ bd: 'lr' }), pB: style({ bd: 'lrb' }),
    cTitle: style({ pt: 28, bold: true, h: 'centerContinuous' }), cLabel: style({ pt: 12, bold: true, gray: true, bd: 'lrtb', h: 'center' }), cVal: style({ pt: 13, bd: 'lrtb', indent: true, shrink: true }),
  };
  const EMU = 36000, media = new Map(), sheets = [];
  const newSheet = (name, cols) => { const s = { name, cols, rows: [], breaks: [], pics: [] }; sheets.push(s); return s; };
  const row = (s, mm, cells = {}) => { s.rows.push({ mm, cells }); return s.rows.length; };
  const pic = (s, c, col, r, w, h) => { if (photos.get(c.m.id)) s.pics.push({ id: c.m.id, no: c.no, col, row: r - 1, w, h, dx: (s.cols[col] - w) / 2 }); };
  const cover = newSheet('表紙', [42, 139]);
  row(cover, 60);
  row(cover, 24, { A: ['工　事　写　真　帳', st.cTitle], B: ['', st.cTitle] });
  row(cover, 18);
  albumCover(proj).forEach(([a, b]) => row(cover, 14, { A: [a, st.cLabel], B: [b, st.cVal] }));
  let s = null, cat = null;
  for (const pg of pages) {
    if (pg.type === 'cover') continue;
    const pair = pg.type === 'pair';
    if (pg.cat !== cat) { cat = pg.cat; s = newSheet(cat ? `${cat}_${CATS[cat]}` : CATS[0], pair ? [AL.col, AL.mid, AL.col] : [AL.c1, AL.c2, AL.c3, AL.c4]); } else s.breaks.push(s.rows.length);
    row(s, AL.head, pair ? { A: [pg.title, st.head], B: ['', st.headM], C: [proj.name, st.headR] } : { A: [pg.title, st.head], B: ['', st.headM], C: ['', st.headM], D: [proj.name, st.headR] });
    if (pair) {
      row(s, AL.sub, { A: ['着　手　前', st.sub], C: ['完　成', st.sub] });
      for (const r of pg.cells) {
        row(s, AL.title, { A: [albumPairTitle(r), st.pair] });
        const [a, c] = r, word = (cell, k) => (!cell ? albumEmpty(k) : photos.get(cell.m.id) ? '' : '（写真の本体が、この端末にありません）');
        const n = row(s, AL.photoRow, { A: [word(a, 0), st.frame], C: [word(c, 1), st.frame] });
        if (a) pic(s, a, 0, n, 83.2, 62.4);
        if (c) pic(s, c, 2, n, 83.2, 62.4);
        row(s, AL.cap, { A: [a ? albumCaption(a) : '', st.cap], C: [c ? albumCaption(c) : '', st.cap] });
        row(s, AL.gap);
      }
    } else {
      row(s, AL.top);
      for (const c of pg.cells) {
        const n = s.rows.length + 1;
        albumInfo(c).forEach(([a, b], j) => row(s, AL.row, { A: [j === 3 && !photos.get(c.m.id) ? '（写真の本体が、この端末にありません）' : '', j === 0 ? st.pT : j === 7 ? st.pB : st.pM], C: [a, st.label], D: [b, st.val] }));
        pic(s, c, 0, n, 102, 76.5);
        row(s, AL.gap3);
      }
    }
  }
  const NS = 'http://schemas.openxmlformats.org/', REL = NS + 'officeDocument/2006/relationships', PKG = NS + 'package/2006/';
  const rels = list => `<Relationships xmlns="${PKG}relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const inch = mm => (mm / 25.4).toFixed(4);
  sheets.forEach((sh, i) => {
    const n = i + 1;
    // Excelは、印刷すると行の高さが約6%縮むことがある。縮んでも写真が枠からはみ出さず、縮まなくても1ページに収まる寸法にしてある
    const rowsXml = sh.rows.map((r, k) => `<row r="${k + 1}" ht="${(r.mm * 1.018 / 25.4 * 72).toFixed(2)}" customHeight="1">${Object.entries(r.cells).map(([c, [v, f]]) => (v ? `<c r="${c}${k + 1}" s="${f}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>` : `<c r="${c}${k + 1}" s="${f}"/>`)).join('')}</row>`).join('');
    add(`xl/worksheets/sheet${n}.xml`, `<worksheet xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${REL}"><sheetViews><sheetView showGridLines="0" view="pageBreakPreview" zoomScale="80" zoomScaleNormal="100" workbookViewId="0"${i ? '' : ' tabSelected="1"'}/></sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
      `<cols>${sh.cols.map((mm, k) => `<col min="${k + 1}" max="${k + 1}" width="${(mm / 25.4 * 96 / 8).toFixed(3)}" customWidth="1"/>`).join('')}</cols><sheetData>${rowsXml}</sheetData>` +
      `<printOptions horizontalCentered="1"/><pageMargins left="${inch(12)}" right="${inch(12)}" top="${inch(13)}" bottom="${inch(12)}" header="${inch(6)}" footer="${inch(5)}"/><pageSetup paperSize="9" orientation="portrait"/><headerFooter><oddFooter>&amp;C&amp;9&amp;P ／ &amp;N</oddFooter></headerFooter>` +
      (sh.breaks.length ? `<rowBreaks count="${sh.breaks.length}" manualBreakCount="${sh.breaks.length}">${sh.breaks.map(b => `<brk id="${b}" max="16383" man="1"/>`).join('')}</rowBreaks>` : '') +
      (sh.pics.length ? '<drawing r:id="rId1"/>' : '') + '</worksheet>');
    if (!sh.pics.length) return;
    add(`xl/worksheets/_rels/sheet${n}.xml.rels`, rels([['rId1', 'drawing', `../drawings/drawing${n}.xml`]]));
    sh.pics.forEach(p => { if (!media.has(p.id)) { media.set(p.id, `image${media.size + 1}.jpg`); add(`xl/media/${media.get(p.id)}`, photos.get(p.id)); } });
    add(`xl/drawings/_rels/drawing${n}.xml.rels`, rels(sh.pics.map((p, k) => [`rId${k + 1}`, 'image', `../media/${media.get(p.id)}`])));
    add(`xl/drawings/drawing${n}.xml`, `<xdr:wsDr xmlns:xdr="${NS}drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}drawingml/2006/main" xmlns:r="${REL}">` + sh.pics.map((p, k) =>
      `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.col}</xdr:col><xdr:colOff>${Math.round(p.dx * EMU)}</xdr:colOff><xdr:row>${p.row}</xdr:row><xdr:rowOff>${EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(p.w * EMU)}" cy="${Math.round(p.h * EMU)}"/>` +
      `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="No.${p.no}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${k + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
      `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(p.w * EMU)}" cy="${Math.round(p.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`).join('') + '</xdr:wsDr>');
  });
  const group = (tag, r) => `<${tag} count="${r.a.length}">${r.a.join('')}</${tag}>`;
  add('xl/styles.xml', `<styleSheet xmlns="${NS}spreadsheetml/2006/main">${group('fonts', fonts)}${group('fills', fills)}${group('borders', borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${group('cellXfs', xfs)}<cellStyles count="1"><cellStyle name="標準" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  add('xl/workbook.xml', `<workbook xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((sh, i) => `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
    `<definedNames>${sheets.map((sh, i) => `<definedName name="_xlnm.Print_Area" localSheetId="${i}">'${esc(sh.name)}'!$A$1:$${'ABCD'[sh.cols.length - 1]}$${sh.rows.length}</definedName>`).join('')}</definedNames></workbook>`);
  add('xl/_rels/workbook.xml.rels', rels([...sheets.map((sh, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]), [`rId${sheets.length + 1}`, 'styles', 'styles.xml']]));
  add('_rels/.rels', rels([['rId1', 'officeDocument', 'xl/workbook.xml']]));
  const T = 'application/vnd.openxmlformats-officedocument.';
  add('[Content_Types].xml', `<Types xmlns="${PKG}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="${T}spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${T}spreadsheetml.styles+xml"/>` +
    sheets.map((sh, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${T}spreadsheetml.worksheet+xml"/>` + (sh.pics.length ? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="${T}drawing+xml"/>` : '')).join('') + '</Types>');
  files.sort((a, b) => (b.name === '[Content_Types].xml') - (a.name === '[Content_Types].xml'));
  return new Blob([buildZip(files)], { type: T + 'spreadsheetml.sheet' });
}

/* ---- 画面：「書き出し」の中の「写真帳を作る」（パソコンだけ） */
function albumNotes(list) {
  const use = list.filter(m => !m.skip), pair = pairRows(photoGroups(use).filter(g => g.cat === 1).flatMap(g => g.items));
  const n = { none: use.filter(m => !catOf(m)).length, noAfter: pair.filter(r => !r[1]).length, noBefore: pair.filter(r => !r[0]).length, unsure: pair.filter(r => !r[0] && phaseOf(r[1]) === 1).length };
  return [
    n.none ? `未分類の写真が ${n.none} 枚あります（最後のページに入ります）` : '',
    n.noAfter ? `完成の写真がない組が ${n.noAfter} 組あります（右側が空欄になります）` : '',
    n.noBefore ? `着手前の写真がない組が ${n.noBefore} 組あります（左側が空欄になります）` : '',
    n.unsure ? `着手前か完成か、備考から分からない写真が ${n.unsure} 枚あります（右側に入ります）` : '',
  ].filter(Boolean);
}
function albumCard(proj, all) {
  if (isPhone()) return null;
  const use = all.filter(m => !m.skip).length, notes = albumNotes(all);
  return el('div', { class: 'card' }, el('h3', {}, '📕 写真帳を作る'),
    el('p', { class: 'muted' }, `A4縦。「写真」の画面と同じ分類の順に、${use}枚が入ります${all.length - use ? `（「使わない」の${all.length - use}枚は入りません）` : ''}。着手前と完成は左右に並びます。`),
    notes.length ? el('div', { class: 'album-notes' }, notes.map(t => el('div', {}, '⚠ ' + t))) : null,
    el('div', { class: 'btn-col' },
      el('button', { class: 'btn primary big', type: 'button', disabled: !use, onclick: () => makeAlbum(proj.id, 'pdf') }, 'PDFを作る（提出用）'),
      el('button', { class: 'btn big', type: 'button', disabled: !use, onclick: () => makeAlbum(proj.id, 'xlsx') }, 'Excelを作る（あとから文字を直す用）')),
    el('div', { id: 'albumArea' }));
}
async function makeAlbum(projectId, kind) {
  if (S.busy) return;
  const proj = () => S.projects.find(p => p.id === projectId);
  const mine = () => S.photos.filter(m => m.projectId === projectId);
  if (!await refreshBeforeOutput(proj(), mine())) return;
  if (!proj() || !mine().some(m => !m.skip)) { toast('写真帳に入れる写真がありません'); return; }
  renderExport();
  S.busy = true;
  const pg = openProgress('写真帳を作っています');
  const area = $('#albumArea');
  try {
    const p = { ...proj() }, pages = albumPages(p, mine().map(m => ({ ...m }))), cells = albumCells(pages), photos = new Map();
    for (let i = 0; i < cells.length; i++) {
      const data = await albumPhoto(cells[i].m);
      if (data) photos.set(cells[i].m.id, data);
      pg.set(`写真を集めています… ${i + 1} / ${cells.length}`, i + 1, cells.length);
    }
    pg.set('ファイルを作っています…', 0, 1);
    await new Promise(r => setTimeout(r, 30));
    const pdf = kind === 'pdf';
    const blob = pdf ? await buildAlbumPdf(p, pages, photos, n => pg.set(`ページを作っています… ${n} / ${pages.length}`, n, pages.length)) : buildAlbumXlsx(p, pages, photos);
    const fname = `${safeName(p.name) || '工事'}_写真帳_${stamp(new Date()).slice(0, 13)}.${pdf ? 'pdf' : 'xlsx'}`;
    const lost = cells.length - photos.size;
    area.innerHTML = '';
    area.append(el('div', { class: 'result' },
      el('div', { class: 'result-title' }, `✅ ${pdf ? 'PDF' : 'Excel'}の写真帳を作りました`),
      el('div', { style: 'word-break:break-all' }, fname),
      el('div', { class: 'muted' }, `${pages.length}ページ　写真${cells.length}枚　${fmtSize(blob.size)}`),
      lost ? el('div', { class: 'error' }, `⚠ ${lost}枚は、写真の本体がこの端末にないため空欄です`) : null,
      el('div', { class: 'btn-col' },
        pdf ? el('button', { class: 'btn big', type: 'button', onclick: () => { const u = URL.createObjectURL(blob); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 600000); } }, '👁 開いて確認する') : null,
        el('button', { class: 'btn primary big', type: 'button', onclick: () => downloadBlob(blob, fname) }, '⬇ この端末に保存（ダウンロード）'))));
  } catch (e) {
    area.innerHTML = '';
    area.append(el('p', { class: 'error' }, '写真帳を作れませんでした：' + (e.message || e)));
  } finally {
    S.busy = false;
    pg.close();
  }
}
/* 書き出す前に、ほかのパソコンで直した内容を取り込む。続けてよければ true */
async function refreshBeforeOutput(proj, list) {
  if (!list.some(shared)) return true;
  const pg = openProgress('最新の内容を確認しています');
  let err = '';
  try { await shareProject(proj); } catch (e) { err = e.message || String(e); } finally { pg.close(); }
  return !err || !!await confirmDlg('最新の内容を確認できません', `${err}\n\nほかのパソコンで直した内容が入らないことがあります。このまま書き出しますか？`, 'このまま書き出す');
}
/* 手で組にする（v011）：選んだ2枚を、着手前（左）と完成（右）の組にする。どちらが着手前かは備考で決め、分からなければ先に撮ったほう */
async function setPair() {
  const list = selectedPhotos();
  if (list.length !== 2 || list.some(m => catOf(m) !== 1)) { toast('分類が「着手前・完成」の写真を、2枚選んでください', 4000); return; }
  if (!canMark(list)) return;
  const [l, r] = [...list].sort((a, b) => phaseOf(a) - phaseOf(b) || a.takenAt - b.takenAt);
  const both = new Set([l.id, r.id]);
  const changed = S.photos.filter(m => m !== r && m.pair && (both.has(m.id) || both.has(m.pair))); // 前の組はやめる
  changed.forEach(m => { delete m.pair; });
  r.pair = l.id;
  await savePair([...changed, r], `左：写真${l.seq}（${l.note || '備考なし'}）　右：写真${r.seq}（${r.note || '備考なし'}）で組にしました`);
}
async function clearPair() {
  const ids = new Set(selectedPhotos().map(m => m.id));
  const list = S.photos.filter(m => m.pair && (ids.has(m.id) || ids.has(m.pair)));
  if (!list.length) { toast('手で組にした写真ではありません'); return; }
  if (!canMark(list)) return;
  list.forEach(m => { delete m.pair; });
  await savePair(list, '組を自動に戻しました');
}
async function savePair(list, msg) {
  markChanged(list, 'pair');
  await putPhotos(list);
  S.sel.clear();
  renderPhotos();
  toast(msg, 4000);
}

/* ZIPの中の場所：分類ごとのフォルダと、並び順の番号（v010）。例：6_出来形管理/012_仮設道路工_RC-40_A区間_厚さ.jpg */
function zipPath(m, no, digits) {
  const c = catOf(m), cutName = s => safeName(s).slice(0, 20).trim();
  const parts = [m.kousyu, m.saibetsu || m.syubetsu, m.sokuten, m.note].map(cutName).filter(Boolean);
  return `${c || 9}_${CATS[c]}/${[pad(no, digits), ...parts].join('_')}.jpg`;
}
async function doExport(proj, list) {
  if (S.busy) return;
  if (list.some(shared)) {
    if (!await refreshBeforeOutput(proj, list)) return;
    list = list.filter(m => S.photos.includes(m)); // ほかのパソコンで削除された写真を除く
    renderExport();
    if (!list.length) { toast('書き出す写真がありません'); return; }
  }
  S.busy = true;
  const area = $('#exportArea');
  area.innerHTML = '';
  const txt = el('div', { class: 'muted' }, '準備中…');
  const bar = el('div', { class: 'progress' }, el('div', { class: 'progress-in' }));
  area.append(txt, bar);
  try {
    const sorted = photoGroups(list).flatMap(g => g.items); // 「写真」の画面と同じ順番（v010）
    const now = new Date();
    const root = (safeName(proj.name) || '工事') + '_' + stamp(now).slice(0, 13);
    const enc = new TextEncoder();
    const entries = [];
    const csvRows = [['並び', '分類', '番号', '工種', '種別', '細別', '測点', '撮影日時', '施工者', '備考', 'ファイル', '端末', '写真帳']];
    const metas = [], digits = Math.max(3, String(sorted.length).length);
    for (let i = 0; i < sorted.length; i++) {
      const m = sorted[i];
      const blob = await dbGet('images', m.id);
      if (!blob) continue;
      const path = zipPath(m, i + 1, digits);
      entries.push({ name: root + '/' + path, data: new Uint8Array(await blob.arrayBuffer()), date: new Date(m.takenAt) });
      csvRows.push([i + 1, CATS[catOf(m)], m.seq, m.kousyu, m.syubetsu, m.saibetsu, m.sokuten, fmtDateTime(new Date(m.takenAt)), m.contractor, m.note, path, m.device || S.deviceName, m.skip ? '使わない' : '使う']);
      metas.push({ ...m, category: CATS[catOf(m)], device: m.device || S.deviceName, file: path });
      txt.textContent = `写真を集めています… ${i + 1} / ${sorted.length}`;
      bar.firstChild.style.width = ((i + 1) / sorted.length * 100) + '%';
    }
    entries.push({ name: root + '/写真一覧.csv', data: enc.encode('\uFEFF' + toCsv(csvRows)), date: now });
    entries.push({
      name: root + '/data.json', date: now,
      data: enc.encode(JSON.stringify({ app: 'kojiphoto', type: 'photos', version: 1, appVersion: APP_VERSION, exportedAt: now.toISOString(), device: S.deviceName, project: proj, photos: metas }, null, 2)),
    });
    txt.textContent = 'ZIPを作成中…';
    await new Promise(r => setTimeout(r, 30));
    const zip = buildZip(entries);
    const fname = root + '.zip';
    const ids = metas.map(m => m.id);
    const zipFile = new File([zip], fname, { type: 'application/zip' });
    let canShare = false;
    try { canShare = !!(navigator.canShare && navigator.canShare({ files: [zipFile] })); } catch (e) { canShare = false; }
    area.innerHTML = '';
    area.append(el('div', { class: 'result' },
      el('div', { class: 'result-title' }, '✅ ZIPを作成しました'),
      el('div', { style: 'word-break:break-all' }, fname),
      el('div', { class: 'muted' }, `${metas.length}枚　${fmtSize(zip.size)}`),
      el('div', { class: 'btn-col' },
        el('button', { class: 'btn primary big', type: 'button', onclick: async () => { downloadBlob(zip, fname); await afterSave(ids); } }, '⬇ この端末に保存（ダウンロード）'),
        canShare ? el('button', { class: 'btn big', type: 'button', onclick: async () => { const r = await shareOrDownload(zipFile); if (r) await afterSave(ids); } }, '↗ 共有（Googleドライブなどへ送る）') : null)));
  } catch (e) {
    area.innerHTML = '';
    area.append(el('p', { class: 'error' }, '書き出しに失敗しました：' + (e.message || e)));
  } finally {
    S.busy = false;
  }
}
async function afterSave(ids) {
  if (backupReady()) { await markExported(ids); return; } // ドライブに残っているので、確認はいらない（v010）
  const ok = await ask('保存できましたか？',
    'ZIPを保存（または送信）できたら「書き出し済みにする」を押してください。\n書き出し済みにすると「未書き出し」の数から外れます。写真はこの端末にも残ります。',
    [{ label: 'まだ', value: false }, { label: '書き出し済みにする', value: true, cls: 'primary' }]);
  if (ok) await markExported(ids);
}
async function markExported(ids) {
  const now = Date.now();
  const set = new Set(ids);
  const changed = S.photos.filter(m => set.has(m.id));
  changed.forEach(m => { m.exported = true; m.exportedAt = now; });
  await txRun('photos', 'readwrite', tx => { const st = tx.objectStore('photos'); changed.forEach(m => st.put(m)); });
  S.lastExportAt = now;
  await kvSet('lastExportAt', now);
  renderTop();
  rerenderView();
  toast(backupReady() ? `${changed.length}枚を書き出しました` : `${changed.length}枚を書き出し済みにしました`);
}

/* ZIP作成（無圧縮・UTF-8ファイル名）。JPEGはもともと圧縮済みなので無圧縮で十分 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
const dosTime = d => ((d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)) & 0xFFFF;
const dosDate = d => (((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
function buildZip(entries) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const data = e.data;
    const crc = crc32(data);
    const t = dosTime(e.date), d = dosDate(e.date);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);   // UTF-8ファイル名
    lh.setUint16(8, 0, true);        // 無圧縮
    lh.setUint16(10, t, true);
    lh.setUint16(12, d, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, t, true);
    ch.setUint16(14, d, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint16(30, 0, true);
    ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true);
    ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(4, 0, true);
  end.setUint16(6, 0, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  end.setUint16(20, 0, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/* ---------------- 取り込みの共通部品 ---------------- */
const BOARD_KEYS = ['kousyu', 'syubetsu', 'saibetsu', 'sokuten', 'contractor', 'note'];
function openProgress(title) {
  const txt = el('p', { class: 'dialog-msg' }, '準備中…');
  const inner = el('div', { class: 'progress-in' });
  const sh = openSheet({ title, body: el('div', {}, txt, el('div', { class: 'progress' }, inner)), onClose: () => toast('終わるまでお待ちください') });
  return { set(msg, done, total) { txt.textContent = msg; inner.style.width = (total ? done / total * 100 : 0) + '%'; }, close: () => closeSheet(sh) };
}
/* ドライブの説明欄に入っている情報を、このアプリの写真の記録に直す（知らない項目は入れない） */
function cleanPhotoMeta(p) {
  if (!p || typeof p.id !== 'string' || !p.id || p.id.length > 64 || typeof p.file !== 'string' || !Number.isFinite(p.takenAt)) return null;
  const m = { id: p.id, seq: Number.isInteger(p.seq) ? p.seq : 0, takenAt: p.takenAt, source: p.source === 'file' ? 'file' : 'camera' };
  BOARD_KEYS.forEach(k => { m[k] = p[k] == null ? '' : String(p[k]); });
  const b = p.board;
  if (b && [b.x, b.y, b.w].every(n => Number.isFinite(n) && n >= 0 && n <= 1) && b.w > 0) m.board = { x: b.x, y: b.y, w: b.w };
  if (p.device) m.device = String(p.device).slice(0, 20);
  if (p.skip === true) m.skip = true;
  if (Number.isFinite(p.order)) m.order = p.order;
  return m;
}
/* ---------------- ドライブから写真を取り込む（v008） ----------------
   流れは一方通行：スマホ（撮って送る）→ ドライブ（撮ったままの原本）→ パソコン（黒板を直して仕上げる）
   ・まだ入っていない写真だけを取り込む
   ・ここで直しても、ドライブの原本は変えない。直した内容は別に記録し、取り込むときに反映する（v009）
   ・写真は固有番号（id）で見分ける。番号のない写真は、撮ったスマホで v008 を開くと番号が送られる */
async function importFromDrive() {
  if (S.busy) return;
  if (!backupReady()) { await ask('接続設定が必要です', 'スマホと同じ「設定リンク」を、このパソコンのChromeでも一度開いてください。', [{ label: 'OK', value: true, cls: 'primary' }]); return; }
  let target = null;
  S.busy = true;
  try { target = await importFromDriveMain(); }
  catch (e) { await ask('取り込めませんでした', e.message || String(e), [{ label: 'OK', value: true, cls: 'primary' }]); }
  finally { S.busy = false; }
  if (target) { await setCurrent(target); showView('photos'); }
}
function pickDriveProject(names) {
  const cur = currentProject();
  const isCur = n => !!cur && folderOf(cur) === n;
  const list = [...names].sort((a, b) => isCur(b) - isCur(a));
  return new Promise(resolve => {
    let done = false, sh = null;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    sh = openSheet({
      title: '取り込む工事を選ぶ',
      body: el('div', { class: 'pick-list' }, list.map(n => el('button', { class: 'pick-item' + (isCur(n) ? ' selected' : ''), type: 'button', onclick: () => fin(n) }, n))),
      footer: [el('button', { class: 'btn', type: 'button', onclick: () => fin(null) }, 'キャンセル')], onClose: () => fin(null),
    });
  });
}
async function importFromDriveMain() {
  let pg = openProgress('ドライブを確認しています'), names;
  try { names = (await gasCall({ action: 'listPhotos' }, 60000)).projects || []; } finally { pg.close(); }
  if (!names.length) { toast('ドライブにはまだ写真がありません'); return null; }
  const folder = await pickDriveProject(names);
  if (!folder) return null;

  pg = openProgress('写真の一覧を読んでいます');
  let files, edits;
  try {
    [files, edits] = await Promise.all([
      gasCall({ action: 'listPhotos', projectName: folder }, 330000).then(r => r.photos || []),
      gasCall({ action: 'getEdits', projectName: folder }).then(r => r.photos || {})]);
  } finally { pg.close(); }
  const have = new Set(S.photos.map(m => m.id)), seen = new Set();
  const fresh = [], dropped = [];
  let noId = 0, exist = 0;
  for (const f of files) {
    const m = f.app ? cleanPhotoMeta({ ...f.app, file: f.name }) : null;
    if (!m) { noId++; continue; }
    if (seen.has(m.id)) continue; // 同じ写真が2つあっても1枚だけ
    seen.add(m.id);
    if (have.has(m.id)) exist++;
    else { const e = edits[m.id] || null; (S.dropped.includes(m.id) || (e && e.del) ? dropped : fresh).push({ m, f, e }); }
  }
  const buttons = [{ label: 'やめる', value: null }];
  if (dropped.length) buttons.push({ label: `削除した${dropped.length}枚も戻す`, value: 'all' });
  if (fresh.length) buttons.push({ label: `${fresh.length}枚を取り込む`, value: 'new', cls: 'primary' });
  if (buttons.length === 1) buttons[0] = { label: 'OK', value: null, cls: 'primary' };
  const v = await ask('ドライブからの取り込み',
    `${folder}\n\n新しい写真：${fresh.length}枚\nすでに入っている写真：${exist}枚（直した内容は消えません）` +
    (dropped.length ? `\n前に削除した写真：${dropped.length}枚` : '') +
    (noId ? `\n⚠ まだ取り込めない写真：${noId}枚\n　撮ったスマホで v008 以降を開き、「☁ 済み」になってから、もう一度押してください。` : ''), buttons);
  if (!v) return null;
  const todo = v === 'all' ? [...fresh, ...dropped] : fresh;
  const proj = await projectForDrive(folder, todo[0].f.app);
  const back = todo.filter(x => x.e && x.e.del); // 削除の取り消しも、ほかのパソコンに伝える（v009）
  if (back.length) await inShare(() => sendEdits(proj, back.map(x => ({ id: x.m.id, del: false }))));

  pg = openProgress('ドライブから取り込み中');
  const failed = [];
  let next = 0, done = 0, added = 0, streak = 0;
  const worker = async () => {
    while (next < todo.length && streak < 3) { // 3枚続けて失敗したら、電波が切れたとみなして止める
      const { m, f, e: edit } = todo[next++];
      try {
        const r = await gasCall({ action: 'getPhoto', fileId: f.fileId }, 120000);
        const u8 = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
        let blob = new Blob([u8], { type: 'image/jpeg' });
        const bmp = await createImageBitmap(blob);
        let thumb = await makeThumb(bmp);
        const rec = {
          ...m, projectId: proj.id, device: m.device || '不明', width: bmp.width, height: bmp.height, size: blob.size,
          imported: true, importedAt: Date.now(), fromDrive: true, exported: true, exportedAt: 0, backedUp: true, backedUpAt: 0,
        };
        if (bmp.close) bmp.close();
        if (edit) { // ほかのパソコンで直した内容を反映する（v009）
          if (edit.v) {
            const v = textOf(edit.v);
            if (rec.board && !sameText(rec, v)) { const d = await drawOnPhoto(blob, rec, v); blob = d.out; thumb = d.thumb; rec.size = blob.size; }
            Object.assign(rec, v, { sn: edit.t || 0, editBy: String(edit.by || ''), editedAt: edit.at || 1, sharedAt: edit.at || 1 });
          }
          applyMarks(rec, edit);
        }
        await txRun(['photos', 'images', 'thumbs'], 'readwrite', tx => {
          tx.objectStore('photos').put(rec);
          tx.objectStore('images').put(blob, rec.id);
          tx.objectStore('thumbs').put(thumb, rec.id);
        });
        S.photos.push(rec);
        added++;
        streak = 0;
      } catch (e) { failed.push(`写真${m.seq}（${e.message || e}）`); streak++; }
      done++;
      pg.set(`${done} / ${todo.length} 枚`, done, todo.length);
    }
  };
  try {
    pg.set(`0 / ${todo.length} 枚`, 0, todo.length);
    await Promise.all([worker(), worker(), worker()]);
  } finally {
    pg.close();
    if (S.dropped.length) { const now = new Set(S.photos.map(m => m.id)); S.dropped = S.dropped.filter(id => !now.has(id)); await kvSet('dropped', S.dropped); }
    if (proj.share) { proj.share = null; await dbPut('projects', proj); } // 取り込み中に変わった分も、次の確認で全部受け取る
    renderTop();
  }
  requestPersist();
  const left = todo.length - added;
  await ask(left ? '一部だけ取り込みました' : '取り込みました', `${proj.name}\n\n取り込んだ写真：${added}枚` +
    (left ? `\n⚠ 残り：${left}枚\n${failed.slice(0, 5).join('\n')}\nもう一度押すと、残りだけを取り込みます。` : ''), [{ label: 'OK', value: true, cls: 'primary' }]);
  return proj.id;
}
/* 取り込み先：同じ名前の工事。なければ作り、黒板の候補は撮ったスマホの控えから写す */
async function projectForDrive(folder, app) {
  const found = S.projects.find(p => p.driveFolder === folder) || S.projects.find(p => !p.driveFolder && safeName(p.name) === folder);
  if (found) return found;
  const name = app.project && safeName(app.project) === folder ? String(app.project) : folder;
  let src = null;
  try {
    const r = await gasCall({ action: 'getSettings', device: String(app.device || '端末') }, 30000);
    src = ((r.data && r.data.projects) || []).find(p => p.name === name) || null;
  } catch (e) { /* 候補がなくても、写真は取り込める */ }
  const p = {
    id: uid(), driveFolder: folder, name, place: String((src && src.place) || ''), contractor: String((src && src.contractor) || ''), createdAt: Date.now(), nextSeq: 1,
    masters: src && src.masters ? normalizeMasters(src.masters) : emptyMasters(), presets: normalizePresets(src && src.presets), presetIdx: -1,
  };
  await dbPut('projects', p);
  S.projects.push(p);
  markSettingsDirty();
  return p;
}
function importCard() {
  if (isPhone()) return el('div'); // 取り込みはパソコンだけ
  return el('div', { class: 'card' }, el('h3', {}, '📥 写真の取り込み（パソコンで仕上げるとき）'),
    el('p', { class: 'muted' }, 'スマホからドライブへ送った写真のうち、まだ入っていないものだけを取り込みます。ほかのパソコンで直した内容も入ります。'),
    el('button', { class: 'btn primary big', type: 'button', onclick: importFromDrive }, '☁ ドライブから取り込む'));
}

/* ---------------- 直した内容の共有（v009） ----------------
   原本の写真は変えず、パソコンで直した内容だけをドライブの記録（工事ごとに1つ）に置く。正しいのは常にドライブの記録。
   ・黒板の文字と削除：先にドライブへ記録し、できたときだけこの端末に反映する（つながらないときは直せない）
   ・同じ写真の文字を先に直した人がいれば、どちらを残すか選ぶ
   ・写真帳に使わない・並び順・分類：すぐ画面に反映し、少し後でまとめて記録する（後から変えたほうが残る）
   写真の項目：sn＝受け取った文字の通し番号／sharedAt＝記録と同じになった時刻／editBy＝直した端末／mk＝まだ記録していない印・並び順
   スマホは撮って送るだけなので、使わない */
const shared = m => !isPhone() && !!S.backup.url && !!(m.imported || m.backedUp || m.drivePath);
const unsavedText = m => !!m.editedAt && m.editedAt > (m.sharedAt || 0); // v008で直したままの写真など、まだ記録していない文字がある
const recorded = m => shared(m) && !unsavedText(m) && !m.mk;
const folderOf = p => p.driveFolder || safeName(p.name) || '工事';
const projectOf = m => S.projects.find(p => p.id === m.projectId);
const textOf = o => Object.fromEntries(BOARD_KEYS.map(k => [k, o[k] == null ? '' : String(o[k])]));
const sameText = (a, b) => BOARD_KEYS.every(k => (a[k] || '') === (b[k] || ''));

/* ドライブとのやり取りは、1つずつ順番に行う */
function inShare(fn) {
  const r = S.shareChain.then(fn);
  S.shareChain = r.catch(() => {});
  return r;
}
const shareProject = p => inShare(() => shareMain(p.id));
function scheduleShare(ms) {
  if (isPhone()) return;
  clearTimeout(S.shareTimer);
  S.shareTimer = setTimeout(shareNow, ms);
}
function startShareLoop() {
  if (isPhone()) return;
  window.addEventListener('online', () => scheduleShare(1500));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleShare(500); });
  setInterval(() => { if (!document.hidden) shareNow(); }, SYNC_INTERVAL);
  scheduleShare(1500);
}
/* 今の工事と、まだ記録していない印がある工事を、裏で最新にする */
async function shareNow() {
  if (S.busy || S.drag) { scheduleShare(3000); return; }
  if (!S.backup.url || !navigator.onLine) return;
  const ids = new Set(S.photos.filter(m => m.mk).map(m => m.projectId));
  if (S.currentId) ids.add(S.currentId);
  try {
    for (const p of S.projects.filter(x => ids.has(x.id))) await shareProject(p);
    S.shareErr = '';
  } catch (e) { S.shareErr = e.message || String(e); }
  refreshSyncState();
}
async function sendEdits(p, items) {
  const out = [];
  for (let i = 0; i < items.length; i += 200) {
    const r = await gasCall({ action: 'saveEdits', projectName: folderOf(p), device: S.deviceName, items: items.slice(i, i + 200) }, 90000);
    out.push(...r.results);
  }
  const bad = out.find(x => x.error);
  if (bad) throw new Error('記録できない写真があります');
  return out;
}
async function shareMain(projectId) {
  const live = () => S.projects.find(x => x.id === projectId);
  const mine = () => S.photos.filter(m => m.projectId === projectId && shared(m));
  if (!live() || !mine().length) return;
  if (!live().driveFolder) { live().driveFolder = folderOf(live()); await dbPut('projects', live()); } // あとで工事名を変えても、同じ記録につながるように
  const st = live().share || {};
  const since = st.ver === 3 ? st.n || 0 : 0; // 前の版で受け取った記録には分類（v010）や組（v011）が抜けているので、最初に全部受け取り直す
  const r = await gasCall({ action: 'getEdits', projectName: folderOf(live()), epoch: st.epoch || '', since });
  const first = !st.epoch || st.epoch !== r.epoch;
  if (first && st.epoch) { // ドライブの記録が作り直された：この端末の内容をもう一度記録する
    const list = mine();
    list.forEach(m => { delete m.sn; delete m.sharedAt; });
    await putPhotos(list);
  }
  let changed = 0, failed = 0;
  for (const m of mine()) {
    const rec = r.photos[m.id];
    try { if (rec && await applyRec(m, rec)) changed++; } catch (e) { failed++; }
  }
  if (first) { // v008で付けた「使わない」・並び順を記録する（ドライブに記録があれば、そちらを残す）
    const list = mine().filter(m => {
      const rec = r.photos[m.id] || {};
      const mk = { ...m.mk };
      if (m.skip && typeof rec.skip !== 'boolean') mk.skip = uid();
      if (typeof m.order === 'number' && rec.order === undefined) mk.order = uid();
      if (m.cat && rec.cat === undefined) mk.cat = uid();
      if (m.pair && rec.pair === undefined) mk.pair = uid();
      if (!Object.keys(mk).length) return false;
      m.mk = mk;
      return true;
    });
    await putPhotos(list);
  }
  if (!failed && live()) { live().share = { epoch: r.epoch, n: r.n, ver: 3 }; await dbPut('projects', live()); }
  const todo = mine().filter(m => unsavedText(m) && !S.later.has(m.id));
  if (todo.length) {
    const res = await saveTextMain(todo.map(m => ({ m, v: textOf(m), base: m.sn || 0 })), null, true);
    changed += res.other;
  }
  await sendMarks(projectId);
  if (changed) {
    renderTop();
    if (S.view === 'photos' && !S.drag) renderPhotos();
  }
}
/* ドライブの記録1件を、この端末の写真に反映する。変わったら true */
async function applyRec(m, rec) {
  if (rec.del) { await removeLocal(m); return true; }
  let ch = false;
  if (rec.v) {
    const v = textOf(rec.v);
    if (sameText(m, v)) await markShared(m, rec);
    else if (!unsavedText(m)) { await applyText(m, v, rec); ch = true; }
    // この端末に、まだ記録していない別の内容があるときは変えない（このあと、どちらを残すか選ぶ）
  }
  const before = JSON.stringify([m.skip, m.order, m.cat, m.pair]);
  applyMarks(m, rec);
  if (JSON.stringify([m.skip, m.order, m.cat, m.pair]) !== before) { await putPhotos([m]); ch = true; }
  return ch;
}
function applyMarks(m, rec) {
  const mk = m.mk || {};
  if (typeof rec.skip === 'boolean' && !mk.skip) { if (rec.skip) m.skip = true; else delete m.skip; }
  if (rec.cat !== undefined && !mk.cat) { if (rec.cat >= 1 && rec.cat <= 7) m.cat = rec.cat; else delete m.cat; }
  if (rec.pair !== undefined && !mk.pair) { if (rec.pair) m.pair = String(rec.pair); else delete m.pair; }
  if (rec.order !== undefined && !mk.order) { if (typeof rec.order === 'number') m.order = rec.order; else delete m.order; }
}
async function markShared(m, rec) {
  m.sn = rec.t || 0;
  m.sharedAt = Math.max(Date.now(), m.editedAt || 0);
  m.editBy = String(rec.by || '');
  await putPhotos([m]);
}
async function applyText(m, v, rec) {
  if (!sameText(m, v)) {
    const keep = m.exported && !m.exportedAt; // まだ一度も書き出していない取り込み写真は、未書き出しに数えない
    if (m.board) await redrawPhotoBoard(m, v, true);
    else Object.assign(m, v);
    if (keep && rec.by !== S.deviceName) m.exported = true;
  }
  await markShared(m, rec);
}
async function removeLocal(m) {
  await txRun(['photos', 'images', 'thumbs'], 'readwrite', tx => {
    tx.objectStore('photos').delete(m.id);
    tx.objectStore('images').delete(m.id);
    tx.objectStore('thumbs').delete(m.id);
  });
  dropThumb(m.id);
  S.photos = S.photos.filter(x => x.id !== m.id);
}
/* 黒板の文字を記録し、できた写真だけ描き直す。items: [{ m, v, base }]
   戻り値：failed＝失敗の説明／other＝相手の内容にした・決めなかった枚数／later＝決めなかった枚数 */
const saveText = (items, onProgress) => inShare(() => saveTextMain(items, onProgress, false));
async function saveTextMain(items, onProgress, old) {
  const res = { failed: [], other: 0, later: 0 };
  const byId = new Map(items.map(x => [x.m.id, x]));
  const p = projectOf(items[0].m);
  const pack = x => {
    const o = { id: x.m.id, v: x.v, base: x.base };
    if (placeKey({ ...x.m, ...x.v }) !== placeKey(x.m)) { o.order = null; if (x.m.mk) delete x.m.mk.order; } // 組が変わったら、手で決めた順番は使わない
    return o;
  };
  let done = 0;
  const accept = async list => {
    for (const r of list) {
      const x = byId.get(r.id);
      try { await applyText(x.m, x.v, r.rec); } catch (e) { res.failed.push(`写真${x.m.seq}：${e.message || e}`); }
      if (onProgress) onProgress(++done, items.length);
    }
  };
  let results = await sendEdits(p, items.map(pack));
  while (results.length) {
    await accept(results.filter(r => r.ok));
    const gone = results.filter(r => r.gone);
    for (const r of gone) { const x = byId.get(r.id); await removeLocal(x.m); res.other++; res.failed.push(`写真${x.m.seq}：「${r.rec.delBy || 'ほかのパソコン'}」が削除しました`); }
    const conf = results.filter(r => r.conflict);
    if (!conf.length) break;
    const v = await askConflict(conf.map(r => ({ ...byId.get(r.id), rec: r.rec })), old);
    if (v === 'mine') { results = await sendEdits(p, conf.map(r => pack({ ...byId.get(r.id), base: r.rec.t || 0 }))); continue; }
    res.other += conf.length;
    if (v === 'theirs') for (const r of conf) await applyText(byId.get(r.id).m, textOf(r.rec.v), r.rec);
    else { res.later += conf.length; if (old) conf.forEach(r => S.later.add(r.id)); }
    break;
  }
  return res;
}
function askConflict(list, old) {
  const names = [...new Set(list.map(x => x.rec.by || 'ほかのパソコン'))].map(n => `「${n}」`).join('・');
  const show = o => BOARD_KEYS.filter(k => list.some(x => (x.v[k] || '') !== (x.rec.v[k] || ''))).map(k => `　${FIELD_LABELS[k]}：${o[k] || '（空欄）'}`).join('\n');
  const text = list.slice(0, 5).map(x => `■ 写真${x.m.seq}（${fmtDateTime(new Date(x.rec.at || 0))} に修正）\n相手の内容\n${show(x.rec.v)}\nあなたの内容\n${show(x.v)}`).join('\n\n');
  return ask('ほかのパソコンで先に直しています',
    `${names}が、同じ写真の黒板を先に直しています（${list.length}枚）。\nどちらを残しますか？${old ? '\n（あなたの内容は、この端末で前に直したものです）' : ''}\n\n${text}${list.length > 5 ? `\n\nほか ${list.length - 5} 枚` : ''}`,
    [{ label: '決めない', value: null }, { label: '相手の内容を残す', value: 'theirs', cls: old ? 'primary' : '' }, { label: 'あなたの内容を残す', value: 'mine', cls: old ? '' : 'primary' }]);
}
/* 直す前に最新にする。つながらないときは直せない */
async function latestBeforeEdit(list) {
  const p = list.some(shared) ? projectOf(list.find(shared)) : null;
  if (!p) return true;
  const pg = openProgress('最新の内容を確認しています');
  let err = '';
  try { await shareProject(p); } catch (e) { err = e.message || String(e); } finally { pg.close(); }
  if (!err) return true;
  await ask('今は直せません', `${err}\n\n直した内容が食い違わないように、ドライブとつながるときだけ直せます。写真を見ることはできます。`, [{ label: 'OK', value: true, cls: 'primary' }]);
  return false;
}
function canMark(list) {
  if (navigator.onLine || !list.some(shared)) return true;
  toast('ネットにつながらないため、今は変えられません', 4000);
  return false;
}
function markChanged(list, key) {
  const t = list.filter(shared);
  t.forEach(m => { m.mk = { ...m.mk, [key]: uid() }; });
  if (t.length) scheduleShare(1500);
}
async function sendMarks(projectId) {
  const list = S.photos.filter(m => m.projectId === projectId && m.mk && shared(m));
  if (!list.length) return;
  const sent = list.map(m => ({ m, mk: { ...m.mk } }));
  const results = await sendEdits(S.projects.find(x => x.id === projectId), sent.map(({ m, mk }) => {
    const o = { id: m.id };
    if (mk.skip) o.skip = !!m.skip;
    if (mk.order) o.order = typeof m.order === 'number' ? m.order : null;
    if (mk.cat) o.cat = m.cat || null;
    if (mk.pair) o.pair = m.pair || null;
    return o;
  }));
  if (sent.some(({ mk }, i) => (mk.cat && results[i].rec.cat === undefined) || (mk.pair && results[i].rec.pair === undefined))) throw new Error('ドライブ側のプログラム（GAS）が古いため、分類や組を記録できません。v011の内容に更新してください');
  sent.forEach(({ m, mk }) => { // 送っている間にまた変えた分は残し、次に送る
    if (!m.mk) return;
    for (const k of Object.keys(mk)) if (m.mk[k] === mk[k]) delete m.mk[k];
    if (!Object.keys(m.mk).length) delete m.mk;
  });
  await putPhotos(list.filter(m => S.photos.includes(m)));
}

/* ---------------- CSV ---------------- */
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const csvBlob = rows => new Blob(['\uFEFF' + toCsv(rows)], { type: 'text/csv' });
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
async function readTextAuto(file) {
  const buf = await file.arrayBuffer();
  let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { t = new TextDecoder('shift_jis').decode(buf); } // Excelの「CSV（コンマ区切り）」はShift_JIS
  return t.replace(/^\uFEFF/, '');
}
async function importCsv(kind) {
  const file = await pickFile('.csv,text/csv,text/plain');
  if (!file) return false;
  let rows;
  try { rows = parseCsv(await readTextAuto(file)).map(r => r.map(c => c.trim())).filter(r => r.some(c => c)); }
  catch (e) { toast('CSVを読めません'); return false; }
  if (rows.length && HEADER_WORDS.includes(rows[0][0])) rows.shift();
  if (!rows.length) { toast('取り込むデータがありません'); return false; }
  const preview = rows.slice(0, 5).map(r => (kind === 'kousyu' ? r.slice(0, 3).filter(Boolean).join(' › ') : r[0])).join('\n');
  const mode = await ask('CSVの取り込み', `${rows.length} 行を読み込みました。\n\n${preview}${rows.length > 5 ? '\n…' : ''}\n\nどう取り込みますか？`,
    [{ label: 'キャンセル', value: null }, { label: '今の候補に追加', value: 'add', cls: 'primary' }, { label: '置き換え', value: 'replace', cls: 'danger' }]);
  if (!mode) return false;
  if (kind === 'kousyu') {
    const tree = mode === 'replace' ? [] : S.masters.kousyu;
    for (const r of rows) {
      const [a, b, c] = r;
      if (!a) continue;
      let n1 = tree.find(x => x.name === a);
      if (!n1) { n1 = { name: a, children: [] }; tree.push(n1); }
      if (!b) continue;
      let n2 = n1.children.find(x => x.name === b);
      if (!n2) { n2 = { name: b, children: [] }; n1.children.push(n2); }
      if (!c) continue;
      if (!n2.children.some(x => x.name === c)) n2.children.push({ name: c, children: [] });
    }
    S.masters.kousyu = tree;
  } else {
    const list = mode === 'replace' ? [] : S.masters[kind].slice();
    for (const r of rows) { const v = r[0]; if (v && !list.includes(v)) list.push(v); }
    S.masters[kind] = list;
  }
  await saveMasters();
  toast('取り込みました');
  return true;
}
function exportCsv(kind) {
  let rows;
  if (kind === 'kousyu') {
    rows = [['工種', '種別', '細別']];
    for (const a of S.masters.kousyu) {
      if (!a.children.length) rows.push([a.name, '', '']);
      for (const b of a.children) {
        if (!b.children.length) rows.push([a.name, b.name, '']);
        for (const c of b.children) rows.push([a.name, b.name, c.name]);
      }
    }
  } else {
    rows = [[FIELD_LABELS[kind]], ...S.masters[kind].map(v => [v])];
  }
  downloadBlob(csvBlob(rows), `選択肢_${FIELD_LABELS[kind]}.csv`);
}
function showCsvHelp(kind) {
  const msg = kind === 'kousyu'
    ? '1行目：見出し（工種,種別,細別）\n2行目から：1行に1つの組み合わせ\n\n例）\n工種,種別,細別\n舗装工,アスファルト舗装工,表層工\n舗装工,アスファルト舗装工,上層路盤工\n排水構造物工,側溝工,\n\n種別・細別は空欄でもかまいません。\nExcelで作って「CSV」で保存したファイルをそのまま取り込めます（文字コードは自動判別）。'
    : `1行目：見出し（${FIELD_LABELS[kind]}）\n2行目から：1行に1つ（A列だけ使います）\n\n例）\n${FIELD_LABELS[kind]}\n${kind === 'sokuten' ? 'No.0\nNo.0+10\nNo.1' : kind === 'contractor' ? '〇〇建設株式会社' : '着工前\n施工中\n完成'}\n\nExcelで作って「CSV」で保存したファイルをそのまま取り込めます。`;
  ask('CSVの形式', msg, [{ label: 'ひな形をダウンロード', value: 'tpl' }, { label: '閉じる', value: null, cls: 'primary' }])
    .then(v => { if (v === 'tpl') exportCsv(kind); });
}

/* ---------------- 候補の編集 ---------------- */
function openListEditor(kind) {
  const isTree = kind === 'kousyu';
  let path = [];
  const body = el('div', {});
  const getArr = () => {
    if (!isTree) return S.masters[kind];
    let arr = S.masters.kousyu;
    for (let i = 0; i < path.length; i++) {
      const node = arr.find(x => x.name === path[i]);
      if (!node) { path = path.slice(0, i); break; }
      arr = node.children;
    }
    return arr;
  };
  const nameOf = it => (isTree ? it.name : it);
  const render = focusAdd => {
    body.innerHTML = '';
    const arr = getArr();
    const level = path.length;
    const levelName = isTree ? LEVEL_NAMES[level] : FIELD_LABELS[kind];
    if (isTree) {
      const crumb = el('div', { class: 'crumb' },
        el('button', { class: 'btn small' + (level === 0 ? ' primary' : ''), type: 'button', onclick: () => { path = []; render(); } }, '工種一覧'));
      path.forEach((n, i) => crumb.append(el('span', { class: 'crumb-sep' }, '›'),
        el('button', { class: 'btn small' + (i === level - 1 ? ' primary' : ''), type: 'button', onclick: () => { path = path.slice(0, i + 1); render(); } }, n)));
      body.append(crumb);
    }
    if (!isTree || level === 0) {
      body.append(el('div', { class: 'toolbar' },
        el('button', { class: 'btn small', type: 'button', onclick: async () => { if (await importCsv(kind)) render(); } }, '📥 CSV取り込み'),
        el('button', { class: 'btn small', type: 'button', onclick: () => exportCsv(kind) }, '📤 CSV書き出し'),
        el('button', { class: 'btn small', type: 'button', onclick: () => showCsvHelp(kind) }, '？ CSVの形式'),
        arr.length ? el('button', { class: 'btn small', type: 'button', onclick: async () => {
          if (!await confirmDlg('全部消す', `${isTree ? '工種・種別・細別' : levelName}の候補をすべて消します。\n撮影済みの写真には影響しません。`, '全部消す', 'danger')) return;
          if (isTree) S.masters.kousyu = []; else S.masters[kind] = [];
          await saveMasters(); render();
        } }, '🗑 全部消す') : null));
    }
    body.append(el('p', { class: 'muted' }, isTree
      ? (level < 2 ? `「${levelName}」の一覧です。名前をタップすると、その下の「${LEVEL_NAMES[level + 1]}」を編集できます。` : `「${levelName}」の一覧です。`)
      : `「${levelName}」の候補の一覧です。`));
    if (!arr.length) body.append(el('p', { class: 'empty-msg' }, 'まだありません。下の欄から追加してください。'));
    arr.forEach((item, i) => {
      const name = nameOf(item);
      const sub = isTree && level < 2 ? `${LEVEL_NAMES[level + 1]} ${item.children.length} 件 ›` : '';
      body.append(el('div', { class: 'list-row' },
        el('button', { class: 'list-main', type: 'button', onclick: () => { if (isTree && level < 2) { path = [...path, name]; render(); } else rename(i); } },
          el('div', {}, name), sub ? el('div', { class: 'sub' }, sub) : null),
        el('button', { class: 'mini-btn', type: 'button', 'aria-label': '名前を変える', onclick: () => rename(i) }, '✎'),
        el('button', { class: 'mini-btn', type: 'button', 'aria-label': '上へ', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
        el('button', { class: 'mini-btn', type: 'button', 'aria-label': '下へ', disabled: i === arr.length - 1, onclick: () => move(i, 1) }, '↓'),
        el('button', { class: 'mini-btn danger', type: 'button', 'aria-label': '削除', onclick: () => remove(i) }, '🗑')));
    });
    const inp = el('input', { class: 'input', type: 'text', placeholder: `追加する「${levelName}」` });
    const add = async () => {
      const val = inp.value.trim();
      if (!val) { inp.focus(); return; }
      const a = getArr();
      if (a.some(x => nameOf(x) === val)) { toast('同じ名前がすでにあります'); return; }
      a.push(isTree ? { name: val, children: [] } : val);
      await saveMasters();
      render(true);
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    body.append(el('div', { class: 'add-row' }, inp, el('button', { class: 'btn primary', type: 'button', onclick: add }, '＋ 追加')));
    if (focusAdd) setTimeout(() => inp.focus(), 30);
  };
  const rename = async i => {
    const a = getArr();
    const cur = nameOf(a[i]);
    const r = await inputDlg('名前を変える', cur);
    const val = r == null ? '' : r.trim();
    if (!val || val === cur) return;
    if (a.some((x, j) => j !== i && nameOf(x) === val)) { toast('同じ名前がすでにあります'); return; }
    if (isTree) a[i].name = val; else a[i] = val;
    await saveMasters();
    render();
  };
  const move = async (i, d) => {
    const a = getArr();
    const j = i + d;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
    await saveMasters();
    render();
  };
  const remove = async i => {
    const a = getArr();
    const name = nameOf(a[i]);
    const cc = isTree ? countNodes(a[i].children) : 0;
    if (!await confirmDlg('削除', `「${name}」を候補から削除します。${cc ? `\nその下の ${cc} 件も消えます。` : ''}\n撮影済みの写真には影響しません。`, '削除する', 'danger')) return;
    a.splice(i, 1);
    await saveMasters();
    render();
  };
  render();
  let sh = null;
  const close = () => { closeSheet(sh); rerenderView(); };
  sh = openSheet({
    title: `${isTree ? '工種・種別・細別' : FIELD_LABELS[kind]}の候補`, body, wide: true,
    footer: [el('button', { class: 'btn primary', type: 'button', onclick: close }, '閉じる')],
    onClose: close,
  });
}

/* ---------------- 設定ファイル（パソコン⇔スマホ） ---------------- */
function settingsData() {
  return {
    app: 'kojiphoto', type: 'settings', version: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(),
    masters: S.masters,   // 今選んでいる工事の候補（古い版でも読めるように残す）
    presets: S.presets,
    projects: S.projects.map(p => ({ id: p.id, name: p.name, place: p.place, contractor: p.contractor, createdAt: p.createdAt,
      masters: p.masters || null, presets: p.presets || [] })), // 工事ごとの候補（v005）
  };
}
function exportSettings() {
  const data = settingsData();
  downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `工事写真_設定_${stamp(new Date()).slice(0, 8)}.json`);
  toast('設定ファイルを保存しました');
}
function mergeTree(dst, src) {
  for (const n of src) {
    let d = dst.find(x => x.name === n.name);
    if (!d) { d = { name: n.name, children: [] }; dst.push(d); }
    mergeTree(d.children, n.children);
  }
}
async function importSettings() {
  const f = await pickFile('.json,application/json');
  if (!f) return;
  let data;
  try { data = JSON.parse(await readTextAuto(f)); } catch (e) { toast('ファイルを読めません'); return; }
  await applySettingsData(data, '設定ファイルの取り込み');
}
async function applySettingsData(data, title) {
  if (!data || data.app !== 'kojiphoto' || data.type !== 'settings') { toast('このアプリの設定ファイルではありません'); return; }
  const topM = normalizeMasters(data.masters);
  const topPs = normalizePresets(data.presets);
  const projs = Array.isArray(data.projects) ? data.projects.filter(p => p && p.name) : [];
  if (!projs.length) {
    // 工事を含まないファイル：今の工事の候補に足す
    const cur = currentProject();
    if (!cur) { toast('先に工事を登録してください'); return; }
    if (!await confirmDlg(title, `工種 ${topM.kousyu.length} 件、測点 ${topM.sokuten.length} 件、黒板セット ${topPs.length} 件を、「${cur.name}」の候補に足します。`, '足す')) return;
    mergeTree(S.masters.kousyu, topM.kousyu);
    for (const k of ['sokuten', 'contractor', 'note']) for (const v of topM[k]) if (!S.masters[k].includes(v)) S.masters[k].push(v);
    for (const p of topPs) if (!S.presets.some(x => x.name === p.name)) S.presets.push(p);
    await savePresets();
    await saveMasters();
    rerenderView();
    toast('候補を足しました');
    return;
  }
  // 工事を取り込む（v005・BP）：工事ごとに黒板の候補と黒板セットを入れる。ほかの工事には触れない
  const same = projs.filter(p => S.projects.some(x => x.id === p.id || x.name === p.name));
  const ok = await confirmDlg(title,
    `次の工事を取り込みます。\n${projs.map(p => '・' + p.name).join('\n')}\n\n` +
    (same.length ? `この端末に同じ工事がある場合は、その工事の黒板の候補・黒板セットを取り込む内容に置き換えます（写真はそのまま）。\n` : '') +
    'ほかの工事には触れません。', '取り込む');
  if (!ok) return;
  let firstId = null;
  for (const p of projs) {
    const m = normalizeMasters(p.masters || data.masters); // 古い形式のファイルは、全体の候補をその工事のものとして使う
    const ps = normalizePresets(p.masters ? p.presets : data.presets);
    let ex = S.projects.find(x => x.id === p.id) || S.projects.find(x => x.name === p.name);
    if (ex) {
      ex.name = String(p.name); ex.place = p.place || ''; ex.contractor = p.contractor || '';
      ex.masters = m; ex.presets = ps; ex.presetIdx = -1;
    } else {
      ex = { id: p.id || uid(), name: String(p.name), place: p.place || '', contractor: p.contractor || '', createdAt: p.createdAt || Date.now(), nextSeq: 1,
        masters: m, presets: ps, presetIdx: -1 };
      S.projects.push(ex);
    }
    await dbPut('projects', ex);
    if (!firstId) firstId = ex.id;
  }
  markSettingsDirty();
  // 今の工事を取り込んだときは候補を読み直す。工事が選ばれていなければ、取り込んだ工事を選ぶ
  if (!currentProject() || projs.length === 1) await setCurrent(firstId);
  else { loadProjectBoard(); renderBoardPreview(); renderCamBars(); renderTop(); layoutStage(); rerenderView(); }
  toast(`工事を取り込みました（${projs.length} 件）`);
}

/* ---------------- Googleドライブ自動バックアップ（v003・GAS経由） ----------------
   ・設定（工事・選択肢・黒板セット）：変更があれば、電波があるときに送る
   ・写真：Wi-Fiのときだけ送る（モバイル回線では「今すぐ送る」で確認してから）
   ・送れなかった分は端末に残り、次の機会に自動で送り直す */
function markSettingsDirty() {
  S.settingsDirty = true;
  kvSet('settingsDirty', true);
  scheduleSync(3000);
}
const backupReady = () => !!(S.backup.enabled && S.backup.url && S.backup.key);
function connType() { const c = navigator.connection; return c && c.type ? c.type : 'unknown'; }
const wifiOK = () => !['cellular', 'bluetooth', 'wimax'].includes(connType()); // 種類が分からない（PCなど）ときは送る
function setSyncState(text, cls, detail) {
  S.syncState = { text, cls: cls || '', detail: detail || '' };
  $('#backupText').textContent = text;
  $('#backupBtn').className = 'backup-btn ' + (cls || '');
  renderPending();
  if (S.view === 'settings' && $('#backupDetail')) $('#backupDetail').textContent = syncDetailText();
}
function syncDetailText() {
  const wait = S.photos.filter(p => !p.backedUp).length;
  return `状態：${S.syncState.text}${S.syncState.detail ? '（' + S.syncState.detail + '）' : ''}\n` +
    `ドライブ未送信の写真：${wait} 枚${S.settingsDirty ? '／設定の変更あり' : ''}\n` +
    `回線：${navigator.onLine ? (wifiOK() ? 'Wi-Fiなど' : 'モバイル回線') : '圏外'}\n` +
    `最後に確認：${S.lastSyncAt ? fmtDateTime(new Date(S.lastSyncAt)) : 'まだありません'}`;
}
function refreshSyncState() {
  if (S.syncing) return;
  if (!backupReady()) { setSyncState('未設定', '', S.backup.url ? '停止中' : 'バックアップ先が未設定'); return; }
  const wait = S.photos.filter(p => !p.backedUp).length;
  if (!navigator.onLine) { setSyncState(wait ? `圏外・${wait}枚待ち` : '圏外', 'wait', '電波がつながると送ります'); return; }
  if (wait && !wifiOK()) { setSyncState(`Wi-Fi待ち ${wait}枚`, 'wait', '写真はWi-Fiのときに送ります'); return; }
  if (wait || S.settingsDirty) { setSyncState(wait ? `${wait}枚待ち` : '設定待ち', 'wait', wait ? '' : '写真は送信済みです。黒板の候補などの設定を送ります'); return; }
  if (S.shareErr) { setSyncState('エラー', 'err', S.shareErr); return; }
  if (S.photos.some(m => m.mk)) { setSyncState('記録待ち', 'wait', '写真の整理の内容を、ドライブに記録します'); return; }
  setSyncState('済み', 'ok', '');
}
function scheduleSync(ms) {
  clearTimeout(S.syncTimer);
  S.syncTimer = setTimeout(() => syncNow(false), ms);
}
function startSyncLoop() {
  window.addEventListener('online', () => scheduleSync(1500));
  window.addEventListener('offline', refreshSyncState);
  if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener('change', () => scheduleSync(2000));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(1500); });
  setInterval(() => { if (!document.hidden) syncNow(false); }, SYNC_INTERVAL);
  refreshSyncState();
  scheduleSync(3000);
}
async function gasCall(payload, timeoutMs = 60000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    // 本文を文字列で送ると text/plain になり、GASが受け付ける（事前確認の通信が発生しない）
    const res = await fetch(S.backup.url, { method: 'POST', body: JSON.stringify({ ...payload, key: S.backup.key }), redirect: 'follow', signal: ctl.signal });
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error('応答を読めません（URLを確認してください）'); }
    if (!j.ok && j.error === 'action') throw Object.assign(new Error('ドライブ側のプログラム（GAS）が古いため使えません。v011の内容に更新してください'), { code: 'action' });
    if (!j.ok) throw new Error(j.error === 'key' ? '合言葉（キー）が違います' : '保存先でエラー：' + j.error);
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('時間切れ（電波が弱い可能性があります）');
    if (e instanceof TypeError) throw new Error('つながりません（電波・URLを確認してください）');
    throw e;
  } finally {
    clearTimeout(t);
  }
}
function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}
const drivePath = m => photoPath(m).replace(/\.jpg$/, `_${safeName(S.deviceName) || '端末'}.jpg`); // 複数人の写真が同じ名前にならないように
/* 写真と一緒に送る情報：パソコンで取り込み、黒板を直すのに使う（v008） */
function appMeta(m) {
  const p = S.projects.find(x => x.id === m.projectId);
  const o = { id: m.id, seq: m.seq, takenAt: m.takenAt, source: m.source, board: m.board || null, device: S.deviceName, project: p ? p.name : '工事' };
  BOARD_KEYS.forEach(k => { o[k] = m[k] || ''; });
  return o;
}
/* v007以前に送った写真に、固有番号と黒板の位置を後から付ける（写真は送り直さない） */
async function sendMissingMeta() {
  if (S.gasOld) return;
  const list = S.photos.filter(m => !m.imported && m.backedUp && !m.metaSent);
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    setSyncState(`情報を送信中 ${i + part.length}/${list.length}`, 'wait');
    let res;
    try {
      res = await gasCall({ action: 'photoMeta', items: part.map(m => ({
        projectName: m.driveProject || (S.projects.find(p => p.id === m.projectId) || {}).name || '工事', path: m.drivePath || drivePath(m), app: appMeta(m) })) }, 180000);
    } catch (e) {
      if (e.code === 'action') { S.gasOld = true; return; } // GASがまだ古い。写真の送信はそのまま続ける
      throw e;
    }
    part.forEach((m, k) => { m.metaSent = res.results && res.results[k] ? 'ok' : 'none'; }); // none＝ドライブで見つからない（手で移した・消したなど）
    await putPhotos(part.filter(m => S.photos.includes(m)));
  }
}
async function syncNow(mode) {
  if (S.syncing) return;
  const manual = !!mode;
  if (!backupReady()) { refreshSyncState(); if (manual) toast('バックアップ先が設定されていません'); return; }
  if (!navigator.onLine) { refreshSyncState(); if (manual) toast('電波がありません。つながったら自動で送ります'); return; }
  S.syncing = true;
  let sent = 0;
  try {
    // v005への移行前の内容を、控えとして一度だけ送る
    const pre = await kvGet('preMigration');
    if (pre && !pre.sent) {
      setSyncState('控えを送信中', 'wait');
      await gasCall({ action: 'settings', device: `${S.deviceName}（v005移行前）`, data: pre.data });
      pre.sent = true;
      await kvSet('preMigration', pre);
    }
    if (S.settingsDirty) {
      setSyncState('設定を送信中', 'wait');
      S.settingsDirty = false;
      await kvSet('settingsDirty', false);
      try {
        await gasCall({ action: 'settings', device: S.deviceName, data: settingsData() });
      } catch (e) {
        S.settingsDirty = true;
        await kvSet('settingsDirty', true);
        throw e;
      }
    }
    await sendMissingMeta();
    if (wifiOK() || mode === 'cellular') {
      const queue = S.photos.filter(p => !p.backedUp).sort((a, b) => a.takenAt - b.takenAt);
      for (const m of queue) {
        if (!navigator.onLine) break;
        if (!S.photos.includes(m)) continue; // 取り消し・削除された写真
        const blob = await dbGet('images', m.id);
        if (!blob) continue;
        const proj = S.projects.find(p => p.id === m.projectId);
        setSyncState(`送信中 ${sent + 1}/${queue.length}`, 'wait');
        const projectName = proj ? (!isPhone() && proj.driveFolder) || proj.name : '工事';
        const path = drivePath(m);
        const rev = m.rev || 0;
        const req = {
          action: 'photo', projectName, path, data: await blobToBase64(blob),
          meta: { seq: m.seq, kousyu: m.kousyu, syubetsu: m.syubetsu, saibetsu: m.saibetsu, sokuten: m.sokuten,
            takenAtText: fmtDateTime(new Date(m.takenAt)), contractor: m.contractor, note: m.note },
          app: appMeta(m),
        };
        // 黒板を直した写真：ドライブの古いファイルを消して置き換える（v004）
        if (m.driveOld) { req.replace = true; req.oldProject = m.driveOld.project || projectName; req.oldPath = m.driveOld.path; }
        // 届いたのに返事だけ途切れたときも、次は「差し替え」で送る（二重にならない・直した内容が抜けない）（v008）
        m.driveOld = { project: projectName, path };
        await dbPut('photos', m);
        const res = await gasCall(req, 120000);
        m.metaSent = res.app ? 'ok' : '';
        m.driveProject = projectName;
        m.drivePath = path;
        if ((m.rev || 0) !== rev) { // 送っている間に黒板を直した写真は、次の送信で置き換える（v007）
          m.driveOld = { project: projectName, path };
          if (S.photos.includes(m)) await dbPut('photos', m);
          scheduleSync(3000);
          continue;
        }
        m.backedUp = true;
        m.backedUpAt = Date.now();
        delete m.driveOld;
        if (S.photos.includes(m)) await dbPut('photos', m);
        sent++;
      }
    }
    S.lastSyncAt = Date.now();
    await kvSet('lastSyncAt', S.lastSyncAt);
    S.syncing = false;
    refreshSyncState();
    if (manual) toast(sent ? `${sent} 枚をGoogleドライブに保存しました` : 'Googleドライブと同じ状態です');
  } catch (e) {
    S.syncing = false;
    setSyncState('エラー', 'err', e.message || String(e));
    if (manual) toast('送れませんでした：' + (e.message || e), 4000);
    scheduleSync(60000); // 1分後にもう一度
  }
}
async function sendNowManual() {
  const wait = S.photos.filter(p => !p.backedUp).length;
  if (wait && navigator.onLine && !wifiOK()) {
    const v = await ask('モバイル回線です', `ドライブに送っていない写真が ${wait} 枚あります（約 ${fmtSize(wait * 300 * 1024)}）。\nモバイル回線で今すぐ送りますか？`,
      [{ label: 'Wi-Fiまで待つ', value: 'settings' }, { label: '今すぐ送る', value: 'cellular', cls: 'primary' }]);
    if (!v) return;
    if (v === 'settings') { S.settingsDirty = true; return syncNow('manual'); }
    return syncNow('cellular');
  }
  return syncNow('manual');
}
async function askDeviceName() {
  const r = await inputDlg('この端末の名前（例：田中、事務所PC）', S.deviceName);
  if (r == null || !r.trim()) return;
  S.deviceName = r.trim().slice(0, 20);
  await kvSet('deviceName', S.deviceName);
  markSettingsDirty();
  rerenderView();
}
/* 設定リンク（…/v003/#backup=…）を開くと、バックアップ先が自動で設定される */
async function handleSetupLink() {
  const m = location.hash.match(/backup=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  history.replaceState(null, '', location.pathname + location.search);
  let cfg;
  try { cfg = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { toast('設定リンクを読めません'); return false; }
  if (!cfg || !cfg.u || !cfg.k) { toast('設定リンクが正しくありません'); return false; }
  const ok = await confirmDlg('バックアップ先の設定', 'Googleドライブへの自動バックアップを設定します。\n会社のGoogleドライブの「工事写真バックアップ」フォルダに保存されます。', '設定する');
  if (!ok) return true;
  S.backup = { url: cfg.u, key: cfg.k, enabled: true };
  await kvSet('backup', S.backup);
  try { await gasCall({ action: 'ping' }, 20000); toast('バックアップ先につながりました'); }
  catch (e) { toast('設定しましたが、接続を確認できませんでした：' + e.message, 4000); }
  await askDeviceName();
  if (!S.projects.length) await restoreFromDrive(true);
  markSettingsDirty();
  refreshSyncState();
  return true;
}
async function restoreFromDrive(fromSetup) {
  if (!backupReady()) { toast('バックアップ先が設定されていません'); return; }
  let list;
  try { list = (await gasCall({ action: 'getSettings' }, 30000)).devices || []; }
  catch (e) { toast('ドライブを確認できません：' + e.message, 4000); return; }
  if (!list.length) { if (!fromSetup) toast('ドライブにはまだ設定がありません'); return; }
  // 事務所で用意した「初期データ（工事名）」をいちばん上に出す。端末の控えは新しい順（v005）
  const isInit = d => /^初期データ/.test(d.device);
  list = list.filter(d => !/（v005移行前）$/.test(d.device));
  list.sort((a, b) => (isInit(b) - isInit(a)) || (b.updated - a.updated));
  const pick = await new Promise(resolve => {
    let done = false, sh = null;
    const fin = v => { if (done) return; done = true; closeSheet(sh); resolve(v); };
    const item = d => el('button', { class: 'pick-item', type: 'button', onclick: () => fin(d.device) },
      el('div', { class: 'pi-main' }, (isInit(d) ? '📋 ' : '📱 ') + d.device),
      el('div', { class: 'pi-sub' }, (isInit(d) ? '事務所で用意した工事の黒板　' : 'この端末・ほかの端末の控え　') + fmtDateTime(new Date(d.updated))));
    const inits = list.filter(isInit), devs = list.filter(d => !isInit(d));
    const body = el('div', {},
      el('p', { class: 'muted' }, '取り込む工事を選んでください。工事と、その工事の黒板の候補・黒板セットが入ります。'),
      inits.length ? el('div', { class: 'section-label' }, '工事の黒板（ふつうはこちら）') : null,
      inits.length ? el('div', { class: 'pick-list' }, inits.map(item)) : null,
      devs.length ? el('div', { class: 'section-label' }, '端末の控え（機種変更・消えたときに使う）') : null,
      devs.length ? el('div', { class: 'pick-list' }, devs.map(item)) : null);
    sh = openSheet({ title: 'ドライブから工事を取り込む', body, footer: [el('button', { class: 'btn', type: 'button', onclick: () => fin(null) }, fromSetup ? 'あとで' : 'キャンセル')], onClose: () => fin(null) });
  });
  if (!pick) return;
  try {
    const r = await gasCall({ action: 'getSettings', device: pick }, 30000);
    if (!r.data) { toast('設定が見つかりません'); return; }
    await applySettingsData(r.data, `「${pick}」を取り込む`);
  } catch (e) { toast('読み込めません：' + e.message, 4000); }
}
async function editBackupConnection() {
  const u = await inputDlg('GASのウェブアプリURL（https://script.google.com/macros/s/…/exec）', S.backup.url);
  if (u == null) return;
  const k = await inputDlg('合言葉（キー）', S.backup.key);
  if (k == null) return;
  S.backup = { url: u.trim(), key: k.trim(), enabled: !!(u.trim() && k.trim()) };
  await kvSet('backup', S.backup);
  try { await gasCall({ action: 'ping' }, 20000); toast('つながりました'); markSettingsDirty(); }
  catch (e) { toast('つながりません：' + e.message, 4000); }
  refreshSyncState();
  rerenderView();
}
function backupCard() {
  const ready = backupReady();
  return el('div', { class: 'card' }, el('h3', {}, '☁ Googleドライブへの自動バックアップ'),
    el('div', { class: 'muted', id: 'backupDetail', style: 'white-space:pre-line;line-height:1.7' }, syncDetailText()),
    el('p', { class: 'muted', style: 'white-space:pre-line' },'写真はWi-Fiのときだけ、設定（工事・選択肢・黒板セット）は電波があれば自動で送ります。\n保存先：会社のGoogleドライブ「工事写真バックアップ」フォルダ'),
    el('div', { class: 'list-row' },
      el('div', { class: 'list-main' }, 'この端末の名前：' + S.deviceName, el('div', { class: 'sub' }, 'ドライブのファイル名に付きます（誰の写真か分かるように）')),
      el('button', { class: 'btn small', type: 'button', onclick: askDeviceName }, '変更')),
    el('div', { class: 'btn-row', style: 'margin-top:10px' },
      el('button', { class: 'btn primary', type: 'button', disabled: !ready, onclick: sendNowManual }, '⬆ 今すぐ送る'),
      el('button', { class: 'btn', type: 'button', disabled: !ready, onclick: () => restoreFromDrive(false) }, '⬇ ドライブから工事を取り込む')),
    el('div', { class: 'btn-row', style: 'margin-top:10px' },
      el('button', { class: 'btn small', type: 'button', onclick: editBackupConnection }, '接続設定（URL・合言葉）'),
      S.backup.url ? el('button', { class: 'btn small', type: 'button', onclick: async () => {
        S.backup.enabled = !S.backup.enabled;
        await kvSet('backup', S.backup);
        refreshSyncState(); rerenderView();
        if (S.backup.enabled) scheduleSync(1000);
      } }, S.backup.enabled ? '自動バックアップを止める' : '自動バックアップを再開') : null));
}

/* ---------------- 設定画面 ---------------- */
function menuBtn(label, sub, fn) {
  return el('button', { class: 'menu-btn', type: 'button', onclick: fn },
    el('span', { class: 'mb-main' }, label), el('span', { class: 'mb-sub' }, sub), el('span', { class: 'f-arrow' }, '›'));
}
function renderSettings() {
  const v = $('#view-settings');
  v.innerHTML = '';
  v.append(el('h2', { class: 'view-title' }, '設定'));
  v.append(backupCard());

  const pc = el('div', { class: 'card' }, el('h3', {}, '工事'));
  if (!S.projects.length) pc.append(el('p', { class: 'empty-msg' }, 'まだ工事がありません。'));
  S.projects.forEach(p => {
    const cnt = S.photos.filter(x => x.projectId === p.id).length;
    const cur = p.id === S.currentId;
    pc.append(el('div', { class: 'list-row' },
      el('button', { class: 'list-main', type: 'button', onclick: () => { setCurrent(p.id); toast('「' + p.name + '」を使います'); } },
        el('div', {}, (cur ? '✔ ' : '') + p.name), el('div', { class: 'sub' }, `写真 ${cnt} 枚${cur ? '　（使用中）' : '　タップで切り替え'}`)),
      el('button', { class: 'mini-btn', type: 'button', 'aria-label': '編集', onclick: () => openProjectEditor(p) }, '✎'),
      el('button', { class: 'mini-btn danger', type: 'button', 'aria-label': '削除', onclick: () => deleteProject(p) }, '🗑')));
  });
  pc.append(el('div', { style: 'margin-top:10px' }, el('button', { class: 'btn primary', type: 'button', onclick: () => openProjectEditor(null) }, '＋ 工事を登録')));
  v.append(pc);

  const cp = currentProject();
  v.append(el('div', { class: 'card' }, el('h3', {}, '黒板の選択肢' + (cp ? `（${cp.name}）` : '')),
    el('p', { class: 'muted', style: 'white-space:pre-line' }, '黒板入力で選べる候補です。工事ごとに持っています（今選んでいる工事の候補を表示しています）。\nいつでも追加・変更・削除できます。Excelで作ったCSVでまとめて取り込めます。'),
    el('div', { class: 'btn-col' },
      menuBtn('⭐ 黒板セット', `${S.presets.length} 件`, openPresetEditor),
      menuBtn('工種・種別・細別', `工種 ${S.masters.kousyu.length} 件`, () => openListEditor('kousyu')),
      menuBtn('測点', `${S.masters.sokuten.length} 件`, () => openListEditor('sokuten')),
      menuBtn('施工者', `${S.masters.contractor.length} 件`, () => openListEditor('contractor')),
      menuBtn('備考', `${S.masters.note.length} 件`, () => openListEditor('note')))));

  // 黒板の大きさ（v006・端末ごと）
  const sizeRow = el('div', { class: 'btn-row' });
  Object.entries(BOARD_SIZES).forEach(([key, s]) => {
    const on = S.boardSize === key;
    sizeRow.append(el('button', { class: 'btn' + (on ? ' primary' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false',
      onclick: async () => { await setBoardSize(key); renderSettings(); toast(`黒板の大きさを「${s.label}」にしました`); } },
      `${on ? '✔ ' : ''}${s.label}（写真の幅の${Math.round(s.w * 100)}%）`));
  });
  v.append(el('div', { class: 'card' }, el('h3', {}, '黒板の大きさ'),
    el('p', { class: 'muted' }, '黒板は写真の右下の隅に入ります。この端末で撮る写真の黒板の大きさです（撮影済みの写真は変わりません）。'),
    sizeRow));

  v.append(el('div', { class: 'card' }, el('h3', {}, '設定ファイル（パソコン ⇔ スマホ）'),
    el('p', { class: 'muted' }, 'パソコンで登録した工事と選択肢を、スマホへ渡すときに使います（写真は含みません）。\n① パソコンで「書き出す」→ ② ファイルをスマホへ送る（Googleドライブ・USBなど）→ ③ スマホで「取り込む」'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', type: 'button', onclick: exportSettings }, '📤 設定ファイルを書き出す'),
      el('button', { class: 'btn', type: 'button', onclick: importSettings }, '📥 設定ファイルを取り込む'))));

  const info = el('div', { class: 'muted' }, '確認中…');
  v.append(el('div', { class: 'card' }, el('h3', {}, '保存領域'), info,
    el('div', { style: 'margin-top:10px' }, el('button', { class: 'btn', type: 'button', onclick: async () => {
      let ok = false;
      try { ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch (e) { ok = false; }
      toast(ok ? '消されにくい設定になりました' : '許可されませんでした。ホーム画面に追加すると許可されやすくなります', 3500);
      renderSettings();
    } }, '消されにくい設定にする'))));
  (async () => {
    try {
      const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
      const per = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
      info.textContent = `写真：${S.photos.length} 枚（全工事）\n使用量：${est ? fmtSize(est.usage) : '不明'}${est && est.quota ? `（上限の目安 ${fmtSize(est.quota)}）` : ''}\n消されにくい設定：${per ? '✔ 有効' : '未設定'}`;
    } catch (e) { info.textContent = '確認できません'; }
  })();

  v.append(el('div', { class: 'card' }, el('h3', {}, 'このアプリについて'),
    el('p', { class: 'muted' }, `工事写真 ${APP_VERSION}\nデータはこの端末のブラウザの中にだけ保存されます。Chromeの「閲覧データを削除」や端末の故障で消えるため、${driveOnly() ? '上の「☁」が「済み」になっていることを、こまめに確かめてください。' : 'こまめに書き出してください。'}`)));
}

init();
