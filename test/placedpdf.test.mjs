// A PDF placed in the layout prints from the PDF itself (exact), not redrawn as shapes.
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { toScene, cropScene, pdfPreviewKey, isPlacedPdf } from '../src/lib/docExport.js';
import { imageObject } from '../src/lib/doc.js';

const require = createRequire(import.meta.url);
const { PDFDocument, rgb, degrees } = require('pdf-lib');
const { buildDesignPdf, placedPdfMatrix } = require('../electron/lib/designPdf');
const gs = require('../electron/lib/ghostscript');
test.after(() => { try { gs.shutdown(); } catch { /* not started */ } });

const MM = 25.4;
const PT = 72 / 25.4;

// Artwork with the things the shape conversion loses: dashed lines, see-through fills, a thin rule
async function artPdf({ rotate = 0 } = {}) {
  const doc = await PDFDocument.create();
  const p = doc.addPage([432, 288]); // 6" × 4"
  p.drawRectangle({ x: 0, y: 0, width: 432, height: 288, color: rgb(0.13, 0.08, 0.2) });
  p.drawRectangle({ x: 40, y: 40, width: 200, height: 120, color: rgb(1, 1, 1), opacity: 0.35 });
  p.drawLine({ start: { x: 30, y: 220 }, end: { x: 400, y: 220 }, thickness: 2, color: rgb(0.8, 0.6, 0.2), dashArray: [3, 5] });
  p.drawCircle({ x: 330, y: 110, size: 50, color: rgb(0.9, 0.7, 0.2) });
  if (rotate) p.setRotation(degrees(rotate));
  return Buffer.from(await doc.save());
}

async function render(pdf, dpi = 50) {
  const g = await gs.run(['-sDEVICE=png16m', `-r${dpi}`, '-o', '/o.ppm', '-sDEVICE=ppmraw', '/i.pdf'], { files: { '/i.pdf': pdf }, outputs: ['/o.ppm'] });
  const b = Buffer.from(g.out['/o.ppm']);
  // P6, optional # comment lines, width height, 255, then the pixels
  let pos = 0;
  const tokens = [];
  while (tokens.length < 4) {
    while (/\s/.test(String.fromCharCode(b[pos]))) pos++;
    if (b[pos] === 0x23) { while (b[pos] !== 0x0a) pos++; continue; }
    let t = '';
    while (!/\s/.test(String.fromCharCode(b[pos]))) t += String.fromCharCode(b[pos++]);
    tokens.push(t);
  }
  const w = Number(tokens[1]), h = Number(tokens[2]);
  const off = pos + 1;
  return { w, h, px: b.subarray(off) };
}

// mean absolute difference between two renders (0 = identical), b offset by (dx, dy) pixels
function diff(a, b, dx = 0, dy = 0) {
  let sum = 0, n = 0;
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    const bx = x + dx, by = y + dy;
    if (bx >= b.w || by >= b.h) continue;
    for (let c = 0; c < 3; c++) sum += Math.abs(a.px[(y * a.w + x) * 3 + c] - b.px[(by * b.w + bx) * 3 + c]);
    n += 3;
  }
  return sum / n;
}

test('placed PDF: the layout PDF draws the page exactly like the original', async () => {
  const art = await artPdf();
  const w = 6 * MM, h = 4 * MM;
  const scene = { w: 8 * MM, h: 4 * MM, items: [{ kind: 'pdf', base64: art.toString('base64'), page: 1, m: [w, 0, 0, h, 1 * MM, 0] }] };
  const out = (await buildDesignPdf(scene, { cut: 'omit' })).pdf;
  const a = await render(art), b = await render(out);
  assert.strictEqual(b.w, 400); // 8" at 50 dpi
  assert.ok(diff(a, b, 50, 0) < 0.5, 'same picture, one inch in');
  // the second copy uses the same embedded page, not a second copy of the file
  const two = (await buildDesignPdf({ ...scene, items: [scene.items[0], { ...scene.items[0], m: [w, 0, 0, h, 1 * MM, 0] }] }, { cut: 'omit' })).pdf;
  assert.ok(two.length < out.length * 1.2);
});

