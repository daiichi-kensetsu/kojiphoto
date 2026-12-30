'use strict';
/* 工事：登録・切り替え・削除と、工事ごとに持つ黒板の候補（工種・測点など） */


/* 黒板の候補（工種・種別・細別、測点、施工者、備考）と黒板セットは、工事の記録（projects）の中に持つ。
   S.masters / S.presets は「今選んでいる工事」のものを指す。工事がないときだけ、端末共通（kv）を使う。 */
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
    note: ['着工前', '施工中', '完成', '出来形確認', '品質確認', '材料検収'],
  };
}
const emptyBoard = () => ({ kousyu: '', syubetsu: '', saibetsu: '', sokuten: '', note: '' });
const emptyMasters = () => ({ kousyu: [], sokuten: [], note: [] });
function normalizeTree(arr, depth = 0) {
  return (Array.isArray(arr) ? arr : [])
    .filter(n => n && n.name)
    .map(n => ({ name: String(n.name), children: depth < 2 ? normalizeTree(n.children, depth + 1) : [] }));
}
function normalizeMasters(m) {
  m = m || {};
  const list = a => (Array.isArray(a) ? a : []).map(String).filter(Boolean);
  return { kousyu: normalizeTree(m.kousyu), sokuten: list(m.sokuten), note: list(m.note) };
}
function normalizePresets(arr) {
  return (Array.isArray(arr) ? arr : []).filter(p => p && p.name).map(p => ({
    id: p.id || uid(), name: String(p.name),
    board: Object.fromEntries(PRESET_KEYS.map(k => [k, String((p.board && p.board[k]) || '')])),
  }));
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
const treePath = b => TREE_KEYS.map(k => b[k]).filter(Boolean).join(' › ');
const countNodes = arr => (arr || []).reduce((s, n) => s + 1 + countNodes(n.children), 0);
async function saveMasters() {
  await kvSet('masters', S.masters);
  const p = currentProject();
  if (p) { p.masters = S.masters; await dbPut('projects', p); } // 工事ごとに持つ（v005）
  renderBoardPreview(); renderCamBars(); markSettingsDirty();
}
async function savePresets() {
  await kvSet('presets', S.presets);
  await kvSet('presetIdx', S.presetIdx);
  const p = currentProject();
  if (p) { p.presets = S.presets; p.presetIdx = S.presetIdx; await dbPut('projects', p); } // 工事ごとに持つ（v005）
  markSettingsDirty();
}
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
/* 施工者は工事に1つ（v013）。v012までの黒板セットにだけ入っている施工者も拾う */
const contractorOf = p => String(p.contractor || (p.presets || []).map(s => s.board && s.board.contractor).find(Boolean) || '');
// v012までの、黒板と黒板セットに入った施工者を外す。工事の施工者が空のときだけ、それまで黒板に出ていた名前を写す
async function migrateContractor() {
  let changed = false;
  for (const p of S.projects) {
    const c = p.contractor || (p.id === S.currentId && S.board.contractor) || contractorOf(p);
    if (c === (p.contractor || '') && !(p.presets || []).some(s => s.board && 'contractor' in s.board)) continue;
    p.contractor = c;
    p.presets = normalizePresets(p.presets);
    await dbPut('projects', p);
    changed = true;
  }
  if ('contractor' in S.board) { delete S.board.contractor; await saveBoard(); }
  return changed;
}
function openProjectPicker() {
  let sh = null;
  const body = el('div', { class: 'pick-list' });
  if (!S.projects.length) body.append(el('p', { class: 'empty-msg' }, 'まだ工事がありません。'));
  S.projects.forEach(p => {
    const cnt = photosIn(p.id).length;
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
    const now = S.projects.find(x => x.id === p.id);
    if (now && !await renameProject(now, name)) return; // 名前が変わるときは、写真も付け替える（v015）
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
    field('工事名（必須）', iName), field('工事場所', iPlace), field('施工者（黒板と写真帳の表紙に出る）', iCon),
    iFrom ? field('黒板の候補（工種・測点・黒板セットなど）', iFrom) : null);
  sh = openSheet({
    title: proj ? '工事の編集' : '工事の登録', body,
    footer: [el('button', { class: 'btn', type: 'button', onclick: () => closeSheet(sh) }, 'キャンセル'),
      el('button', { class: 'btn primary', type: 'button', onclick: save }, '保存')],
  });
  setTimeout(() => iName.focus(), 120);
}
async function deleteProject(p) {
  if (stillSaving() || await movesPending()) return;
  const list = photosIn(p.id);
  const pend = list.filter(notSaved).length;
  const ok = await confirmDlg('工事の削除',
    `「${p.name}」を削除します。\nこの工事の写真 ${list.length} 枚もこの端末から消えます${pend ? `（うち ${pend} 枚はまだドライブに送っていません）` : ''}。\n${list.some(shared) ? 'ほかのパソコンとドライブからは消えません。ドライブへ送った写真は、もう一度取り込めます。' : '元に戻せません。'}`,
    '削除する', 'danger');
  if (!ok) return;
  await removeLocal(...list);
  await txRun('projects', 'readwrite', tx => tx.objectStore('projects').delete(p.id));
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
