// Variable data printing: one page per row of data (names, numbers…) on top of a template,
// then imposed like any multi-page job. Sizes in inches; text positions from the top-left of the finished piece.
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const FONTS = {
  'Helvetica': StandardFonts.Helvetica, 'Helvetica Bold': StandardFonts.HelveticaBold,
  'Times': StandardFonts.TimesRoman, 'Times Bold': StandardFonts.TimesRomanBold,
  'Courier': StandardFonts.Courier, 'Courier Bold': StandardFonts.CourierBold,
};

function hexRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || '#000000'));
  return m ? rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255) : rgb(0, 0, 0);
}

// Fill {Column} placeholders from a row: "Ticket #{Number}" → "Ticket #0042".
function fill(text, row) {
  return String(text || '').replace(/\{([^}]+)\}/g, (_m, k) => (row[k.trim()] ?? ''));
}

// QR code as filled squares; top-left at (x, yTop) in points, size in points
function drawQr(page, text, x, yTop, size, color) {
  const qrcode = require('qrcode-generator');
  const q = qrcode(0, 'M');
  q.addData(unescape(encodeURIComponent(String(text))), 'Byte');
  q.make();
  const n = q.getModuleCount();
  const m = size / n;
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!q.isDark(r, c)) { c++; continue; }
      let e = c;
      while (e < n && q.isDark(r, e)) e++;
      page.drawRectangle({ x: x + c * m, y: yTop - (r + 1) * m, width: (e - c) * m + 0.01, height: m + 0.01, color });
      c = e;
    }
  }
}

// a picture for a record: the file named in the data, found in the chosen pictures folder
function imageFile(imageDir, name) {
  const path = require('path');
  const fs = require('fs');
  if (!imageDir || !name) return null;
  const base = path.resolve(imageDir);
  const f = path.resolve(base, String(name).trim());
  if (!f.startsWith(base + path.sep)) return null; // stays inside the folder
  if (fs.existsSync(f)) return f;
  for (const ext of ['.jpg', '.jpeg', '.png', '.JPG', '.PNG']) if (fs.existsSync(f + ext)) return f + ext;
  return null;
}

async function buildVdp({ template, rows, fields, widthIn, heightIn, bleedIn = 0, imageDir = null }) {
  if (!rows || !rows.length) throw new Error('No data rows.');
  if (rows.length > 5000) throw new Error('More than 5,000 rows — split the list.');
  const out = await PDFDocument.create();
  out.setCreator('InkSign');
  const W = (widthIn + 2 * bleedIn) * 72, H = (heightIn + 2 * bleedIn) * 72, B = bleedIn * 72;

  let bg = null;
  if (template && template.pdf) {
    const src = await PDFDocument.load(template.pdf, { ignoreEncryption: true });
    [bg] = await out.embedPdf(src, [0]);
    bg.kind = 'pdf';
  } else if (template && template.image) {
    bg = template.image.png ? await out.embedPng(template.image.bytes) : await out.embedJpg(template.image.bytes);
    bg.kind = 'img';
  }
  // Installed fonts (TrueType/OpenType files) are embedded, so the printer prints exactly this font.
  const fontCache = {};
  const font = async (f) => {
    const key = f.fontFile || f.font;
    if (fontCache[key]) return fontCache[key];
    if (f.fontFile) {
      out.registerFontkit(require('@pdf-lib/fontkit'));
      fontCache[key] = await out.embedFont(require('fs').readFileSync(f.fontFile), { subset: true });
    } else fontCache[key] = await out.embedFont(FONTS[f.font] || StandardFonts.Helvetica);
    return fontCache[key];
  };

  const imgCache = new Map();
  const missing = new Set();
  const embedImage = async (file) => {
    if (imgCache.has(file)) return imgCache.get(file);
    const bytes = require('fs').readFileSync(file);
    const img = bytes[0] === 0x89 ? await out.embedPng(bytes) : await out.embedJpg(bytes);
    imgCache.set(file, img);
    return img;
  };
  for (const row of rows) {
    const page = out.addPage([W, H]);
    if (bg) {
      if (bg.kind === 'pdf') page.drawPage(bg, { x: 0, y: 0, width: W, height: H });
      else page.drawImage(bg, { x: 0, y: 0, width: W, height: H });
    }
    for (const f of fields || []) {
      const text = fill(f.text, row);
      if (f.kind === 'qr') {
        if (!text) continue;
        const size = Math.max(0.3, Number(f.sizeIn) || 1) * 72;
        drawQr(page, text, B + (Number(f.xIn) || 0) * 72, H - B - (Number(f.yIn) || 0) * 72, size, hexRgb(f.color));
        continue;
      }
      if (f.kind === 'image') {
        const file = imageFile(imageDir, text);
        if (!file) { if (text) missing.add(text); continue; }
        const img = await embedImage(file);
        const bw = Math.max(0.2, Number(f.wIn) || 1) * 72, bh = Math.max(0.2, Number(f.hIn) || 1) * 72;
        const k = Math.min(bw / img.width, bh / img.height);
        const w = img.width * k, h = img.height * k;
        const x = B + (Number(f.xIn) || 0) * 72 + (bw - w) / 2;
        const yTop = H - B - (Number(f.yIn) || 0) * 72;
        page.drawImage(img, { x, y: yTop - (bh + h) / 2, width: w, height: h });
        continue;
      }
      if (!text) continue;
      const fnt = await font(f);
      const size = Math.max(4, Number(f.sizePt) || 12);
      const w = fnt.widthOfTextAtSize(text, size);
      let x = B + (Number(f.xIn) || 0) * 72;
      if (f.align === 'center') x -= w / 2; else if (f.align === 'right') x -= w;
      const y = H - B - (Number(f.yIn) || 0) * 72 - size * 0.75; // yIn = top of the text
      page.drawText(text, { x, y, size, font: fnt, color: hexRgb(f.color) });
    }
  }
  const pdf = Buffer.from(await out.save());
  pdf.missingImages = [...missing];
  return pdf;
}

// Numbered rows: 1..N with optional padding (0042) — for tickets, raffle stubs, invoices.
function numberRows({ start = 1, end = 100, pad = 0, column = 'Number' }) {
  const rows = [];
  for (let n = Number(start); n <= Number(end) && rows.length < 5000; n++) rows.push({ [column]: String(n).padStart(Number(pad) || 0, '0') });
  return rows;
}

module.exports = { buildVdp, numberRows, fill, FONTS: Object.keys(FONTS) };
