'use strict';
/* 写真帳（パソコンだけ）：PDFとExcelを作る */


/* ページ割り（albumPages）を1つ作り、PDFとExcelの両方をそこから作る。寸法は mm、用紙はA4縦
   ・着手前・完成：左右に並べて3組　・ほかの分類：写真3枚と説明欄　・分類が変わるところでページを変える */
const AL = {
  x: 14.5, y: 13, w: 181, head: 9,
  sub: 7.5, title: 7, photoRow: 67, cap: 7, gap: 2, col: 89, mid: 3, pw: 86.6, ph: 64.95,  // 横並び
  top: 2.5, row: 10.2, gap3: 3, c1: 108.5, c2: 2.5, c3: 19, c4: 51, pw3: 106, ph3: 79.5,   // 3枚
};
const AL_FONT = 'BIZ UDPゴシック';
const phaseOf = m => (/前/.test(m.note || '') ? 0 : /^(完成|完了|竣工)/.test(m.note || '') ? 2 : 1); // 0＝着手前、2＝完成、1＝備考からは分からない

/* 着手前と完成の組。手で決めた組（完成側の m.pair＝着手前側の写真の番号） → 種別・細別まで同じ → 工種と測点が同じ、の順で決める */
function pairRows(items) {
  const byId = new Map(items.map(m => [m.id, m])), partner = new Map(), used = new Set();
  const join = (l, r) => { partner.set(l.id, r); used.add(l.id); used.add(r.id); };
  for (const r of items) {
    const l = r.pair && byId.get(r.pair);
    if (l && l !== r && !used.has(l.id) && !used.has(r.id)) join(l, r);
  }
  const keys = [m => JSON.stringify([m.kousyu, m.sokuten, m.syubetsu, m.saibetsu]), m => JSON.stringify([m.kousyu, m.sokuten])];
  for (const key of keys) {
    for (const l of items) {
      if (used.has(l.id) || phaseOf(l) !== 0) continue;
      const r = items.find(x => !used.has(x.id) && phaseOf(x) === 2 && key(x) === key(l));
      if (r) join(l, r);
    }
  }
  const rows = [];
  for (const m of items) {
    if (partner.has(m.id)) rows.push([m, partner.get(m.id)]);
    else if (!used.has(m.id)) rows.push(phaseOf(m) === 0 ? [m, null] : [null, m]);
  }
  return rows;
}
function albumPages(proj, list) {
  const pages = [{ type: 'cover' }];
  const groups = photoGroups(list.filter(m => !m.skip));
  let no = 0;
  for (const cat of [...new Set(groups.map(g => g.cat))]) {
    const items = groups.filter(g => g.cat === cat).flatMap(g => g.items);
    const title = cat ? `${cat}　${CATS[cat]}` : CATS[0];
    const cells = cat === 1 ? pairRows(items).map(r => r.map(m => m && { m, no: ++no })) : items.map(m => ({ m, no: ++no }));
    for (let i = 0; i < cells.length; i += 3) pages.push({ type: cat === 1 ? 'pair' : 'three', cat, title, cells: cells.slice(i, i + 3) });
  }
  return pages;
}
const albumDate = m => fmtDate(new Date(m.takenAt));
const albumCover = proj => [['工事名', proj.name], ['工事場所', proj.place || ''], ['工期', ''], ['発注者', ''], ['施工者', proj.contractor || '']];
const albumInfo = c => [['番号', `No.${c.no}`], ['工種', c.m.kousyu], ['種別', c.m.syubetsu], ['細別', c.m.saibetsu], ['測点', c.m.sokuten], ['撮影日', albumDate(c.m)], ['備考', c.m.note], ['記入欄', '']];
const albumPairTitle = row => { const m = (row[0] || row[1]).m; return `${m.kousyu || '工種なし'}　測点：${m.sokuten || '—'}`; };
const albumCaption = c => `No.${c.no}　${c.m.note || ''}　撮影日 ${albumDate(c.m)}`;
const albumEmpty = side => (side ? '（完成の写真がありません）' : '（着手前の写真がありません）');

