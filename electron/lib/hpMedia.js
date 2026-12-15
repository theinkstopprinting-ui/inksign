// HP Latex media and print modes. InkSign ships the HP media presets (ids + every print mode with its
// exact PJL selectors, taken from the printer's own preset files). On a PC with Flexi, the shop's custom
// media (cloned presets like "Briteline IM2201") and Flexi's ICC profiles are picked up from Flexi's folders.
const fs = require('fs');
const path = require('path');
const os = require('os');

const BUNDLED = require('../printers/hp-latex/media.json');

const toMode = ([passes, inkDensity, efficiency, xpm, unidirectional]) => ({ passes, inkDensity, efficiency, xpm, unidirectional });
const densityPct = (L) => (Number(String(L).replace(/\D/g, '')) || 10) * 10;

function modeKey(m) { return `${m.passes}p-${m.inkDensity}-${m.efficiency ? 'E' : 'N'}${m.unidirectional ? '-U' : ''}`; }
function modeLabel(m) {
  return `${m.passes} pass · ${densityPct(m.inkDensity)}% ink${m.efficiency ? ' · efficiency' : ''}${m.unidirectional ? ' · one direction' : ''}`;
}

// Flexi / SAi install folders on this PC (any version)
function saiRoots() {
  if (process.platform !== 'win32' && !process.env.INKSIGN_SAI_ROOT) return [];
  const roots = [];
  if (process.env.INKSIGN_SAI_ROOT) roots.push(process.env.INKSIGN_SAI_ROOT);
  for (const base of [process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)']) {
    const sai = path.join(base, 'SAi');
    try { for (const d of fs.readdirSync(sai)) if (/production suite|flexi/i.test(d)) roots.push(path.join(sai, d)); } catch { /* no Flexi */ }
  }
  return roots;
}

