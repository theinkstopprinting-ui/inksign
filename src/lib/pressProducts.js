// Xerox product templates (business cards, postcards…) and the Xerox quote: paper + clicks +
// finishing + setup, marked up — or the product's own price list for that quantity.

export const DEFAULT_PRODUCTS = [
  { id: 'bc', name: 'Business cards', w: 3.5, h: 2, bleed: 0.125, mode: 'repeat', sides: 'two', qtys: [250, 500, 1000], prices: {} },
  { id: 'pc46', name: 'Postcard 4 × 6', w: 6, h: 4, bleed: 0.125, mode: 'repeat', sides: 'two', qtys: [100, 250, 500], prices: {} },
  { id: 'pc57', name: 'Postcard 5 × 7', w: 7, h: 5, bleed: 0.125, mode: 'repeat', sides: 'two', qtys: [100, 250, 500], prices: {} },
  { id: 'pc69', name: 'Postcard 6 × 9 (EDDM-size)', w: 9, h: 6, bleed: 0.125, mode: 'repeat', sides: 'two', qtys: [250, 500, 1000], prices: {} },
  { id: 'rack', name: 'Rack card 4 × 9', w: 4, h: 9, bleed: 0.125, mode: 'repeat', sides: 'two', qtys: [250, 500, 1000], prices: {} },
  { id: 'door', name: 'Door hanger 4.25 × 11', w: 4.25, h: 11, bleed: 0.125, mode: 'repeat', sides: 'two', qtys: [250, 500, 1000], prices: {}, note: 'Die-cut the hanger hole after cutting.' },
  { id: 'half', name: 'Flyer 5.5 × 8.5', w: 5.5, h: 8.5, bleed: 0.125, mode: 'repeat', sides: 'one', qtys: [100, 250, 500], prices: {} },
  { id: 'flyer', name: 'Flyer 8.5 × 11', w: 8.5, h: 11, bleed: 0.125, mode: 'repeat', sides: 'one', qtys: [50, 100, 250], prices: {} },
  { id: 'ticket', name: 'Tickets 5.5 × 2 (numbered)', w: 5.5, h: 2, bleed: 0.125, mode: 'cutstack', sides: 'one', qtys: [100, 250, 500], prices: {}, vdp: true },
  { id: 'letterhead', name: 'Letterhead 8.5 × 11', w: 8.5, h: 11, bleed: 0, mode: 'repeat', sides: 'one', qtys: [250, 500], prices: {}, note: 'No bleed — print on letter stock.' },
  { id: 'env10', name: 'Envelope #10', w: 9.5, h: 4.125, bleed: 0, mode: 'repeat', sides: 'one', qtys: [250, 500], prices: {}, note: 'Pick the #10 envelope paper (bypass tray), 1 per sheet.' },
  { id: 'a7', name: 'Envelope A7', w: 7.25, h: 5.25, bleed: 0, mode: 'repeat', sides: 'one', qtys: [100, 250], prices: {}, note: 'Pick the A7 envelope paper (bypass tray), 1 per sheet.' },
  { id: 'book', name: 'Booklet 5.5 × 8.5', w: 5.5, h: 8.5, bleed: 0, mode: 'booklet', sides: 'two', qtys: [25, 50, 100], prices: {}, note: 'Letter pages, folded and stapled on 11 × 17.' },
];

/** "250=45, 500=60" → { 250: 45, 500: 60 } */
export function parsePrices(text) {
  const out = {};
  for (const m of String(text || '').matchAll(/(\d+)\s*[=:@]\s*\$?\s*(\d+(?:\.\d+)?)/g)) out[Number(m[1])] = Number(m[2]);
  return out;
}
export const pricesText = (p) => Object.entries(p || {}).sort((a, b) => a[0] - b[0]).map(([q, v]) => `${q}=${v}`).join(', ');

/** Price list price for a quantity: exact, else the next tier down per piece × quantity (never below the smallest tier). */
export function listPrice(product, qty) {
  const tiers = Object.entries(product?.prices || {}).map(([q, v]) => [Number(q), Number(v)]).filter(([q, v]) => q > 0 && v > 0).sort((a, b) => a[0] - b[0]);
  if (!tiers.length || !(qty > 0)) return null;
  const exact = tiers.find(([q]) => q === qty);
  if (exact) return { price: exact[1], exact: true };
  const below = tiers.filter(([q]) => q < qty).pop() || tiers[0];
  return { price: Math.round(Math.max(tiers[0][1], (below[1] / below[0]) * qty) * 100) / 100, exact: false, from: below[0] };
}

/**
 * Cost and price of a Xerox job.
 * o = { sheets, sheetW, sheetH (in), sides: 1|2, color: 'color'|'gray', paperCostPerSheet, sets (copies, for staple/fold),
 *       cut (bool), staple (bool), fold (bool), punch (bool) }, rates = server click / quote settings
 */
export function xeroxQuote(o, rates = {}) {
  const sheets = Math.max(0, Math.round(Number(o.sheets) || 0));
  const large = rates.largeDouble !== false && (Number(o.sheetW) || 0) * (Number(o.sheetH) || 0) > 8.5 * 14 + 0.01;
  const clicks = sheets * (o.sides === 2 ? 2 : 1) * (large ? 2 : 1);
  const clickRate = o.color === 'gray' ? Number(rates.bw) || 0 : Number(rates.color) || 0;
  const sets = Math.max(0, Number(o.sets) || 0);
  const lines = [
    ['Paper', sheets * (Number(o.paperCostPerSheet) || 0)],
    [`${clicks} ${o.color === 'gray' ? 'B&W' : 'color'} clicks`, clicks * clickRate],
    o.cut ? ['Cutting', sheets * (Number(rates.cutPerSheet) || 0)] : null,
    o.staple ? ['Stapling', sets * (Number(rates.stapleEach) || 0)] : null,
    o.fold ? ['Folding', sets * (Number(rates.foldEach) || 0)] : null,
    o.punch ? ['Hole punch', sets * (Number(rates.punchEach) || 0)] : null,
  ].filter(Boolean).map(([label, v]) => ({ label, amount: Math.round(v * 100) / 100 }));
  const cost = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;
  const marked = cost * (1 + (Number(rates.markupPct) || 0) / 100) + (Number(rates.setupFee) || 0);
  const price = Math.round(Math.max(Number(rates.minimum) || 0, marked) * 100) / 100;
  return { sheets, clicks, large, lines, cost, price, hasRates: !!(clickRate || o.paperCostPerSheet) };
}
