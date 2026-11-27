// Xerox jobs: tab labels on inserts, auto bleed with step & repeat, front/back image shift, creep
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const ticket = require('../electron/server/ticket');
const ppdLib = require('../electron/lib/ppd');

const ppd = ppdLib.loadPpd('xerox-7845');
const pdfOf = async (n, w = 612, h = 792) => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage([w, h]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 }); return Buffer.from(await d.save()); };
const tab = { id: 'tab', name: 'Tabs 9x11', size: 'Custom', customW: 9, customH: 11 };

test('inserts with tab labels become one tab sheet per label', async () => {
  const r = await ticket.preparePdf(await pdfOf(6), { mixed: { inserts: [{ after: 2, catalogId: 'tab', labels: 'Intro, Prices, Terms', tabCuts: 5 }] } }, { ppd, catalog: [tab] });
  assert.equal(r.info.tabs, 3);
  assert.equal(r.sides, 9);
});

test('auto bleed + step & repeat: business cards without bleed still lay out', async () => {
  const r = await ticket.preparePdf(await pdfOf(1, 252, 144), { media: { size: 'Letter' }, layout: { mode: 'repeat', autoBleed: 'mirror', autoBleedIn: 0.125 } }, { ppd, catalog: [] });
  assert.ok(r.info.perSheet >= 8, `per sheet ${r.info.perSheet}`);
  assert.ok(r.info.cutGuide && r.info.cutGuide.length >= 4);
});

test('front/back shift is applied without changing page count or size', async () => {
  const shifts = { default: { fx: 0, fy: 0, bx: 1, by: -0.5 } };
  const r = await ticket.preparePdf(await pdfOf(4), { sides: 'two' }, { ppd, catalog: [], shifts });
  const d = await PDFDocument.load(r.pdf);
  assert.equal(d.getPageCount(), 4);
  assert.equal(Math.round(d.getPage(1).getWidth()), 612);
});

test('booklet with creep', async () => {
  const r = await ticket.preparePdf(await pdfOf(12, 396, 612), { media: { size: 'Letter' }, sides: 'two', layout: { mode: 'booklet', creepIn: 0.02 } }, { ppd, catalog: [] });
  assert.equal(r.info.creepIn, 0.02);
});
