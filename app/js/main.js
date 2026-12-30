'use strict';
/* 起動と、画面の切り替え。いちばん最後に読み込む */

function bindUI() {
  document.querySelectorAll('#tabbar .tab').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));
  $('#projectBtn').addEventListener('click', openProjectPicker);
  $('#backupBtn').addEventListener('click', () => showView('settings'));
  $('#warnBanner').addEventListener('click', () => showView('settings'));
  $('#shutterBtn').addEventListener('click', capture);
  $('#editBoardBtn').addEventListener('click', openBoardEditor);
  $('#lastThumbBtn').addEventListener('click', () => showView('photos'));
  $('#fileCamBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', onFileChosen);
  $('#stillCancel').addEventListener('click', exitStill);
  $('#torchBtn').addEventListener('click', toggleTorch);
  $('#video').addEventListener('loadedmetadata', layoutStage);
  $('#video').addEventListener('resize', layoutStage);
  window.addEventListener('resize', layoutStage);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if (S.view === 'camera') startCamera();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => layoutStage()).observe($('#camStage'));
  $('#boardBox').addEventListener('click', openBoardEditor); // 黒板は右下に固定。タップで黒板入力を開く
  setupStageSwipe();
  $('#presetPrev').addEventListener('click', () => stepPreset(-1));
  $('#presetNext').addEventListener('click', () => stepPreset(1));
  $('#presetMain').addEventListener('click', openPresetPicker);
  $('#sokuPrev').addEventListener('click', () => stepSokuten(-1));
  $('#sokuNext').addEventListener('click', () => stepSokuten(1));
  $('#sokuMain').addEventListener('click', () => pickField('sokuten'));
  const an = $('#autoNext');
  an.checked = S.autoNext;
  an.addEventListener('change', async () => {
    S.autoNext = an.checked;
    await kvSet('autoNext', S.autoNext);
    toast(S.autoNext ? '撮影するたびに次の測点へ進みます' : '測点は自動で進みません');
  });
  window.addEventListener('beforeunload', e => { if (S.saving.size || (S.viewer && S.viewer.dirty())) e.preventDefault(); }); // 直した黒板を記録し終える前に閉じようとしたら、確かめる（v014）
  $('#undoBtn').addEventListener('click', () => { if (S.undo) S.undo(); });
  renderCamBars();
}
function showView(name) {
  S.view = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + name));
  document.querySelectorAll('#tabbar .tab').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  $('#main').classList.toggle('cam-mode', name === 'camera');
  if (name === 'camera') { startCamera(); layoutStage(); } else stopCamera();
  if (name === 'photos') renderPhotos();
  if (name === 'export') renderExport();
  if (name === 'settings') renderSettings();
  $('#main').scrollTop = 0;
}
function rerenderView() {
  if (S.view === 'photos') renderPhotos();
  else if (S.view === 'export') renderExport();
  else if (S.view === 'settings') renderSettings();
}
function renderTop() {
  const p = currentProject();
  $('#projectName').textContent = p ? p.name : '未登録（タップして登録）';
  $('#camProject').textContent = p ? p.name : '工事 未登録';
  if (!S.syncing) refreshSyncState(); else renderBanner();
  updateLastThumb();
}
async function init() {
  try {
    S.db = await openDB();
  } catch (e) {
    document.body.innerHTML = '<p style="padding:20px;font-size:18px">データを開けません：' + (e.message || e) + '</p>';
    return;
  }
  const m = await kvGet('masters');
  S.masters = m ? normalizeMasters(m) : defaultMasters();
  if (!m) await kvSet('masters', S.masters);
  S.board = Object.assign(emptyBoard(), (await kvGet('board')) || {});
  const bs = await kvGet('boardSize');
  S.boardSize = BOARD_SIZES[bs] ? bs : BOARD_SIZE_DEFAULT;
  S.boardPos = fixedBoardPos();
  S.presets = normalizePresets(await kvGet('presets'));
  const pi = await kvGet('presetIdx');
  S.presetIdx = typeof pi === 'number' && pi < S.presets.length ? pi : -1;
  S.autoNext = !!(await kvGet('autoNext'));
  S.backup = Object.assign({ url: '', key: '', enabled: false }, (await kvGet('backup')) || {});
  S.settingsDirty = !!(await kvGet('settingsDirty'));
  S.lastSyncAt = (await kvGet('lastSyncAt')) || 0;
  S.dropped = (await kvGet('dropped')) || [];
  S.moves = (await kvGet('moves')) || [];
  S.deviceName = await kvGet('deviceName');
  if (!S.deviceName) {
    S.deviceName = '端末' + Math.random().toString(36).slice(2, 5).toUpperCase();
    await kvSet('deviceName', S.deviceName);
  }
  S.projects = (await dbAll('projects')).sort((a, b) => a.createdAt - b.createdAt);
  S.photos = await dbAll('photos');
  S.currentId = await kvGet('currentId');
  if (!currentProject()) S.currentId = S.projects[0] ? S.projects[0].id : null;
  const migrated = [await migrateToProjectBoards(), await migrateContractor()].includes(true);
  loadProjectBoard();

  if (isPhone()) $('#tabbar .tab[data-view="export"]').classList.add('hidden'); // 仕上げと書き出しはパソコンだけ
  bindUI();
  renderTop();
  showView('camera');
  const linked = await handleSetupLink();
  if (!S.projects.length && !linked) openProjectEditor(null, true);
  if (migrated) markSettingsDirty();
  startSyncLoop();
  startShareLoop();
}
init();
