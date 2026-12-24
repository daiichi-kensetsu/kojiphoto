'use strict';
/* 写真：7つの分類と並び順、一覧、1枚の表示、撮影後の黒板の修正、削除 */


/* m.cat＝パソコンで選んだ分類（1〜7）。なければ、黒板の備考などの言葉から自動で決める。0＝未分類（最後に並べる） */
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
async function putPhotos(list) {
  await txRun('photos', 'readwrite', tx => { const st = tx.objectStore('photos'); list.forEach(m => st.put(m)); });
}

/* 写真の記録・本体・サムネイルを、まとめて保存する（どれかだけ残ることがないように） */
const savePhoto = (m, blob, thumb) => txRun(PHOTO_STORES, 'readwrite', tx => {
  tx.objectStore('photos').put(m);
  tx.objectStore('images').put(blob, m.id);
  tx.objectStore('thumbs').put(thumb, m.id);
});

/* この端末から写真を消す（ドライブには触れない） */
async function removeLocal(...list) {
  await txRun(PHOTO_STORES, 'readwrite', tx => PHOTO_STORES.forEach(st => list.forEach(m => tx.objectStore(st).delete(m.id))));
  list.forEach(m => dropThumb(m.id));
  const gone = new Set(list.map(m => m.id));
  S.photos = S.photos.filter(x => !gone.has(x.id));
}
const skipped = m => !!m.skip && !isPhone();
function renderPhotos() {
  const v = $('#view-photos');
  const scroll = $('#main').scrollTop;
  v.innerHTML = '';
  const proj = currentProject();
  if (!proj) { S.organize = false; v.append(emptyCard('工事が登録されていません。', '工事を登録', () => openProjectEditor(null)), importCard()); return; }
  const all = photosIn(proj.id);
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
    all.length && !S.organize && !isPhone() ? el('button', { class: 'btn', type: 'button', onclick: () => setOrganize(true) }, '☑ 整理する') : null));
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
      const item = el('button', { class: 'ph-item' + (skipped(m) ? ' skip' : ''), type: 'button', 'data-pid': m.id,
        onclick: () => (S.organize ? toggleSelect(m.id) : openViewer(m)) },
        img,
        notSaved(m) ? el('span', { class: 'badge-new' }, '未送信') : null,
        skipped(m) ? el('span', { class: 'badge-skip' }, '写真帳に使わない') : null,
        S.organize ? el('span', { class: 'sel-mark' }, '✔') : null,
        el('div', { class: 'ph-cap' }, `写真${m.seq}${m.device ? `（${m.device}）` : ''}　${m.sokuten || ''}`),
        el('div', { class: 'ph-cap sub' }, `${m.note ? m.note + '　' : ''}${fmtDateTime(new Date(m.takenAt))}`));
      if (S.organize) setupPhotoDrag(item, m, g);
      grid.append(item);
    });
    const used = g.items.filter(m => !skipped(m)).length;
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
function photoState(m) {
  if (boardLocked(m)) return 'ドライブへ送信済み（黒板の修正はパソコンで）';
  if (!shared(m)) return 'まだドライブへ送っていません';
  if (!m.editBy) return 'ドライブの写真（黒板は撮影したときのまま）';
  return `「${m.editBy}」が黒板を修正（${recorded(m) ? 'ドライブに記録済み' : 'まだ記録していません'}）`;
}
async function openViewer(m) {
  const blob = await dbGet('images', m.id);
  if (!blob) { toast('画像が見つかりません'); return; }
  const url = URL.createObjectURL(blob);
  const rows = [
    ['写真番号', String(m.seq)], ['端末', m.device || 'この端末'], ['工種', m.kousyu], ['種別', m.syubetsu], ['細別', m.saibetsu], ['測点', m.sokuten],
    ['撮影日時', fmtDateTime(new Date(m.takenAt))], ['施工者', m.contractor], ['備考', m.note],
    ['分類', `${CATS[catOf(m)]}（${m.cat ? '手で変更' : '自動'}）`],
    ...(isPhone() ? [] : [['写真帳', m.skip ? '使わない' : '使う']]),
    ['状態', photoState(m)], ['画像', `${m.width}×${m.height}　${fmtSize(m.size)}`],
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

/* 撮影時の黒板の位置・大きさ（m.board）に、直した黒板をそのまま上から描き直す。
   黒板は不透明なので、古い黒板は完全に隠れる。写真番号・撮影日時は変えない。 */
const boardLocked = m => isPhone() && !m.imported && !!(m.backedUp || m.drivePath);
const LOCK_MSG = 'ドライブへ送った写真の黒板は、パソコンで直してください。\nパソコンの「☁ ドライブから取り込む」で取り込むと直せます。';
async function openPhotoBoardEditor(m) {
  if (boardLocked(m)) {
    alertDlg('スマホでは修正できません', LOCK_MSG);
    return Promise.resolve(false);
  }
  if (!m.board) {
    alertDlg('黒板を修正できません', 'この写真には黒板の位置が記録されていないため、描き直せません（初めのころの版で撮った写真）。');
    return Promise.resolve(false);
  }
  if (!await latestBeforeEdit([m])) return false;
  if (!S.photos.includes(m)) { toast('この写真は、ほかのパソコンで削除されました', 4000); return true; }
  const base = m.sn || 0; // 直し始めたときの状態（v009）
  const keys = BOARD_KEYS;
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
        body.append(fieldRow(FIELD_LABELS[k], val, 'タップして選ぶ', () => pickField(k).then(render)));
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
  drawBoard(ctx, p.x * W, p.y * H, bw, bw * BOARD_RATIO, rowsOf(projectOf(m), nb, new Date(m.takenAt)));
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
  for (const k of BOARD_KEYS) m[k] = nb[k] || '';
  if (placeKey(m) !== oldKey) delete m.order; // 組が変わったら、手で決めた順番は使わない
  m.size = out.size;
  m.rev = (m.rev || 0) + 1;
  if (viaDrive || m.imported) m.editedAt = Date.now(); // 写真そのものは送り直さない
  else m.backedUp = false;
  await savePhoto(m, out, thumb);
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
    : `写真 ${m.seq} を削除します。${notSaved(m) ? `\n⚠ この写真はまだドライブに送っていません。` : ''}\n元に戻せません。`, '削除する', 'danger');
  if (!ok) return false;
  if (viaDrive) {
    try { await inShare(() => sendEdits(projectOf(m), [{ id: m.id, del: true }])); }
    catch (e) { await alertDlg('削除できませんでした', `${e.message || e}\n写真はそのまま残っています。`); return false; }
  }
  await removeLocal(m);
  if (!viaDrive && m.imported && !S.dropped.includes(m.id)) { S.dropped.push(m.id); await kvSet('dropped', S.dropped); } // 次の取り込みで勝手に戻らないように
  renderTop();
  rerenderView();
  toast('削除しました');
  return true;
}
