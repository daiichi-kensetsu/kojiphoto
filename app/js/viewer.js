'use strict';
/* 1枚の表示と黒板の修正（同じ画面）。「保存して次へ」で、一覧の並び順に続けて直す（v014）
   ドライブへの記録は待たずに次へ進む（js/share.js の saveLater）。直す前の内容（orig）と番号（base）を持っておき、
   ほかのパソコンが先に直していたら、記録するときに分かる */

const boardLocked = m => isPhone() && !m.imported && !!(m.backedUp || m.drivePath);
const VIEW_KEYS = BOARD_KEYS.filter(k => k !== 'contractor'); // 「前の写真と同じ」で写す項目
function photoState(m) {
  if (boardLocked(m)) return 'ドライブへ送信済み（黒板の修正はパソコンで）';
  if (!shared(m)) return 'まだドライブへ送っていません';
  if (S.saving.has(m.id)) return '直した黒板をドライブに記録中';
  if (!m.editBy) return 'ドライブの写真（黒板は撮影したときのまま）';
  return `「${m.editBy}」が黒板を修正（${recorded(m) ? 'ドライブに記録済み' : 'まだ記録していません'}）`;
}

/* list：前へ・次へで進む順の写真。開いたときの順のまま進む（直して分類が変わっても、飛ばしたり戻ったりしない） */
async function openViewer(first, list = photoGroups(photosIn(first.projectId)).flatMap(g => g.items)) {
  const ids = list.map(x => x.id);
  let m = null, blob = null, url = '', orig = null, base = 0; // 今の写真、直す前の文字、その通し番号
  let last = null, err = '', moving = false, closed = false;
  const img = el('img', { class: 'viewer-img', alt: '' }), cover = el('canvas', { class: 'viewer-board' });
  const side = el('div', { class: 'field-list viewer-side' }), meta = el('table', { class: 'meta-table' });
  const pos = el('span', { class: 'viewer-pos' });
  const btnPrev = sheetBtn('◀ 前へ', () => go(-1)), btnNext = sheetBtn('', () => go(1), 'primary viewer-next');

  const dirty = () => !closed && !!m && !!S.editBoard && !sameText(S.editBoard, orig);
  const reason = () => (boardLocked(m) ? 'ドライブへ送った写真の黒板は、パソコンで直してください。パソコンの「☁ ドライブから取り込む」で取り込むと直せます。'
    : !m.board ? 'この写真には黒板の位置が記録されていないため、直せません（初めのころの版で撮った写真）。'
      : err ? `今は直せません：${err}\nドライブとつながるときだけ直せます。` : '');
  const near = d => { // 前・次の写真（削除された写真は飛ばす）
    const live = new Map(S.photos.map(x => [x.id, x]));
    for (let i = ids.indexOf(m.id) + d; i >= 0 && i < ids.length; i += d) if (live.has(ids[i])) return live.get(ids[i]);
    return null;
  };

  function draw() {
    const ed = S.editBoard, why = reason(), next = near(1);
    $('h2', sh).textContent = `写真 ${m.seq}${m.device ? `（${m.device}）` : ''}`;
    // 直した文字は、保存する前でも写真の黒板の位置に重ねて見せる
    const show = !!m.board && !sameText(ed, textOf(m));
    cover.classList.toggle('hidden', !show);
    if (show) {
      const p = m.board;
      cover.width = Math.round(p.w * m.width);
      cover.height = Math.round(cover.width * BOARD_RATIO);
      cover.style.cssText = `left:${p.x * 100}%;top:${p.y * 100}%;width:${p.w * 100}%`;
      drawBoard(cover.getContext('2d'), 0, 0, cover.width, cover.height, rowsOf(projectOf(m), ed, new Date(m.takenAt)));
    }
    side.replaceChildren();
    if (why) side.append(el('p', { class: 'notice', style: 'white-space:pre-line' }, why));
    else {
      side.append(el('div', { class: 'viewer-tools' },
        el('button', { class: 'btn small', type: 'button', disabled: !last, onclick: () => { VIEW_KEYS.forEach(k => { ed[k] = last[k]; }); draw(); } }, '⧉ 前の写真と同じ'),
        el('button', { class: 'btn small', type: 'button', onclick: async () => {
          const p = await pickPresetOnly();
          if (!p) return;
          PRESET_KEYS.forEach(k => { if (k !== 'note' || p.board.note) ed[k] = p.board[k] || ''; });
          draw();
        } }, '📋 黒板セット')));
    }
    BOARD_KEYS.forEach(k => side.append(why
      ? el('div', { class: 'field-row static' }, el('span', { class: 'f-label' }, FIELD_LABELS[k]), el('span', { class: 'f-value' }, ed[k] || '—'))
      : fieldRow(FIELD_LABELS[k], ed[k], '空欄（押して選ぶ）', () => pickField(k).then(() => { if (!closed) draw(); }))));
    meta.replaceChildren(...[
      ['撮影日時', fmtDateTime(new Date(m.takenAt))], ['分類', `${CATS[catOf(m)]}（${m.cat ? '手で変更' : '自動'}）`],
      ...(isPhone() ? [] : [['写真帳', m.skip ? '使わない' : '使う']]),
      ['状態', photoState(m)], ['画像', `${m.width}×${m.height}　${fmtSize(m.size)}`],
    ].map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))));
    pos.textContent = `${ids.indexOf(m.id) + 1} / ${ids.length}枚${S.saving.size ? `　記録中 ${S.saving.size}枚` : ''}`;
    btnPrev.disabled = !near(-1);
    btnNext.textContent = (dirty() ? '保存して' : '') + (next ? '次へ ▶' : '閉じる');
  }
  function setImage(b) {
    blob = b;
    if (url) URL.revokeObjectURL(url);
    img.src = url = URL.createObjectURL(b);
  }
  async function show(x) {
    const b = await dbGet('images', x.id);
    if (closed) return;
    if (!b) { toast(`写真 ${x.seq} の画像が見つかりません`, 4000); if (m) return; finish(); return; }
    m = x;
    const wait = S.saving.get(m.id); // 記録を待っている写真は、直したあとの文字から続ける
    orig = wait ? { ...wait.v } : textOf(m);
    base = wait ? wait.base : m.sn || 0;
    S.editBoard = { ...orig };
    setImage(b);
    $('.sheet-body', sh).scrollTop = 0;
    draw();
  }
  async function save() {
    const v = textOf(S.editBoard);
    if (shared(m)) { saveLater(m, v, base); orig = v; return true; }
    if (S.busy) { toast('ほかの処理が終わるまでお待ちください'); return false; }
    S.busy = true;
    try { await redrawPhotoBoard(m, v); orig = v; return true; }
    catch (e) { toast('直せませんでした：' + (e.message || e), 4000); return false; }
    finally { S.busy = false; }
  }
  /* 直した内容を残すか聞く。離れてよければ true */
  async function leave() {
    if (!dirty()) return true;
    const v = await ask('保存していません', `写真 ${m.seq} の黒板を直した内容を、保存しますか？`,
      [{ label: '戻る', value: null }, { label: '保存しない', value: 'drop' }, { label: '保存する', value: 'save', cls: 'primary' }]);
    return v === 'save' ? save() : v === 'drop';
  }
  /* ボタンの続け押しで、同じ操作が重ならないようにする */
  async function once(fn) {
    if (moving || !m) return;
    moving = true;
    try { await fn(); } finally { moving = false; }
    if (!closed) refresh(); // 移っている間に届いた変更
  }
  const go = d => once(async () => {
    if (d > 0 ? dirty() && !await save() : !await leave()) return;
    if (d > 0) last = { ...S.editBoard };
    const x = near(d);
    if (!x) { finish(); return; }
    await show(x);
    if (err) check(); // つながらなかったときは、進むたびに確かめる
  });
  const close = () => (m ? once(async () => { if (await leave()) finish(); }) : finish());
  function finish() {
    if (closed) return;
    closed = true;
    if (url) URL.revokeObjectURL(url);
    S.editBoard = null;
    S.viewer = null;
    closeSheet(sh);
  }
  /* 裏で写真が変わったとき（記録が終わった・ほかのパソコンの内容が届いた）。直している途中の文字は変えない */
  async function refresh() {
    if (closed || moving || !m) return;
    if (!S.photos.includes(m)) {
      toast(`写真 ${m.seq} は、ほかのパソコンで削除されました`, 4000);
      const x = near(1) || near(-1);
      if (x) await show(x); else finish();
      return;
    }
    const wait = S.saving.get(m.id), now = wait ? wait.v : textOf(m);
    if (!dirty()) {
      orig = { ...now };
      Object.assign(S.editBoard, now); // 項目を選んでいる途中でも同じ入れ物を使う
      base = wait ? wait.base : m.sn || 0;
    } else if (!wait && sameText(now, orig)) base = m.sn || 0; // 自分の記録が終わった
    const x = m, b = await dbGet('images', x.id);
    if (closed || moving || m !== x) return;
    if (b && b.size !== blob.size) setImage(b);
    draw();
  }
  /* 開いたときに1回、裏で最新にする。終わるのを待たずに直し始められる */
  async function check() {
    if (!shared(m)) return;
    try { await shareProject(projectOf(m)); err = ''; } catch (e) { err = e.message || String(e); }
    refresh();
  }

  const sh = openSheet({
    title: '写真', wide: true, onClose: close,
    body: el('div', { class: 'viewer' }, el('div', { class: 'viewer-photo' }, img, cover), side, meta),
    footer: [
      el('div', { class: 'viewer-sub' },
        sheetBtn('🗑 削除', () => once(async () => { if (await deletePhoto(m)) finish(); }), 'small danger'),
        sheetBtn('↗ 共有', () => shareOrDownload(new File([blob], photoFileName(m), { type: 'image/jpeg' })), 'small'),
        sheetBtn('閉じる', close, 'small')),
      el('div', { class: 'viewer-nav' }, btnPrev, pos, btnNext),
    ],
  });
  $('.sheet-panel', sh).classList.add('viewer-panel');
  S.viewer = { dirty, refresh };
  await show(first);
  if (!closed) check();
}
