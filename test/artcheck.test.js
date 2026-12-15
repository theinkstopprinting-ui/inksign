const test = require('node:test');
const assert = require('node:assert');
const { PDFDocument, rgb } = require('pdf-lib');
const { checkItems, _cache } = require('../electron/lib/artCheck');

async function pdf(wIn, hIn) {
  const d = await PDFDocument.create();
  d.addPage([wIn * 72, hIn * 72]).drawRectangle({ x: 0, y: 0, width: 20, height: 20, color: rgb(1, 0, 0) });
  return Buffer.from(await d.save());
}

test('Today: each item\'s artwork is checked for its machine, and checked once', async () => {
  const files = { 'banner.pdf': await pdf(96, 36), 'card.pdf': await pdf(3.5, 2), 'logo.png': Buffer.from('not a png') };
  let downloads = 0;
  const download = async (f) => { downloads++; return { name: f.name, buf: files[f.name] }; };
  const r = await checkItems([
    { key: 'a', files: [{ url: '/f/1', name: 'banner.pdf' }], widthIn: 96, heightIn: 36, target: 'wide' },
    { key: 'b', files: [{ url: '/f/2', name: 'card.pdf' }], widthIn: 3.5, heightIn: 2, target: 'press' },
    { key: 'c', files: [], widthIn: 10, heightIn: 10, target: 'wide' },
    { key: 'd', files: [{ url: '/f/3', name: 'logo.png' }], widthIn: 12, heightIn: 6, target: 'studio' },
    { key: 'e', files: [{ url: '/f/4', name: 'banner.pdf' }], widthIn: 48, heightIn: 48, target: 'wide' },
  ], { download });
  assert.strictEqual(r.a.level, 'ok');
  assert.strictEqual(r.b.level, 'warn');
  assert.match(r.b.notes.map((n) => n.text).join(' '), /no bleed/);
  assert.strictEqual(r.c.level, 'bad');
  assert.match(r.d.notes.map((n) => n.text).join(' '), /vector art/);
  assert.strictEqual(r.e.level, 'warn', 'a 96 × 36 file for a 48 × 48 item');
  assert.strictEqual(downloads, 4);
  // again: from the cache
  await checkItems([{ key: 'a', files: [{ url: '/f/1', name: 'banner.pdf' }], widthIn: 96, heightIn: 36, target: 'wide' }], { download });
  assert.strictEqual(downloads, 4);
  _cache.clear();
});
