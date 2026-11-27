// Xerox colour tools on the print server (Fiery-style):
//   - spot colours: named Separation colours in a PDF (PANTONE 186 C…) print with the shop's own
//     CMYK for this Xerox, from the spot library — tuned with a swatch book of variations, picked
//     by eye or by the Nix (closest ΔE to the colour you want)
//   - gray & black: gray RGB as black toner only, rich black → pure K (crisp text) or 100 K → rich
//     black (deep solids)
//   - colour replace: one exact colour in the file → another CMYK
//   - calibration: a ramp chart of each toner, read with the Nix, gives curves per paper so 10 % steps
//     are even again as the Xerox drifts
// The gray / black / replace / curves work by a small PostScript setup at the top of the job.
const { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream, PDFRef, StandardFonts, rgb, cmyk } = require('pdf-lib');
const nix = require('../color/nixdata');

const norm = (s) => String(s || '').replace(/[\s_-]+/g, ' ').trim().toUpperCase();
const r3 = (v) => Math.round(Number(v) * 1000) / 1000;
const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

// ------------------------------------------------------------------ spots in a PDF
function visitAll(doc, fn) {
  const seen = new Set();
  const visit = (o) => {
    if (!o || seen.has(o)) return;
    if (o instanceof PDFRef) { visit(doc.context.lookup(o)); return; }
    seen.add(o);
    if (o instanceof PDFArray) { fn(o); for (let i = 0; i < o.size(); i++) visit(o.get(i)); }
    else if (o instanceof PDFDict) { for (const [, v] of o.entries()) visit(v); }
    else if (o instanceof PDFRawStream || (o && o.dict instanceof PDFDict)) visit(o.dict);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj);
}
const nameOf = (o) => (o instanceof PDFName ? o.decodeText() : null);

function sepInfo(doc, arr) {
  if (arr.size() < 4 || nameOf(arr.get(0)) !== 'Separation') return null;
  const name = nameOf(arr.get(1));
  if (!name || /^(All|None)$/.test(name)) return null;
  const alt = arr.get(2) instanceof PDFRef ? doc.context.lookup(arr.get(2)) : arr.get(2);
  let fn = arr.get(3);
  if (fn instanceof PDFRef) fn = doc.context.lookup(fn);
  const fd = fn instanceof PDFDict ? fn : fn?.dict;
  let cmykNow = null;
  if (nameOf(alt) === 'DeviceCMYK' && fd && fd.lookup(PDFName.of('FunctionType'))?.asNumber?.() === 2) {
    const c1 = fd.lookup(PDFName.of('C1'));
    if (c1 instanceof PDFArray && c1.size() === 4) cmykNow = [0, 1, 2, 3].map((i) => r3(c1.lookup(i).asNumber()));
  }
  return { name, cmyk: cmykNow };
}

/** Spot colour names used in the PDF, with the CMYK the file itself gives (when simple). */
async function findSpots(pdfBuf) {
  const doc = await PDFDocument.load(pdfBuf, { ignoreEncryption: true, updateMetadata: false });
  const found = new Map();
  visitAll(doc, (arr) => {
    const s = sepInfo(doc, arr);
    if (s && !found.has(norm(s.name))) found.set(norm(s.name), s);
    if (arr.size() >= 4 && nameOf(arr.get(0)) === 'DeviceN') {
      const names = arr.lookup(1);
      if (names instanceof PDFArray) for (let i = 0; i < names.size(); i++) {
        const n = nameOf(names.get(i));
        if (n && !/^(Cyan|Magenta|Yellow|Black|None|All)$/.test(n) && !found.has(norm(n))) found.set(norm(n), { name: n, cmyk: null, deviceN: true });
      }
    }
  });
  return [...found.values()];
}

/**
 * Swap each spot colour's alternate for the library's CMYK (in place on a loaded pdf-lib document).
 * library = [{ name, cmyk: [c, m, y, k] 0..1 }]. Returns the names replaced.
 */
