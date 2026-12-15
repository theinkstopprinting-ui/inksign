const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { PDFDocument, rgb } = require('pdf-lib');

test.after(() => { try { require('../electron/lib/ghostscript').shutdown(); } catch { /* not started */ } });

// read back our own PNG: size and one pixel
function readPng(b64) {
  const b = Buffer.from(b64.split(',')[1], 'base64');
  assert.strictEqual(b.toString('latin1', 1, 4), 'PNG');
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  let off = 8; const idat = [];
  while (off < b.length) { const len = b.readUInt32BE(off); const type = b.toString('latin1', off + 4, off + 8); if (type === 'IDAT') idat.push(b.subarray(off + 8, off + 8 + len)); off += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = (x, y) => { const o = y * (w * 3 + 1) + 1 + x * 3; return [raw[o], raw[o + 1], raw[o + 2]]; };
  return { w, h, px };
}

test('preview what prints: the job drawn by the RIP engine, cut lines left off', async () => {
  const { ripPreview } = require('../electron/lib/ripPreview');
  const doc = await PDFDocument.create();
  const p = doc.addPage([720, 360]); // 10" × 5"
  p.drawRectangle({ x: 0, y: 0, width: 360, height: 360, color: rgb(0, 0, 0) });
  const pdf = Buffer.from(await doc.save());
  const r = await ripPreview(pdf, { maxPx: 400 });
  assert.strictEqual(r.pages.length, 1);
  assert.strictEqual(r.softProof, false);
  const img = readPng(r.pages[0].dataUrl);
  assert.deepStrictEqual([img.w, img.h], [400, 200]);
  const dark = img.px(50, 100), light = img.px(350, 100);
  assert.ok(dark.every((v) => v < 60), `left half black (${dark})`);
  assert.ok(light.every((v) => v > 230), `right half white (${light})`);
  assert.ok(Math.abs(r.pages[0].wIn - 10) < 1e-6 && Math.abs(r.pages[0].hIn - 5) < 1e-6);
});
