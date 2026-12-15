// Preflight for a design before it's printed or cut: picture resolution at the printed size, things
// hanging off the page, hairlines that won't print, text still live, cut lines, and art too close to the
// registration marks. Returns rows { level: 'ok' | 'info' | 'warn' | 'error', text }.
import { objBounds, placedPaths } from './doc.js';
import { bounds, isClosed, totalLength } from './geometry.js';

const MM = 25.4;

export function preflightDoc(doc, { purpose = 'print' } = {}) {
  const rows = [];
  const vis = doc.objects.filter((o) => !o.hidden);
  if (!vis.length) return [{ level: 'error', text: 'The design is empty.' }];
  const name = (o) => o.name || o.type;
  // pictures: resolution at the size they print
  for (const o of vis.filter((x) => x.type === 'image' && x.natPx)) {
    const ppi = Math.round(Math.min(o.natPx.w / (o.w / MM), o.natPx.h / (o.h / MM)));
    const big = o.w / MM > 36 || o.h / MM > 36;
    const low = big ? 60 : 100, bad = big ? 30 : 60;
    if (ppi < bad) rows.push({ level: 'error', text: `${name(o)}: ${ppi} ppi at this size — it will print blurry or blocky. Use a bigger picture or vector art.` });
    else if (ppi < low) rows.push({ level: 'warn', text: `${name(o)}: ${ppi} ppi at this size — fine from a distance, soft up close.` });
    else rows.push({ level: 'ok', text: `${name(o)}: ${ppi} ppi at this size.` });
  }
  // off the page
  const off = vis.filter((o) => { const b = objBounds(o); return b && (b.minX < -0.5 || b.minY < -0.5 || b.maxX > doc.page.w + 0.5 || b.maxY > doc.page.h + 0.5); });
  if (off.length) rows.push({ level: 'warn', text: `${off.length} object${off.length > 1 ? 's hang' : ' hangs'} off the page (${off.slice(0, 3).map(name).join(', ')}${off.length > 3 ? '…' : ''}) — the part outside won't ${purpose === 'cut' ? 'cut' : 'print'}.` });
  // hairlines
  const thin = vis.filter((o) => !o.cut && o.stroke?.color && o.stroke.width > 0 && o.stroke.width < 0.1 && (!o.fill || o.fill.type === 'none'));
  if (thin.length && purpose !== 'cut') rows.push({ level: 'warn', text: `${thin.length} outline${thin.length > 1 ? 's are' : ' is'} thinner than 0.1 mm and may not show when printed.` });
  // live text
  const live = vis.filter((o) => o.type === 'text');
  if (live.length) rows.push({ level: 'info', text: `${live.length} text object${live.length > 1 ? 's' : ''} — printed and cut as outlines, so the font doesn't need to be on the other PC.` });
  // cut lines
  const cuts = vis.filter((o) => o.cut);
  if (purpose === 'printcut' && !cuts.length) rows.push({ level: 'error', text: 'No cut line yet — use Curves › Create cut contour.' });
  else if (cuts.length && purpose === 'print') rows.push({ level: 'info', text: `${cuts.length} cut line${cuts.length > 1 ? 's' : ''} — left off the print.` });
  // cut file check: what the cutter will actually do with the lines
  if (purpose === 'cut' || purpose === 'printcut') rows.push(...cutChecks(vis, purpose));
  // registration marks
  if (doc.marks) {
    const c = doc.marks.margin + doc.marks.size + 2;
    const close = vis.filter((o) => { const b = objBounds(o); return b && (b.minX < c || b.minY < c || b.maxX > doc.page.w - c || b.maxY > doc.page.h - c); });
    if (close.length) rows.push({ level: 'error', text: `${close.length} object${close.length > 1 ? 's are' : ' is'} inside the registration-mark area — the cutter may read it as a mark.` });
  }
  // banner finishing
  if (doc.finish?.hemMm > 0) rows.push({ level: 'info', text: `Hems: ${(doc.finish.hemMm / MM).toFixed(2)}″ on every side are part of the page — keep text inside the fold guides.` });
  if (!rows.some((r) => r.level === 'error' || r.level === 'warn')) rows.unshift({ level: 'ok', text: 'Ready.' });
  return rows;
}

