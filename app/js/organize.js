'use strict';
/* 写真の整理（パソコンだけ）：使わない・並べ替え・分類・組・工種などの一括変更 */


/* パソコンだけ（スマホで変えても、ほかの端末に伝わらないため）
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
      act('🏷 分類を変える', openCatPicker),
      act('⇔ 着手前と完成を組にする', setPair), act('組を自動に戻す', clearPair),
      act('✎ 黒板をまとめて変更', openBulkEditor),
      act('📁 別の工事へ移す', openMovePicker)),
    el('div', { class: 'muted' }, '写真をクリックして選びます。ドラッグしても並べ替えられます（同じ組の中）。'));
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
  const groups = photoGroups(photosIn(S.currentId));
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

/* 選んだ写真の黒板をまとめて変え、描き直す。変えたい項目だけ選ぶ。工種・種別・細別は1組として扱う */
const BULK_PARTS = [TREE_KEYS, ['sokuten'], ['note']];
async function openBulkEditor() {
  if (!await latestBeforeEdit(selectedPhotos())) return;
  const list = selectedPhotos();
  if (!list.length) return;
  const can = list.filter(m => m.board);
  const none = list.length - can.length;
  if (!can.length) { alertDlg('変更できません', '選んだ写真には黒板の位置が記録されていないため、描き直せません（初めのころの版で撮った写真）。'); return; }
  const bases = new Map(can.map(m => [m.id, m.sn || 0])); // 直し始めたときの状態（v009）
  const touched = new Set(); // 変えることにした組
  const mixed = part => can.some(m => part.some(k => (m[k] || '') !== (can[0][k] || '')));
  S.editBoard = Object.fromEntries(BULK_PARTS.flatMap(part => part.map(k => [k, mixed(part) ? '' : can[0][k] || ''])));
  const body = el('div', { class: 'field-list' });
  let sh = null;
  const close = () => { S.editBoard = null; closeSheet(sh); };
  const render = () => {
    body.innerHTML = '';
    body.append(el('p', { class: 'muted', style: 'white-space:pre-line' }, `選んだ ${can.length} 枚のうち、下で選んだ項目だけをそろえ、写真の黒板も描き直します。選ばない項目、施工者、撮影日は変わりません。` +
      (none ? `\n⚠ ほかの ${none} 枚は、黒板の位置が記録されていないため変えません。` : '')));
    BULK_PARTS.forEach(part => part.forEach(k => {
      const on = touched.has(part), val = S.editBoard[k];
      body.append(fieldRow(FIELD_LABELS[k], on ? val || '（空欄にする）' : '', `変えない（今：${mixed(part) ? '写真ごとに違う' : val || '空欄'}）`,
        () => pickField(k).then(ok => { if (!S.editBoard) return; if (ok) touched.add(part); render(); })));
    }));
  };
  render();
  sh = openSheet({
    title: '黒板をまとめて変更', body, onClose: close,
    footer: [el('button', { class: 'btn', type: 'button', onclick: close }, 'キャンセル'),
      el('button', { class: 'btn primary', type: 'button', onclick: async () => {
        if (!touched.size) { toast('変えたい項目を選んでください'); return; }
        const nb = Object.fromEntries([...touched].flatMap(part => part.map(k => [k, S.editBoard[k]])));
        if (touched.has(TREE_KEYS) && !nb.kousyu) { toast('工種を選んでください'); return; }
        if (S.busy) return;
        close();
        await bulkChange(can, nb, bases);
      } }, `${can.length}枚を変更する`)],
  });
}
async function bulkChange(list, nb, bases = new Map()) {
  const target = list.filter(m => Object.keys(nb).some(k => (m[k] || '') !== nb[k]));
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
  if (failed.length) await alertDlg('一部の写真を変更できませんでした', failed.slice(0, 10).join('\n'));
  else toast(`${target.length - other}枚を変更しました` + (other ? `（${other}枚は変えていません）` : ''));
}
