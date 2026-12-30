'use strict';
/* 書き出し（パソコンだけ）：「書き出し・取り込み」の画面と、ZIP・CSVを作る部品 */

function renderExport() {
  const v = $('#view-export');
  v.innerHTML = '';
  v.append(el('h2', { class: 'view-title' }, '書き出し・取り込み'));
  const proj = currentProject();
  if (!proj) { v.append(emptyCard('工事が登録されていません。', '工事を登録', () => openProjectEditor(null)), importCard()); return; }
  const all = photosIn(proj.id);
  v.append(importCard()); // 最初にすることなので、いちばん上に置く（パソコンだけ）
  v.append(el('div', { class: 'card' },
    el('div', { class: 'muted' }, '工事'),
    el('div', { class: 'big-name' }, proj.name),
    el('div', { class: 'stat-grid' }, stat('写真', all.length, ''), stat('未分類', all.filter(m => !catOf(m)).length, all.some(m => !catOf(m)) ? 'warn' : 'ok'))));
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
    const c = el('div', { class: 'card' }, el('h3', {}, 'ほかの工事に、ドライブに送れていない写真があります'));
    others.forEach(o => c.append(el('div', { class: 'list-row' },
      el('div', { class: 'list-main' }, o.p.name, el('div', { class: 'sub' }, `未送信 ${o.n} 枚`)),
      el('button', { class: 'btn small', type: 'button', onclick: () => setCurrent(o.p.id) }, 'この工事へ'))));
    v.append(c);
  }
  v.append(el('div', { class: 'card' }, el('h3', {}, 'ZIPの中身'),
    el('div', { class: 'tree-text' }, `${safeName(proj.name)}_日付-時刻/\n  写真一覧.csv   （Excelで開けます）\n  data.json      （写真の情報の控え）\n  1_着手前・完成/\n    001_工種_測点_備考.jpg\n  2_施工状況/\n    …（並び順の番号）`),
    el('p', { class: 'muted' }, '「写真」の画面と同じ順番で入ります。仕上がった写真の控えとして保存してください。')));
}

/* 書き出す前に、ほかのパソコンで直した内容を取り込む。続けてよければ true */
async function refreshBeforeOutput(proj, list) {
  if (!list.some(shared)) return true;
  const pg = openProgress('最新の内容を確認しています');
  let err = '';
  try { await shareProject(proj); } catch (e) { err = e.message || String(e); } finally { pg.close(); }
  return !err || !!await confirmDlg('最新の内容を確認できません', `${err}\n\nほかのパソコンで直した内容が入らないことがあります。このまま書き出しますか？`, 'このまま書き出す');
}

/* ZIPの中の場所：分類ごとのフォルダと、並び順の番号（v010）。例：6_出来形管理/012_仮設道路工_RC-40_A区間_厚さ.jpg */
function zipPath(m, no, digits) {
  const c = catOf(m), cutName = s => safeName(s).slice(0, 20).trim();
  const parts = [m.kousyu, m.saibetsu || m.syubetsu, m.sokuten, m.note].map(cutName).filter(Boolean);
  return `${c || 9}_${CATS[c]}/${[pad(no, digits), ...parts].join('_')}.jpg`;
}
async function doExport(proj, list) {
  if (S.busy || stillSaving()) return;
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
    const zipFile = new File([zip], fname, { type: 'application/zip' });
    let canShare = false;
    try { canShare = !!(navigator.canShare && navigator.canShare({ files: [zipFile] })); } catch (e) { canShare = false; }
    area.innerHTML = '';
    area.append(el('div', { class: 'result' },
      el('div', { class: 'result-title' }, '✅ ZIPを作成しました'),
      el('div', { style: 'word-break:break-all' }, fname),
      el('div', { class: 'muted' }, `${metas.length}枚　${fmtSize(zip.size)}`),
      el('div', { class: 'btn-col' },
        el('button', { class: 'btn primary big', type: 'button', onclick: () => downloadBlob(zip, fname) }, '⬇ この端末に保存（ダウンロード）'),
        canShare ? el('button', { class: 'btn big', type: 'button', onclick: () => shareOrDownload(zipFile) }, '↗ 共有（Googleドライブなどへ送る）') : null)));
  } catch (e) {
    area.innerHTML = '';
    area.append(el('p', { class: 'error' }, '書き出しに失敗しました：' + (e.message || e)));
  } finally {
    S.busy = false;
  }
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
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const csvBlob = rows => new Blob(['\uFEFF' + toCsv(rows)], { type: 'text/csv' });
