// Roll nesting: packs pieces (by their bounding box) across the roll width to use the least roll
// length. Two packers — a skyline and a MaxRects packer that also fills holes left between bigger
// pieces — each run with several piece orders (and some shuffled ones, within a small time budget);
// the arrangement that ends soonest on the roll wins.
// pieces: [{id, w, h, noRotate?}] in mm, w = along roll (X), h = across roll (Y).
// Returns [{id, x, y, rotated}].
// (The same code as src/lib/nest.js, for the main process — keep them identical; a test checks.)

const ORDERS = [
  (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h),
  (a, b) => b.w * b.h - a.w * a.h,
  (a, b) => b.h - a.h || b.w - a.w,
  (a, b) => b.w - a.w || b.h - a.h,
  (a, b) => b.w + b.h - (a.w + a.h),
];

// the ways a piece may lie: as drawn, turned, or both (the search pins the biggest piece each way)
function orientations(p, allowRotate) {
  const up = { w: p.w, h: p.h, rotated: false }, turned = { w: p.h, h: p.w, rotated: true };
  if (!allowRotate || p.noRotate || Math.abs(p.w - p.h) <= 0.5) return [up];
  if (p.pin === 'up') return [up];
  if (p.pin === 'turned') return [turned];
  return [up, turned];
}

function skyline(order, W, gap, allowRotate) {
  let sky = [{ y: 0, len: W, x: 0 }];
  const out = [];
  for (const p of order) {
    const opts = orientations(p, allowRotate);
    let best = null;
    for (const o of opts) {
      const across = o.h + gap;
      if (o.h > W) continue;
      for (let i = 0; i < sky.length; i++) {
        const y = sky[i].y;
        if (y + o.h > W + 0.01) break;
        let x = 0, j = i, covered = 0;
        while (covered < across && j < sky.length) { x = Math.max(x, sky[j].x); covered += sky[j].len; j++; }
        if (covered < Math.min(across, W - y) - 0.01) continue;
        const score = x + o.w;
        if (!best || score < best.score - 0.01 || (Math.abs(score - best.score) < 0.01 && y < best.y)) best = { score, x, y, o };
      }
    }
    if (!best) {
      // too big for the roll either way: after everything (tiling splits it)
      const x = Math.max(0, ...sky.map((s) => s.x));
      out.push({ id: p.id, x, y: 0, rotated: false, w: p.w, h: p.h });
      sky = [{ y: 0, len: W, x: x + p.w + gap }];
      continue;
    }
    out.push({ id: p.id, x: best.x, y: best.y, rotated: best.o.rotated, w: best.o.w, h: best.o.h });
    const y0 = best.y, y1 = Math.min(W, best.y + best.o.h + gap), nx = best.x + best.o.w + gap;
    const next = [];
    for (const s of sky) {
      const s0 = s.y, s1 = s.y + s.len;
      if (s1 <= y0 || s0 >= y1) { next.push(s); continue; }
      if (s0 < y0) next.push({ y: s0, len: y0 - s0, x: s.x });
      if (s1 > y1) next.push({ y: y1, len: s1 - y1, x: s.x });
    }
    next.push({ y: y0, len: y1 - y0, x: nx });
    next.sort((a, b) => a.y - b.y);
    sky = next.reduce((acc, s) => {
      const last = acc[acc.length - 1];
      if (last && Math.abs(last.x - s.x) < 0.01 && Math.abs(last.y + last.len - s.y) < 0.01) last.len += s.len;
      else acc.push({ ...s });
      return acc;
    }, []);
  }
  return out;
}