function parseMediaXml(text) {
  const m = /<EngineOperations:Medium ([^>]*)>/.exec(text);
  if (!m) return null;
  const a = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
  const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const modes = [];
  const seen = new Set();
  for (const pm of text.matchAll(/<printmodeList:printmode ([^>]*)>([\s\S]*?)<\/printmodeList:printmode>/g)) {
    const at = Object.fromEntries([...pm[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    const sel = Object.fromEntries([...pm[2].matchAll(/<SelectorList:Selector key="([^"]*)" value="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    const mode = { passes: Number(at.Passes) || 6, inkDensity: sel.INKDENSITY || 'L10', efficiency: (sel.EFFICIENCYMODE || 'ON') === 'ON', xpm: sel.EXTENDEDPM, unidirectional: (at.Direction || 'bidir') !== 'bidir' };
    const k = modeKey(mode);
    if (!seen.has(k)) { seen.add(k); modes.push(mode); }
  }
  return { id: a.MediumId, name: unesc(a.longName || a.shortName || a.MediumId), category: a.CategoryId || '', modes, custom: !/^\d+$/.test(a.MediumId || '') };
}

// The printer's media list as Flexi last read it (…\DriverSettings\HP L25500\10_1_1_23\*.xml)
function flexiMedia(printerHost) {
  const out = [];
  if (!printerHost) return out;
  const folder = String(printerHost).trim().replace(/\./g, '_');
  for (const root of saiRoots()) {
    const dir = path.join(root, 'Jobs and Settings', 'DriverSettings', 'HP L25500', folder);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.xml')); } catch { continue; }
    for (const f of files) {
      try { const m = parseMediaXml(fs.readFileSync(path.join(dir, f), 'utf8')); if (m && m.modes.length) out.push(m); } catch { /* skip */ }
    }
    if (out.length) break;
  }
  return out;
}

// ---- The printer's own preset list (read from the printer: /DevMgmt/MediaHandlingCap.xml) ----
// Kept in memory and in a small file, so presets made on the printer's front panel appear in InkSign
// even without Flexi, and stay listed when the printer is asleep.
let cacheDir = null;
const printerLists = new Map(); // host → { at, list: [{ id, name }] }
function init({ dir } = {}) { cacheDir = dir || null; }
const hostKey = (h) => String(h || '').trim().toLowerCase();
const cacheFile = (h) => (cacheDir ? path.join(cacheDir, `hp-media-${hostKey(h).replace(/[^a-z0-9]+/g, '_')}.json`) : null);
function setPrinterMedia(host, list) {
  if (!host || !Array.isArray(list) || !list.length) return;
  const entry = { at: Date.now(), list: list.map((m) => ({ id: String(m.id), name: String(m.name) })) };
  printerLists.set(hostKey(host), entry);
  const f = cacheFile(host);
  if (f) { try { fs.writeFileSync(f, JSON.stringify(entry)); } catch { /* not important */ } }
}
function printerMedia(host) {
  const k = hostKey(host);
  if (!k) return null;
  if (!printerLists.has(k)) {
    const f = cacheFile(host);
    try { if (f && fs.existsSync(f)) printerLists.set(k, JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { /* ignore */ }
  }
  return printerLists.get(k) || null;
}
/** Refresh the printer's list if it's older than maxAgeMs (quietly — the printer may be asleep or off) */
async function refreshPrinterMedia(host, { maxAgeMs = 60000, timeoutMs = 4000 } = {}) {
  if (!host) return null;
  const cur = printerMedia(host);
  if (cur && Date.now() - cur.at < maxAgeMs) return cur;
  try {
    const list = await require('./hpStatus').mediaList(host, { timeoutMs });
    if (list.length) setPrinterMedia(host, list);
  } catch { /* asleep or unreachable: keep what we had */ }
  return printerMedia(host);
}

// A preset made on the printer is a copy of one of HP's — it has the same print modes. Pick the
// HP preset it was most likely made from by its name (paper, banner, mesh, textile, film…).
const PARENTS = [
  [/backlit|back.?lit/i, '150110'], [/perf|window|one.?view/i, '150203'], [/static\s*cling|cling/i, '150100'],
  [/photo|gloss.*paper|satin.*paper|paper.*(gloss|satin)/i, '200210'], [/wall\s*paper|wallcover/i, '200200'],
  [/paper|poster|bond|billboard/i, '200101'], [/canvas/i, '350206'], [/textile|fabric|flag/i, '350101'],
  [/mesh|scrim/i, '100200'], [/banner/i, '100100'], [/tyvek|polyprop|synthetic|\bpp\b|\bpe\b|hdpe/i, '250100'],
  [/film|pet|polyester|clear/i, '300100'], [/vinyl|adhesive|wrap|cast|calendered|reflective/i, '150100'],
];
function parentFor(name) {
  for (const [re, id] of PARENTS) if (re.test(name)) return id;
  return '150100';
}

/** Media for this printer: the printer's own list (when InkSign has read it), Flexi's details when Flexi
 *  is on this PC, and InkSign's bundled HP presets for everything else */
function listMedia(printerHost) {
  const fromFlexi = flexiMedia(printerHost);
  const base = BUNDLED.media.map((m) => ({ id: m.id, name: m.name, category: m.category, modes: m.modes.map(toMode), custom: false }));
  const byId = new Map(base.map((m) => [m.id, m]));
  for (const m of fromFlexi) byId.set(m.id, m);
  const pm = printerMedia(printerHost);
  if (pm) {
    for (const p of pm.list) {
      const have = byId.get(p.id);
      if (have) { if (have.custom && p.name && have.name !== p.name) byId.set(p.id, { ...have, name: p.name }); continue; }
      // made on the printer and not known yet: same modes as the HP preset it was most likely copied from
      const parent = byId.get(parentFor(p.name)) || byId.get('150100') || base[0];
      byId.set(p.id, { id: p.id, name: p.name, category: parent.category, modes: parent.modes, custom: true, fromPrinter: true, basedOn: parent.name });
    }
  }
  const out = [...byId.values()];
  if (pm) {
    // presets deleted on the printer: drop the shop's own ones that it no longer lists
    const onPrinter = new Set(pm.list.map((p) => p.id));
    return out.filter((m) => !m.custom || onPrinter.has(m.id)).sort(sortMedia);
  }
  return out.sort(sortMedia);
}
const sortMedia = (a, b) => (a.custom === b.custom ? a.name.localeCompare(b.name) : a.custom ? -1 : 1);

function findMedia(list, id) { return list.find((m) => m.id === id) || list.find((m) => m.id === '150100') || list[0]; }

// Flexi's ICC profiles for this model, e.g. "Generic Self-Adhesive Vinyl_8p_CMYKcm_90.icc"
function flexiProfiles(model) {
  const sub = model === 'hp-latex-115' ? 'HP Latex 115' : 'HP Latex 335';
  const out = [];
  for (const root of saiRoots()) {
    const dir = path.join(root, 'ICCProfile', sub);
    try {
      for (const f of fs.readdirSync(dir)) if (/\.ic[cm]$/i.test(f)) out.push({ file: path.join(dir, f), name: f.replace(/\.ic[cm]$/i, ''), ...parseProfileName(f) });
    } catch { /* none */ }
  }
  return out;
}
function parseProfileName(f) {
  const m = /^(.*)_(\d+)pU?_(CMYK\w*)_(\d+)/.exec(String(f).replace(/\.ic[cm]$/i, ''));
  return m ? { media: m[1], passes: Number(m[2]), inks: m[3], density: Number(m[4]) } : { media: String(f).replace(/\.ic[cm]$/i, '') };
}

/** Best Flexi profile for a media + mode: same media and passes (closest ink density), else same media */
function suggestProfile(profiles, mediaName, mode) {
  const mine = profiles.filter((p) => p.media && mediaName && p.media.toLowerCase() === String(mediaName).toLowerCase());
  if (!mine.length) return null;
  const want = densityPct(mode?.inkDensity);
  const same = mine.filter((p) => p.passes === Number(mode?.passes));
  const pool = same.length ? same : mine;
  return pool.slice().sort((a, b) => Math.abs((a.density || 0) - want) - Math.abs((b.density || 0) - want))[0];
}

module.exports = { init, setPrinterMedia, printerMedia, refreshPrinterMedia, parentFor, listMedia, findMedia, flexiMedia, flexiProfiles, suggestProfile, parseMediaXml, parseProfileName, modeKey, modeLabel, densityPct, saiRoots, BUNDLED };
