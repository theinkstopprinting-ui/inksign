// One-click photo enhance for Xerox jobs (Fiery "Image Enhance" style): auto levels, a little
// vibrance and a light sharpen. Works on PNG / JPG in the browser canvas.

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Enhance RGBA pixels in place. opts: { levels, vibrance (0..1), sharpen (0..1) } */
export function enhancePixels(data, w, h, { levels = true, vibrance = 0.25, sharpen = 0.4 } = {}) {
  const n = w * h;
  if (levels) {
    // per-channel black / white points at 0.3 % / 99.7 %, blended half way with the shared points so a
    // real color (a sunset) isn't neutralised but a scan's cast and grey shadows are
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (let i = 0; i < n; i++) { const o = i * 4; if (data[o + 3] < 8) continue; hist[0][data[o]]++; hist[1][data[o + 1]]++; hist[2][data[o + 2]]++; }
    const total = hist[0].reduce((s, v) => s + v, 0) || 1;
    const pt = (hh, q) => { let s = 0; for (let v = 0; v < 256; v++) { s += hh[v]; if (s >= q * total) return v; } return 255; };
    const lo = hist.map((hh) => pt(hh, 0.003)), hi = hist.map((hh) => pt(hh, 0.997));
    const gLo = Math.min(...lo), gHi = Math.max(...hi);
    const luts = [0, 1, 2].map((c) => {
      const l = (lo[c] + gLo) / 2, u = Math.max(l + 16, (hi[c] + gHi) / 2);
      const lut = new Uint8ClampedArray(256);
      for (let v = 0; v < 256; v++) lut[v] = clamp(Math.round(((v - l) / (u - l)) * 255));
      return lut;
    });
    for (let i = 0; i < n; i++) { const o = i * 4; data[o] = luts[0][data[o]]; data[o + 1] = luts[1][data[o + 1]]; data[o + 2] = luts[2][data[o + 2]]; }
  }
  if (vibrance > 0) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const mx = Math.max(r, g, b), avg = (r + g + b) / 3;
      const sat = mx ? (mx - Math.min(r, g, b)) / mx : 0;
      const k = vibrance * (1 - sat); // dull colors gain more, skin and strong colors little
      data[o] = clamp(r + (r - avg) * k); data[o + 1] = clamp(g + (g - avg) * k); data[o + 2] = clamp(b + (b - avg) * k);
    }
  }
  if (sharpen > 0 && w > 2 && h > 2) {
    const src = new Uint8ClampedArray(data);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const o = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const blur = (src[o + c] * 4 + src[o - 4 + c] + src[o + 4 + c] + src[o - w * 4 + c] + src[o + w * 4 + c]) / 8;
          data[o + c] = clamp(src[o + c] + (src[o + c] - blur) * sharpen * 2);
        }
      }
    }
  }
  return data;
}

/** { ext: 'png'|'jpg', base64 } → enhanced copy (same type). */
export async function enhanceImage(src, opts) {
  const url = `data:image/${src.ext === 'png' ? 'png' : 'jpeg'};base64,${src.base64}`;
  const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('Could not read the picture')); i.src = url; });
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height);
  enhancePixels(d.data, c.width, c.height, opts);
  g.putImageData(d, 0, 0);
  const out = c.toDataURL(src.ext === 'png' ? 'image/png' : 'image/jpeg', 0.95);
  return { ...src, base64: out.split(',')[1], enhanced: true };
}