// MaxRects (bottom-left): free rectangles of the roll; each piece goes where it ends soonest along the
// roll, holes between pieces stay usable. The roll is treated as W + gap wide so a piece can touch the
// far edge without a gap after it.
function maxRects(order, W, gap, allowRotate, fill = false) {
  const BIG = 1e9;
  let free = [{ x: 0, y: 0, w: BIG, h: W + gap }];
  const out = [];
  let end = 0;
  for (const p of order) {
    const opts = orientations(p, allowRotate);
    let best = null;
    for (const o of opts) {
      if (o.h > W + 0.01) continue;
      const fw = o.w + gap, fh = o.h + gap;
      for (const f of free) {
        if (f.w + 0.01 < fw || f.h + 0.01 < fh) continue;
        // fill: anything that doesn't make the job longer is as good as anything else — then left, then low
        const score = fill ? Math.max(end, f.x + o.w) : f.x + o.w;
        const better = !best || score < best.score - 0.01 || (Math.abs(score - best.score) < 0.01 && (fill ? f.x < best.x - 0.01 || (Math.abs(f.x - best.x) < 0.01 && f.y < best.y) : f.y < best.y));
        if (better) best = { score, x: f.x, y: f.y, o };
      }
    }
    if (!best) {
      out.push({ id: p.id, x: end, y: 0, rotated: false, w: p.w, h: p.h });
      end += p.w + gap;
      free = [{ x: end, y: 0, w: BIG, h: W + gap }];
      continue;
    }
    const r = { x: best.x, y: best.y, w: best.o.w + gap, h: best.o.h + gap };
    out.push({ id: p.id, x: best.x, y: best.y, rotated: best.o.rotated, w: best.o.w, h: best.o.h });
    end = Math.max(end, best.x + best.o.w + gap);
    // split every free rectangle the piece overlaps into the parts left over
    const next = [];
    for (const f of free) {
      if (r.x >= f.x + f.w || r.x + r.w <= f.x || r.y >= f.y + f.h || r.y + r.h <= f.y) { next.push(f); continue; }
      if (r.x > f.x) next.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h });
      if (r.x + r.w < f.x + f.w) next.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - (r.x + r.w), h: f.h });
      if (r.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y });
      if (r.y + r.h < f.y + f.h) next.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - (r.y + r.h) });
    }
    // drop rectangles inside others, and slivers nothing can use
    const minSide = Math.min(...order.map((q) => Math.min(q.w, q.h)));
    free = next.filter((a, i) => a.w >= minSide && a.h >= minSide
      && !next.some((b, j) => j !== i && b.x <= a.x && b.y <= a.y && b.x + b.w >= a.x + a.w && b.y + b.h >= a.y + a.h && (j < i || b.w * b.h > a.w * a.h)));
  }
  return out;
}

const PACKERS = [maxRects, (o, W, g, r) => maxRects(o, W, g, r, true), skyline];

const lengthOf = (placed) => placed.reduce((m, q) => Math.max(m, q.x + q.w), 0);

// small, repeatable shuffles (same answer every time for the same pieces)
function shuffled(list, seed) {
  const a = list.slice();
  let s = seed * 9301 + 49297;
  for (let i = a.length - 1; i > 0; i--) { s = (s * 9301 + 49297) % 233280; const j = Math.floor((s / 233280) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function nest(pieces, rollWidth, { gap = 6, allowRotate = true, budgetMs = 2000 } = {}) {
  if (!pieces.length) return [];
  const t0 = Date.now();
  let best = null;
  const tryOrder = (order) => {
    for (const run of PACKERS) {
      const placed = run(order, rollWidth, gap, allowRotate);
      const len = lengthOf(placed);
      const turns = placed.filter((q) => q.rotated).length;
      if (!best || len < best.len - 0.01 || (Math.abs(len - best.len) < 0.01 && turns < best.turns)) best = { placed, len, turns };
    }
  };
  for (const cmp of ORDERS) {
    const order = [...pieces].sort(cmp);
    tryOrder(order);
    // greedy packers turn the first big piece whichever way is shortest right now — try it both ways
    for (const pin of ['up', 'turned']) {
      tryOrder(order.map((p, i) => (i === 0 ? { ...p, pin } : p)));
      tryOrder(order.map((p) => ({ ...p, pin }))); // everything the same way round
    }
  }
  // some shuffled orders too (a fixed number, so the same pieces always nest the same way)
  const tries = pieces.length <= 30 ? 60 : pieces.length <= 80 ? 20 : 0;
  if (pieces.length > 2) {
    const base = [...pieces].sort(ORDERS[0]);
    for (let k = 1; k <= tries && Date.now() - t0 < budgetMs; k++) tryOrder(shuffled(base, k));
  }
  return best.placed.map(({ id, x, y, rotated }) => ({ id, x, y, rotated }));
}

/** How far along the roll the placed pieces reach (mm) */
function rollLength(pieces, placed) {
  const byId = new Map(pieces.map((p) => [p.id, p]));
  return placed.reduce((m, q) => { const p = byId.get(q.id); return Math.max(m, q.x + (q.rotated ? p.h : p.w)); }, 0);
}

module.exports = { nest, rollLength };
