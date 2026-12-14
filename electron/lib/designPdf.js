// PDF from the Design workspace. The page sends a flat "scene" (already resolved: every shape as page
// paths in mm, y down, with its colors; every picture with its placement), and this writes it out:
//  - fills / strokes in RGB, with opacity
//  - cut lines in the CutContour spot color (what Flexi, ONYX, Caldera and InkSign's HP path read)
//    or left off (cut: 'omit') when the print shouldn't carry them
//  - optional print & cut registration marks around the page
const { PDFDocument, PDFName, PDFNumber, PDFOperator, PDFDict, StandardFonts, rgb } = require('pdf-lib');
const { markRects } = require('./printCutPdf');

const PT = 72 / 25.4;
const n = (v) => PDFNumber.of(Math.round(v * 1000) / 1000);
const op = (o, args = []) => PDFOperator.of(o, args);

function rgbOf(hex) {
  const h = String(hex || '#000000').replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => parseInt(c + c, 16)) : [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return v.map((x) => (Number.isFinite(x) ? x / 255 : 0));
}

function resources(doc, page) {
  const { Resources } = page.node.normalizedEntries();
  const get = (key) => {
    let d = Resources.lookup(PDFName.of(key));
    if (!(d instanceof PDFDict)) { d = doc.context.obj({}); Resources.set(PDFName.of(key), d); }
    return d;
  };
  return get;
}

/**
 * Where a placed PDF page goes: from the embedded page's own space (points, 0..w × 0..h, y up, before
 * its /Rotate) to this page (points, y up). m maps the picture's unit square (u, v, y down) to page mm.
 * The page is shown turned by its /Rotate (clockwise), the same way the preview picture was drawn.
 */
function placedPdfMatrix(m, form, H) {
  const [a, b, c, d, e, f] = m;
  const { w, h, rot } = form;
  const uv = (s, t) => (rot === 90 ? [t / h, s / w] : rot === 180 ? [1 - s / w, t / h] : rot === 270 ? [1 - t / h, 1 - s / w] : [s / w, 1 - t / h]);
  const at = (s, t) => { const [u, v] = uv(s, t); return [(a * u + c * v + e) * PT, H - (b * u + d * v + f) * PT]; };
  const p0 = at(0, 0), ps = at(1, 0), pt = at(0, 1);
  return [ps[0] - p0[0], ps[1] - p0[1], pt[0] - p0[0], pt[1] - p0[1], p0[0], p0[1]];
}

/**
 * scene = { w, h (mm), name, items: [
 *   { kind:'path', paths:[[{x,y}]], fill:'#rrggbb'|null, fillRule:'evenodd'|'nonzero', stroke:'#rrggbb'|null, strokeMm, opacity, cut }
 *   { kind:'image', dataUrl, m:[a,b,c,d,e,f] }   // unit square (0..1, y down) -> page mm
 *   { kind:'pdf', base64, page (1-based), m }      // a placed PDF page, written as the original vectors
 * ], marks: { margin, size, thickness } | null }
 * opts.cut: 'spot' (CutContour, default) | 'omit' | 'only' (cut lines alone, e.g. a cut proof)
 */
