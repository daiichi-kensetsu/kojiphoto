'use strict';
/* 写真を別の工事へ移す／工事名を直して写真も付け替える（パソコンだけ）（v015）
   先にこの端末の写真を移し、ドライブの移動は「残っている仕事」（S.moves）として覚えておく。
   途中で切れても、次につながったときに続きから行う。ドライブでは、原本の画像は変えず、置き場所と直した内容の記録だけを移す。
   ほかのパソコンには、元の工事の記録に残る印（moved）で伝わる。スマホの中の写真は変わらない
   S.moves：[{ id, from・to＝ドライブのフォルダの名前, name＝移す先の工事名, ids＝移す写真の番号（null＝その工事の全部） }] */

/* 移す先の工事。なければ、元の工事の候補を写して作る */
async function projectForMove(folder, name, src) {
  const found = S.projects.find(p => folderOf(p) === folder);
  if (found) return found;
  const p = {
    id: uid(), name, driveFolder: folder, place: src.place || '', contractor: src.contractor || '', createdAt: Date.now(), nextSeq: 1,
    masters: clone(src.masters || S.masters), presets: clone(src.presets || []), presetIdx: -1,
  };
  await dbPut('projects', p);
  S.projects.push(p);
  markSettingsDirty();
  return p;
}

/* この端末の写真を proj のものにし、黒板の工事名を描き直す。描き直せなかった写真の説明を返す */
async function relocate(list, proj, onProgress) {
  const failed = [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    m.projectId = proj.id;
    delete m.sn; // 移った先の記録の番号を、次の確認で受け取る
    if (m.driveProject) m.driveProject = folderOf(proj);
    try {
      if (!m.board) throw new Error('黒板の位置が記録されていません');
      const blob = await dbGet('images', m.id);
      if (!blob) throw new Error('画像が見つかりません');
      const { out, thumb } = await drawOnPhoto(blob, m, textOf(m));
      m.size = out.size;
      await savePhoto(m, out, thumb);
      dropThumb(m.id);
    } catch (e) {
      failed.push(`写真${m.seq}：${e.message || e}`);
      await putPhotos([m]);
    }
    if (onProgress) onProgress(i + 1, list.length);
  }
  proj.share = null; // 移った先の記録を、次の確認で全部受け取る
  await dbPut('projects', proj);
  return failed;
}

/* ほかのパソコンで移された写真（記録の moved）を、この端末でも移す */
async function followMove(m, rec) {
  const proj = await projectForMove(rec.moved, String(rec.movedName || rec.moved), projectOf(m));
  await relocate([m], proj);
}

