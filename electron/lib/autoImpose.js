// Auto-imposition for the Xerox: given one piece (trim size + bleed), how many are needed and how
// many sides, try every paper in the catalog both ways round, with gutters and butted, and rank the
// layouts — fewest sheets / lowest cost first, then fewest guillotine cuts, then least waste.
// Plain maths (no AI): the AI part only reads typed specs and checks the artwork (electron/ai.js).
const { bestGrid } = require('./impose');

const IN = 72;
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * spec = { trimW, trimH (in), bleed (in), qty, sides (1|2), color ('color'|'gray'), cropMarks (default true),
 *          allowRotate (default true), butt ('auto'|'never'|'only'), marginIn (Xerox edge, default 0.16) }
 * sheets = [{ id, name, w, h (in), costPerSheet }]
 * rates = { color, bw (per click), largeDouble (default true) }
 * → { best, options: [...] (best first), notes: [] }
 */
function plan(spec, sheets, rates = {}) {
  const trimW = Number(spec.trimW), trimH = Number(spec.trimH);
  if (!(trimW > 0 && trimH > 0)) throw new Error('Set the finished size of one piece first');
  const bleed = Math.max(0, Number(spec.bleed) || 0);
  const qty = Math.max(1, Math.round(Number(spec.qty) || 1));
  const sides = spec.sides === 2 ? 2 : 1;
  const margin = (spec.marginIn ?? 0.16) * IN;
  const marks = spec.cropMarks !== false;
  const markSpace = marks ? (Math.max(1 / 16, bleed + 1 / 32) + 0.125) * IN : 0;
  const clickRate = spec.color === 'gray' ? Number(rates.bw) || 0 : Number(rates.color) || 0;
  const gutters = [];
  if (spec.butt !== 'only') gutters.push({ kind: 'gutter', G: 2 * bleed });
  // butted pieces share one cut between them: more fit, fewer cuts — but each inside edge has no bleed
  if ((spec.butt === 'auto' || spec.butt === 'only') && bleed > 0) gutters.push({ kind: 'butt', G: 0 });
  if (!gutters.length) gutters.push({ kind: 'gutter', G: 0 });

  const options = [];
  for (const s of sheets) {
    const w = Math.min(s.w, s.h), h = Math.max(s.w, s.h);
    if (!(w > 0 && h > 0)) continue;
    for (const g of gutters) {
      const grid = bestGrid(w * IN, h * IN, trimW * IN, trimH * IN, g.G * IN, margin + markSpace, spec.allowRotate !== false);
      if (!grid.n) continue;
      const perSheet = grid.n;
      const sheetsNeeded = Math.ceil(qty / perSheet);
      const large = rates.largeDouble !== false && w * h > 8.5 * 14 + 0.01;
      const clicks = sheetsNeeded * sides * (large ? 2 : 1);
      const paperCost = sheetsNeeded * (Number(s.costPerSheet) || 0);
      const cost = paperCost + clicks * clickRate;
      // guillotine cuts: with gutters each row and column needs two cuts; butted pieces share them
      const cuts = g.kind === 'gutter' && g.G > 0 ? 2 * (grid.cols + grid.rows) : grid.cols + grid.rows + 2;
      const used = (perSheet * trimW * trimH) / (w * h);
      options.push({
        sheetId: s.id, sheetName: s.name, sheetW: w, sheetH: h, gutter: g.kind, gapIn: g.G,
        cols: grid.cols, rows: grid.rows, rotated: grid.rotated, perSheet, sheets: sheetsNeeded, overs: sheetsNeeded * perSheet - qty,
        clicks, cost: round(cost), hasCost: !!(Number(s.costPerSheet) || clickRate), cuts, usedPct: Math.round(used * 100),
        paperSqIn: sheetsNeeded * w * h,
      });
    }
  }
  if (!options.length) throw new Error(`A ${trimW} × ${trimH}" piece doesn't fit on any paper in the catalog`);
  const anyCost = options.some((o) => o.hasCost);
  options.sort((a, b) => (anyCost ? a.cost - b.cost : a.paperSqIn - b.paperSqIn)
    || a.sheets - b.sheets
    || (a.gutter === 'gutter' ? 0 : 1) - (b.gutter === 'gutter' ? 0 : 1) // clean bleed on every edge wins a tie
    || a.cuts - b.cuts || b.usedPct - a.usedPct);
  // the same paper twice (gutter + butt) only when butting actually saves sheets
  const seen = new Map();
  const unique = options.filter((o) => {
    const prev = seen.get(o.sheetId);
    if (!prev) { seen.set(o.sheetId, o); return true; }
    return o.gutter === 'butt' && o.sheets < prev.sheets;
  });
  const best = unique[0];
  for (const o of unique) o.why = reason(o, best, { qty, sides, anyCost });
  const notes = [];
  const butt = unique.find((o) => o.gutter === 'butt' && o.sheets < best.sheets);
  if (best.gutter === 'gutter' && butt) notes.push(`Butting the pieces (no gap) on ${butt.sheetName} fits ${butt.perSheet} a sheet — ${best.sheets - butt.sheets} fewer sheets — but the inside edges lose their bleed, so a slightly off cut shows the next card.`);
  if (best.gutter === 'butt') notes.push('Pieces are butted together: cut exactly on the lines — inside edges have no bleed.');
  return { best, options: unique.slice(0, 6), notes };
}