async function buildDesignPdf(scene, { cut = 'spot', title } = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle(title || scene.name || 'InkSign design');
  doc.setCreator('InkSign');
  const W = scene.w * PT, H = scene.h * PT;
  const page = doc.addPage([W, H]);
  const res = resources(doc, page);
  const ops = [];
  const X = (x) => n(x * PT), Y = (y) => n(H - y * PT);

  // appends straight onto ops (spreading a huge path's operators into push() overflows the stack)
  const pathOps = (paths, closeAll, out = ops) => {
    for (const p of paths) {
      if (!p || p.length < 2) continue;
      out.push(op('m', [X(p[0].x), Y(p[0].y)]));
      for (let i = 1; i < p.length; i++) out.push(op('l', [X(p[i].x), Y(p[i].y)]));
      const closed = p.length > 2 && Math.abs(p[0].x - p[p.length - 1].x) < 1e-6 && Math.abs(p[0].y - p[p.length - 1].y) < 1e-6;
      if (closed || closeAll) out.push(op('h'));
    }
    return out;
  };

  let gsN = 0;
  const alphaState = (a) => {
    const key = `GSa${gsN++}`;
    res('ExtGState').set(PDFName.of(key), doc.context.obj({ Type: 'ExtGState', ca: a, CA: a }));
    return key;
  };

  let cutCs = null;
  const cutSpace = () => {
    if (cutCs) return cutCs;
    const fn = doc.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 });
    const cs = doc.context.register(doc.context.obj([PDFName.of('Separation'), PDFName.of('CutContour'), PDFName.of('DeviceCMYK'), fn]));
    res('ColorSpace').set(PDFName.of('CSCut'), cs);
    cutCs = 'CSCut';
    return cutCs;
  };

  const imgCache = new Map();
  const pdfDocs = new Map(), pdfForms = new Map();
  let imN = 0;
  let cutCount = 0;
  for (const it of scene.items || []) {
    if (it.kind === 'image') {
      if (cut === 'only') continue;
      const key = it.cmyk ? `cmyk:${it.cmykKey || it.dataUrl.length}` : it.dataUrl;
      let name = imgCache.get(key);
      if (!name && it.cmyk) {
        const { embedCmyk } = require('./pdfCmyk');
        const emb = embedCmyk(doc, { w: it.cmyk.w, h: it.cmyk.h, bytes: Buffer.from(it.cmyk.base64, 'base64') });
        name = `Im${imN++}`;
        res('XObject').set(PDFName.of(name), emb.ref);
        imgCache.set(key, name);
      }
      if (!name) {
        const [head, b64] = String(it.dataUrl).split(',');
        const bytes = Buffer.from(b64 || '', 'base64');
        const emb = /png/i.test(head) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        name = `Im${imN++}`;
        res('XObject').set(PDFName.of(name), emb.ref);
        imgCache.set(key, name);
      }
      // unit square y-down in mm -> PDF: image space has y up, so flip inside
      const [a, b, c, d, e, f] = it.m;
      // point (u, v) in mm-page = (a u + c v + e, b u + d v + f); PDF image (s, t) with v = 1 - t
      const A = a * PT, B = -b * PT, C = -c * PT, D = d * PT;
      const E = (a * 0 + c * 1 + e) * PT, F = H - (b * 0 + d * 1 + f) * PT;
      ops.push(op('q'));
      if (it.opacity != null && it.opacity < 1) ops.push(op('gs', [PDFName.of(alphaState(it.opacity))]));
      ops.push(op('cm', [n(A), n(B), n(C), n(D), n(E), n(F)]), op('Do', [PDFName.of(name)]), op('Q'));
      continue;
    }
    if (it.kind === 'pdf') {
      // A placed PDF goes in as the original page (a form XObject): its vectors, text, patterns,
      // transparency and spot colours stay exactly as the file, instead of being redrawn as shapes
      if (cut === 'only') continue;
      const fkey = `${it.base64.length}:${it.base64.slice(0, 64)}:${it.base64.slice(-64)}:${it.page || 1}`;
      let form = pdfForms.get(fkey);
      if (!form) {
        const dkey = fkey.replace(/:\d+$/, '');
        let src = pdfDocs.get(dkey);
        if (!src) { src = await PDFDocument.load(Buffer.from(it.base64, 'base64'), { ignoreEncryption: true }); pdfDocs.set(dkey, src); }
        const pg = src.getPage(Math.min(Math.max(1, it.page || 1), src.getPageCount()) - 1);
        const cb = pg.getCropBox();
        const emb = await doc.embedPage(pg, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height });
        const name = `Fm${imN++}`;
        res('XObject').set(PDFName.of(name), emb.ref);
        form = { name, w: cb.width, h: cb.height, rot: ((pg.getRotation().angle % 360) + 360) % 360 };
        pdfForms.set(fkey, form);
      }
      const cm = placedPdfMatrix(it.m, form, H);
      ops.push(op('q'));
      if (it.opacity != null && it.opacity < 1) ops.push(op('gs', [PDFName.of(alphaState(it.opacity))]));
      ops.push(op('cm', cm.map(n)), op('Do', [PDFName.of(form.name)]), op('Q'));
      continue;
    }
    if (it.kind !== 'path' || !it.paths || !it.paths.length) continue;
    if (it.cut) {
      if (cut === 'omit') continue;
      cutCount++;
      ops.push(op('q'), op('CS', [PDFName.of(cutSpace())]), op('SCN', [n(1)]), op('w', [n(0.25)]));
      pathOps(it.paths);
      ops.push(op('S'), op('Q'));
      continue;
    }
    if (cut === 'only') continue;
    const hasFill = !!it.fill, hasStroke = !!it.stroke && it.strokeMm > 0;
    if (!hasFill && !hasStroke) continue;
    ops.push(op('q'));
    if (it.opacity != null && it.opacity < 1) ops.push(op('gs', [PDFName.of(alphaState(it.opacity))]));
    if (hasFill) ops.push(op('rg', rgbOf(it.fill).map(n)));
    if (hasStroke) ops.push(op('RG', rgbOf(it.stroke).map(n)), op('w', [n(it.strokeMm * PT)]), op('j', [n(1)]), op('J', [n(1)]));
    pathOps(it.paths);
    const eo = it.fillRule !== 'nonzero';
    ops.push(op(hasFill && hasStroke ? (eo ? 'B*' : 'B') : hasFill ? (eo ? 'f*' : 'f') : 'S'), op('Q'));
  }

  if (scene.marks && scene.marks.size > 0 && cut !== 'only') {
    ops.push(op('q'), op('rg', [n(0), n(0), n(0)]));
    // long rolls: four marks per segment (scene.marks.frames), otherwise four round the page
    for (const fr of scene.marks.frames && scene.marks.frames.length ? scene.marks.frames : [{ y0: 0, h: scene.h }]) {
      for (const [x, y, w, h] of markRects(scene.w, scene.h, scene.marks, fr)) ops.push(op('re', [X(x), n(H - (y + h) * PT), n(w * PT), n(h * PT)]), op('f'));
    }
    // job barcode beside the marks (see src/lib/jobBarcode.js)
    for (const [x, y, w, h] of (scene.marks.barcode && scene.marks.barcode.bars) || []) ops.push(op('re', [X(x), n(H - (y + h) * PT), n(w * PT), n(h * PT)]), op('f'));
    ops.push(op('Q'));
  }
  // in chunks: spreading hundreds of thousands of operators at once overflows the call stack
  for (let i = 0; i < ops.length; i += 4000) page.pushOperators(...ops.slice(i, i + 4000));
  const bc = scene.marks && cut !== 'only' ? scene.marks.barcode : null;
  if (bc && bc.show && bc.text) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText(String(bc.text), { x: bc.textX * PT, y: H - bc.textY * PT, size: bc.textMm * PT, font, color: rgb(0, 0, 0) });
  }
  return { pdf: Buffer.from(await doc.save({ useObjectStreams: false })), cutCount };
}

module.exports = { placedPdfMatrix, buildDesignPdf, rgbOf };