/* ドライブの移動。残っている仕事を順に行う。同じ仕事を二重に始めない */
function runMoves(onProgress) {
  if (!S.moveRun) S.moveRun = runMovesMain(onProgress).finally(() => { S.moveRun = null; refreshSyncState(); });
  return S.moveRun;
}
async function runMovesMain(onProgress) {
  while (S.moves.length) {
    const job = S.moves[0], want = job.ids && new Set(job.ids);
    const [files, edits] = await Promise.all([
      gasCall({ action: 'listPhotos', projectName: job.from }, 330000).then(r => r.photos || []),
      gasCall({ action: 'getEdits', projectName: job.from }).then(r => r.photos || {})]);
    const items = files.filter(f => f.app && f.app.id && (!want || want.has(f.app.id))).map(f => ({ id: f.app.id, fileId: f.fileId }));
    const listed = new Set(items.map(x => x.id));
    // 一覧にない写真（前の続きで、もう置き場所を移したものなど）も、記録は移す
    (job.ids || Object.keys(edits).filter(id => !edits[id].moved)).forEach(id => { if (!listed.has(id)) items.push({ id, fileId: '' }); });
    let next = 0, done = 0, err = null;
    const worker = async () => {
      while (next < items.length && !err) {
        const part = items.slice(next, next += 20);
        try { await gasCall({ action: 'movePhotos', from: job.from, to: job.to, name: job.name, device: S.deviceName, items: part }, 330000); }
        catch (e) { err = e; return; }
        done += part.length;
        if (onProgress) onProgress(done, items.length);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (err) throw err;
    S.moves = S.moves.filter(x => x !== job);
    await kvSet('moves', S.moves);
  }
  scheduleShare(300);
}
/* 前の移動が残っていれば、先に続きを行う。まだ残っていたら true */
async function movesPending() {
  if (!S.moves.length) return false;
  const pg = openProgress('前の移動の続きを行っています');
  let err = '';
  try { await runMoves((i, n) => pg.set(`${i} / ${n} 枚`, i, n)); } catch (e) { err = e.message || String(e); } finally { pg.close(); }
  if (err) await alertDlg('前の移動が終わっていません', `${err}\n\nドライブの写真を移している途中です。つながったら、もう一度押してください。`);
  return !!err;
}
/* 移す前の確認：送っていない写真があると、行き先が2つに分かれるおそれがある */
function unsentPhotos(list) {
  const n = backupReady() ? list.filter(m => !m.imported && !m.backedUp).length : 0;
  if (n) alertDlg('先にドライブへ送ってください', `まだ送っていない写真が ${n}枚あります。\n上の「☁」が「済み」になってから、もう一度押してください。`);
  return n > 0;
}

/* 移動の本体。job＝ドライブで行う仕事（なければ端末の中だけ）、local＝この端末で行うこと（描き直せなかった写真の説明を返す） */
async function doMove(job, count, local) {
  const pg = openProgress('写真を移しています');
  let failed = [], err = '', begun = false;
  S.busy = true;
  try {
    if (job) {
      await gasCall({ action: 'movePhotos', from: job.from, to: job.to, items: [] }); // ドライブで移せるかを、始める前に確かめる
      S.moves.push(job);
      await kvSet('moves', S.moves);
    }
    begun = true;
    failed = await inShare(() => local((i, n) => pg.set(`黒板を描き直しています　${i} / ${n} 枚`, i, n)));
    S.busy = false;
    S.sel.clear();
    markSettingsDirty();
    renderTop();
    rerenderView();
    if (job) { pg.set('ドライブの写真を移しています', 0, 1); await runMoves((i, n) => pg.set(`ドライブの写真を移しています　${i} / ${n} 枚`, i, n)); }
  } catch (e) { err = e.message || String(e); } finally { S.busy = false; pg.close(); }
  renderTop();
  rerenderView();
  if (!begun) await alertDlg('移せませんでした', `${err}\n\n写真は元のままです。`);
  else if (err) await alertDlg('ドライブの移動が残っています', `${err}\n\nこの端末の写真は移しました。ドライブの残りは、つながったときに自動で続けます。`);
  else if (failed.length) await alertDlg('移しましたが、黒板を直せない写真があります', failed.slice(0, 10).join('\n'));
  else toast(`${count}枚を移しました`, 4000);
  return begun;
}
const moveJob = (from, to, name, ids) => ({ id: uid(), from, to, name, ids });

/* 選んだ写真を別の工事へ */
async function openMovePicker() {
  if (await movesPending() || !await latestBeforeEdit(selectedPhotos())) return;
  const list = selectedPhotos(), src = currentProject();
  if (!list.length || unsentPhotos(list)) return;
  const v = await askSheet(fin => ({
    title: `${list.length}枚を移す先の工事`,
    body: el('div', { class: 'pick-list' },
      S.projects.filter(p => p !== src).map(p => el('button', { class: 'pick-item', type: 'button', onclick: () => fin(p) },
        el('div', { class: 'pi-main' }, p.name), el('div', { class: 'pi-sub' }, `写真 ${photosIn(p.id).length} 枚`))),
      el('button', { class: 'pick-item', type: 'button', onclick: () => fin('new') }, '＋ 新しい工事を作って移す')),
    footer: [sheetBtn('キャンセル', () => fin(null))],
  }));
  if (!v) return;
  const name = v === 'new' ? String(await inputDlg('新しい工事の名前', src.name) || '').trim() : v.name;
  if (!name) return;
  const from = folderOf(src), to = v === 'new' ? safeName(name) || '工事' : folderOf(v);
  if (from === to) { alertDlg('同じ工事です', '今と違う工事を選んでください。'); return; }
  const ok = await confirmDlg('別の工事へ移す', `選んだ ${list.length}枚を移します。\n\n今：${src.name}\n移す先：${name}\n\n写真の黒板の工事名も描き直します。ほかのパソコンでも移ります。\nスマホの中の写真は、前の工事に入ったままです。`, `${list.length}枚を移す`);
  if (!ok) return;
  const ids = list.filter(shared).map(m => m.id);
  await doMove(ids.length ? moveJob(from, to, name, ids) : null, list.length,
    async onProgress => relocate(list.filter(m => S.photos.includes(m)), await projectForMove(to, name, src), onProgress));
}

/* 工事名を変え、写真も全部付け替える。工事の保存を続けてよければ true */
async function renameProject(p, name) {
  const list = photosIn(p.id), from = folderOf(p), to = safeName(name) || '工事';
  const online = !isPhone() && !!S.backup.url && (!!p.driveFolder || list.some(shared));
  if (isPhone() || (!list.length && !online) || (name === p.name && (from === to || !online))) return true;
  if (S.projects.some(x => x !== p && folderOf(x) === to)) {
    await alertDlg('同じ名前の工事があります', `「${name}」は、もう登録されています。\n写真をまとめるときは、「写真」→「☑ 整理する」→ 写真を選んで「📁 別の工事へ移す」を使ってください。`);
    return false;
  }
  const v = await ask('写真も付け替えます', `工事名：${name}\n\nこの端末の写真 ${list.length}枚の黒板を描き直し${online && from !== to ? `、ドライブの「${from}」の写真も全部、新しい名前のフォルダへ移し` : ''}ます。\n撮るスマホの工事名は、スマホの「設定」→「工事」で同じ名前に直してください。`,
    [{ label: 'やめる', value: null }, name === p.name ? { label: '写真はそのまま', value: 'keep' } : null, { label: '付け替える', value: 'all', cls: 'primary' }].filter(Boolean));
  if (v !== 'all') return v === 'keep';
  if (await movesPending() || unsentPhotos(list) || !await latestBeforeEdit(list)) return false;
  return doMove(online && from !== to ? moveJob(from, to, name, null) : null, list.length, async onProgress => {
    p.name = name;
    if (online) p.driveFolder = to;
    await dbPut('projects', p);
    return relocate(photosIn(p.id), p, onProgress);
  });
}
