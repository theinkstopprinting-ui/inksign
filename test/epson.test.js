const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');

test.after(() => { try { require('../electron/lib/ghostscript').shutdown(); } catch { /* not started */ } });

// PNG width / height from its header
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });

async function testPdf({ wIn, hIn, rotate = 0 }) {
  const doc = await PDFDocument.create();
  const p = doc.addPage([wIn * 72, hIn * 72]);
  // a red bar across the top of the page as drawn, blue down the left side
  p.drawRectangle({ x: 0, y: hIn * 72 - 36, width: wIn * 72, height: 36, color: rgb(1, 0, 0) });
  p.drawRectangle({ x: 0, y: 0, width: 36, height: hIn * 72, color: rgb(0, 0, 1) });
  if (rotate) p.setRotation({ type: 'degrees', angle: rotate });
  return Buffer.from(await doc.save());
}

test('epson: band boxes cover the page as shown, for every page rotation', () => {
  const { bandBox } = require('../electron/lib/epsonPrint');
  const box = { x: 10, y: 20, width: 720, height: 432 }; // 10" × 6" in points
  // top inch of the page as shown
  assert.deepStrictEqual(bandBox(box, 0, 0, 1, 1), [10, 20 + 432 - 72, 730, 452]);
  assert.deepStrictEqual(bandBox(box, 180, 0, 1, 1), [10, 20, 730, 92]);
  assert.deepStrictEqual(bandBox(box, 90, 0, 1, 1), [10, 20, 82, 452]);
  assert.deepStrictEqual(bandBox(box, 270, 0, 1, 1), [658, 20, 730, 452]);
  // UserUnit 2: an inch is 36 page units
  assert.deepStrictEqual(bandBox(box, 0, 1, 2, 2), [10, 20 + 432 - 72, 730, 20 + 432 - 36]);
});

test('epson: pages render to bands that join up exactly, rotated pages turned as shown', async () => {
  const E = require('../electron/lib/epsonPrint');
  const pdf = await testPdf({ wIn: 10, hIn: 6 });
  const sizes = await E.pageSizes(pdf);
  assert.deepStrictEqual(sizes.map((s) => [s.wIn, s.hIn]), [[10, 6]]);
  const r = await E.renderBands(pdf, { dpi: 72 });
  try {
    const [pg] = r.pages;
    assert.strictEqual(pg.wIn, 10);
    let y = 0, rows = 0;
    for (const b of pg.bands) {
      assert.ok(Math.abs(b.yIn - y) < 1e-9, 'bands start where the last one ended');
      y = b.yIn + b.hIn;
      const s = pngSize(fs.readFileSync(b.file));
      assert.strictEqual(s.w, 720);
      assert.strictEqual(s.h, Math.round(b.hIn * 72));
      rows += s.h;
    }
    assert.strictEqual(rows, 432);
    assert.ok(Math.abs(y - 6) < 1e-9);
  } finally { r.cleanup(); }

  // the same page stored sideways with /Rotate 90 shows (and prints) 6" wide × 10" long
  const turned = await testPdf({ wIn: 10, hIn: 6, rotate: 90 });
  const s2 = await E.pageSizes(turned);
  assert.deepStrictEqual(s2.map((s) => [s.wIn, s.hIn]), [[6, 10]]);
  const r2 = await E.renderBands(turned, { dpi: 36 });
  try {
    const total = r2.pages[0].bands.reduce((n, b) => n + pngSize(fs.readFileSync(b.file)).h, 0);
    assert.strictEqual(pngSize(fs.readFileSync(r2.pages[0].bands[0].file)).w, 216);
    assert.strictEqual(total, 360);
  } finally { r2.cleanup(); }
});

test('epson: long prints are split into several bands', async () => {
  const E = require('../electron/lib/epsonPrint');
  const pdf = await testPdf({ wIn: 24, hIn: 120 }); // 24" × 10 ft
  const r = await E.renderBands(pdf, { dpi: 120 }); // 2880 px wide → ~8300 rows per band
  try {
    const bands = r.pages[0].bands;
    assert.ok(bands.length >= 2, `expected several bands, got ${bands.length}`);
    const rows = bands.reduce((n, b) => n + pngSize(fs.readFileSync(b.file)).h, 0);
    assert.strictEqual(rows, 120 * 120);
  } finally { r.cleanup(); }
});

test('epson: the job handed to Windows has every page at its real size', async () => {
  const E = require('../electron/lib/epsonPrint');
  const pdf = await testPdf({ wIn: 10, hIn: 6 });
  const r = await E.printPdf(pdf, { queue: 'EPSON SC-T2100 Series', dpi: 72, jobName: 'Sign "A"', toFile: 'C:\\x.prn', dryRun: true });
  assert.strictEqual(r.manifest.printer, 'EPSON SC-T2100 Series');
  assert.strictEqual(r.manifest.toFile, 'C:\\x.prn');
  assert.deepStrictEqual([r.manifest.pages[0].wIn, r.manifest.pages[0].hIn], [10, 6]);
  // the Windows script is plain ASCII (Windows PowerShell reads BOM-less files as the ANSI code page)
  assert.ok(![...E.PRINT_PS1].some((c) => c.charCodeAt(0) > 127));
  await assert.rejects(E.printPdf(pdf, { dpi: 72 }), /Windows printer/);
});

test('epson: driver, presets and settings buttons', async () => {
  const drivers = require('../electron/drivers');
  const cat = drivers.catalog();
  const d = cat.drivers.find((x) => x.id === 'epson');
  assert.ok(d, 'epson driver listed');
  assert.deepStrictEqual(d.actions.map((a) => a.id), ['findIp', 'prefs', 'capture']);
  for (const id of ['epson-sc-t2170', 'epson-sc-f570']) assert.strictEqual(drivers.presets.byId(id).driver, 'epson');
  const ep = drivers.get('epson');
  assert.deepStrictEqual(ep.missing({}), ['Epson\'s Windows printer']);
  assert.strictEqual((await ep.checkStatus({})).state, 'setup');
  await assert.rejects(drivers.action('epson', 'findIp', {}), /Windows printer first/);
  await assert.rejects(drivers.action('epson', 'nope', { queue: 'x' }), /isn't available/);
  // too wide for the roll either way
  const doc = await PDFDocument.create(); doc.addPage([30 * 72, 30 * 72]);
  await assert.rejects(ep.printBytes({ queue: 'q', model: 'epson-sc-t2170', rollWidthIn: 24 }, Buffer.from(await doc.save())), /wider than the 24" roll/);
});

test('epson: the shop\'s SC-T2170 is added once to an existing setup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-'));
  fs.writeFileSync(path.join(dir, 'devices.json'), JSON.stringify([{ id: 'x1', name: 'Old cutter', presetId: 'generic-hpgl-cutter', driver: 'cutter', kind: 'cutter', config: {} }]));
  const store = require('../electron/store');
  store.init(dir);
  const eps = store.getDevices().filter((d) => d.presetId === 'epson-sc-t2170');
  assert.strictEqual(eps.length, 1);
  assert.strictEqual(eps[0].driver, 'epson');
  // removed by the user → not added back
  store.deleteDevice(eps[0].id);
  store.init(dir);
  assert.strictEqual(store.getDevices().filter((d) => d.presetId === 'epson-sc-t2170').length, 0);
});