/* 写真帳に入れる写真。印刷にちょうどよい大きさに縮める（約290dpi） */
async function albumPhoto(m) {
  const blob = await dbGet('images', m.id);
  if (!blob) return null;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.fillRect(0, 0, 1200, 900);
  const k = Math.min(1200 / bmp.width, 900 / bmp.height);
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, (1200 - bmp.width * k) / 2, (900 - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  bmp.close();
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  if (!out) throw new Error('写真を縮められませんでした');
  return new Uint8Array(await out.arrayBuffer());
}
const albumCells = pages => pages.flatMap(p => (p.cells || []).flat()).filter(Boolean);

/* ---- PDF：文字と線は1ページ1枚の白黒の絵（300dpi）にし、写真はその上に置く。どの端末でも同じ見た目になる */
async function buildAlbumPdf(proj, pages, photos, onPage) {
  const parts = [], offsets = [], enc = new TextEncoder();
  let size = 0;
  const put = d => { const u = typeof d === 'string' ? enc.encode(d) : d; parts.push(u); size += u.length; };
  const begin = n => { offsets[n] = size; put(`${n} 0 obj\n`); };
  const stream = (n, dict, data) => { begin(n); put(`<<${dict}/Length ${data.length}>>\nstream\n`); put(data); put('\nendstream\nendobj\n'); };
  let next = 3;
  const imgObj = new Map(), pageObjs = [], D = 300 / 25.4, K = 72 / 25.4, W = 2480, H = 3508;
  put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  for (const c of albumCells(pages)) {
    const data = photos.get(c.m.id);
    if (!data) continue;
    imgObj.set(c.m.id, next);
    stream(next++, '/Type/XObject/Subtype/Image/Width 1200/Height 900/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode', data);
  }
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d', { willReadFrequently: true });
  for (let i = 0; i < pages.length; i++) {
    x.fillStyle = '#fff';
    x.fillRect(0, 0, W, H);
    const placed = drawAlbumPage(x, D, proj, pages[i], `${i + 1} ／ ${pages.length}`, id => imgObj.has(id));
    const rgba = x.getImageData(0, 0, W, H).data, gray = new Uint8Array(W * H);
    for (let k = 0; k < gray.length; k++) gray[k] = rgba[k * 4];
    const z = new Uint8Array(await new Response(new Blob([gray]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const layer = next++, content = next++, page = next++;
    stream(layer, `/Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode`, z);
    const n = v => v.toFixed(2);
    stream(content, '', enc.encode(`q ${n(210 * K)} 0 0 ${n(297 * K)} 0 0 cm /T Do Q\n` +
      placed.map((p, k) => `q ${n(p.w * K)} 0 0 ${n(p.h * K)} ${n(p.x * K)} ${n((297 - p.y - p.h) * K)} cm /P${k} Do Q\n`).join('')));
    begin(page);
    put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(210 * K)} ${n(297 * K)}]/Contents ${content} 0 R/Resources<</XObject<</T ${layer} 0 R${placed.map((p, k) => `/P${k} ${imgObj.get(p.id)} 0 R`).join('')}>>>>>>\nendobj\n`);
    pageObjs.push(page);
    if (onPage) onPage(i + 1);
    await new Promise(r => setTimeout(r, 0));
  }
  begin(1);
  put('<</Type/Catalog/Pages 2 0 R>>\nendobj\n');
  begin(2);
  put(`<</Type/Pages/Count ${pageObjs.length}/Kids[${pageObjs.map(o => `${o} 0 R`).join(' ')}]>>\nendobj\n`);
  const xref = size;
  put(`xref\n0 ${next}\n0000000000 65535 f \n` + Array.from({ length: next - 1 }, (_, i) => `${String(offsets[i + 1]).padStart(10, '0')} 00000 n \n`).join(''));
  put(`trailer\n<</Size ${next}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

/* 1ページ分の文字と線を描き、写真を置く場所を返す。D＝1mmあたりの点の数 */
function drawAlbumPage(x, D, proj, pg, pageNo, hasPhoto) {
  const placed = [];
  const line = (x1, y1, x2, y2, w, color = '#000') => { x.strokeStyle = color; x.lineWidth = w * D; x.beginPath(); x.moveTo(x1 * D, y1 * D); x.lineTo(x2 * D, y2 * D); x.stroke(); };
  const box = (l, t, w, h, fill) => { if (fill) { x.fillStyle = fill; x.fillRect(l * D, t * D, w * D, h * D); } x.strokeStyle = '#808080'; x.lineWidth = 0.25 * D; x.strokeRect(l * D, t * D, w * D, h * D); };
  const text = (s, l, t, w, h, pt, o = {}) => { // 枠より長い文字は、入る大きさまで縮める
    s = String(s || '').replace(/\s+/g, m => (m.includes('　') ? m : ' '));
    if (!s) return;
    const font = z => `${o.bold ? 'bold ' : ''}${z * D * 25.4 / 72}px "${AL_FONT}","BIZ UDPGothic","Yu Gothic","Meiryo","Noto Sans JP",sans-serif`;
    x.font = font(pt);
    const wd = x.measureText(s).width;
    if (wd > w * D) x.font = font(pt * w * D / wd * 0.99);
    x.fillStyle = o.color || '#000';
    x.textBaseline = 'middle';
    x.textAlign = o.align || 'left';
    x.fillText(s, (o.align === 'center' ? l + w / 2 : o.align === 'right' ? l + w : l) * D, (t + h / 2) * D);
  };
  const photo = (c, l, t, w, h) => { if (hasPhoto(c.m.id)) placed.push({ id: c.m.id, x: l, y: t, w, h }); else text('（写真の本体が、この端末にありません）', l, t, w, h, 10, { align: 'center', color: '#808080' }); };
  text(pageNo, AL.x, 284, AL.w, 6, 9, { align: 'center' });
  if (pg.type === 'cover') {
    text('工　事　写　真　帳', AL.x, 73, AL.w, 24, 28, { bold: true, align: 'center' });
    albumCover(proj).forEach(([a, b], i) => {
      const t = 115 + i * 14;
      box(AL.x, t, 42, 14, '#f2f2f2'); box(AL.x + 42, t, AL.w - 42, 14);
      text(a, AL.x + 2, t, 38, 14, 12, { bold: true, align: 'center' });
      text(b, AL.x + 46, t, AL.w - 50, 14, 13);
    });
    return placed;
  }
  text(pg.title, AL.x + 1, AL.y, 90, AL.head, 13, { bold: true });
  text(proj.name, AL.x + 92, AL.y, AL.w - 93, AL.head, 9, { align: 'right' });
  line(AL.x, AL.y + AL.head, AL.x + AL.w, AL.y + AL.head, 0.6);
  let t = AL.y + AL.head;
  if (pg.type === 'pair') {
    const xs = [AL.x, AL.x + AL.col + AL.mid];
    ['着　手　前', '完　成'].forEach((s, k) => { box(xs[k], t + 0.4, AL.col, AL.sub - 0.4, '#f2f2f2'); text(s, xs[k], t, AL.col, AL.sub, 11, { bold: true, align: 'center' }); });
    t += AL.sub;
    for (const row of pg.cells) {
      text(albumPairTitle(row), AL.x + 1, t, AL.w - 2, AL.title, 10.5, { bold: true });
      row.forEach((c, k) => {
        box(xs[k], t + AL.title, AL.col, AL.photoRow);
        box(xs[k], t + AL.title + AL.photoRow, AL.col, AL.cap);
        if (c) {
          photo(c, xs[k] + 1.2, t + AL.title + 1, AL.pw, AL.ph);
          text(albumCaption(c), xs[k] + 1, t + AL.title + AL.photoRow, AL.col - 2, AL.cap, 9.5, { align: 'center' });
        } else text(albumEmpty(k), xs[k], t + AL.title, AL.col, AL.photoRow, 10, { align: 'center', color: '#808080' });
      });
      t += AL.title + AL.photoRow + AL.cap + AL.gap;
    }
    return placed;
  }
  t += AL.top;
  for (const c of pg.cells) {
    box(AL.x, t, AL.c1, AL.row * 8);
    photo(c, AL.x + 1.2, t + 1, AL.pw3, AL.ph3);
    const l = AL.x + AL.c1 + AL.c2;
    albumInfo(c).forEach(([a, b], j) => {
      box(l, t + j * AL.row, AL.c3, AL.row, '#f2f2f2'); box(l + AL.c3, t + j * AL.row, AL.c4, AL.row);
      text(a, l + 1, t + j * AL.row, AL.c3 - 2, AL.row, 9.5, { bold: true, align: 'center' });
      text(b, l + AL.c3 + 3.5, t + j * AL.row, AL.c4 - 5, AL.row, 10.5);
    });
    t += AL.row * 8 + AL.gap3;
  }
  return placed;
}

/* ---- Excel：分類ごとにシートを分ける。セルの結合はしない */
function buildAlbumXlsx(proj, pages, photos) {
  const enc = new TextEncoder(), now = new Date(), files = [];
  const esc = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const add = (name, data) => files.push({ name, data: typeof data === 'string' ? enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + data) : data, date: now });
  // 書式：同じものは1つにまとめて番号で使う
  const reg = first => { const a = [...first]; return { a, id: s => { let i = a.indexOf(s); if (i < 0) i = a.push(s) - 1; return i; } }; };
  // 標準の文字は「ＭＳ ゴシック 12」にする。数字の幅がちょうど8点になり、画面と印刷で列の幅が変わらない（ほかの文字だと印刷で約6%広がる）
  const fonts = reg(['<font><sz val="12"/><name val="ＭＳ ゴシック"/><family val="3"/><charset val="128"/></font>']);
  const fills = reg(['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']);
  const borders = reg(['<border><left/><right/><top/><bottom/><diagonal/></border>']);
  const xfs = reg(['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']);
  const side = (n, s) => (s ? `<${n} style="${s}"><color rgb="FF${s === 'medium' ? '000000' : '808080'}"/></${n}>` : `<${n}/>`);
  const style = ({ pt = 10, bold, color = '000000', gray, bd = '', h = 'left', indent, shrink } = {}) => {
    const f = fonts.id(`<font>${bold ? '<b/>' : ''}<sz val="${pt}"/><color rgb="FF${color}"/><name val="${AL_FONT}"/><family val="3"/><charset val="128"/></font>`);
    const l = fills.id(gray ? '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>' : fills.a[0]);
    const b = borders.id(`<border>${side('left', bd.includes('l') && 'thin')}${side('right', bd.includes('r') && 'thin')}${side('top', bd.includes('t') && 'thin')}${side('bottom', bd.includes('B') ? 'medium' : bd.includes('b') && 'thin')}<diagonal/></border>`);
    return xfs.id(`<xf numFmtId="49" fontId="${f}" fillId="${l}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="center"${indent ? ' indent="1"' : ''}${shrink ? ' shrinkToFit="1"' : ''}/></xf>`);
  };
  const st = {
    head: style({ pt: 13, bold: true, bd: 'B' }), headR: style({ pt: 9, bd: 'B', h: 'right' }), headM: style({ bd: 'B' }),
    sub: style({ pt: 11, bold: true, gray: true, bd: 'lrtb', h: 'center' }), pair: style({ pt: 10.5, bold: true }),
    frame: style({ color: '808080', bd: 'lrtb', h: 'center' }), cap: style({ pt: 9.5, bd: 'lrtb', h: 'center', shrink: true }),
    label: style({ pt: 9.5, bold: true, gray: true, bd: 'lrtb', h: 'center' }), val: style({ pt: 10.5, bd: 'lrtb', indent: true, shrink: true }),
    pT: style({ bd: 'lrt' }), pM: style({ bd: 'lr' }), pB: style({ bd: 'lrb' }),
    cTitle: style({ pt: 28, bold: true, h: 'centerContinuous' }), cLabel: style({ pt: 12, bold: true, gray: true, bd: 'lrtb', h: 'center' }), cVal: style({ pt: 13, bd: 'lrtb', indent: true, shrink: true }),
  };
  const EMU = 36000, media = new Map(), sheets = [];
  const newSheet = (name, cols) => { const s = { name, cols, rows: [], breaks: [], pics: [] }; sheets.push(s); return s; };
  const row = (s, mm, cells = {}) => { s.rows.push({ mm, cells }); return s.rows.length; };
  const pic = (s, c, col, r, w, h) => { if (photos.get(c.m.id)) s.pics.push({ id: c.m.id, no: c.no, col, row: r - 1, w, h, dx: (s.cols[col] - w) / 2 }); };
  const cover = newSheet('表紙', [42, 139]);
  row(cover, 60);
  row(cover, 24, { A: ['工　事　写　真　帳', st.cTitle], B: ['', st.cTitle] });
  row(cover, 18);
  albumCover(proj).forEach(([a, b]) => row(cover, 14, { A: [a, st.cLabel], B: [b, st.cVal] }));
  let s = null, cat = null;
  for (const pg of pages) {
    if (pg.type === 'cover') continue;
    const pair = pg.type === 'pair';
    if (pg.cat !== cat) { cat = pg.cat; s = newSheet(cat ? `${cat}_${CATS[cat]}` : CATS[0], pair ? [AL.col, AL.mid, AL.col] : [AL.c1, AL.c2, AL.c3, AL.c4]); } else s.breaks.push(s.rows.length);
    row(s, AL.head, pair ? { A: [pg.title, st.head], B: ['', st.headM], C: [proj.name, st.headR] } : { A: [pg.title, st.head], B: ['', st.headM], C: ['', st.headM], D: [proj.name, st.headR] });
    if (pair) {
      row(s, AL.sub, { A: ['着　手　前', st.sub], C: ['完　成', st.sub] });
      for (const r of pg.cells) {
        row(s, AL.title, { A: [albumPairTitle(r), st.pair] });
        const [a, c] = r, word = (cell, k) => (!cell ? albumEmpty(k) : photos.get(cell.m.id) ? '' : '（写真の本体が、この端末にありません）');
        const n = row(s, AL.photoRow, { A: [word(a, 0), st.frame], C: [word(c, 1), st.frame] });
        if (a) pic(s, a, 0, n, 83.2, 62.4);
        if (c) pic(s, c, 2, n, 83.2, 62.4);
        row(s, AL.cap, { A: [a ? albumCaption(a) : '', st.cap], C: [c ? albumCaption(c) : '', st.cap] });
        row(s, AL.gap);
      }
    } else {
      row(s, AL.top);
      for (const c of pg.cells) {
        const n = s.rows.length + 1;
        albumInfo(c).forEach(([a, b], j) => row(s, AL.row, { A: [j === 3 && !photos.get(c.m.id) ? '（写真の本体が、この端末にありません）' : '', j === 0 ? st.pT : j === 7 ? st.pB : st.pM], C: [a, st.label], D: [b, st.val] }));
        pic(s, c, 0, n, 102, 76.5);
        row(s, AL.gap3);
      }
    }
  }
  const NS = 'http://schemas.openxmlformats.org/', REL = NS + 'officeDocument/2006/relationships', PKG = NS + 'package/2006/';
  const rels = list => `<Relationships xmlns="${PKG}relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const inch = mm => (mm / 25.4).toFixed(4);
  sheets.forEach((sh, i) => {
    const n = i + 1;
    // Excelは、印刷すると行の高さが約6%縮むことがある。縮んでも写真が枠からはみ出さず、縮まなくても1ページに収まる寸法にしてある
    const rowsXml = sh.rows.map((r, k) => `<row r="${k + 1}" ht="${(r.mm * 1.018 / 25.4 * 72).toFixed(2)}" customHeight="1">${Object.entries(r.cells).map(([c, [v, f]]) => (v ? `<c r="${c}${k + 1}" s="${f}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>` : `<c r="${c}${k + 1}" s="${f}"/>`)).join('')}</row>`).join('');
    add(`xl/worksheets/sheet${n}.xml`, `<worksheet xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${REL}"><sheetViews><sheetView showGridLines="0" view="pageBreakPreview" zoomScale="80" zoomScaleNormal="100" workbookViewId="0"${i ? '' : ' tabSelected="1"'}/></sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
      `<cols>${sh.cols.map((mm, k) => `<col min="${k + 1}" max="${k + 1}" width="${(mm / 25.4 * 96 / 8).toFixed(3)}" customWidth="1"/>`).join('')}</cols><sheetData>${rowsXml}</sheetData>` +
      `<printOptions horizontalCentered="1"/><pageMargins left="${inch(12)}" right="${inch(12)}" top="${inch(13)}" bottom="${inch(12)}" header="${inch(6)}" footer="${inch(5)}"/><pageSetup paperSize="9" orientation="portrait"/><headerFooter><oddFooter>&amp;C&amp;9&amp;P ／ &amp;N</oddFooter></headerFooter>` +
      (sh.breaks.length ? `<rowBreaks count="${sh.breaks.length}" manualBreakCount="${sh.breaks.length}">${sh.breaks.map(b => `<brk id="${b}" max="16383" man="1"/>`).join('')}</rowBreaks>` : '') +
      (sh.pics.length ? '<drawing r:id="rId1"/>' : '') + '</worksheet>');
    if (!sh.pics.length) return;
    add(`xl/worksheets/_rels/sheet${n}.xml.rels`, rels([['rId1', 'drawing', `../drawings/drawing${n}.xml`]]));
    sh.pics.forEach(p => { if (!media.has(p.id)) { media.set(p.id, `image${media.size + 1}.jpg`); add(`xl/media/${media.get(p.id)}`, photos.get(p.id)); } });
    add(`xl/drawings/_rels/drawing${n}.xml.rels`, rels(sh.pics.map((p, k) => [`rId${k + 1}`, 'image', `../media/${media.get(p.id)}`])));
    add(`xl/drawings/drawing${n}.xml`, `<xdr:wsDr xmlns:xdr="${NS}drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}drawingml/2006/main" xmlns:r="${REL}">` + sh.pics.map((p, k) =>
      `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.col}</xdr:col><xdr:colOff>${Math.round(p.dx * EMU)}</xdr:colOff><xdr:row>${p.row}</xdr:row><xdr:rowOff>${EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(p.w * EMU)}" cy="${Math.round(p.h * EMU)}"/>` +
      `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="No.${p.no}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${k + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
      `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(p.w * EMU)}" cy="${Math.round(p.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`).join('') + '</xdr:wsDr>');
  });
  const group = (tag, r) => `<${tag} count="${r.a.length}">${r.a.join('')}</${tag}>`;
  add('xl/styles.xml', `<styleSheet xmlns="${NS}spreadsheetml/2006/main">${group('fonts', fonts)}${group('fills', fills)}${group('borders', borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${group('cellXfs', xfs)}<cellStyles count="1"><cellStyle name="標準" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  add('xl/workbook.xml', `<workbook xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((sh, i) => `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
    `<definedNames>${sheets.map((sh, i) => `<definedName name="_xlnm.Print_Area" localSheetId="${i}">'${esc(sh.name)}'!$A$1:$${'ABCD'[sh.cols.length - 1]}$${sh.rows.length}</definedName>`).join('')}</definedNames></workbook>`);
  add('xl/_rels/workbook.xml.rels', rels([...sheets.map((sh, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]), [`rId${sheets.length + 1}`, 'styles', 'styles.xml']]));
  add('_rels/.rels', rels([['rId1', 'officeDocument', 'xl/workbook.xml']]));
  const T = 'application/vnd.openxmlformats-officedocument.';
  add('[Content_Types].xml', `<Types xmlns="${PKG}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="${T}spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${T}spreadsheetml.styles+xml"/>` +
    sheets.map((sh, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${T}spreadsheetml.worksheet+xml"/>` + (sh.pics.length ? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="${T}drawing+xml"/>` : '')).join('') + '</Types>');
  files.sort((a, b) => (b.name === '[Content_Types].xml') - (a.name === '[Content_Types].xml'));
  return new Blob([buildZip(files)], { type: T + 'spreadsheetml.sheet' });
}

/* ---- 画面：「書き出し」の中の「写真帳を作る」（パソコンだけ） */
function albumNotes(list) {
  const use = list.filter(m => !m.skip), pair = pairRows(photoGroups(use).filter(g => g.cat === 1).flatMap(g => g.items));
  const n = { none: use.filter(m => !catOf(m)).length, noAfter: pair.filter(r => !r[1]).length, noBefore: pair.filter(r => !r[0]).length, unsure: pair.filter(r => !r[0] && phaseOf(r[1]) === 1).length };
  return [
    n.none ? `未分類の写真が ${n.none} 枚あります（最後のページに入ります）` : '',
    n.noAfter ? `完成の写真がない組が ${n.noAfter} 組あります（右側が空欄になります）` : '',
    n.noBefore ? `着手前の写真がない組が ${n.noBefore} 組あります（左側が空欄になります）` : '',
    n.unsure ? `着手前か完成か、備考から分からない写真が ${n.unsure} 枚あります（右側に入ります）` : '',
  ].filter(Boolean);
}
function albumCard(proj, all) {
  if (isPhone()) return null;
  const use = all.filter(m => !m.skip).length, notes = albumNotes(all);
  return el('div', { class: 'card' }, el('h3', {}, '📕 写真帳を作る'),
    el('p', { class: 'muted' }, `A4縦。「写真」の画面と同じ分類の順に、${use}枚が入ります${all.length - use ? `（「使わない」の${all.length - use}枚は入りません）` : ''}。着手前と完成は左右に並びます。`),
    notes.length ? el('div', { class: 'album-notes' }, notes.map(t => el('div', {}, '⚠ ' + t))) : null,
    el('div', { class: 'btn-col' },
      el('button', { class: 'btn primary big', type: 'button', disabled: !use, onclick: () => makeAlbum(proj.id, 'pdf') }, 'PDFを作る（提出用）'),
      el('button', { class: 'btn big', type: 'button', disabled: !use, onclick: () => makeAlbum(proj.id, 'xlsx') }, 'Excelを作る（あとから文字を直す用）')),
    el('div', { id: 'albumArea' }));
}
async function makeAlbum(projectId, kind) {
  if (S.busy || stillSaving()) return;
  const proj = () => S.projects.find(p => p.id === projectId);
  const mine = () => photosIn(projectId);
  if (!await refreshBeforeOutput(proj(), mine())) return;
  if (!proj() || !mine().some(m => !m.skip)) { toast('写真帳に入れる写真がありません'); return; }
  renderExport();
  S.busy = true;
  const pg = openProgress('写真帳を作っています');
  const area = $('#albumArea');
  try {
    const p = { ...proj() }, pages = albumPages(p, mine().map(m => ({ ...m }))), cells = albumCells(pages), photos = new Map();
    for (let i = 0; i < cells.length; i++) {
      const data = await albumPhoto(cells[i].m);
      if (data) photos.set(cells[i].m.id, data);
      pg.set(`写真を集めています… ${i + 1} / ${cells.length}`, i + 1, cells.length);
    }
    pg.set('ファイルを作っています…', 0, 1);
    await new Promise(r => setTimeout(r, 30));
    const pdf = kind === 'pdf';
    const blob = pdf ? await buildAlbumPdf(p, pages, photos, n => pg.set(`ページを作っています… ${n} / ${pages.length}`, n, pages.length)) : buildAlbumXlsx(p, pages, photos);
    const fname = `${safeName(p.name) || '工事'}_写真帳_${stamp(new Date()).slice(0, 13)}.${pdf ? 'pdf' : 'xlsx'}`;
    const lost = cells.length - photos.size;
    area.innerHTML = '';
    area.append(el('div', { class: 'result' },
      el('div', { class: 'result-title' }, `✅ ${pdf ? 'PDF' : 'Excel'}の写真帳を作りました`),
      el('div', { style: 'word-break:break-all' }, fname),
      el('div', { class: 'muted' }, `${pages.length}ページ　写真${cells.length}枚　${fmtSize(blob.size)}`),
      lost ? el('div', { class: 'error' }, `⚠ ${lost}枚は、写真の本体がこの端末にないため空欄です`) : null,
      el('div', { class: 'btn-col' },
        pdf ? el('button', { class: 'btn big', type: 'button', onclick: () => { const u = URL.createObjectURL(blob); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 600000); } }, '👁 開いて確認する') : null,
        el('button', { class: 'btn primary big', type: 'button', onclick: () => downloadBlob(blob, fname) }, '⬇ この端末に保存（ダウンロード）'))));
  } catch (e) {
    area.innerHTML = '';
    area.append(el('p', { class: 'error' }, '写真帳を作れませんでした：' + (e.message || e)));
  } finally {
    S.busy = false;
    pg.close();
  }
}
