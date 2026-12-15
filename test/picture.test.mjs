import test from 'node:test';
import assert from 'node:assert/strict';
import { removeBackground, brandPalette, nearest, edgeColor } from '../src/lib/picture.js';

// a 40×40 white picture with a red ring (white inside the ring) and a blue square
function logo() {
  const w = 40, h = 40, d = new Uint8ClampedArray(w * h * 4).fill(255);
  const set = (x, y, c) => { const i = (y * w + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = Math.hypot(x - 14, y - 14);
    if (r > 6 && r < 10) set(x, y, [200, 16, 46]);
    if (x >= 28 && x < 36 && y >= 28 && y < 36) set(x, y, [0, 85, 165]);
  }
  return { d, w, h };
}

test('logo clean-up keeps the white inside shapes; everywhere takes it too', () => {
  const { d, w, h } = logo();
  assert.deepEqual(edgeColor(d, w, h).map((v) => v > 240), [true, true, true]);
  const a = (r, x, y) => r.data[(y * w + x) * 4 + 3];
  const r = removeBackground(d, w, h);
  assert.equal(a(r, 0, 0), 0, 'outside is see-through');
  assert.equal(a(r, 14, 14), 255, 'white inside the ring stays');
  assert.equal(a(r, 31, 31), 255, 'the logo stays');
  const all = removeBackground(d, w, h, { everywhere: true });
  assert.equal(a(all, 14, 14), 0);
  assert.ok(r.removed > 0.6 && r.removed < 0.95);
});

test('brand colours: the logo colours, background left out, matched to vinyl', () => {
  const { d, w, h } = logo();
  const p = brandPalette(d, w, h, { skip: [255, 255, 255] });
  assert.equal(p.length, 2);
  assert.equal(p[0].hex, '#c8102e', 'the ring is the biggest colour');
  assert.equal(p[1].hex, '#0055a5');
  const v = nearest(p[0].hex, [{ hex: '#c8102e', name: 'Red' }, { hex: '#0055a5', name: 'Blue' }]);
  assert.equal(v.name, 'Red');
  assert.equal(v.delta, 0);
});
