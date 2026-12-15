import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeFromPaths } from '../src/lib/doc.js';
import { rectangle } from '../src/lib/shapes.js';
import { preflightDoc, cutChecks } from '../src/lib/docPreflight.js';

const sq = (x, y, s) => rectangle(s, s).map((p) => p.map((q) => ({ x: q.x + x, y: q.y + y })));

test('cut file checker: open lines, doubled lines, specks', () => {
  const box = shapeFromPaths(sq(10, 10, 50), { name: 'Box' });
  const copy = shapeFromPaths(sq(10, 10, 50), { name: 'Box copy' });
  const open = shapeFromPaths([[{ x: 100, y: 10 }, { x: 150, y: 10 }, { x: 150, y: 60 }]], { name: 'Line' });
  const speck = shapeFromPaths(sq(200, 10, 1), { name: 'Dot' });
  const rows = cutChecks([box, copy, open, speck], 'cut');
  const t = rows.map((r) => r.text).join('\n');
  assert.match(t, /1 cut line is not closed \(Line\)/);
  assert.match(t, /1 cut line is on top of another/);
  assert.match(t, /1 piece is smaller than 2 mm/);
  const clean = cutChecks([box], 'cut');
  assert.equal(clean[0].level, 'ok');
  // in the full preflight, print & cut only checks the cut lines
  const doc = { page: { w: 600, h: 300 }, objects: [box, { ...open, cut: true }] };
  const pf = preflightDoc(doc, { purpose: 'printcut' }).map((r) => r.text).join('\n');
  assert.match(pf, /not closed/);
  assert.doesNotMatch(pf, /on top of another/);
});