/**
 * Cut file checker — the things that ruin a vinyl or print & cut job at the cutter:
 * lines that aren't closed (the piece never comes free), the same line twice (cuts through the liner),
 * pieces too small to weed, letters too small for vinyl, and very heavy files.
 */
export function cutChecks(vis, purpose = 'cut') {
  const rows = [];
  const cutObjs = purpose === 'cut' ? vis.filter((o) => o.type !== 'image') : vis.filter((o) => o.cut);
  if (!cutObjs.length) return rows;
  const paths = [];
  for (const o of cutObjs) for (const p of placedPaths(o)) if (p.length > 1) paths.push({ p, o });
  // open lines
  const open = paths.filter(({ p }) => !isClosed(p) && Math.hypot(p[0].x - p[p.length - 1].x, p[0].y - p[p.length - 1].y) > 0.05);
  if (open.length) rows.push({ level: 'warn', text: `${open.length} cut line${open.length > 1 ? 's are' : ' is'} not closed (${[...new Set(open.map(({ o }) => o.name || o.type))].slice(0, 3).join(', ')}) — the piece won't come free. Close the path or join the ends.` });
  // the same line twice
  const seen = new Map();
  let dup = 0;
  for (const { p } of paths) {
    const b = bounds([p]);
    const key = `${Math.round(b.minX * 5)}:${Math.round(b.minY * 5)}:${Math.round(b.w * 5)}:${Math.round(b.h * 5)}`;
    const len = totalLength([p]);
    const prev = seen.get(key);
    if (prev != null && Math.abs(prev - len) < Math.max(0.5, len * 0.01)) dup++; else seen.set(key, len);
  }
  if (dup) rows.push({ level: 'warn', text: `${dup} cut line${dup > 1 ? 's are' : ' is'} on top of another — it will be cut twice and can slice the liner. Delete the copy (often a stroke and a fill of the same shape).` });
  // tiny pieces
  const tiny = paths.filter(({ p }) => { const b = bounds([p]); return isClosed(p) && b.w < 2 && b.h < 2; });
  if (tiny.length) rows.push({ level: purpose === 'cut' ? 'warn' : 'info', text: `${tiny.length} piece${tiny.length > 1 ? 's are' : ' is'} smaller than 2 mm — ${purpose === 'cut' ? 'very hard to weed; dots and specks may lift' : 'the blade may tear it'}.` });
  // letters too small for vinyl
  if (purpose === 'cut') {
    const small = cutObjs.filter((o) => o.type === 'text' && o.h < 6.35);
    if (small.length) rows.push({ level: 'warn', text: `${small.length} line${small.length > 1 ? 's' : ''} of text ${small.length > 1 ? 'are' : 'is'} under ¼″ tall — hard to weed in vinyl. ½″ or taller is safest.` });
  }
  // heavy files
  const pts = paths.reduce((n, { p }) => n + p.length, 0);
  if (pts > 60000) rows.push({ level: 'info', text: `${pts.toLocaleString()} cut points — it will send slowly. Curves › Smooth or Simplify makes it lighter.` });
  const lenM = totalLength(paths.map(({ p }) => p)) / 1000;
  if (!rows.length) rows.push({ level: 'ok', text: `Cut lines look clean: ${paths.length} line${paths.length === 1 ? '' : 's'}, ${lenM.toFixed(1)} m of cutting.` });
  else rows.push({ level: 'info', text: `${paths.length} cut line${paths.length === 1 ? '' : 's'}, ${lenM.toFixed(1)} m of cutting.` });
  return rows;
}
