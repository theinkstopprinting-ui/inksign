// Imposition for the Xerox (Fiery-style): step & repeat, n-up, cut & stack, saddle-stitch booklets
// (with creep), auto bleed, and the guillotine cutting guide.
// Pages stay vector (embedded PDF pages). All sizes in points unless noted.
const { PDFDocument, rgb, degrees } = require('pdf-lib');

const IN = 72;

// Grid that fits the most items of size w x h on the sheet; tries both item rotations.
function bestGrid(sheetW, sheetH, w, h, gap, margin, allowRotate = true) {
  const fit = (iw, ih) => {
    const cols = Math.max(0, Math.floor((sheetW - 2 * margin + gap) / (iw + gap)));
    const rows = Math.max(0, Math.floor((sheetH - 2 * margin + gap) / (ih + gap)));
    return { cols, rows, n: cols * rows, iw, ih };
  };
  const a = { ...fit(w, h), rotated: false };
  if (!allowRotate) return a;
  const b = { ...fit(h, w), rotated: true };
  return b.n > a.n ? b : a;
}

function cropMarks(page, x, y, w, h, { len = 0.25 * IN, off = (1 / 16) * IN, thickness = 0.3 } = {}) {
  const c = rgb(0, 0, 0);
  const L = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness, color: c });
  for (const [cx, sx] of [[x, -1], [x + w, 1]]) for (const [cy, sy] of [[y, -1], [y + h, 1]]) {
    L(cx + sx * off, cy, cx + sx * (off + len), cy);
    L(cx, cy + sy * off, cx, cy + sy * (off + len));
  }
}

// Crop marks around the outside of the block, one at every cut line (Fiery-style gang-up).
function perimeterMarks(page, cells, { len, off, thickness = 0.3 }) {
  const c = rgb(0, 0, 0);
  const L = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness, color: c });
  const xs = [...new Set(cells.flatMap((k) => [k.x, k.x + k.w]).map((v) => Math.round(v * 100) / 100))];
  const ys = [...new Set(cells.flatMap((k) => [k.y, k.y + k.h]).map((v) => Math.round(v * 100) / 100))];
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  for (const x of xs) { L(x, maxY + off, x, maxY + off + len); L(x, minY - off, x, minY - off - len); }
  for (const y of ys) { L(minX - off, y, minX - off - len, y); L(maxX + off, y, maxX + off + len, y); }
}

async function loadSource(src) {
  // src: { pdf: Buffer } or { image: { bytes, png } , trimW, trimH (pt) }
  if (src.pdf) return PDFDocument.load(src.pdf, { ignoreEncryption: true });
  const d = await PDFDocument.create();
  if (src.cmyk) {
    // Already converted to the printer's CMYK with its ICC profile
    const { embedCmyk, drawCmyk } = require('./pdfCmyk');
    const img = embedCmyk(d, src.cmyk);
    const w = src.trimW || src.cmyk.w, h = src.trimH || src.cmyk.h;
    drawCmyk(d.addPage([w, h]), img, { x: 0, y: 0, width: w, height: h });
    return d;
  }
  const img = src.image.png ? await d.embedPng(src.image.bytes) : await d.embedJpg(src.image.bytes);
  const w = src.trimW || img.width, h = src.trimH || img.height;
  d.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  return d;
}

// Place one source page into a cell. trim = finished size; bleed shown around it up to `show`.
function place(page, emb, cell, { rotated, bleed, show }) {
  // emb is clipped to trim+show (in source space). Draw it so the trim lands on cell.
  const ew = emb.width, eh = emb.height; // = trimW+2*show, trimH+2*show (unrotated)
  if (!rotated) {
    page.drawPage(emb, { x: cell.x - show, y: cell.y - show, width: ew, height: eh });
  } else {
    // rotate 90°: source width becomes vertical
    page.drawPage(emb, { x: cell.x + cell.w + show, y: cell.y - show, width: ew, height: eh, rotate: degrees(90) });
  }
}

/**
 * opts:
 *  mode: 'repeat' | 'nup' | 'booklet'
 *  sheetW, sheetH (in)
 *  bleedIn: bleed included in the source file on each side (0 if none)
 *  gapIn, marginIn, cropMarks (bool), allowRotate
 *  duplex: for 'repeat', page 2 of the source is the back
 *  sheets: number of sheets for 'repeat'
 *  creepIn: booklets — how far the innermost pages move toward the fold (outer sheet 0, in between pro rata)
 *  mode 'cutstack': numbered tickets etc. — page order runs down each stack, so one cut gives piles in order
 */
