// Slip sheet (job ticket page) printed in front of a job: job name, order, customer, paper, copies,
// finishing, notes, the cutting guide, and a Code 39 barcode a scanner can read back into InkSign.
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

// Code 39: 9 elements (bar, space, bar…), 1 = wide
const C39 = {
  0: '000110100', 1: '100100001', 2: '001100001', 3: '101100000', 4: '000110001', 5: '100110000', 6: '001110000', 7: '000100101', 8: '100100100', 9: '001100100',
  A: '100001001', B: '001001001', C: '101001000', D: '000011001', E: '100011000', F: '001011000', G: '000001101', H: '100001100', I: '001001100', J: '000011100',
  K: '100000011', L: '001000011', M: '101000010', N: '000010011', O: '100010010', P: '001010010', Q: '000000111', R: '100000110', S: '001000110', T: '000010110',
  U: '110000001', V: '011000001', W: '111000000', X: '010010001', Y: '110010000', Z: '011010000', '-': '010000101', '.': '110000100', ' ': '011000100',
  $: '010101000', '/': '010100010', '+': '010001010', '%': '000101010', '*': '010010100',
};

/** Bars as [x, width] in units of the narrow bar (wide = 2.5 narrow), for "*TEXT*". */
function code39(text) {
  const t = String(text || '').toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '-');
  if (!t) throw new Error('Nothing to put in the barcode');
  const bars = [];
  let x = 0;
  for (const ch of `*${t}*`) {
    const pat = C39[ch];
    for (let i = 0; i < 9; i++) {
      const w = pat[i] === '1' ? 2.5 : 1;
      if (i % 2 === 0) bars.push([x, w]);
      x += w;
    }
    x += 1; // gap between characters
  }
  return { bars, width: x - 1, text: t };
}

const wrap = (font, text, size, maxW) => {
  const out = [];
  for (const para of String(text || '').split(/\n/)) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const tryL = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(tryL, size) > maxW && line) { out.push(line); line = word; } else line = tryL;
    }
    out.push(line);
  }
  return out;
};
const safe = (s) => String(s ?? '').replace(/[^\x20-\x7e\xa0-\xff]/g, (c) => ({ '″': '"', '×': 'x', '—': '-', '–': '-', '’': "'", '“': '"', '”': '"', '°': ' deg' }[c] || '?'));

/**
 * job = { id, name, order, customer, user, copies, sheets, paperName, sidesText, colorText, finishing, layout, notes, dueText }
 * cutGuide = [{ step, text }]. paper = { w, h } points.
 */
async function slipPdf(job, { paper = { w: 612, h: 792 }, cutGuide = [], shop = '' } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([paper.w, paper.h]);
  const m = 40;
  let y = paper.h - m;
  const W = paper.w - 2 * m;
  // a black bar along the top edge, so the slip is easy to find in the stack
  page.drawRectangle({ x: 0, y: paper.h - 14, width: paper.w, height: 14, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: paper.w - 14, y: 0, width: 14, height: paper.h, color: rgb(0, 0, 0) });
  y -= 18;
  page.drawText(safe(shop ? `${shop} - JOB SLIP` : 'JOB SLIP'), { x: m, y, size: 10, font: bold, color: rgb(0.3, 0.3, 0.3) });
  y -= 30;
  for (const line of wrap(bold, safe(job.name || 'Job'), 24, W).slice(0, 3)) { page.drawText(line, { x: m, y, size: 24, font: bold }); y -= 28; }
  // barcode: the order number if there is one, else the job's short id
  const code = job.order ? String(job.order) : String(job.id || '').slice(0, 8);
  if (code) {
    const bc = code39(code);
    const unit = Math.min(1.6, W / bc.width);
    const h = 44;
    y -= h + 4;
    for (const [bx, bw] of bc.bars) page.drawRectangle({ x: m + bx * unit, y, width: bw * unit, height: h, color: rgb(0, 0, 0) });
    y -= 13;
    page.drawText(bc.text, { x: m, y, size: 10, font });
    y -= 18;
  }
  const rows = [
    ['Order', job.order], ['Customer', job.customer], ['Due', job.dueText], ['Sent by', job.user],
    ['Copies', job.copies], ['Sheets', job.sheets], ['Paper', job.paperName], ['Sides', job.sidesText], ['Color', job.colorText],
    ['Layout', job.layout], ['Finishing', job.finishing || 'None'],
  ].filter(([, v]) => v !== undefined && v !== null && v !== '');
  for (const [k, v] of rows) {
    page.drawText(`${k}:`, { x: m, y, size: 12, font: bold });
    const lines = wrap(font, safe(v), 12, W - 90);
    lines.forEach((l, i) => page.drawText(l, { x: m + 90, y: y - i * 15, size: 12, font }));
    y -= 15 * lines.length + 3;
  }
  if (job.notes) {
    y -= 6;
    page.drawText('Notes:', { x: m, y, size: 12, font: bold }); y -= 16;
    for (const l of wrap(font, safe(job.notes), 12, W).slice(0, 8)) { page.drawText(l, { x: m, y, size: 12, font }); y -= 15; }
  }
  if (cutGuide.length) {
    y -= 8;
    page.drawText('Cutting guide:', { x: m, y, size: 12, font: bold }); y -= 16;
    for (const s of cutGuide) {
      for (const [i, l] of wrap(font, safe(`${s.step}. ${s.text}`), 11, W - 10).entries()) { if (y < m) break; page.drawText(l, { x: m + (i ? 14 : 0), y, size: 11, font }); y -= 14; }
    }
  }
  page.drawText(safe(`Printed ${new Date().toLocaleString()}`), { x: m, y: m - 14, size: 8, font, color: rgb(0.4, 0.4, 0.4) });
  return Buffer.from(await doc.save());
}

module.exports = { code39, slipPdf, C39 };
