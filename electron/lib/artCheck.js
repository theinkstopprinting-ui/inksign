// Today board: each InkFlow order item's artwork downloaded and checked for the machine it's going to
// (size against the item, bleed for the Xerox, resolution, fonts, vector art for vinyl). Results are
// kept for 30 minutes so the board can refresh without downloading everything again.
const path = require('path');
const { preflight } = require('./preflight');

const cache = new Map();
const TTL = 30 * 60 * 1000;
const PRINTABLE = ['pdf', 'ai', 'png', 'jpg'];
const VECTOR = ['pdf', 'ai', 'eps', 'svg', 'dxf'];

/** items: [{ key, files: [{url,name}], widthIn, heightIn, target }] → { [key]: { level, notes } } */
async function checkItems(items, { download, now = Date.now } = {}) {
  const out = {};
  const one = async (it) => {
    const sig = `${it.key}|${(it.files || []).map((f) => f.url || f.name).join(',')}|${it.widthIn}x${it.heightIn}|${it.target}`;
    const hit = cache.get(sig);
    if (hit && now() - hit.at < TTL) { out[it.key] = hit.r; return; }
    let r;
    if (!(it.files || []).length) r = { level: 'bad', notes: [{ level: 'bad', text: 'No artwork on this item yet' }] };
    else {
      try {
        const files = [];
        for (const f of it.files.slice(0, 4)) {
          const { name, buf } = await download(f);
          const ext = path.extname(name).toLowerCase().slice(1).replace('jpeg', 'jpg');
          files.push({ name: path.basename(name), ext, base64: buf.toString('base64'), widthIn: it.widthIn, heightIn: it.heightIn });
        }
        const purpose = it.target === 'press' ? 'press' : it.target === 'printcut' ? 'printcut' : 'wide';
        const printable = files.filter((f) => PRINTABLE.includes(f.ext));
        let notes = printable.length ? await preflight(printable, { purpose, bleedIn: it.target === 'press' ? 0.125 : 0 }) : [];
        if (!files.some((f) => [...PRINTABLE, ...VECTOR].includes(f.ext))) notes.push({ level: 'warn', text: `No print file — ${files.map((f) => f.name).join(', ')} (need PDF, AI, EPS, SVG, PNG or JPG)` });
        if (it.target === 'studio' && !files.some((f) => VECTOR.includes(f.ext))) notes.push({ level: 'warn', text: 'Vinyl needs vector art (PDF, AI, EPS, SVG or DXF) — a picture will need tracing' });
        notes = notes.filter((n) => n.level !== 'info');
        const level = notes.some((n) => n.level === 'error') ? 'bad' : notes.some((n) => n.level === 'warn') ? 'warn' : 'ok';
        r = { level, notes: notes.map((n) => ({ level: n.level === 'error' ? 'bad' : n.level, text: n.text })) };
      } catch (e) { r = { level: 'warn', notes: [{ level: 'warn', text: `Couldn't check the artwork: ${e.message}` }] }; }
    }
    cache.set(sig, { at: now(), r });
    out[it.key] = r;
  };
  const todo = (items || []).slice(0, 40);
  await Promise.all([0, 1, 2].map(async () => { while (todo.length) await one(todo.shift()); }));
  return out;
}

module.exports = { checkItems, _cache: cache };
