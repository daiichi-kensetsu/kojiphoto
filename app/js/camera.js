'use strict';
/* 撮影：カメラ、4:3の切り出し、黒板を合成して保存、取り消し */

function showCamMsg(t) { const m = $('#camMsg'); m.textContent = t; m.classList.remove('hidden'); }
function hideCamMsg() { $('#camMsg').classList.add('hidden'); }
async function startCamera() {
  if (S.mode === 'still' || S.stream || S.camStarting) return;
  if (!window.isSecureContext) {
    showCamMsg('カメラを使うには HTTPS で開く必要があります。\n下の「標準カメラで撮る／写真を選ぶ」なら黒板を合成できます。');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showCamMsg('このブラウザではカメラを使えません。\n下の「標準カメラで撮る／写真を選ぶ」を使ってください。');
    return;
  }
  S.camStarting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    if (S.view !== 'camera' || document.hidden || S.mode === 'still') {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    S.stream = stream;
    const v = $('#video');
    v.srcObject = stream;
    try { await v.play(); } catch (e) { /* 自動再生不可でも続行 */ }
    hideCamMsg();
    setupTorch();
    layoutStage();
  } catch (e) {
    let m;
    if (e.name === 'NotAllowedError') m = 'カメラの使用が許可されていません。\nアドレスバー左のアイコン →「権限」→ カメラを「許可」にしてください。';
    else if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') m = 'カメラが見つかりません。\n下の「標準カメラで撮る／写真を選ぶ」を使ってください。';
    else if (e.name === 'NotReadableError') m = 'カメラを他のアプリが使っています。\n他のカメラアプリを閉じてから、下のタブの「撮影」を押してください。';
    else m = 'カメラを起動できません（' + e.name + '）';
    showCamMsg(m);
  } finally {
    S.camStarting = false;
  }
}
function stopCamera() {
  if (S.stream) {
    S.stream.getTracks().forEach(t => t.stop());
    S.stream = null;
    $('#video').srcObject = null;
  }
  S.torch = false;
  $('#torchBtn').classList.remove('on');
  $('#torchBtn').classList.add('hidden');
}
function setupTorch() {
  const btn = $('#torchBtn');
  const track = S.stream && S.stream.getVideoTracks()[0];
  let caps = {};
  try { caps = (track && track.getCapabilities) ? track.getCapabilities() : {}; } catch (e) { caps = {}; }
  btn.classList.toggle('hidden', !caps.torch);
  S.torch = false;
  btn.classList.remove('on');
}
async function toggleTorch() {
  const track = S.stream && S.stream.getVideoTracks()[0];
  if (!track) return;
  try {
    await track.applyConstraints({ advanced: [{ torch: !S.torch }] });
    S.torch = !S.torch;
    $('#torchBtn').classList.toggle('on', S.torch);
  } catch (e) { toast('ライトを点けられません'); }
}

/* 元の映像（または写真）と、その中から切り出す4:3の範囲 */
function mediaSource() {
  if (S.mode === 'still' && S.still) return { el: S.still, w: S.still.naturalWidth, h: S.still.naturalHeight };
  const v = $('#video');
  if (S.stream && v.videoWidth > 16) return { el: v, w: v.videoWidth, h: v.videoHeight };
  return null;
}
function cropRect(w, h) {
  if (w / h > ASPECT) { const cw = h * ASPECT; return { x: (w - cw) / 2, y: 0, w: cw, h }; } // 16:9などは左右を切る
  const ch = w / ASPECT;
  return { x: 0, y: (h - ch) / 2, w, h: ch };                                             // 縦長は上下を切る
}

/* 画面上の4:3の枠（ステージの中央にできるだけ大きく） */
function mediaRect() {
  const st = $('#camStage');
  const W = st.clientWidth, H = st.clientHeight;
  if (!W || !H) return null;
  const s = Math.min(W / ASPECT, H);
  const w = s * ASPECT, h = s;
  return { left: (W - w) / 2, top: (H - h) / 2, width: w, height: h };
}

