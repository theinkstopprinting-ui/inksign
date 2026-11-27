import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';
import { parseCsv } from '../src/lib/csv.js';
const require = createRequire(import.meta.url);
const { buildVdp, numberRows, fill } = require('../electron/lib/vdp.js');
const { PDFDocument } = require('pdf-lib');

test('CSV with quotes, commas and blank lines', () => {
  const r = parseCsv('Name,Title\r\n"Smith, Jo","Owner ""Boss"""\r\n\r\nLee,Tech\n');
  assert.deepStrictEqual(r.columns, ['Name', 'Title']);
  assert.deepStrictEqual(r.rows, [{ Name: 'Smith, Jo', Title: 'Owner "Boss"' }, { Name: 'Lee', Title: 'Tech' }]);
});

test('numbering and placeholders', () => {
  assert.deepStrictEqual(numberRows({ start: 8, end: 10, pad: 4 }).map((r) => r.Number), ['0008', '0009', '0010']);
  assert.strictEqual(fill('Ticket #{Number} — {Name}', { Number: '0042', Name: 'Jo' }), 'Ticket #0042 — Jo');
});

test('one page per row, at finished size plus bleed', async () => {
  const pdf = await buildVdp({ rows: numberRows({ start: 1, end: 25 }), fields: [{ text: 'No. {Number}', xIn: 1.75, yIn: 0.8, sizePt: 18, align: 'center', font: 'Helvetica Bold' }], widthIn: 3.5, heightIn: 2, bleedIn: 0.125 });
  const d = await PDFDocument.load(pdf);
  assert.strictEqual(d.getPageCount(), 25);
  assert.ok(Math.abs(d.getPage(0).getWidth() - 3.75 * 72) < 0.01);
});

test('mail merge: a QR code and a picture per record', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdp-img-'));
  // 2x2 red PNG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(path.join(dir, 'jo.png'), png);
  const rows = [{ Name: 'Jo', Url: 'https://example.com/jo', Pic: 'jo' }, { Name: 'Lee', Url: 'https://example.com/lee', Pic: 'nobody.png' }];
  const pdf = await buildVdp({
    rows, widthIn: 3.5, heightIn: 2, imageDir: dir,
    fields: [{ kind: 'qr', text: '{Url}', xIn: 2.3, yIn: 0.3, sizeIn: 1 }, { kind: 'image', text: '{Pic}', xIn: 0.2, yIn: 0.2, wIn: 1, hIn: 1 }, { text: '{Name}', xIn: 0.2, yIn: 1.5, sizePt: 12 }],
  });
  assert.deepStrictEqual(pdf.missingImages, ['nobody.png']);
  assert.strictEqual((await PDFDocument.load(pdf)).getPageCount(), 2);
  // a name that walks out of the folder is never read
  const out = await buildVdp({ rows: [{ Pic: '../../etc/passwd' }], widthIn: 1, heightIn: 1, imageDir: dir, fields: [{ kind: 'image', text: '{Pic}', xIn: 0, yIn: 0, wIn: 1, hIn: 1 }] });
  assert.deepStrictEqual(out.missingImages, ['../../etc/passwd']);
  fs.rmSync(dir, { recursive: true, force: true });
});
