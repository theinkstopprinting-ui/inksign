// Press: product templates, price lists, Xerox quote, photo enhance
import test from 'node:test';
import assert from 'node:assert';
import { DEFAULT_PRODUCTS, listPrice, parsePrices, pricesText, xeroxQuote } from '../src/lib/pressProducts.js';
import { enhancePixels } from '../src/lib/enhance.js';

test('price lists', () => {
  assert.deepStrictEqual(parsePrices('250=45, 500 = $60; 1000:85'), { 250: 45, 500: 60, 1000: 85 });
  assert.strictEqual(pricesText({ 500: 60, 250: 45 }), '250=45, 500=60');
  const p = { prices: { 250: 45, 500: 60 } };
  assert.deepStrictEqual(listPrice(p, 500), { price: 60, exact: true });
  assert.deepStrictEqual(listPrice(p, 750), { price: 90, exact: false, from: 500 });
  assert.deepStrictEqual(listPrice(p, 100), { price: 45, exact: false, from: 250 }, 'never below the smallest tier');
  assert.strictEqual(listPrice({ prices: {} }, 100), null);
  assert.ok(DEFAULT_PRODUCTS.every((x) => x.id && x.w > 0 && x.h > 0 && x.mode));
});

test('Xerox quote: paper, clicks (12x18 counts double), finishing, markup, minimum', () => {
  const rates = { color: 0.06, bw: 0.01, largeDouble: true, markupPct: 100, setupFee: 5, minimum: 20, cutPerSheet: 0.05 };
  const q = xeroxQuote({ sheets: 50, sheetW: 12, sheetH: 18, sides: 2, color: 'color', paperCostPerSheet: 0.2, cut: true }, rates);
  assert.strictEqual(q.clicks, 200);
  assert.deepStrictEqual(q.lines.map((l) => l.amount), [10, 12, 2.5]);
  assert.strictEqual(q.cost, 24.5);
  assert.strictEqual(q.price, 54);
  const small = xeroxQuote({ sheets: 10, sheetW: 8.5, sheetH: 11, sides: 1, color: 'gray', paperCostPerSheet: 0.01 }, rates);
  assert.strictEqual(small.clicks, 10);
  assert.strictEqual(small.price, 20, 'minimum price');
});

test('photo enhance stretches a flat, gray-cast picture', () => {
  const w = 20, h = 20;
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = 80 + (i % w) * 4; d.set([v + 10, v, v - 10, 255], i * 4); }
  enhancePixels(d, w, h, { sharpen: 0 });
  let mn = 255, mx = 0;
  for (let i = 0; i < w * h; i++) { mn = Math.min(mn, d[i * 4 + 1]); mx = Math.max(mx, d[i * 4 + 1]); }
  assert.ok(mn < 20 && mx > 235, `levels stretched (${mn}–${mx})`);
});