function applySpots(doc, library = []) {
  if (!library.length) return [];
  const lib = new Map(library.filter((s) => s && s.name && Array.isArray(s.cmyk)).map((s) => [norm(s.name), s.cmyk.map(clamp01)]));
  const done = new Set();
  visitAll(doc, (arr) => {
    const s = sepInfo(doc, arr);
    if (!s) return;
    const want = lib.get(norm(s.name));
    if (!want) return;
    const fn = doc.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: want.map(r3), N: 1 });
    arr.set(2, PDFName.of('DeviceCMYK'));
    arr.set(3, doc.context.register(fn));
    done.add(s.name);
  });
  return [...done];
}

// ------------------------------------------------------------------ PostScript colour setup
const CURVE_X = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1];
function curveAt(pts, x) {
  if (!Array.isArray(pts) || pts.length !== CURVE_X.length) return x;
  let k = 0; while (k < CURVE_X.length - 2 && x > CURVE_X[k + 1]) k++;
  const t = (x - CURVE_X[k]) / (CURVE_X[k + 1] - CURVE_X[k]);
  return pts[k] + (pts[k + 1] - pts[k]) * Math.max(0, Math.min(1, t));
}
const isIdentity = (pts) => !Array.isArray(pts) || pts.every((y, i) => Math.abs(y - CURVE_X[i]) < 0.002);
const ps = (v) => String(r3(v));

/**
 * opts = { grayK, richBlack: 'off' | 'pureK' | 'rich', rich: [c,m,y,k], replace: [{ from: { rgb } | { cmyk }, to: [c,m,y,k] }], curves: { C, M, Y, K } }
 * colour values 0..1. Returns '' when there is nothing to do.
 */
function psHeader(opts = {}) {
  const rep = (opts.replace || []).filter((r) => r && r.to && r.from && (r.from.rgb || r.from.cmyk));
  const rich = (opts.rich || [0.6, 0.4, 0.4, 1]).map(clamp01);
  const curves = opts.curves && Object.values(opts.curves).some((c) => !isIdentity(c)) ? opts.curves : null;
  const rb = opts.richBlack === 'pureK' || opts.richBlack === 'rich' ? opts.richBlack : 'off';
  if (!opts.grayK && rb === 'off' && !rep.length && !curves) return '';
  const L = ['%%BeginResource: procset InkSignColor', 'userdict begin',
    '/ink$rgb systemdict /setrgbcolor get def', '/ink$cmyk systemdict /setcmykcolor get def',
    '/ink$near { sub abs 0.006 le } bind def', '/ink$c 8 dict def', '/ink$r 8 dict def'];
  // CMYK fills / strokes
  const cmykRules = [];
  for (const r of rep.filter((x) => x.from.cmyk)) {
    const f = r.from.cmyk.map(clamp01), t = r.to.map(clamp01);
    cmykRules.push(`c ${ps(f[0])} ink$near m ${ps(f[1])} ink$near and y ${ps(f[2])} ink$near and k ${ps(f[3])} ink$near and { /c ${ps(t[0])} def /m ${ps(t[1])} def /y ${ps(t[2])} def /k ${ps(t[3])} def /x true def } if`);
  }
  if (rb === 'pureK') cmykRules.push('x not k 0.99 ge and c m add y add 0 gt and { /c 0 def /m 0 def /y 0 def /k 1 def } if');
  if (rb === 'rich') cmykRules.push(`x not k 0.999 ge and c m add y add 0.001 le and { /c ${ps(rich[0])} def /m ${ps(rich[1])} def /y ${ps(rich[2])} def /k ${ps(rich[3])} def } if`);
  if (cmykRules.length) {
    L.push(`/setcmykcolor { ink$c begin /k exch def /y exch def /m exch def /c exch def /x false def ${cmykRules.join(' ')} c m y k end ink$cmyk } bind def`);
  }
  // RGB fills / strokes
  const rgbRules = [];
  for (const r of rep.filter((x) => x.from.rgb)) {
    const f = r.from.rgb.map(clamp01), t = r.to.map(clamp01);
    rgbRules.push(`d not r ${ps(f[0])} ink$near g ${ps(f[1])} ink$near and b ${ps(f[2])} ink$near and and { /d true def /o [${t.map(ps).join(' ')}] def } if`);
  }
  if (opts.grayK) rgbRules.push('d not r g sub abs 0.004 le and g b sub abs 0.004 le and { /d true def /o [0 0 0 1 r sub] def } if');
  if (rgbRules.length) {
    L.push(`/setrgbcolor { ink$r begin /b exch def /g exch def /r exch def /d false def ${rgbRules.join(' ')} d { o aload pop end ink$cmyk } { r g b end ink$rgb } ifelse } bind def`);
  }
  if (opts.grayK) L.push('/setgray { 0 0 0 4 -1 roll 1 exch sub ink$cmyk } bind def');
  L.push('end');
  // Calibration curves (toner in → toner out); PostScript transfer works on the additive value
  if (curves) {
    L.push('/ink$lut { 8 dict begin /a exch def 32 mul dup 0 lt { pop 0 } if dup 31.999 gt { pop 31.999 } if /x exch def /i x floor cvi def /t x i sub def a i get 1 t sub mul a i 1 add get t mul add end } bind def');
    const proc = (ch) => {
      const pts = curves[ch];
      if (isIdentity(pts)) return '{}';
      const lut = Array.from({ length: 33 }, (_, i) => ps(curveAt(pts, i / 32)));
      return `{ 1 exch sub [${lut.join(' ')}] ink$lut 1 exch sub }`;
    };
    L.push(`${proc('C')} ${proc('M')} ${proc('Y')} ${proc('K')} setcolortransfer`);
  }
  L.push('%%EndResource');
  return `${L.join('\n')}\n`;
}

