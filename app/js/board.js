'use strict';
/* 黒板：描く、文字を選ぶ、黒板セット、測点送り */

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

/* 黒板の8行。撮影のときも、あとで直すときも、これを使う */
const rowsOf = (project, b, date) => [
  ['工事名', project ? project.name : ''], ['工種', b.kousyu], ['種別', b.syubetsu], ['細別', b.saibetsu],
  ['測点', b.sokuten], ['撮影日', fmtDate(date)], ['施工者', b.contractor], ['備考', b.note],
];
const boardRows = date => rowsOf(currentProject(), { ...S.board, contractor: (currentProject() || {}).contractor }, date); // 施工者は工事に1つ（v013）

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
async function saveBoard() { await kvSet('board', S.board); }
const curB = () => S.editBoard || S.board;
function optionsFor(k) {
  const b = curB();
  if (k === 'kousyu') return S.masters.kousyu.map(n => n.name);
  if (k === 'syubetsu') { const n = findNode(S.masters.kousyu, [b.kousyu]); return n ? n.children.map(x => x.name) : []; }
  if (k === 'saibetsu') { const n = findNode(S.masters.kousyu, [b.kousyu, b.syubetsu]); return n ? n.children.map(x => x.name) : []; }
  if (k === 'contractor') return [(currentProject() || {}).contractor].filter(Boolean); // 写真の黒板を直すとき
  return S.masters[k] || [];
}
function openBoardEditor() {
  const body = el('div', { class: 'field-list' });
  let sh = null;
  const render = () => {
    body.innerHTML = '';
    const p = currentProject();
    body.append(el('div', { class: 'preset-tools' },
      el('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(sh); openPresetPicker(); } }, '📋 黒板セットから選ぶ'),
      el('button', { class: 'btn', type: 'button', onclick: async () => { if (await registerPreset()) render(); } }, '⭐ 今の内容をセットに登録')));
    body.append(fieldRow('工事名', p && p.name, '未登録', () => { closeSheet(sh); openProjectPicker(); }));
    for (const k of BOARD_KEYS) {
      if (k === 'contractor') body.append(fieldRow('施工者', p && p.contractor, '工事の設定で入れる', () => { closeSheet(sh); openProjectEditor(p); }));
      else body.append(fieldRow(FIELD_LABELS[k], S.board[k], 'タップして選ぶ', () => pickField(k).then(render)));
    }
    body.append(el('div', { class: 'field-row static' }, el('span', { class: 'f-label' }, '撮影日'),
      el('span', { class: 'f-value' }, fmtDate(previewDate()) + '（自動）')));
  };
  render();
  sh = openSheet({
    title: '黒板の入力', body,
    footer: [el('button', { class: 'btn', type: 'button', onclick: async () => {
      if (await confirmDlg('黒板を空にする', '工種〜備考の入力を消します（工事名と施工者は残ります）。', '空にする', 'danger')) {
        S.board = emptyBoard(); await saveBoard(); renderBoardPreview(); renderCamBars(); render();
      }
    } }, '入力を消す'),
    el('button', { class: 'btn primary', type: 'button', onclick: () => closeSheet(sh) }, '決定して撮影へ')],
  });
}
async function pickField(k) {
  const B = curB();
  const v = await openPicker({ title: FIELD_LABELS[k] + 'を選ぶ', options: optionsFor(k), value: B[k], kind: k === 'contractor' ? null : k });
  if (v === null) return false;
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
  return true; // 選んだ（やめたときは false）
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
function autoPresetName(b) {
  return [b.kousyu, b.saibetsu || b.syubetsu, b.note].filter(Boolean).join('・') || '（空の黒板）';
}

// 備考が空の黒板セットは、備考（撮影内容）を問わない。備考は撮るたびに選ぶため（v005）
const presetMatches = p => !!p && PRESET_KEYS.every(k => (k === 'note' && !p.board.note) || (p.board[k] || '') === (S.board[k] || ''));
function currentPresetIndex() {
  if (presetMatches(S.presets[S.presetIdx])) return S.presetIdx;
  return S.presets.findIndex(presetMatches);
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
function openPresetPicker() {
  let sh = null;
  const body = el('div', {});
  body.append(el('div', { class: 'preset-tools' },
    el('button', { class: 'btn primary', type: 'button', onclick: async () => { closeSheet(sh); await registerPreset(); } }, '＋ 今の黒板を登録'),
    el('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(sh); openPresetEditor(); } }, '✎ 並べ替え・削除')));
  const list = el('div', { class: 'pick-list' });
  if (!S.presets.length) {
    list.append(el('p', { class: 'muted' }, 'よく使う黒板（工種・種別・細別・備考の組み合わせ）を登録しておくと、撮影画面で左右にスワイプするだけで切り替えられます。\n\n① 黒板入力で内容を選ぶ\n② 「＋ 今の黒板を登録」を押す'));
  }
  const ci = currentPresetIndex();
  S.presets.forEach((p, i) => list.append(el('button', {
    class: 'pick-item' + (i === ci ? ' selected' : ''), type: 'button',
    onclick: async () => { closeSheet(sh); await applyPreset(i); },
  }, el('div', { class: 'pi-main' }, `${i + 1}. ${p.name}`),
  el('div', { class: 'pi-sub' }, treePath(p.board) + (p.board.note ? `　備考：${p.board.note}` : '')))));
  body.append(list);
  sh = openSheet({ title: '黒板セットを選ぶ', body, footer: [el('button', { class: 'btn', type: 'button', onclick: () => closeSheet(sh) }, '閉じる')] });
}

/* 黒板セットの一覧から1つ選ぶだけ（撮影用の黒板は変えない） */
function pickPresetOnly() {
  if (!S.presets.length) { toast('黒板セットが登録されていません'); return Promise.resolve(null); }
  return askSheet(fin => ({
    title: '黒板セットから選ぶ',
    body: el('div', { class: 'pick-list' }, S.presets.map((p, i) => el('button', { class: 'pick-item', type: 'button', onclick: () => fin(p) },
      el('div', { class: 'pi-main' }, `${i + 1}. ${p.name}`), el('div', { class: 'pi-sub' }, treePath(p.board))))),
    footer: [sheetBtn('キャンセル', () => fin(null))],
  }));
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
        el('div', { class: 'sub' }, treePath(p.board) || '—')),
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
