'use strict';
/* 設定の画面：工事、黒板の候補の編集、CSVの取り込み、保存領域 */

function renderSettings() {
  const v = $('#view-settings');
  v.innerHTML = '';
  v.append(el('h2', { class: 'view-title' }, '設定'));
  v.append(backupCard());

  const pc = el('div', { class: 'card' }, el('h3', {}, '工事'));
  if (!S.projects.length) pc.append(el('p', { class: 'empty-msg' }, 'まだ工事がありません。'));
  S.projects.forEach(p => {
    const cnt = photosIn(p.id).length;
    const cur = p.id === S.currentId;
    pc.append(el('div', { class: 'list-row' },
      el('button', { class: 'list-main', type: 'button', onclick: () => { setCurrent(p.id); toast('「' + p.name + '」を使います'); } },
        el('div', {}, (cur ? '✔ ' : '') + p.name), el('div', { class: 'sub' }, `写真 ${cnt} 枚${cur ? '　（使用中）' : '　タップで切り替え'}`)),
      el('button', { class: 'mini-btn', type: 'button', 'aria-label': '編集', onclick: () => openProjectEditor(p) }, '✎'),
      el('button', { class: 'mini-btn danger', type: 'button', 'aria-label': '削除', onclick: () => deleteProject(p) }, '🗑')));
  });
  pc.append(el('div', { style: 'margin-top:10px' }, el('button', { class: 'btn primary', type: 'button', onclick: () => openProjectEditor(null) }, '＋ 工事を登録')));
  v.append(pc);

  const cp = currentProject();
  v.append(el('div', { class: 'card' }, el('h3', {}, '黒板の選択肢' + (cp ? `（${cp.name}）` : '')),
    el('p', { class: 'muted', style: 'white-space:pre-line' }, '黒板入力で選べる候補です。工事ごとに持っています（今選んでいる工事の候補を表示しています）。\nいつでも追加・変更・削除できます。Excelで作ったCSVでまとめて取り込めます。'),
    el('div', { class: 'btn-col' },
      menuBtn('⭐ 黒板セット', `${S.presets.length} 件`, openPresetEditor),
      menuBtn('工種・種別・細別', `工種 ${S.masters.kousyu.length} 件`, () => openListEditor('kousyu')),
      menuBtn('測点', `${S.masters.sokuten.length} 件`, () => openListEditor('sokuten')),
      menuBtn('施工者', `${S.masters.contractor.length} 件`, () => openListEditor('contractor')),
      menuBtn('備考', `${S.masters.note.length} 件`, () => openListEditor('note')))));

  // 黒板の大きさ（v006・端末ごと）
  const sizeRow = el('div', { class: 'btn-row' });
  Object.entries(BOARD_SIZES).forEach(([key, s]) => {
    const on = S.boardSize === key;
    sizeRow.append(el('button', { class: 'btn' + (on ? ' primary' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false',
      onclick: async () => { await setBoardSize(key); renderSettings(); toast(`黒板の大きさを「${s.label}」にしました`); } },
      `${on ? '✔ ' : ''}${s.label}（写真の幅の${Math.round(s.w * 100)}%）`));
  });
  v.append(el('div', { class: 'card' }, el('h3', {}, '黒板の大きさ'),
    el('p', { class: 'muted' }, '黒板は写真の右下の隅に入ります。この端末で撮る写真の黒板の大きさです（撮影済みの写真は変わりません）。'),
    sizeRow));

  const info = el('div', { class: 'muted' }, '確認中…');
  v.append(el('div', { class: 'card' }, el('h3', {}, '保存領域'), info,
    el('div', { style: 'margin-top:10px' }, el('button', { class: 'btn', type: 'button', onclick: async () => {
      let ok = false;
      try { ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch (e) { ok = false; }
      toast(ok ? '消されにくい設定になりました' : '許可されませんでした。ホーム画面に追加すると許可されやすくなります', 3500);
      renderSettings();
    } }, '消されにくい設定にする'))));
  (async () => {
    try {
      const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
      const per = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
      info.textContent = `写真：${S.photos.length} 枚（全工事）\n使用量：${est ? fmtSize(est.usage) : '不明'}${est && est.quota ? `（上限の目安 ${fmtSize(est.quota)}）` : ''}\n消されにくい設定：${per ? '✔ 有効' : '未設定'}`;
    } catch (e) { info.textContent = '確認できません'; }
  })();

  v.append(el('div', { class: 'card' }, el('h3', {}, 'このアプリについて'),
    el('p', { class: 'muted' }, `工事写真 ${APP_VERSION}\n撮った写真は、ドライブに送るまでこの端末の中にしかありません（Chromeの「閲覧データを削除」や故障で消えます）。上の「☁」が「済み」になっていることを、こまめに確かめてください。`)));
}
function backupCard() {
  const ready = backupReady();
  return el('div', { class: 'card' }, el('h3', {}, '☁ Googleドライブへの自動バックアップ'),
    el('div', { class: 'muted', id: 'backupDetail', style: 'white-space:pre-line;line-height:1.7' }, syncDetailText()),
    el('p', { class: 'muted', style: 'white-space:pre-line' },'写真はWi-Fiのときだけ、設定（工事・選択肢・黒板セット）は電波があれば自動で送ります。\n保存先：会社のGoogleドライブ「工事写真バックアップ」フォルダ'),
    el('div', { class: 'list-row' },
      el('div', { class: 'list-main' }, 'この端末の名前：' + S.deviceName, el('div', { class: 'sub' }, 'ドライブのファイル名に付きます（誰の写真か分かるように）')),
      el('button', { class: 'btn small', type: 'button', onclick: askDeviceName }, '変更')),
    el('div', { class: 'btn-row', style: 'margin-top:10px' },
      el('button', { class: 'btn primary', type: 'button', disabled: !ready, onclick: sendNowManual }, '⬆ 今すぐ送る'),
      el('button', { class: 'btn', type: 'button', disabled: !ready, onclick: () => restoreFromDrive(false) }, '⬇ ドライブから工事を取り込む')),
    el('div', { class: 'btn-row', style: 'margin-top:10px' },
      el('button', { class: 'btn small', type: 'button', onclick: editBackupConnection }, '接続設定（URL・合言葉）'),
      S.backup.url ? el('button', { class: 'btn small', type: 'button', onclick: async () => {
        S.backup.enabled = !S.backup.enabled;
        await kvSet('backup', S.backup);
        refreshSyncState(); rerenderView();
        if (S.backup.enabled) scheduleSync(1000);
      } }, S.backup.enabled ? '自動バックアップを止める' : '自動バックアップを再開') : null));
}
function openListEditor(kind) {
  const isTree = kind === 'kousyu';
  let path = [];
  const body = el('div', {});
  const getArr = () => {
    if (!isTree) return S.masters[kind];
    let arr = S.masters.kousyu;
    for (let i = 0; i < path.length; i++) {
      const node = arr.find(x => x.name === path[i]);
      if (!node) { path = path.slice(0, i); break; }
      arr = node.children;
    }
    return arr;
  };
  const nameOf = it => (isTree ? it.name : it);
  const render = focusAdd => {
    body.innerHTML = '';
    const arr = getArr();
    const level = path.length;
    const levelName = isTree ? LEVEL_NAMES[level] : FIELD_LABELS[kind];
    if (isTree) {
      const crumb = el('div', { class: 'crumb' },
        el('button', { class: 'btn small' + (level === 0 ? ' primary' : ''), type: 'button', onclick: () => { path = []; render(); } }, '工種一覧'));
      path.forEach((n, i) => crumb.append(el('span', { class: 'crumb-sep' }, '›'),
        el('button', { class: 'btn small' + (i === level - 1 ? ' primary' : ''), type: 'button', onclick: () => { path = path.slice(0, i + 1); render(); } }, n)));
      body.append(crumb);
    }
    if (!isTree || level === 0) {
      body.append(el('div', { class: 'toolbar' },
        el('button', { class: 'btn small', type: 'button', onclick: async () => { if (await importCsv(kind)) render(); } }, '📥 CSV取り込み'),
        el('button', { class: 'btn small', type: 'button', onclick: () => exportCsv(kind) }, '📤 CSV書き出し'),
        el('button', { class: 'btn small', type: 'button', onclick: () => showCsvHelp(kind) }, '？ CSVの形式'),
        arr.length ? el('button', { class: 'btn small', type: 'button', onclick: async () => {
          if (!await confirmDlg('全部消す', `${isTree ? '工種・種別・細別' : levelName}の候補をすべて消します。\n撮影済みの写真には影響しません。`, '全部消す', 'danger')) return;
          if (isTree) S.masters.kousyu = []; else S.masters[kind] = [];
          await saveMasters(); render();
        } }, '🗑 全部消す') : null));
    }
    body.append(el('p', { class: 'muted' }, isTree
      ? (level < 2 ? `「${levelName}」の一覧です。名前をタップすると、その下の「${LEVEL_NAMES[level + 1]}」を編集できます。` : `「${levelName}」の一覧です。`)
      : `「${levelName}」の候補の一覧です。`));
    if (!arr.length) body.append(el('p', { class: 'empty-msg' }, 'まだありません。下の欄から追加してください。'));
    arr.forEach((item, i) => {
      const name = nameOf(item);
      const sub = isTree && level < 2 ? `${LEVEL_NAMES[level + 1]} ${item.children.length} 件 ›` : '';
      body.append(el('div', { class: 'list-row' },
        el('button', { class: 'list-main', type: 'button', onclick: () => { if (isTree && level < 2) { path = [...path, name]; render(); } else rename(i); } },
          el('div', {}, name), sub ? el('div', { class: 'sub' }, sub) : null),
        el('button', { class: 'mini-btn', type: 'button', 'aria-label': '名前を変える', onclick: () => rename(i) }, '✎'),
        el('button', { class: 'mini-btn', type: 'button', 'aria-label': '上へ', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
        el('button', { class: 'mini-btn', type: 'button', 'aria-label': '下へ', disabled: i === arr.length - 1, onclick: () => move(i, 1) }, '↓'),
        el('button', { class: 'mini-btn danger', type: 'button', 'aria-label': '削除', onclick: () => remove(i) }, '🗑')));
    });
    const inp = el('input', { class: 'input', type: 'text', placeholder: `追加する「${levelName}」` });
    const add = async () => {
      const val = inp.value.trim();
      if (!val) { inp.focus(); return; }
      const a = getArr();
      if (a.some(x => nameOf(x) === val)) { toast('同じ名前がすでにあります'); return; }
      a.push(isTree ? { name: val, children: [] } : val);
      await saveMasters();
      render(true);
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    body.append(el('div', { class: 'add-row' }, inp, el('button', { class: 'btn primary', type: 'button', onclick: add }, '＋ 追加')));
    if (focusAdd) setTimeout(() => inp.focus(), 30);
  };
  const rename = async i => {
    const a = getArr();
    const cur = nameOf(a[i]);
    const r = await inputDlg('名前を変える', cur);
    const val = r == null ? '' : r.trim();
    if (!val || val === cur) return;
    if (a.some((x, j) => j !== i && nameOf(x) === val)) { toast('同じ名前がすでにあります'); return; }
    if (isTree) a[i].name = val; else a[i] = val;
    await saveMasters();
    render();
  };
  const move = async (i, d) => {
    const a = getArr();
    const j = i + d;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
    await saveMasters();
    render();
  };
  const remove = async i => {
    const a = getArr();
    const name = nameOf(a[i]);
    const cc = isTree ? countNodes(a[i].children) : 0;
    if (!await confirmDlg('削除', `「${name}」を候補から削除します。${cc ? `\nその下の ${cc} 件も消えます。` : ''}\n撮影済みの写真には影響しません。`, '削除する', 'danger')) return;
    a.splice(i, 1);
    await saveMasters();
    render();
  };
  render();
  let sh = null;
  const close = () => { closeSheet(sh); rerenderView(); };
  sh = openSheet({
    title: `${isTree ? '工種・種別・細別' : FIELD_LABELS[kind]}の候補`, body, wide: true,
    footer: [el('button', { class: 'btn primary', type: 'button', onclick: close }, '閉じる')],
    onClose: close,
  });
}
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
async function readTextAuto(file) {
  const buf = await file.arrayBuffer();
  let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { t = new TextDecoder('shift_jis').decode(buf); } // Excelの「CSV（コンマ区切り）」はShift_JIS
  return t.replace(/^\uFEFF/, '');
}
async function importCsv(kind) {
  const file = await pickFile('.csv,text/csv,text/plain');
  if (!file) return false;
  let rows;
  try { rows = parseCsv(await readTextAuto(file)).map(r => r.map(c => c.trim())).filter(r => r.some(c => c)); }
  catch (e) { toast('CSVを読めません'); return false; }
  if (rows.length && HEADER_WORDS.includes(rows[0][0])) rows.shift();
  if (!rows.length) { toast('取り込むデータがありません'); return false; }
  const preview = rows.slice(0, 5).map(r => (kind === 'kousyu' ? r.slice(0, 3).filter(Boolean).join(' › ') : r[0])).join('\n');
  const mode = await ask('CSVの取り込み', `${rows.length} 行を読み込みました。\n\n${preview}${rows.length > 5 ? '\n…' : ''}\n\nどう取り込みますか？`,
    [{ label: 'キャンセル', value: null }, { label: '今の候補に追加', value: 'add', cls: 'primary' }, { label: '置き換え', value: 'replace', cls: 'danger' }]);
  if (!mode) return false;
  if (kind === 'kousyu') {
    const tree = mode === 'replace' ? [] : S.masters.kousyu;
    for (const r of rows) {
      const [a, b, c] = r;
      if (!a) continue;
      let n1 = tree.find(x => x.name === a);
      if (!n1) { n1 = { name: a, children: [] }; tree.push(n1); }
      if (!b) continue;
      let n2 = n1.children.find(x => x.name === b);
      if (!n2) { n2 = { name: b, children: [] }; n1.children.push(n2); }
      if (!c) continue;
      if (!n2.children.some(x => x.name === c)) n2.children.push({ name: c, children: [] });
    }
    S.masters.kousyu = tree;
  } else {
    const list = mode === 'replace' ? [] : S.masters[kind].slice();
    for (const r of rows) { const v = r[0]; if (v && !list.includes(v)) list.push(v); }
    S.masters[kind] = list;
  }
  await saveMasters();
  toast('取り込みました');
  return true;
}
function exportCsv(kind) {
  let rows;
  if (kind === 'kousyu') {
    rows = [['工種', '種別', '細別']];
    for (const a of S.masters.kousyu) {
      if (!a.children.length) rows.push([a.name, '', '']);
      for (const b of a.children) {
        if (!b.children.length) rows.push([a.name, b.name, '']);
        for (const c of b.children) rows.push([a.name, b.name, c.name]);
      }
    }
  } else {
    rows = [[FIELD_LABELS[kind]], ...S.masters[kind].map(v => [v])];
  }
  downloadBlob(csvBlob(rows), `選択肢_${FIELD_LABELS[kind]}.csv`);
}
function showCsvHelp(kind) {
  const msg = kind === 'kousyu'
    ? '1行目：見出し（工種,種別,細別）\n2行目から：1行に1つの組み合わせ\n\n例）\n工種,種別,細別\n舗装工,アスファルト舗装工,表層工\n舗装工,アスファルト舗装工,上層路盤工\n排水構造物工,側溝工,\n\n種別・細別は空欄でもかまいません。\nExcelで作って「CSV」で保存したファイルをそのまま取り込めます（文字コードは自動判別）。'
    : `1行目：見出し（${FIELD_LABELS[kind]}）\n2行目から：1行に1つ（A列だけ使います）\n\n例）\n${FIELD_LABELS[kind]}\n${kind === 'sokuten' ? 'No.0\nNo.0+10\nNo.1' : kind === 'contractor' ? '〇〇建設株式会社' : '着工前\n施工中\n完成'}\n\nExcelで作って「CSV」で保存したファイルをそのまま取り込めます。`;
  ask('CSVの形式', msg, [{ label: 'ひな形をダウンロード', value: 'tpl' }, { label: '閉じる', value: null, cls: 'primary' }])
    .then(v => { if (v === 'tpl') exportCsv(kind); });
}