function reason(o, best, { qty, sides, anyCost }) {
  const parts = [`${o.perSheet} up (${o.cols} × ${o.rows}${o.rotated ? ', turned' : ''}) on ${o.sheetName}`,
    `${o.sheets} sheet${o.sheets > 1 ? 's' : ''} for ${qty.toLocaleString()}${o.overs ? ` (+${o.overs} extra)` : ''}`,
    `${sides === 2 ? 'both sides' : 'one side'}`, `${o.usedPct}% of the sheet used`, `${o.cuts} cuts`];
  if (anyCost && o.hasCost) parts.push(`$${o.cost.toFixed(2)} paper + clicks`);
  if (o !== best) {
    const d = o.sheets - best.sheets;
    if (d > 0) parts.push(`${d} more sheet${d > 1 ? 's' : ''} than the best`);
  }
  return parts.join(' · ');
}

/**
 * What the file is, measured (no AI): page size against the piece size, whether it has bleed,
 * front/back pages. → [{ level: 'ok'|'warn'|'bad', text }]
 */
function checkFile({ pageW, pageH, pages }, { trimW, trimH, bleed }) {
  const out = [];
  const near = (a, b) => Math.abs(a - b) < 0.02;
  const fits = (w, h) => (near(w, pageW) && near(h, pageH)) || (near(h, pageW) && near(w, pageH));
  if (fits(trimW + 2 * bleed, trimH + 2 * bleed)) out.push({ level: 'ok', text: `Page is ${round(pageW, 3)} × ${round(pageH, 3)}" — the piece plus ${bleed}" bleed all round.` });
  else if (fits(trimW, trimH)) out.push({ level: bleed > 0 ? 'warn' : 'ok', text: bleed > 0 ? `Page is exactly the finished size (${round(pageW, 3)} × ${round(pageH, 3)}") — no bleed. Turn on Auto bleed, or ask for a file with ${bleed}" bleed, or colour running to the edge may show white after cutting.` : 'Page is exactly the finished size.' });
  else out.push({ level: 'bad', text: `Page is ${round(pageW, 3)} × ${round(pageH, 3)}", which isn't ${trimW} × ${trimH}" (with or without ${bleed}" bleed). Check the size before printing.` });
  if (pages === 1) out.push({ level: 'ok', text: 'One page — prints one-sided unless you add a back.' });
  else if (pages === 2) out.push({ level: 'ok', text: 'Two pages — front and back; backs are lined up for flipping on the long edge.' });
  else out.push({ level: 'warn', text: `${pages} pages — for a single card only the first two are used (front and back). Use N-up or Cut & stack for different cards.` });
  return out;
}

module.exports = { plan, checkFile };