test('placed PDF: turned pages and turned placements land where the preview shows them', async () => {
  // a page stored with /Rotate 90 shows 4" × 6"; placed at that size it matches the page as shown
  const art = await artPdf({ rotate: 90 });
  const scene = { w: 4 * MM, h: 6 * MM, items: [{ kind: 'pdf', base64: art.toString('base64'), page: 1, m: [4 * MM, 0, 0, 6 * MM, 0, 0] }] };
  const out = (await buildDesignPdf(scene, { cut: 'omit' })).pdf;
  const a = await render(art), b = await render(out);
  assert.deepStrictEqual([a.w, a.h], [200, 300]);
  assert.ok(diff(a, b) < 0.5);

  // the matrix maths for every page rotation: page corners go to the corners of the placed box
  const m = [100, 0, 0, 50, 10, 20]; // a 100 × 50 mm box at (10, 20) mm, y down
  const H = 300;
  const corner = (cm, s, t) => [cm[0] * s + cm[2] * t + cm[4], cm[1] * s + cm[3] * t + cm[5]];
  const near = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  const box = { tl: [10 * PT, H - 20 * PT], tr: [110 * PT, H - 20 * PT], bl: [10 * PT, H - 70 * PT], br: [110 * PT, H - 70 * PT] };
  // page space (s, t) is the page before turning: its bottom-left corner shows at …
  const shows = { 0: 'bl', 90: 'tl', 180: 'tr', 270: 'br' };
  for (const rot of [0, 90, 180, 270]) {
    const cm = placedPdfMatrix(m, { w: 200, h: 150, rot }, H);
    assert.ok(near(corner(cm, 0, 0), box[shows[rot]]), `rot ${rot}: page corner`);
  }
});

test('placed PDF: the layout sends it as the PDF until its picture is changed; crops move it', () => {
  const src = 'data:image/png;base64,AAAA';
  const o = imageObject({ src, natW: 100, natH: 50 });
  o.pdf = { base64: 'JVBERi0x', page: 2, key: pdfPreviewKey(src) };
  const doc = { page: { w: 300, h: 200 }, name: 't', objects: [o] };
  const s = toScene(doc);
  assert.strictEqual(s.items[0].kind, 'pdf');
  assert.strictEqual(s.items[0].page, 2);
  assert.ok(isPlacedPdf(o));
  // a picture effect changed the preview → the changed picture prints
  const edited = { ...o, src: 'data:image/png;base64,BBBBBB' };
  assert.strictEqual(toScene({ ...doc, objects: [edited] }).items[0].kind, 'image');
  const c = cropScene(s, { minX: 5, minY: 7, maxX: 105, maxY: 57 });
  assert.deepStrictEqual(c.items[0].m.slice(4), [-5, -7]);
});

test('placed PDF: importing a PDF places the page with its preview, sized as the page shows', async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = require('@napi-rs/canvas');
  const { placePdfPage } = await import('../src/lib/pdfPlace.js');
  const fakeDoc = { createElement: () => createCanvas(1, 1) };
  const art = await artPdf({ rotate: 90 });
  const r = await placePdfPage(pdfjs, new Uint8Array(art), art.toString('base64'), { name: 'Poster', document: fakeDoc, maxPx: 600 });
  assert.strictEqual(r.pages, 1);
  assert.ok(Math.abs(r.page.w - 4 * MM) < 1e-6 && Math.abs(r.page.h - 6 * MM) < 1e-6, 'turned page: 4" × 6"');
  const o = r.object;
  assert.strictEqual(o.type, 'image');
  assert.ok(o.src.startsWith('data:image/png'));
  assert.ok(isPlacedPdf(o), 'prints from the PDF');
  assert.strictEqual(o.pdf.page, 1);
  // and the layout writes it as the PDF, matching the original
  const out = (await buildDesignPdf(toScene({ page: { w: o.w, h: o.h }, name: 'x', objects: [o] }), { cut: 'omit' })).pdf;
  assert.ok(diff(await render(art), await render(out)) < 0.5);
});
