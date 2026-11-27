const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { checkFonts, closest, fontsInEps } = require('../electron/lib/pdfFonts');

const installed = [{ name: 'Arial' }, { name: 'Arial Bold' }, { name: 'Impact' }, { name: 'Futura Std Bold' }, { name: 'Times New Roman' }];

test('a PDF with a standard (not embedded) font is flagged, with the closest installed font', async () => {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.HelveticaBold);
  d.addPage([200, 200]).drawText('Hi', { font: f, x: 10, y: 10 });
  const r = await checkFonts(Buffer.from(await d.save()), 'pdf', installed);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Helvetica-Bold');
  assert.equal(r[0].embedded, false);
  assert.equal(r[0].installed, false);
});

test('closest font: same family wins, styles break ties', () => {
  assert.equal(closest('ABCDEF+Arial-BoldMT', installed), 'Arial Bold');
  assert.equal(closest('FuturaStd-Bold', installed), 'Futura Std Bold');
  assert.equal(closest('Zzzyx-Regular', installed), null);
});

test('EPS: fonts named and fonts carried inside', () => {
  const eps = '%!PS-Adobe-3.0 EPSF-3.0\n%%DocumentNeededResources: font Impact\n%%+ font Gotham-Black\n%%BeginResource: font Gotham-Black\n...\n/Impact findfont 12 scalefont\n';
  const r = fontsInEps(eps);
  assert.deepEqual(r.map((x) => x.name).sort(), ['Gotham-Black', 'Impact']);
  assert.equal(r.find((x) => x.name === 'Gotham-Black').embedded, true);
});