async function impose(src, opts) {
  const s = await loadSource(src);
  const out = await PDFDocument.create();
  out.setCreator('InkSign');
  const SW = opts.sheetW * IN, SH = opts.sheetH * IN;
  const bleed = (opts.bleedIn || 0) * IN;
  const gap = (opts.gapIn || 0) * IN;
  const margin = (opts.marginIn ?? 0.16) * IN; // Xerox printable edge ~4 mm
  const srcPages = s.getPages();
  if (!srcPages.length) throw new Error('The file has no pages');
  const first = srcPages[0];
  const trimW = first.getWidth() - 2 * bleed, trimH = first.getHeight() - 2 * bleed;
  if (trimW <= 0 || trimH <= 0) throw new Error('Bleed is bigger than the page');
  const marks = opts.cropMarks !== false;
  // Gutter between pieces: what was asked, or 2x bleed (each piece keeps its full bleed).
  const G = opts.gapIn === '' || opts.gapIn == null ? 2 * bleed : gap;
  let show = Math.min(bleed, G / 2);
  const markOpts = { off: Math.max((1 / 16) * IN, show + (1 / 32) * IN), len: 0.125 * IN };
  const markSpace = marks ? markOpts.off + markOpts.len : 0;

  const embed = async (pageIndexes) => {
    const pages = pageIndexes.map((i) => (i == null ? null : srcPages[i]));
    const real = pages.filter(Boolean);
    const embedded = real.length ? await out.embedPages(real, real.map((p) => ({
      left: bleed - show, bottom: bleed - show, right: p.getWidth() - bleed + show, top: p.getHeight() - bleed + show,
    }))) : [];
    let k = 0;
    return pages.map((p) => (p ? embedded[k++] : null));
  };

  const info = { mode: opts.mode, trimIn: [trimW / IN, trimH / IN], sheets: 0, perSheet: 0 };

  if (opts.mode === 'booklet') {
    show = 0;
    // Saddle stitch: two pages side by side on a sheet twice the page width.
    const n = srcPages.length, total = Math.ceil(n / 4) * 4;
    const sheetsNeeded = total / 4;
    const cellW = trimW, cellH = trimH;
    const scale = Math.min(1, (SW - 2 * margin) / (2 * cellW), (SH - 2 * margin) / cellH);
    const ox = (SW - 2 * cellW * scale) / 2, oy = (SH - cellH * scale) / 2;
    const idx = (i) => (i < n ? i : null);
    for (let sh = 0; sh < sheetsNeeded; sh++) {
      const sides = [[total - 1 - 2 * sh, 2 * sh], [2 * sh + 1, total - 2 - 2 * sh]];
      for (const [left, right] of sides) {
        const page = out.addPage([SW, SH]);
        const [eL, eR] = await embed([idx(left), idx(right)]);
        // creep: inner sheets stick out further once folded, so their pages move toward the spine
        const cr = sheetsNeeded > 1 ? ((Number(opts.creepIn) || 0) * IN * sh) / (sheetsNeeded - 1) : 0;
        if (eL) page.drawPage(eL, { x: ox - show * scale + cr, y: oy - show * scale, xScale: scale, yScale: scale });
        if (eR) page.drawPage(eR, { x: ox + cellW * scale - show * scale - cr, y: oy - show * scale, xScale: scale, yScale: scale });
        if (marks) cropMarks(page, ox, oy, 2 * cellW * scale, cellH * scale, markOpts);
        if (marks) page.drawLine({ start: { x: ox + cellW * scale, y: oy + cellH * scale + 6 }, end: { x: ox + cellW * scale, y: oy + cellH * scale + 20 }, thickness: 0.3 });
      }
    }
    info.sheets = sheetsNeeded; info.perSheet = 4; info.scale = scale; info.blankPages = total - n; info.creepIn = Number(opts.creepIn) || 0;
    return { pdf: Buffer.from(await out.save()), info };
  }

  const g = bestGrid(SW, SH, trimW, trimH, G, margin + markSpace, opts.allowRotate !== false);
  if (!g.n) throw new Error(`A ${(trimW / IN).toFixed(2)} × ${(trimH / IN).toFixed(2)}" piece doesn't fit on this sheet`);
  const blockW = g.cols * g.iw + (g.cols - 1) * G, blockH = g.rows * g.ih + (g.rows - 1) * G;
  const ox = (SW - blockW) / 2, oy = (SH - blockH) / 2;
  const cells = [];
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
    cells.push({ x: ox + c * (g.iw + G), y: oy + (g.rows - 1 - r) * (g.ih + G), w: g.iw, h: g.ih, c, r });
  }
  const drawSheet = async (pageIndexForCell, mirror) => {
    const page = out.addPage([SW, SH]);
    const idxs = cells.map((_, i) => pageIndexForCell(i));
    const embs = await embed(idxs);
    cells.forEach((cell0, i) => {
      if (!embs[i]) return;
      // Backs: mirror columns so fronts and backs line up after flipping on the long edge
      const cell = mirror ? cells.find((x) => x.r === cell0.r && x.c === g.cols - 1 - cell0.c) : cell0;
      place(page, embs[i], cell, { rotated: g.rotated, bleed, show });
    });
    if (marks) perimeterMarks(page, cells, markOpts);
    return page;
  };

  if (opts.mode === 'repeat') {
    const sheets = Math.max(1, Math.round(opts.sheets || 1));
    const hasBack = opts.duplex && srcPages.length > 1;
    // one front + one back is enough: copies are set on the printer
    await drawSheet(() => 0, false);
    if (hasBack) await drawSheet(() => 1, true);
    info.sheets = sheets; info.perSheet = g.n; info.total = g.n * sheets; info.duplex = hasBack;
  } else if (opts.mode === 'cutstack') {
    // cut & stack: page k goes on sheet (k mod sheets), cell floor(k / sheets) — stack the sheets, cut once,
    // and every pile runs in order (tickets 1–100, 101–200, …)
    const n = srcPages.length;
    const sheetsNeeded = Math.ceil(n / g.n);
    for (let sh = 0; sh < sheetsNeeded; sh++) {
      await drawSheet((i) => { const k = i * sheetsNeeded + sh; return k < n ? k : null; }, false);
    }
    info.sheets = sheetsNeeded; info.perSheet = g.n;
    info.piles = Array.from({ length: g.n }, (_, i) => ({ from: i * sheetsNeeded + 1, to: Math.min(n, (i + 1) * sheetsNeeded) })).filter((p) => p.from <= n);
  } else {
    // n-up: pages in order
    const n = srcPages.length;
    const sheetsNeeded = Math.ceil(n / g.n);
    for (let sh = 0; sh < sheetsNeeded; sh++) {
      await drawSheet((i) => (sh * g.n + i < n ? sh * g.n + i : null), false);
    }
    info.sheets = sheetsNeeded; info.perSheet = g.n;
  }
  info.cols = g.cols; info.rows = g.rows; info.rotated = g.rotated;
  info.cutGuide = cutGuide(SW / IN, SH / IN, cells.map((c) => ({ x: c.x / IN, y: (SH - c.y - c.h) / IN, w: c.w / IN, h: c.h / IN })));
  info.cells = cells.map((c) => ({ x: c.x / IN, y: (SH - c.y - c.h) / IN, w: c.w / IN, h: c.h / IN }));
  return { pdf: Buffer.from(await out.save()), info };
}

