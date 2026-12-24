'use strict';
/* ドライブへ送る：写真と、工事・候補の控え。接続設定 */


/* ・設定（工事・選択肢・黒板セット）：変更があれば、電波があるときに送る
   ・写真：Wi-Fiのときだけ送る（モバイル回線では「今すぐ送る」で確認してから）
   ・送れなかった分は端末に残り、次の機会に自動で送り直す */
const backupReady = () => !!(S.backup.enabled && S.backup.url && S.backup.key);
function connType() { const c = navigator.connection; return c && c.type ? c.type : 'unknown'; }
const wifiOK = () => !['cellular', 'bluetooth', 'wimax'].includes(connType()); // 種類が分からない（PCなど）ときは送る
async function gasCall(payload, timeoutMs = 60000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    // 本文を文字列で送ると text/plain になり、GASが受け付ける（事前確認の通信が発生しない）
    const res = await fetch(S.backup.url, { method: 'POST', body: JSON.stringify({ ...payload, key: S.backup.key }), redirect: 'follow', signal: ctl.signal });
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error('応答を読めません（URLを確認してください）'); }
    if (!j.ok && j.error === 'action') throw new Error('ドライブ側のプログラム（GAS）が古いため使えません。gas/Code.gs の内容に更新してください');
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
function setSyncState(text, cls, detail) {
  S.syncState = { text, cls: cls || '', detail: detail || '' };
  $('#backupText').textContent = text;
  $('#backupBtn').className = 'backup-btn ' + (cls || '');
  renderBanner();
  if (S.view === 'settings' && $('#backupDetail')) $('#backupDetail').textContent = syncDetailText();
}
function syncDetailText() {
  const wait = S.photos.filter(m => !m.backedUp).length;
  return `状態：${S.syncState.text}${S.syncState.detail ? '（' + S.syncState.detail + '）' : ''}\n` +
    `ドライブ未送信の写真：${wait} 枚${S.settingsDirty ? '／設定の変更あり' : ''}\n` +
    `回線：${navigator.onLine ? (wifiOK() ? 'Wi-Fiなど' : 'モバイル回線') : '圏外'}\n` +
    `最後に確認：${S.lastSyncAt ? fmtDateTime(new Date(S.lastSyncAt)) : 'まだありません'}`;
}
function refreshSyncState() {
  if (S.syncing) return;
  if (!backupReady()) { setSyncState(S.backup.url ? '停止中' : '未設定', '', '写真はこの端末にしか残りません'); return; }
  const wait = S.photos.filter(m => !m.backedUp).length;
  if (!navigator.onLine) { setSyncState(wait ? `圏外・${wait}枚待ち` : '圏外', 'wait', '電波がつながると送ります'); return; }
  if (wait && !wifiOK()) { setSyncState(`Wi-Fi待ち ${wait}枚`, 'wait', '写真はWi-Fiのときに送ります'); return; }
  if (wait || S.settingsDirty) { setSyncState(wait ? `${wait}枚待ち` : '設定待ち', 'wait', wait ? '' : '写真は送信済みです。黒板の候補などの設定を送ります'); return; }
  if (S.shareErr) { setSyncState('エラー', 'err', S.shareErr); return; }
  if (S.photos.some(m => m.mk || unsavedText(m))) { setSyncState('記録待ち', 'wait', '直した内容を、ドライブに記録します'); return; }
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
const drivePath = m => photoPath(m).replace(/\.jpg$/, `_${safeName(S.deviceName) || '端末'}.jpg`); // 複数人の写真が同じ名前にならないように

/* 写真と一緒に送る情報：パソコンで取り込み、黒板を直すのに使う（v008） */
function appMeta(m) {
  const p = projectOf(m);
  const o = { id: m.id, seq: m.seq, takenAt: m.takenAt, source: m.source, board: m.board || null, device: S.deviceName, project: p ? p.name : '工事' };
  BOARD_KEYS.forEach(k => { o[k] = m[k] || ''; });
  return o;
}

/* v007以前に送った写真に、固有番号と黒板の位置を後から付ける（写真は送り直さない） */
async function sendMissingMeta() {
  const list = S.photos.filter(m => !m.imported && m.backedUp && !m.metaSent);
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    setSyncState(`情報を送信中 ${i + part.length}/${list.length}`, 'wait');
    const res = await gasCall({ action: 'photoMeta', items: part.map(m => ({
      projectName: m.driveProject || (projectOf(m) || {}).name || '工事', path: m.drivePath || drivePath(m), app: appMeta(m) })) }, 180000);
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
      const queue = S.photos.filter(m => !m.backedUp).sort((a, b) => a.takenAt - b.takenAt);
      for (const m of queue) {
        if (!navigator.onLine) break;
        if (!S.photos.includes(m)) continue; // 取り消し・削除された写真
        const blob = await dbGet('images', m.id);
        if (!blob) continue;
        const proj = projectOf(m);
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
  const wait = S.photos.filter(m => !m.backedUp).length;
  if (wait && navigator.onLine && !wifiOK()) {
    const v = await ask('モバイル回線です', `ドライブに送っていない写真が ${wait} 枚あります（約 ${fmtSize(wait * 300 * 1024)}）。\nモバイル回線で今すぐ送りますか？`,
      [{ label: 'Wi-Fiまで待つ', value: 'settings' }, { label: '今すぐ送る', value: 'cellular', cls: 'primary' }]);
    if (!v) return;
    if (v === 'settings') { S.settingsDirty = true; return syncNow('manual'); }
    return syncNow('cellular');
  }
  return syncNow('manual');
}
function markSettingsDirty() {
  S.settingsDirty = true;
  kvSet('settingsDirty', true);
  scheduleSync(3000);
}
function settingsData() {
  return {
    app: 'kojiphoto', type: 'settings', version: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(),
    projects: S.projects.map(p => ({ id: p.id, name: p.name, place: p.place, contractor: p.contractor, createdAt: p.createdAt,
      masters: p.masters || null, presets: p.presets || [] })), // 工事ごとの候補（v005）
  };
}
async function applySettingsData(data, title) {
  // 工事ごとに黒板の候補と黒板セットを入れる。ほかの工事には触れない
  const projs = data && data.app === 'kojiphoto' && Array.isArray(data.projects) ? data.projects.filter(p => p && p.name) : [];
  if (!projs.length) { toast('この控えには、工事が入っていません'); return; }
  const same = projs.filter(p => S.projects.some(x => x.id === p.id || x.name === p.name));
  const ok = await confirmDlg(title,
    `次の工事を取り込みます。\n${projs.map(p => '・' + p.name).join('\n')}\n\n` +
    (same.length ? `この端末に同じ工事がある場合は、その工事の黒板の候補・黒板セットを取り込む内容に置き換えます（写真はそのまま）。\n` : '') +
    'ほかの工事には触れません。', '取り込む');
  if (!ok) return;
  let firstId = null;
  for (const p of projs) {
    const m = normalizeMasters(p.masters || data.masters); // v004までの控えは、全体の候補をその工事のものとして使う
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
  const pick = await askSheet(fin => {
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
    return { title: 'ドライブから工事を取り込む', body, footer: [sheetBtn(fromSetup ? 'あとで' : 'キャンセル', () => fin(null))] };
  });
  if (!pick) return;
  try {
    const r = await gasCall({ action: 'getSettings', device: pick }, 30000);
    if (!r.data) { toast('設定が見つかりません'); return; }
    await applySettingsData(r.data, `「${pick}」を取り込む`);
  } catch (e) { toast('読み込めません：' + e.message, 4000); }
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

/* この端末にしかない写真（まだドライブに送っていない・直した黒板をまだ記録していない）。警告と「未送信」の印に使う */
const notSaved = m => !m.backedUp || unsavedText(m);
function renderBanner() {
  $('#camStatus').textContent = `☁ ${S.syncState.text}`;
  const pend = S.photos.filter(notSaved);
  const days = pend.length ? Math.floor((Date.now() - pend.reduce((a, m) => Math.min(a, m.takenAt), Infinity)) / 86400000) : 0;
  const wb = $('#warnBanner');
  if (!backupReady()) wb.textContent = `⚠ ドライブへの保存が${S.backup.url ? '止まっています' : 'まだ設定されていません'}。写真はこの端末にしか残りません。ここをタップしてください。`;
  else if (days >= WARN_DAYS) wb.textContent = `⚠ ドライブに送れていない写真が ${pend.length} 枚あります（いちばん古い写真は ${days} 日前）。この端末が壊れると消えます。Wi-Fiにつなぎ、ここをタップして送ってください。`;
  else wb.textContent = '';
  wb.classList.toggle('hidden', !wb.textContent);
}
