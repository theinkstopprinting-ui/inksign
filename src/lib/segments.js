// Long-roll print & cut: split a tall job into segments, each with its own four registration marks, so
// the cutter only has to read marks a few feet apart. Splits go in the gaps between pieces (never through
// one), with room for the marks of both segments in the gap.
//   boxes: [{ minY, maxY }] of the pieces (mm, down the roll); sheetH: total length
//   maxLenMm: longest segment wanted; clearMm: room a frame edge needs (mark margin + size + a bit)
// → { frames: [{ y0, h }], of: frame index for each box, problems: [] }
export function planSegments(boxes, sheetH, { maxLenMm = 1219.2, clearMm = 25 } = {}) {
  const problems = [];
  if (!boxes.length) return { frames: [{ y0: 0, h: sheetH }], of: [], problems };
  // merged vertical runs of pieces, with the gaps between them
  const sorted = boxes.map((b, i) => ({ ...b, i })).sort((a, b) => a.minY - b.minY);
  const runs = [];
  for (const b of sorted) {
    const last = runs[runs.length - 1];
    if (last && b.minY < last.maxY + 2 * clearMm) last.maxY = Math.max(last.maxY, b.maxY);
    else runs.push({ minY: b.minY, maxY: b.maxY });
  }
  const cuts = []; // y of each split
  let y0 = 0;
  for (let k = 0; k < runs.length - 1; k++) {
    const gapMid = (runs[k].maxY + runs[k + 1].minY) / 2;
    const nextEnd = runs[k + 1].maxY + clearMm;
    // split here if the next run would make this segment too long
    if (nextEnd - y0 > maxLenMm) { cuts.push(gapMid); y0 = gapMid; }
  }
  const edges = [0, ...cuts, sheetH];
  const frames = edges.slice(1).map((e, k) => ({ y0: edges[k], h: e - edges[k] }));
  frames.forEach((f, k) => { if (f.h > maxLenMm + 0.5) problems.push(`Segment ${k + 1} is ${(f.h / 25.4).toFixed(1)}″ long — there's no gap to split it where the pieces are`); });
  const of = boxes.map((b) => { const c = (b.minY + b.maxY) / 2; return Math.max(0, frames.findIndex((f) => c >= f.y0 && c < f.y0 + f.h + 1e-6)); });
  boxes.forEach((b, i) => {
    const f = frames[of[i]];
    if (b.minY < f.y0 + clearMm - 0.01 || b.maxY > f.y0 + f.h - clearMm + 0.01) problems.push('A piece sits in the registration-mark area of its segment — leave more space at the top and bottom');
  });
  return { frames, of, problems: [...new Set(problems)] };
}