/**
 * Guillotine cutting guide for a gang-up: where to cut, in order, measured from the back gauge.
 * cells in inches from the sheet's top-left. → [{ step, text }]
 */
function cutGuide(sheetW, sheetH, cells) {
  if (!cells.length) return [];
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fmt = (v) => `${r3(v)}″`;
  const xs = [...new Set(cells.flatMap((c) => [r3(c.x), r3(c.x + c.w)]))].sort((a, b) => a - b);
  const ys = [...new Set(cells.flatMap((c) => [r3(c.y), r3(c.y + c.h)]))].sort((a, b) => a - b);
  const top = ys[0], bottom = ys[ys.length - 1], left = xs[0], right = xs[xs.length - 1];
  const steps = [];
  steps.push(`Sheet ${fmt(sheetW)} × ${fmt(sheetH)}, printed side up, top edge away from you.`);
  steps.push(`Trim the top waste: cut ${fmt(top)} down from the top edge.`);
  if (sheetH - bottom > 0.01) steps.push(`Trim the bottom waste: cut ${fmt(sheetH - bottom)} up from the bottom edge.`);
  if (ys.length > 2) steps.push(`Cut the rows, each measured from the trimmed top edge: ${ys.slice(1, -1).map((y) => fmt(y - top)).join(', ')}.`);
  steps.push(`Stack the strips, turn 90° and trim the left waste: ${fmt(left)} in from the left edge${sheetW - right > 0.01 ? `, and the right waste: ${fmt(sheetW - right)} in from the right edge` : ''}.`);
  if (xs.length > 2) steps.push(`Cut the columns, each measured from the trimmed left edge: ${xs.slice(1, -1).map((x) => fmt(x - left)).join(', ')}.`);
  steps.push(`Done: ${cells.length} pieces of ${fmt(cells[0].w)} × ${fmt(cells[0].h)} per sheet.`);
  return steps.map((text, k) => ({ step: k + 1, text }));
}

/**
 * Auto bleed for art that came without any: every page grows by bleedIn on each side, filled by mirroring
 * the edge of the art ('mirror') or by enlarging the art very slightly ('stretch'). Vector stays vector.
 */
