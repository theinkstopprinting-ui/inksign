// "Preview what prints": the job drawn by the RIP's own engine, the same way it's sent to the printer.
// The final print PDF goes through Ghostscript exactly as the HP RIP does it (cut lines left off, the
// colour profile, rendering intent, black point) into printer CMYK; that CMYK is then turned back into
// screen colour through the same profile — a soft proof of what comes out. Problems in the layout or
// the file (missing artwork, lost effects, wrong colours) show here before any ink is used.
const zlib = require('zlib');
const { PDFDocument } = require('pdf-lib');

const PT = 72;

// small PNG writer (RGB, 8-bit) so the preview can be shown as a picture
function crcTable() {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
}
const CRC = crcTable();
const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; rgb.copy ? rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3) : raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

function parsePam(buf) {
  const end = buf.indexOf('ENDHDR\n');
  if (end < 0) throw new Error('Ghostscript did not return a CMYK picture');
  const head = buf.subarray(0, end).toString('latin1');
  const num = (k) => Number((new RegExp(`${k}\\s+(\\d+)`).exec(head) || [])[1]);
  return { w: num('WIDTH'), h: num('HEIGHT'), data: buf.subarray(end + 7) };
}

// printer CMYK → screen RGB through the profile (cached per colour, 6 bits a channel is plenty to look at)
function cmykToRgbFn(icc) {
  const E = require('../color/iccengine');
  const toLab = E.makeCmykToLab(icc);
  const cache = new Map();
  return (c, m, y, k) => {
    const key = ((c >> 2) << 18) | ((m >> 2) << 12) | ((y >> 2) << 6) | (k >> 2);
    let v = cache.get(key);
    if (!v) { v = E.labToSrgb(toLab([c / 255, m / 255, y / 255, k / 255])); cache.set(key, v); }
    return v;
  };
}
// without a profile: a plain conversion, only to see the artwork
const naive = (c, m, y, k) => [255 - Math.min(255, c + k), 255 - Math.min(255, m + k), 255 - Math.min(255, y + k)];

/**
 * pdf: the final print PDF (what the job sends). opts: { icc (Buffer|null), intent, blackPoint, removeCut, maxPx, maxPages, gs }
 * → { pages: [{ dataUrl, wIn, hIn }], cutLinesRemoved, softProof }
 */
async function ripPreview(pdf, opts = {}) {
  const gs = opts.gs || require('./ghostscript');
  let bytes = Buffer.from(pdf);
  let cutLinesRemoved = 0;
  if (opts.removeCut !== false) {
    try { const r = await require('./pdfCutLines').removeCutLines(bytes); bytes = r.pdf; cutLinesRemoved = r.removed; } catch { /* as is */ }
  }
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const files = { '/in/p.pdf': bytes };
  const colorArgs = [];
  const icc = opts.icc && opts.icc.length ? opts.icc : null;
  if (icc) { files['/icc/out.icc'] = icc; colorArgs.push('-sOutputICCProfile=/icc/out.icc'); }
  colorArgs.push(`-dRenderIntent=${Number.isInteger(opts.intent) ? opts.intent : 0}`);
  if (opts.blackPoint !== false) colorArgs.push('-dBlackPtComp=1');
  const toRgb = icc ? cmykToRgbFn(icc) : naive;
  const maxPx = opts.maxPx || 1600;
  const pages = [];
  const n = Math.min(doc.getPageCount(), opts.maxPages || 4);
  for (let i = 0; i < n; i++) {
    const p = doc.getPage(i);
    const cb = p.getCropBox();
    const turned = [90, 270].includes(((p.getRotation().angle % 360) + 360) % 360);
    const wIn = (turned ? cb.height : cb.width) / PT, hIn = (turned ? cb.width : cb.height) / PT;
    const res = Math.max(2, Math.min(150, maxPx / Math.max(wIn, hIn)));
    const g = await gs.run(['-sDEVICE=pamcmyk32', `-r${res.toFixed(3)}`, '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', `-dFirstPage=${i + 1}`, `-dLastPage=${i + 1}`, ...colorArgs, '-o', '/out/p.pam', '/in/p.pdf'],
      { files, outputs: ['/out/p.pam'] });
    const buf = g.out && g.out['/out/p.pam'];
    if (!buf) throw new Error(`Ghostscript could not draw page ${i + 1} (${(g.log || []).filter((l) => /error/i.test(l)).slice(0, 2).join(' · ') || `code ${g.code}`})`);
    const pam = parsePam(Buffer.from(buf));
    const rgb = Buffer.alloc(pam.w * pam.h * 3);
    for (let px = 0, s = 0, d = 0; px < pam.w * pam.h; px++, s += 4, d += 3) {
      const v = toRgb(pam.data[s], pam.data[s + 1], pam.data[s + 2], pam.data[s + 3]);
      rgb[d] = v[0]; rgb[d + 1] = v[1]; rgb[d + 2] = v[2];
    }
    pages.push({ dataUrl: `data:image/png;base64,${encodePng(pam.w, pam.h, rgb).toString('base64')}`, wIn, hIn, px: [pam.w, pam.h] });
  }
  return { pages, total: doc.getPageCount(), cutLinesRemoved, softProof: !!icc };
}

module.exports = { ripPreview, encodePng };