/** Put the colour setup into a PostScript job, after the header comments / prolog start. */
function injectHeader(psBuf, header) {
  if (!header) return psBuf;
  const s = psBuf.toString('latin1');
  const at = s.indexOf('%%BeginProlog');
  const pos = at >= 0 ? at : (s.indexOf('\n') + 1);
  return Buffer.concat([Buffer.from(s.slice(0, pos), 'latin1'), Buffer.from(header, 'latin1'), Buffer.from(s.slice(pos), 'latin1')]);
}

// ------------------------------------------------------------------ swatch book
/**
 * Variations around a base CMYK for one spot colour: rows change one toner pair, so the best match
 * can be picked by eye or by Nix reading. Returns { pdf, patches: [{ n, cmyk }] }.
 */
function swatchPatches(base, step = 0.05) {
  const b = base.map(clamp01);
  const out = [];
  const add = (d) => { const c = b.map((v, i) => r3(clamp01(v + (d[i] || 0)))); if (!out.some((x) => x.every((v, i) => v === c[i]))) out.push(c); };
  add([0, 0, 0, 0]);
  const s = step, s2 = step * 2;
  for (const d of [
    [s, 0, 0, 0], [-s, 0, 0, 0], [0, s, 0, 0], [0, -s, 0, 0], [0, 0, s, 0], [0, 0, -s, 0], [0, 0, 0, s], [0, 0, 0, -s],
    [s2, 0, 0, 0], [-s2, 0, 0, 0], [0, s2, 0, 0], [0, -s2, 0, 0], [0, 0, s2, 0], [0, 0, -s2, 0],
    [s, s, 0, 0], [-s, -s, 0, 0], [s, 0, s, 0], [-s, 0, -s, 0], [0, s, s, 0], [0, -s, -s, 0],
    [s, -s, 0, 0], [-s, s, 0, 0], [0, s, -s, 0], [0, -s, s, 0], [s, 0, -s, 0], [-s, 0, s, 0],
    [s, s, s, 0], [-s, -s, -s, 0], [0, 0, 0, s2], [-s, -s, -s, s],
  ]) add(d);
  return out.map((c, i) => ({ n: i + 1, cmyk: c }));
}