async function addBleed(pdfBytes, bleedIn, how = 'mirror') {
  const { pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = require('pdf-lib');
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  out.setCreator('InkSign');
  const b = Math.max(0, Number(bleedIn) || 0) * IN;
  const pages = src.getPages();
  const embs = await out.embedPages(pages);
  pages.forEach((p, i) => {
    const w = p.getWidth(), h = p.getHeight();
    const page = out.addPage([w + 2 * b, h + 2 * b]);
    const e = embs[i];
    if (how === 'stretch') {
      page.drawPage(e, { x: 0, y: 0, width: w + 2 * b, height: h + 2 * b });
      return;
    }
    const strip = (x, y, sw, sh, draw) => { page.pushOperators(pushGraphicsState(), rectangle(x, y, sw, sh), clip(), endPath()); draw(); page.pushOperators(popGraphicsState()); };
    // mirrored copies around the art, each clipped to its bleed strip (corners from the diagonal copies)
    strip(0, b, b, h, () => page.drawPage(e, { x: b, y: b, xScale: -1, yScale: 1 }));                 // left
    strip(w + b, b, b, h, () => page.drawPage(e, { x: b + 2 * w, y: b, xScale: -1, yScale: 1 }));     // right
    strip(b, 0, w, b, () => page.drawPage(e, { x: b, y: b, xScale: 1, yScale: -1 }));                 // bottom
    strip(b, h + b, w, b, () => page.drawPage(e, { x: b, y: b + 2 * h, xScale: 1, yScale: -1 }));     // top
    strip(0, 0, b, b, () => page.drawPage(e, { x: b, y: b, xScale: -1, yScale: -1 }));
    strip(w + b, 0, b, b, () => page.drawPage(e, { x: b + 2 * w, y: b, xScale: -1, yScale: -1 }));
    strip(0, h + b, b, b, () => page.drawPage(e, { x: b, y: b + 2 * h, xScale: -1, yScale: -1 }));
    strip(w + b, h + b, b, b, () => page.drawPage(e, { x: b + 2 * w, y: b + 2 * h, xScale: -1, yScale: -1 }));
    page.drawPage(e, { x: b, y: b, width: w, height: h });
  });
  return Buffer.from(await out.save());
}

/**
 * Front-to-back alignment (Fiery image shift): move the printing on fronts and backs by a few mm so the
 * two sides line up. shift = { fx, fy, bx, by } in mm (+x right, +y up). Odd output pages are backs.
 */
async function shiftPages(pdfBytes, shift, duplex) {
  const MMPT = 72 / 25.4;
  const src = await PDFDocument.load(pdfBytes);
  const out = await PDFDocument.create();
  out.setCreator('InkSign');
  const pages = src.getPages();
  const embs = await out.embedPages(pages);
  pages.forEach((p, i) => {
    const back = duplex && i % 2 === 1;
    const dx = (Number(back ? shift.bx : shift.fx) || 0) * MMPT, dy = (Number(back ? shift.by : shift.fy) || 0) * MMPT;
    const page = out.addPage([p.getWidth(), p.getHeight()]);
    page.drawPage(embs[i], { x: dx, y: dy, width: p.getWidth(), height: p.getHeight() });
  });
  return Buffer.from(await out.save());
}

/** A sheet to measure front/back alignment: a centred cross and rulers, the same on both sides */
async function alignmentSheet(wPt, hPt) {
  const { StandardFonts } = require('pdf-lib');
  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  for (const side of ['FRONT', 'BACK']) {
    const page = out.addPage([wPt, hPt]);
    const cx = wPt / 2, cy = hPt / 2, k = rgb(0, 0, 0);
    page.drawLine({ start: { x: cx, y: 18 }, end: { x: cx, y: hPt - 18 }, thickness: 0.4, color: k });
    page.drawLine({ start: { x: 18, y: cy }, end: { x: wPt - 18, y: cy }, thickness: 0.4, color: k });
    for (let mm = -20; mm <= 20; mm++) {
      const d = mm * (72 / 25.4), len = mm % 5 === 0 ? 10 : 5;
      page.drawLine({ start: { x: cx + d, y: cy - len }, end: { x: cx + d, y: cy + len }, thickness: 0.3, color: k });
      page.drawLine({ start: { x: cx - len, y: cy + d }, end: { x: cx + len, y: cy + d }, thickness: 0.3, color: k });
    }
    page.drawText(`${side} — hold the sheet up to the light. How far is the back cross from the front cross? (ticks are 1 mm)`, { x: 24, y: hPt - 30, size: 8, font });
  }
  return Buffer.from(await out.save());
}

module.exports = { impose, bestGrid, loadSource, cutGuide, addBleed, shiftPages, alignmentSheet };
