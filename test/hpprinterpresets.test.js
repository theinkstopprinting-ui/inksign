const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../electron/lib/hpStatus');
const M = require('../electron/lib/hpMedia');

// trimmed from the shop's Latex 335 (10.1.1.23), 15 Dec 2026
const CAP = `<mhcap2:MediaHandlingCap><mhcap2:InputTrayCap><mhcap:MediaKeySupport access="readOnly"><dd:MediaKey>100100</dd:MediaKey><dd:MediaKey>200101</dd:MediaKey><dd:MediaKey>D7B2AE49BCD6F7D340EAA6BAFF3FDF8A</dd:MediaKey><dd:MediaKey>D8F7436BA94061043FE6CF26B94B6156</dd:MediaKey><dd:MediaKey>150100</dd:MediaKey></mhcap:MediaKeySupport><mhcap:MediaTypeSupport access="readOnly"><dd:MediaType>Generic PVC Banner</dd:MediaType><dd:MediaType>Generic Coated Paper</dd:MediaType><dd:MediaType>Briteline IM2201</dd:MediaType><dd:MediaType>ink stop gloss paper</dd:MediaType><dd:MediaType>Generic Self-Adhesive Vinyl</dd:MediaType></mhcap:MediaTypeSupport></mhcap2:InputTrayCap></mhcap2:MediaHandlingCap>`;

test('presets made on the printer show up in InkSign', () => {
  const list = S.parseMediaList(CAP);
  assert.strictEqual(list.length, 5);
  assert.deepStrictEqual(list[3], { id: 'D8F7436BA94061043FE6CF26B94B6156', name: 'ink stop gloss paper' });

  M.init({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'hpm-')) });
  const host = '10.9.9.9';
  assert.ok(!M.listMedia(host).some((m) => m.id === 'D8F7436BA94061043FE6CF26B94B6156'));
  M.setPrinterMedia(host, list);
  const all = M.listMedia(host);
  const mine = all.find((m) => m.id === 'D8F7436BA94061043FE6CF26B94B6156');
  assert.ok(mine && mine.custom && mine.fromPrinter);
  assert.strictEqual(mine.basedOn, 'HP Professional Gloss Photo Paper', 'gloss paper copies the photo paper modes');
  assert.ok(mine.modes.length > 10);
  assert.strictEqual(all[0].custom, true, 'shop presets listed first');
  assert.ok(all.some((m) => m.id === '150100'), 'HP presets still listed');
  assert.strictEqual(M.parentFor('3M IJ180 cast wrap'), '150100');
  assert.strictEqual(M.parentFor('Mesh banner 8oz'), '100200');
  assert.strictEqual(M.parentFor('Sihl Window Perf'), '150203');
  // the HP driver offers it in the media list
  const opts = require('../electron/drivers/hpLatex').fieldOptions('hpMedia', { host });
  assert.ok(opts.some((o) => o.label === 'ink stop gloss paper (made on the printer)'));
});
