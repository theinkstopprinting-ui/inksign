// Picture clean-up for customer logos (all on this PC, no AI needed):
//   • removeBackground — takes the plain background colour off from the edges inwards, so the white
//     inside letters and shapes stays (unlike "make white transparent")
//   • brandPalette — the main colours of a logo, biggest share first
//   • unsharp — sharpening used after enlarging a small picture
// Pure functions on RGBA pixel arrays, so they can be tested without a browser.

const idx = (x, y, w) => (y * w + x) * 4;
const dist2 = (d, i, c) => (d[i] - c[0]) ** 2 + (d[i + 1] - c[1]) ** 2 + (d[i + 2] - c[2]) ** 2;

/** The background colour: the most common colour around the picture's edge */
export function edgeColor(d, w, h) {
  const counts = new Map();
  const add = (x, y) => {
    const i = idx(x, y, w);
    if (d[i + 3] < 128) return;
    const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
    counts.set(k, (counts.get(k) || 0) + 1);
  };
  for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); }
  for (let y = 0; y < h; y++) { add(0, y); add(w - 1, y); }
  let best = -1, bk = 0;
  for (const [k, n] of counts) if (n > best) { best = n; bk = k; }
  if (best < 0) return null; // edge already transparent
  return [((bk >> 10) & 31) * 8 + 4, ((bk >> 5) & 31) * 8 + 4, (bk & 31) * 8 + 4];
}

/**
 * Remove the background that touches the edge. tolerance 0–100 (how different a colour may be and
 * still count as background). Edges are softened so the logo doesn't get a jagged white fringe.
 * Returns { data, removed (share of pixels), color }.
 */
export function removeBackground(src, w, h, { tolerance = 18, color = null, everywhere = false } = {}) {
  const d = new Uint8ClampedArray(src);
  const bg = color || edgeColor(d, w, h);
  if (!bg) return { data: d, removed: 0, color: null };
  const t = (tolerance / 100) * 441; // 441 = largest RGB distance
  const t2 = t * t, soft2 = (t * 1.8) ** 2;
  const isBg = new Uint8Array(w * h);
  if (everywhere) {
    for (let p = 0; p < w * h; p++) if (d[p * 4 + 3] < 8 || dist2(d, p * 4, bg) <= t2) isBg[p] = 1;
  } else {
    // flood fill from every edge pixel
    const stack = [];
    const push = (x, y) => { const p = y * w + x; if (!isBg[p] && (d[p * 4 + 3] < 8 || dist2(d, p * 4, bg) <= t2)) { isBg[p] = 1; stack.push(p); } };
    for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
    for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w;
      if (x > 0) push(x - 1, y);
      if (x < w - 1) push(x + 1, y);
      if (y > 0) push(x, y - 1);
      if (y < h - 1) push(x, y + 1);
    }
  }
  let removed = 0;
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    if (isBg[p]) { d[i + 3] = 0; removed++; continue; }
    // edge pixel next to the background: fade it by how close it is to the background colour,
    // and take the background colour out of it (no light halo)
    const x = p % w, y = (p - x) / w;
    const near = (x > 0 && isBg[p - 1]) || (x < w - 1 && isBg[p + 1]) || (y > 0 && isBg[p - w]) || (y < h - 1 && isBg[p + w]);
    if (!near) continue;
    const e = dist2(d, i, bg);
    if (e >= soft2) continue;
    const a = Math.max(0.15, Math.min(1, (Math.sqrt(e) - t) / (Math.sqrt(soft2) - t)));
    for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, Math.round((d[i + c] - bg[c] * (1 - a)) / a)));
    d[i + 3] = Math.round(d[i + 3] * a);
  }
  return { data: d, removed: removed / (w * h), color: bg };
}

/**
 * The main colours of a picture (k-means, started from evenly spread picks so the answer doesn't
 * change between runs). Transparent pixels are skipped; so is the background if asked.
 * Returns [{ hex, rgb, share }], biggest share first, near-duplicates merged.
 */
export function brandPalette(d, w, h, { k = 6, skip = null, skipTol = 12 } = {}) {
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 40000)));
  const pts = [];
  const st2 = ((skipTol / 100) * 441) ** 2;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = idx(x, y, w);
    if (d[i + 3] < 200) continue;
    if (skip && dist2(d, i, skip) < st2) continue;
    pts.push([d[i], d[i + 1], d[i + 2]]);
  }
  if (!pts.length) return [];
  // start: the most different colours, greedily (k-means++ without randomness)
  const cent = [pts[Math.floor(pts.length / 2)]];
  while (cent.length < Math.min(k, pts.length)) {
    let far = null, fd = -1;
    for (let j = 0; j < pts.length; j += Math.max(1, Math.floor(pts.length / 4000))) {
      const p = pts[j];
      let m = Infinity;
      for (const c of cent) m = Math.min(m, (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2);
      if (m > fd) { fd = m; far = p; }
    }
    if (fd < 100) break; // nothing really different left
    cent.push(far);
  }
  const lab = new Int32Array(pts.length);
  for (let it = 0; it < 12; it++) {
    const sum = cent.map(() => [0, 0, 0, 0]);
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j];
      let b = 0, bd = Infinity;
      for (let c = 0; c < cent.length; c++) { const q = cent[c]; const e = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (e < bd) { bd = e; b = c; } }
      lab[j] = b; const s = sum[b]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    }
    for (let c = 0; c < cent.length; c++) if (sum[c][3]) cent[c] = [sum[c][0] / sum[c][3], sum[c][1] / sum[c][3], sum[c][2] / sum[c][3]];
  }
  const counts = cent.map(() => 0);
  for (let j = 0; j < pts.length; j++) counts[lab[j]]++;
  let out = cent.map((c, i) => ({ rgb: c.map(Math.round), share: counts[i] / pts.length })).filter((x) => x.share > 0.01);
  // merge near-identical ones (anti-aliasing makes in-between shades)
  out.sort((a, b) => b.share - a.share);
  const merged = [];
  for (const c of out) {
    const m = merged.find((x) => (x.rgb[0] - c.rgb[0]) ** 2 + (x.rgb[1] - c.rgb[1]) ** 2 + (x.rgb[2] - c.rgb[2]) ** 2 < 900);
    if (m) m.share += c.share; else merged.push({ ...c });
  }
  return merged.map((c) => ({ ...c, hex: `#${c.rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}` }));
}

/** Nearest colour in a list of { hex, name } */
export function nearest(hex, list) {
  const v = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = v(hex);
  let best = null, bd = Infinity;
  for (const c of list) {
    const b = v(c.hex);
    // weighted RGB distance — close enough to how different two colours look for picking vinyl
    const r = (a[0] + b[0]) / 2;
    const e = (2 + r / 256) * (a[0] - b[0]) ** 2 + 4 * (a[1] - b[1]) ** 2 + (2 + (255 - r) / 256) * (a[2] - b[2]) ** 2;
    if (e < bd) { bd = e; best = c; }
  }
  return best ? { ...best, delta: Math.round(Math.sqrt(bd) / 3) } : null;
}

/** Unsharp mask (3×3 blur), amount 0–2. Alpha is left alone. */
export function unsharp(src, w, h, amount = 0.6) {
  const d = new Uint8ClampedArray(src);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = idx(x, y, w);
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += src[idx(x + dx, y + dy, w) + c];
      d[i + c] = src[i + c] + amount * (src[i + c] - s / 9);
    }
  }
  return d;
}
