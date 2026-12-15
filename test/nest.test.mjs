// Roll nesting: never overlaps, stays on the roll, never longer than the old single-pass packer,
// and the main-process copy gives the same answer.
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { nest, rollLength } from '../src/lib/nest.js';

const require = createRequire(import.meta.url);
const cjs = require('../electron/lib/nest.js');

// the packer InkSign used before 1.19 (skyline, one order), to compare against
function oldNest(pieces, W, gap = 6) {
  let sky = [{ y: 0, len: W, x: 0 }];
  const out = [];
  for (const p of [...pieces].sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h))) {
    const opts = [{ w: p.w, h: p.h, r: false }];
    if (Math.abs(p.w - p.h) > 0.5) opts.push({ w: p.h, h: p.w, r: true });
    let best = null;
    for (const o of opts) {
      if (o.h > W) continue;
      for (let i = 0; i < sky.length; i++) {
        const y = sky[i].y;
        if (y + o.h > W + 0.01) break;
        let x = 0, j = i, cov = 0;
        while (cov < o.h + gap && j < sky.length) { x = Math.max(x, sky[j].x); cov += sky[j].len; j++; }
        if (cov < Math.min(o.h + gap, W - y) - 0.01) continue;
        if (!best || x + o.w < best.s - 0.01) best = { s: x + o.w, x, y, o };
      }
    }
    out.push({ id: p.id, x: best.x, y: best.y, rotated: best.o.r });
    const y0 = best.y, y1 = Math.min(W, best.y + best.o.h + gap), nx = best.x + best.o.w + gap;
    const next = [];
    for (const s of sky) { const s0 = s.y, s1 = s.y + s.len; if (s1 <= y0 || s0 >= y1) { next.push(s); continue; } if (s0 < y0) next.push({ y: s0, len: y0 - s0, x: s.x }); if (s1 > y1) next.push({ y: y1, len: s1 - y1, x: s.x }); }
    next.push({ y: y0, len: y1 - y0, x: nx });
    sky = next.sort((a, b) => a.y - b.y);
  }
  return out;
}

function rand(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; }
function pieceSet(seed, n) {
  const r = rand(seed);
  return Array.from({ length: n }, (_, i) => ({ id: `p${i}`, w: Math.round(50 + r() * 600), h: Math.round(50 + r() * 500) }));
}

function checkLayout(pieces, placed, W, gap) {
  assert.strictEqual(placed.length, pieces.length);
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const rects = placed.map((q) => { const p = byId.get(q.id); const w = q.rotated ? p.h : p.w, h = q.rotated ? p.w : p.h; return { x: q.x, y: q.y, w, h }; });
  for (const a of rects) assert.ok(a.y >= -0.01 && a.y + a.h <= W + 0.01 && a.x >= -0.01, 'on the roll');
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    const apart = a.x + a.w + gap <= b.x + 0.01 || b.x + b.w + gap <= a.x + 0.01 || a.y + a.h + gap <= b.y + 0.01 || b.y + b.h + gap <= a.y + 0.01;
    assert.ok(apart, `pieces ${i} and ${j} overlap or are closer than the gap`);
  }
}

test('nesting: no overlaps, never longer than before, usually shorter', () => {
  const W = 1371; // 54" roll in mm
  let saved = 0, total = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const pieces = pieceSet(seed, 6 + (seed % 20));
    const placed = nest(pieces, W, { gap: 6 });
    checkLayout(pieces, placed, W, 6);
    const now = rollLength(pieces, placed);
    const before = rollLength(pieces, oldNest(pieces, W));
    assert.ok(now <= before + 0.01, `seed ${seed}: ${now} > ${before}`);
    saved += before - now; total += before;
  }
  assert.ok(saved / total > 0.02, `saves media overall (${((saved / total) * 100).toFixed(1)}%)`);
});

test('nesting: holes get used — small pieces go beside a big one', () => {
  const pieces = [{ id: 'big', w: 1000, h: 900 }, ...Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, w: 300, h: 200 }))];
  const placed = nest(pieces, 1371, { gap: 6 });
  checkLayout(pieces, placed, 1371, 6);
  assert.ok(rollLength(pieces, placed) <= 1000 + 0.01, 'all fit within the big piece\'s length');
});

test('nesting: the main-process copy gives the same layout', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const pieces = pieceSet(seed, 12);
    assert.deepStrictEqual(cjs.nest(pieces, 1371, { gap: 6, budgetMs: 1e6 }), nest(pieces, 1371, { gap: 6, budgetMs: 1e6 }));
  }
});
