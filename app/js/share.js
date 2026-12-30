'use strict';
/* ドライブから受け取る（パソコンだけ）：写真の取り込みと、直した内容の共有 */


/* 流れは一方通行：スマホ（撮って送る）→ ドライブ（撮ったままの原本）→ パソコン（黒板を直して仕上げる）
   ・まだ入っていない写真だけを取り込む
   ・ここで直しても、ドライブの原本は変えない。直した内容は別に記録し、取り込むときに反映する（v009）
   ・写真は固有番号（id）で見分ける。番号のない写真は、撮ったスマホで v008 を開くと番号が送られる */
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
async function importFromDrive() {
  if (S.busy) return;
  if (!backupReady()) { await alertDlg('接続設定が必要です', 'スマホと同じ「設定リンク」を、このパソコンのChromeでも一度開いてください。'); return; }
  if (await movesPending()) return;
  let target = null;
  S.busy = true;
  try { target = await importFromDriveMain(); }
  catch (e) { await alertDlg('取り込めませんでした', e.message || String(e)); }
  finally { S.busy = false; }
  if (target) { await setCurrent(target); showView('photos'); }
}
function pickDriveProject(names) {
  const cur = currentProject();
  const isCur = n => !!cur && folderOf(cur) === n;
  const list = [...names].sort((a, b) => isCur(b) - isCur(a));
  return askSheet(fin => ({
    title: '取り込む工事を選ぶ',
    body: el('div', { class: 'pick-list' }, list.map(n => el('button', { class: 'pick-item' + (isCur(n) ? ' selected' : ''), type: 'button', onclick: () => fin(n) }, n))),
    footer: [sheetBtn('キャンセル', () => fin(null))],
  }));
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
  let noId = 0, exist = 0, moving = 0;
  for (const f of files) {
    const m = f.app ? cleanPhotoMeta({ ...f.app, file: f.name }) : null;
    if (!m) { noId++; continue; }
    if (seen.has(m.id)) continue; // 同じ写真が2つあっても1枚だけ
    seen.add(m.id);
    if (edits[m.id] && edits[m.id].moved) moving++; // ほかのパソコンが、別の工事へ移している途中
    else if (have.has(m.id)) exist++;
    else { const e = edits[m.id] || null; (S.dropped.includes(m.id) || (e && e.del) ? dropped : fresh).push({ m, f, e }); }
  }
  const buttons = [{ label: 'やめる', value: null }];
  if (dropped.length) buttons.push({ label: `削除した${dropped.length}枚も戻す`, value: 'all' });
  if (fresh.length) buttons.push({ label: `${fresh.length}枚を取り込む`, value: 'new', cls: 'primary' });
  if (buttons.length === 1) buttons[0] = { label: 'OK', value: null, cls: 'primary' };
  const v = await ask('ドライブからの取り込み',
    `${folder}\n\n新しい写真：${fresh.length}枚\nすでに入っている写真：${exist}枚（直した内容は消えません）` +
    (dropped.length ? `\n前に削除した写真：${dropped.length}枚` : '') +
    (moving ? `\n別の工事へ移している途中の写真：${moving}枚` : '') +
    (noId ? `\n⚠ まだ取り込めない写真：${noId}枚\n　撮ったスマホで工事写真を開き、「☁ 済み」になってから、もう一度押してください。` : ''), buttons);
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
          imported: true, importedAt: Date.now(), fromDrive: true, backedUp: true, backedUpAt: 0,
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
        await savePhoto(rec, blob, thumb);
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
  await alertDlg(left ? '一部だけ取り込みました' : '取り込みました', `${proj.name}\n\n取り込んだ写真：${added}枚` +
    (left ? `\n⚠ 残り：${left}枚\n${failed.slice(0, 5).join('\n')}\nもう一度押すと、残りだけを取り込みます。` : ''));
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
    id: uid(), driveFolder: folder, name, place: String((src && src.place) || ''), contractor: src ? contractorOf(src) : '', createdAt: Date.now(), nextSeq: 1,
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

/* 原本の写真は変えず、パソコンで直した内容だけをドライブの記録（工事ごとに1つ）に置く。正しいのは常にドライブの記録。
   ・黒板の文字と削除：先にドライブへ記録し、できたときだけこの端末に反映する（つながらないときは直せない）
   ・同じ写真の文字を先に直した人がいれば、どちらを残すか選ぶ
   ・写真帳に使わない・並び順・分類：すぐ画面に反映し、少し後でまとめて記録する（後から変えたほうが残る）
   写真の項目：sn＝受け取った文字の通し番号／sharedAt＝記録と同じになった時刻／editBy＝直した端末／mk＝まだ記録していない印・並び順
   スマホは撮って送るだけなので、使わない */
const shared = m => !isPhone() && !!S.backup.url && !!(m.imported || m.backedUp || m.drivePath);
const unsavedText = m => !!m.editedAt && m.editedAt > (m.sharedAt || 0); // v008で直したままの写真など、まだ記録していない文字がある
const recorded = m => shared(m) && !unsavedText(m) && !m.mk;
const folderOf = p => p.driveFolder || safeName(p.name) || '工事';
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
    if (S.moves.length) await runMoves(); // 途中で切れた移動の続き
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
      MARK_KEYS.forEach(k => { if (![null, false].includes(MARKS[k].value(m)) && rec[k] === undefined) mk[k] = uid(); });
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
    const gone = Object.values(r.photos).filter(x => x.moved).sort((a, b) => b.n - a.n)[0]; // 見ていた工事の写真が全部移されたら、移った先を開く
    const to = gone && S.currentId === projectId && !photosIn(projectId).length && !S.sheets.length && S.projects.find(p => folderOf(p) === gone.moved);
    if (to) { await setCurrent(to.id); toast(`写真が「${to.name}」へ移されました`, 4000); }
    renderTop();
    if (S.view === 'photos' && !S.drag) renderPhotos();
    if (S.viewer) S.viewer.refresh();
  }
}

