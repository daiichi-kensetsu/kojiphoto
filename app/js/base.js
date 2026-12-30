'use strict';
/* 共通の部品：決まった値、アプリの状態（S）、日付やサイズの表示、端末の中の保存場所（IndexedDB） */

const ASPECT = 4 / 3;              // 写真の比率（横:縦）
const SYNC_DELAY_AFTER_SHOT = 8000; // 撮影後、取り消しの猶予（6秒）が過ぎてから送る
const SYNC_INTERVAL = 120000;       // 2分ごとに未送信を確認
const PRESET_KEYS = ['kousyu', 'syubetsu', 'saibetsu', 'note']; // 黒板セットに含める項目（測点は別に送る。施工者は工事に1つ）
const BOARD_RATIO = 0.75;   // 黒板の 高さ / 幅
const OUT_LONG = 1600;      // 保存画像の長辺(px)
const THUMB_LONG = 320;     // サムネイルの長辺(px)
const JPEG_Q = 0.88;
const WARN_DAYS = 3;        // ドライブに送れていない写真の警告を出す日数
const FIELD_LABELS = { kousyu: '工種', syubetsu: '種別', saibetsu: '細別', sokuten: '測点', contractor: '施工者', note: '備考' };
const BOARD_KEYS = Object.keys(FIELD_LABELS);      // 黒板の文字の項目
const TREE_KEYS = ['kousyu', 'syubetsu', 'saibetsu']; // そのうち、上から順に選ぶ項目
const LEVEL_NAMES = TREE_KEYS.map(k => FIELD_LABELS[k]);
const HEADER_WORDS = ['工種', '種別', '細別', '測点', '施工者', '備考', '名前', '値', '項目'];
const S = {
  db: null, projects: [], photos: [], currentId: null,
  masters: null, board: null, boardPos: null,
  view: 'camera', stream: null, camStarting: false, torch: false,
  mode: 'live', still: null, stillUrl: null, stillDate: null,
  undoId: null, // 「取り消す」が出ている間の写真。まだ送らない
  busy: false, sheets: [], thumbCache: new Map(), photoFilter: '',
  presets: [], presetIdx: -1, autoNext: false,
  dropped: [], // 取り込んだあとに削除した写真のid
  shareChain: Promise.resolve(), shareTimer: null, shareErr: '', later: new Set(), // 直した内容の共有（v009）
  saving: new Map(), saveOn: false, // 黒板を直して、ドライブへの記録を待っている写真（v014）
  viewer: null, // 開いている「1枚の表示」
  moves: [], moveRun: null, // 工事の移動で、ドライブにまだ残っている仕事（v015）
  organize: false, sel: new Set(), drag: null, // 写真の整理（v007）
  backup: { url: '', key: '', enabled: false }, settingsDirty: false, syncing: false, syncTimer: null,
  syncState: { text: '未設定', cls: '', detail: '' }, lastSyncAt: 0,
};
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
const clone = o => JSON.parse(JSON.stringify(o));
function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, '').slice(0, 60);
}

// 入力中の黒板：ふだんは撮影用の黒板、写真の黒板を修正している間はその写真の内容（v004）
// スマホでは、ドライブへ送った写真の黒板を直せない（直すのはパソコンだけ。どちらが正しいか分からなくなるのを防ぐ）（v008）
const isPhone = () => (navigator.userAgentData ? navigator.userAgentData.mobile : /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent));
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
const PHOTO_STORES = ['photos', 'images', 'thumbs'];
const kvGet = k => dbGet('kv', k);
const kvSet = (k, v) => dbPut('kv', v, k);
const projectOf = m => S.projects.find(p => p.id === m.projectId);
const photosIn = projectId => S.photos.filter(m => m.projectId === projectId);
const currentProject = () => S.projects.find(p => p.id === S.currentId) || null;