async function swatchBook(spots, { paper = { w: 792, h: 1224, name: '' }, step = 0.05, title = 'InkSign spot colour swatch book' } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sets = [];
  for (const sp of spots) {
    const patches = swatchPatches(sp.cmyk, step);
    sets.push({ name: sp.name, patches });
    const page = doc.addPage([paper.w, paper.h]);
    const m = 36, cell = 72, gap = 10, lab = 22;
    page.drawText(`${title} — ${sp.name}`, { x: m, y: paper.h - m - 12, size: 14, font: bold });
    page.drawText(`Patch 1 is the current CMYK ${sp.cmyk.map((v) => Math.round(v * 100)).join('/')}. ${paper.name ? `Paper: ${paper.name}. ` : ''}Pick the closest patch (or read them in order with the Nix).`, { x: m, y: paper.h - m - 30, size: 8.5, font });
    const cols = Math.max(1, Math.floor((paper.w - 2 * m + gap) / (cell + gap)));
    patches.forEach((p, i) => {
      const cx = m + (i % cols) * (cell + gap);
      const cy = paper.h - m - 50 - (Math.floor(i / cols) + 1) * (cell + lab + gap);
      page.drawRectangle({ x: cx, y: cy + lab, width: cell, height: cell, color: cmyk(...p.cmyk) });
      page.drawText(String(p.n), { x: cx, y: cy + 11, size: 9, font: bold });
      page.drawText(p.cmyk.map((v) => Math.round(v * 100)).join(' '), { x: cx, y: cy + 1, size: 7, font, color: rgb(0.25, 0.25, 0.25) });
    });
  }
  return { pdf: Buffer.from(await doc.save()), sets };
}

/** Closest patch to the target Lab, from Nix readings of one swatch page (patch order). */
function pickClosest(patches, readingsText, targetLab, { illuminant = 'D50' } = {}) {
  const r = nix.parseReadings(String(readingsText || ''), { illuminant, patchCount: patches.length });
  const byN = r.readings; // Map: patch number → Lab
  let best = null;
  for (const p of patches) {
    const lab = byN.get(p.n);
    if (!lab || !Array.isArray(lab)) continue;
    const de = Math.hypot(lab[0] - targetLab[0], lab[1] - targetLab[1], lab[2] - targetLab[2]);
    if (!best || de < best.dE) best = { n: p.n, cmyk: p.cmyk, lab, dE: Math.round(de * 10) / 10 };
  }
  if (!best) throw new Error('None of the readings matched the swatch patches.');
  return best;
}

// ------------------------------------------------------------------ calibration
const CAL_STEPS = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1];
function calPatches() {
  const out = [[0, 0, 0, 0]];
  for (let ch = 0; ch < 4; ch++) for (const v of CAL_STEPS) { const p = [0, 0, 0, 0]; p[ch] = v; out.push(p); }
  return out;
}
const CAL_CODE = 'NIX-CAL49-v1';

/** Curves from the Nix readings of the calibration chart (patch order). */
function calFromReadings(text, { illuminant = 'D50' } = {}) {
  const patches = calPatches();
  const r = nix.parseReadings(String(text || ''), { illuminant, patchCount: patches.length });
  const { samples, problems } = nix.samplesFromReadings(patches, r.readings, null);
  if (samples.length < patches.length - 4) throw new Error(`Only ${samples.length} of ${patches.length} patches have readings — read the whole chart.`);
  const { curves, inks } = nix.lineariseFromSamples(samples, {});
  return { curves, inks, problems, readings: samples.length };
}

module.exports = { findSpots, applySpots, psHeader, injectHeader, swatchPatches, swatchBook, pickClosest, calPatches, calFromReadings, CAL_CODE, CURVE_X, norm };