/* ドライブの記録1件を、この端末の写真に反映する。変わったら true */
async function applyRec(m, rec) {
  if (rec.moved) { await followMove(m, rec); return true; }
  if (rec.del) { await removeLocal(m); return true; }
  let ch = false;
  if (rec.v) {
    const v = textOf(rec.v);
    if (sameText(m, v)) await markShared(m, rec);
    else if (!unsavedText(m)) { await applyText(m, v, rec); ch = true; }
    // この端末に、まだ記録していない別の内容があるときは変えない（このあと、どちらを残すか選ぶ）
  }
  if (applyMarks(m, rec)) { await putPhotos([m]); ch = true; }
  return ch;
}

/* 写真に付ける印。増やす・減らすときは、この表と gas/Code.gs の saveEdits_ を直す
   value＝ドライブに送る値／ok＝受け取ってよい値か。印を消すときは、項目ごと消す */
const MARKS = {
  skip: { value: m => !!m.skip, ok: v => v === true },
  order: { value: m => (typeof m.order === 'number' ? m.order : null), ok: v => typeof v === 'number' },
  cat: { value: m => m.cat || null, ok: v => v >= 1 && v <= 7 },
  pair: { value: m => m.pair || null, ok: v => typeof v === 'string' && !!v },
};
const MARK_KEYS = Object.keys(MARKS);

