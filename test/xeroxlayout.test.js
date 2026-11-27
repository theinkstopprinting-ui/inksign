// Xerox layout: creep, cut & stack, auto bleed, image shift, cutting guide
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { impose, addBleed, shiftPages, cutGuide, alignmentSheet } = require('../electron/lib/impose');

const pdfOf = async (n, w = 252, h = 144) => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage([w, h]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 }); return Buffer.from(await d.save()); };

test('cut & stack: page order runs down each pile', async () => {
  const r = await impose({ pdf: await pdfOf(100) }, { mode: 'cutstack', sheetW: 12, sheetH: 18, cropMarks: false, gapIn: 0 });
  const per = r.info.perSheet;
  assert.ok(per >= 10, `per sheet ${per}`);
  assert.equal(r.info.sheets, Math.ceil(100 / per));
  assert.equal(r.info.piles[0].from, 1);
  assert.equal(r.info.piles[1].from, r.info.sheets + 1);
  assert.equal((await PDFDocument.load(r.pdf)).getPageCount(), r.info.sheets);
});

test('booklet creep is accepted and reported', async () => {
  const r = await impose({ pdf: await pdfOf(16, 396, 612) }, { mode: 'booklet', sheetW: 17, sheetH: 11, creepIn: 0.03 });
  assert.equal(r.info.sheets, 4); assert.equal(r.info.creepIn, 0.03);
});

test('auto bleed grows every page by the bleed on each side', async () => {
  const out = await PDFDocument.load(await addBleed(await pdfOf(2), 0.125, 'mirror'));
  assert.equal(out.getPageCount(), 2);
  assert.equal(out.getPage(0).getWidth(), 252 + 18); assert.equal(out.getPage(0).getHeight(), 144 + 18);
  const st = await PDFDocument.load(await addBleed(await pdfOf(1), 0.25, 'stretch'));
  assert.equal(st.getPage(0).getWidth(), 252 + 36);
});

test('image shift keeps the page sizes; alignment sheet has a front and a back', async () => {
  const s = await PDFDocument.load(await shiftPages(await pdfOf(4, 612, 792), { fx: 0, fy: 0, bx: 1.5, by: -0.5 }, true));
  assert.equal(s.getPageCount(), 4); assert.equal(s.getPage(1).getWidth(), 612);
  assert.equal((await PDFDocument.load(await alignmentSheet(612, 792))).getPageCount(), 2);
});

test('cutting guide: trims and the cut marks between pieces, in inches', () => {
  const cells = [];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 2; c++) cells.push({ x: 0.75 + c * 3.5, y: 0.5 + r * 2, w: 3.5, h: 2 });
  const g = cutGuide(8.5, 11, cells);
  const all = g.map((x) => x.text).join('\n');
  assert.match(all, /Trim the top waste: cut 0.5″/);
  assert.match(all, /rows.*2″, 4″, 6″/);
  assert.match(all, /columns.*3.5″/);
  assert.match(all, /8 pieces of 3.5″ × 2″/);
});