/* 映像を枠に合わせて配置（切り出し範囲が枠にぴったり入るように） */
function layoutMedia(r) {
  const box = $('#mediaBox');
  box.style.left = r.left + 'px';
  box.style.top = r.top + 'px';
  box.style.width = r.width + 'px';
  box.style.height = r.height + 'px';
  const src = mediaSource();
  if (!src) return;
  const c = cropRect(src.w, src.h);
  const k = r.width / c.w;
  src.el.style.width = (src.w * k) + 'px';
  src.el.style.height = (src.h * k) + 'px';
  src.el.style.left = (-c.x * k) + 'px';
  src.el.style.top = (-c.y * k) + 'px';
}
function layoutStage() {
  if (S.view !== 'camera') return;
  const r = mediaRect();
  if (!r) return;
  layoutMedia(r);
  S.boardPos = fixedBoardPos(); // 黒板は右下に固定（v005）
  const p = currentProject();
  $('#camProject').textContent = p ? p.name : '工事 未登録';
  renderBanner();
  const bb = $('#boardBox');
  const w = S.boardPos.w * r.width, h = w * BOARD_RATIO;
  bb.style.left = (r.left + S.boardPos.x * r.width) + 'px';
  bb.style.top = (r.top + S.boardPos.y * r.height) + 'px';
  bb.style.width = w + 'px';
  bb.style.height = h + 'px';
  renderBoardPreview(w, h);
}
const previewDate = () => (S.mode === 'still' && S.stillDate ? S.stillDate : new Date());
function renderBoardPreview(w, h) {
  if (!S.board) return;
  const bb = $('#boardBox');
  w = w || bb.clientWidth;
  h = h || bb.clientHeight;
  if (!w || !h) return;
  const c = $('#boardCanvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  drawBoard(ctx, 0, 0, w, h, boardRows(previewDate()));
}

/* 黒板の外を左右／上下にスワイプして切り替える */
function setupStageSwipe() {
  const st = $('#camStage');
  let s = null;
  st.addEventListener('pointerdown', e => {
    if (e.target.closest('#boardBox, button, .undo-card, .still-bar')) return;
    s = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  st.addEventListener('pointerup', e => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    s = null;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if (ax > 50 && ax > ay * 1.3) stepPreset(dx < 0 ? 1 : -1);      // 左へ払う＝次
    else if (ay > 50 && ay > ax * 1.3) stepSokuten(dy < 0 ? 1 : -1); // 上へ払う＝次
  });
  st.addEventListener('pointercancel', () => { s = null; });
}
async function makeThumb(src) {
  const s = Math.min(1, THUMB_LONG / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * s);
  c.height = Math.round(src.height * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return canvasToBlob(c, 'image/jpeg', 0.72);
}
function flash() {
  const f = $('#flash');
  f.classList.add('on');
  setTimeout(() => f.classList.remove('on'), 60);
}
async function capture() {
  if (S.busy) return;
  const proj = currentProject();
  if (!proj) { toast('先に工事を登録してください'); openProjectEditor(null, true); return; }
  const ms = mediaSource();
  if (!ms) { toast('カメラの準備ができていません。「標準カメラで撮る」も使えます'); return; }
  const src = ms.el;
  const crop = cropRect(ms.w, ms.h); // 画面の枠と同じ4:3の範囲だけを保存する
  const sw = crop.w, sh = crop.h;
  S.busy = true;
  $('#shutterBtn').classList.add('busy');
  flash();
  const prevSeq = proj.nextSeq || 1;
  try {
    const takenAt = S.mode === 'still' && S.stillDate ? S.stillDate : new Date();
    const scale = Math.min(1, OUT_LONG / Math.max(sw, sh));
    const W = Math.round(sw * scale), H = Math.round(sh * scale);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, W, H);
    const p = S.boardPos;
    const bw = p.w * W;
    drawBoard(ctx, p.x * W, p.y * H, bw, bw * BOARD_RATIO, boardRows(takenAt));
    const blob = await canvasToBlob(c, 'image/jpeg', JPEG_Q);
    const thumb = await makeThumb(c);
    const seq = prevSeq;
    proj.nextSeq = seq + 1;
    const b = S.board;
    const meta = {
      id: uid(), projectId: proj.id, seq, takenAt: takenAt.getTime(),
      kousyu: b.kousyu, syubetsu: b.syubetsu, saibetsu: b.saibetsu, sokuten: b.sokuten,
      contractor: proj.contractor || '', note: b.note,
      width: W, height: H, size: blob.size, source: S.mode === 'still' ? 'file' : 'camera',
      backedUp: false, backedUpAt: 0,
      board: { x: p.x, y: p.y, w: p.w }, // 黒板の位置と大きさ（後から同じ位置に描き直すため）
    };
    await txRun(['photos', 'images', 'thumbs', 'projects'], 'readwrite', tx => {
      tx.objectStore('photos').put(meta);
      tx.objectStore('images').put(blob, meta.id);
      tx.objectStore('thumbs').put(thumb, meta.id);
      tx.objectStore('projects').put(proj);
    });
    S.photos.push(meta);
    if (navigator.vibrate) { try { navigator.vibrate(40); } catch (e) { /* 無視 */ } }
    renderTop();
    const prevSokuten = S.board.sokuten;
    const advanced = S.autoNext ? await stepSokuten(1, true) : false;
    showUndoCard(meta, thumb, prevSokuten, advanced);
    requestPersist();
    scheduleSync(SYNC_DELAY_AFTER_SHOT);
    if (S.mode === 'still') exitStill();
  } catch (e) {
    proj.nextSeq = prevSeq;
    await alertDlg('保存できませんでした', (e && e.message ? e.message : String(e)) + `\n\n空き容量が足りない場合は、「☁ 済み」を確かめてから、古い写真を削除してください。`);
  } finally {
    S.busy = false;
    $('#shutterBtn').classList.remove('busy');
  }
}
async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch (e) { /* 対応していない端末は無視 */ }
}

/* 標準カメラ／保存済み写真に黒板を合成 */
function onFileChosen(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (S.stillUrl) URL.revokeObjectURL(S.stillUrl);
  const url = URL.createObjectURL(f);
  const img = $('#stillImg');
  img.onload = () => {
    S.mode = 'still';
    S.still = img;
    S.stillUrl = url;
    S.stillDate = new Date(f.lastModified || Date.now());
    stopCamera();
    hideCamMsg();
    img.classList.remove('hidden');
    $('#video').classList.add('hidden');
    $('#stillBar').classList.remove('hidden');
    if (S.view !== 'camera') showView('camera');
    layoutStage();
    toast('黒板の内容を確かめて、シャッターで保存');
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('この画像は読み込めません'); };
  img.src = url;
}
function exitStill() {
  if (S.stillUrl) URL.revokeObjectURL(S.stillUrl);
  S.stillUrl = null;
  S.still = null;
  S.stillDate = null;
  S.mode = 'live';
  const img = $('#stillImg');
  img.onload = null;
  img.removeAttribute('src');
  img.classList.add('hidden');
  $('#video').classList.remove('hidden');
  $('#stillBar').classList.add('hidden');
  if (S.view === 'camera') startCamera();
  layoutStage();
}
let undoTimer = null;
function showUndoCard(meta, thumbBlob, prevSokuten, advanced) {
  const card = $('#undoCard');
  const img = $('#undoThumb');
  if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
  const u = URL.createObjectURL(thumbBlob);
  img.src = u;
  img.dataset.url = u;
  $('#undoTitle').textContent = `写真 ${meta.seq} を保存しました`;
  $('#undoSub').textContent = advanced ? `次の測点：${S.board.sokuten}` : [meta.kousyu, meta.sokuten].filter(Boolean).join('　');
  card.classList.remove('hidden');
  S.undoId = meta.id;
  S.undo = async () => {
    S.undo = S.undoId = null;
    card.classList.add('hidden');
    await undoPhoto(meta, prevSokuten, advanced);
  };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { card.classList.add('hidden'); S.undo = S.undoId = null; }, 6000);
}
async function undoPhoto(meta, prevSokuten, advanced) {
  await removeLocal(meta);
  const proj = projectOf(meta);
  if (proj && proj.nextSeq === meta.seq + 1) { proj.nextSeq = meta.seq; await dbPut('projects', proj); }
  if (advanced) { S.board.sokuten = prevSokuten; await saveBoard(); renderBoardPreview(); renderCamBars(); }
  renderTop();
  bigLabel(`写真 ${meta.seq} を取り消しました`);
}
async function updateLastThumb() {
  const p = currentProject();
  const img = $('#lastThumb');
  const list = p ? S.photos.filter(x => x.projectId === p.id && !x.imported) : [];
  if (!list.length) { img.removeAttribute('src'); return; }
  const last = list.reduce((a, b) => (a.seq > b.seq ? a : b));
  const url = await thumbUrl(last.id);
  if (url) img.src = url; else img.removeAttribute('src');
}