/* ドライブの印を写真に反映する。この端末でまだ送っていない印（m.mk）は変えない。変わったら true */
function applyMarks(m, rec) {
  let ch = false;
  for (const k of MARK_KEYS) {
    if (rec[k] === undefined || (m.mk && m.mk[k])) continue;
    const old = m[k];
    if (MARKS[k].ok(rec[k])) m[k] = rec[k]; else delete m[k];
    if (m[k] !== old) ch = true;
  }
  return ch;
}
async function markShared(m, rec) {
  m.sn = rec.t || 0;
  m.sharedAt = Math.max(Date.now(), m.editedAt || 0);
  m.editBy = String(rec.by || '');
  await putPhotos([m]);
}
async function applyText(m, v, rec) {
  if (!sameText(m, v)) {
    if (m.board) await redrawPhotoBoard(m, v, true);
    else Object.assign(m, v);
  }
  await markShared(m, rec);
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
    for (const r of results.filter(x => x.moved)) { const { m } = byId.get(r.id); await followMove(m, r.rec); res.failed.push(`写真${m.seq}：「${r.rec.movedName}」へ移されていたため、直していません。もう一度直してください`); }
    const gone = results.filter(r => r.gone && !r.moved);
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

/* 黒板を直した写真を、裏でドライブに記録する。待たずに次の写真へ進める（v014）
   ドライブに記録できたときだけ、この端末の写真に反映するのは同じ。待っている間に増えた分は、次の1回でまとめて送る */
function saveLater(m, v, base) {
  S.saving.set(m.id, { m, v, base });
  refreshSyncState();
  if (!S.saveOn) runSaves();
}
async function runSaves() {
  const bad = [];
  S.saveOn = true;
  try {
    while (S.saving.size) {
      const all = [...S.saving.values()], jobs = all.filter(j => j.m.projectId === all[0].m.projectId);
      const drop = () => jobs.forEach(j => { if (S.saving.get(j.m.id) === j) S.saving.delete(j.m.id); });
      try {
        const r = await saveText(jobs.map(j => ({ ...j })));
        bad.push(...r.failed);
        if (r.later) bad.push(`どちらを残すか決めなかった ${r.later}枚は、直していません`);
        for (const j of jobs) { // 送っている間に、同じ写真をもう一度直した分は残し、次に送る
          const cur = S.saving.get(j.m.id);
          if (cur && cur !== j && sameText(textOf(j.m), j.v)) cur.base = j.m.sn || 0;
        }
        drop();
      } catch (e) {
        const nos = jobs.map(j => j.m.seq);
        const v = await ask('黒板をドライブに記録できませんでした',
          `${e.message || e}\n\n写真 ${nos.slice(0, 20).join('・')}${nos.length > 20 ? ' など' : ''}（${nos.length}枚）の直した内容は、まだ記録していません。`,
          [{ label: '直した内容を捨てる', value: 'drop', cls: 'danger' }, { label: 'もう一度記録する', value: 'retry', cls: 'primary' }]);
        if (v === 'drop') drop();
      }
      refreshSyncState();
      if (S.viewer) S.viewer.refresh();
    }
  } finally { S.saveOn = false; }
  renderTop();
  if (S.view === 'photos' && !S.drag) renderPhotos();
  if (bad.length) alertDlg('直っていない写真があります', bad.slice(0, 10).join('\n'));
}
/* 記録が終わるまで待ってもらう操作（まとめて変更・削除・書き出し）の前に使う */
function stillSaving() {
  if (S.saving.size) toast('直した黒板をドライブに記録しています。終わってから、もう一度押してください', 4000);
  return S.saving.size > 0;
}

/* まとめて直す前に最新にする。つながらないときは直せない */
async function latestBeforeEdit(list) {
  if (stillSaving()) return false;
  const p = list.some(shared) ? projectOf(list.find(shared)) : null;
  if (!p) return true;
  const pg = openProgress('最新の内容を確認しています');
  let err = '';
  try { await shareProject(p); } catch (e) { err = e.message || String(e); } finally { pg.close(); }
  if (!err) return true;
  await alertDlg('今は直せません', `${err}\n\n直した内容が食い違わないように、ドライブとつながるときだけ直せます。写真を見ることはできます。`);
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
  const res = await sendEdits(S.projects.find(x => x.id === projectId), sent.map(({ m, mk }) => ({
    id: m.id, ...Object.fromEntries(MARK_KEYS.filter(k => mk[k]).map(k => [k, MARKS[k].value(m)])),
  })));
  const moved = new Set(res.filter(x => x.moved).map(x => x.id)); // 別の工事へ移されていた写真は、移ってから送る
  sent.forEach(({ m, mk }) => { // 送っている間にまた変えた分は残し、次に送る
    if (!m.mk || moved.has(m.id)) return;
    for (const k of Object.keys(mk)) if (m.mk[k] === mk[k]) delete m.mk[k];
    if (!Object.keys(m.mk).length) delete m.mk;
  });
  await putPhotos(list.filter(m => S.photos.includes(m)));
}
