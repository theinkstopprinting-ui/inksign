// Fonts used by a customer's PDF / AI / EPS: which are embedded (safe) and which aren't — those print
// in a stand-in font unless the font is on this PC. For each missing one, the closest installed font.
const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } = require('pdf-lib');

const clean = (n) => String(n || '').replace(/^\/?[A-Z]{6}\+/, '').replace(/^\//, '');
const tokens = (n) => clean(n).replace(/[_,]/g, '-').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/MT$|PS$|Std$/g, '').toLowerCase().split(/[\s-]+/).filter(Boolean);
const STYLE = new Set(['bold', 'italic', 'oblique', 'regular', 'light', 'black', 'heavy', 'medium', 'semibold', 'condensed', 'narrow', 'roman', 'book', 'demi', 'thin', 'extra', 'ultra', 'it', 'bd', 'bdit']);

function family(n) { return tokens(n).filter((t) => !STYLE.has(t)); }

/** Best installed match for a font name: same family first, then the most shared words */
function closest(name, installed) {
  const fam = family(name), want = tokens(name);
  let best = null, bestScore = 0;
  for (const f of installed) {
    const t = tokens(f.name), tf = family(f.name);
    const famHit = fam.length && fam.every((w) => tf.includes(w)) ? 10 : 0;
    const shared = want.filter((w) => t.includes(w)).length;
    const score = famHit + shared - Math.abs(t.length - want.length) * 0.1;
    if (score > bestScore) { bestScore = score; best = f.name; }
  }
  return bestScore >= 1 ? best : null;
}

const isInstalled = (name, installed) => {
  const want = tokens(name).join(' ');
  return installed.some((f) => tokens(f.name).join(' ') === want);
};

async function fontsInPdf(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const ctx = doc.context;
  const look = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const out = new Map();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    if (String(obj.get(PDFName.of('Type'))) !== '/Font') continue;
    const sub = String(obj.get(PDFName.of('Subtype')) || '');
    if (sub === '/Type3') continue;
    const name = clean(String(obj.get(PDFName.of('BaseFont')) || ''));
    if (!name) continue;
    let desc = look(obj.get(PDFName.of('FontDescriptor')));
    if (!desc && sub === '/Type0') {
      const kids = look(obj.get(PDFName.of('DescendantFonts')));
      const k0 = kids instanceof PDFArray ? look(kids.get(0)) : null;
      desc = k0 ? look(k0.get(PDFName.of('FontDescriptor'))) : null;
    }
    const embedded = !!(desc && (desc.get(PDFName.of('FontFile')) || desc.get(PDFName.of('FontFile2')) || desc.get(PDFName.of('FontFile3'))));
    const prev = out.get(name);
    out.set(name, { name, embedded: embedded || (prev ? prev.embedded : false) });
  }
  return [...out.values()];
}

function fontsInEps(text) {
  const names = new Set(), embedded = new Set();
  for (const m of text.matchAll(/%%(?:DocumentNeededResources|DocumentFonts|DocumentNeededFonts|\+):?\s*(?:font\s+)?([^\r\n]+)/g)) for (const n of m[1].replace(/^font\s+/, '').split(/\s+/)) if (n && !/^(font|procset|file|\(atend\))$/i.test(n)) names.add(clean(n));
  for (const m of text.matchAll(/\/([A-Za-z0-9+_-]{3,})\s+findfont/g)) names.add(clean(m[1]));
  for (const m of text.matchAll(/%%Begin(?:Font|Resource:\s*font)\s*:?\s*([^\s\r\n]+)/g)) embedded.add(clean(m[1]));
  return [...names].filter((n) => !/^(Courier|Helvetica|Times-Roman|Symbol)$/.test(n) || true).map((n) => ({ name: n, embedded: embedded.has(n) }));
}

/** → [{ name, embedded, installed, suggest }] */
async function checkFonts(buf, ext, installed) {
  let list = [];
  const head = buf.subarray(0, 8).toString('latin1');
  if (ext === 'eps' || head.startsWith('%!PS')) list = fontsInEps(buf.toString('latin1'));
  else list = await fontsInPdf(buf);
  return list.map((f) => {
    const inst = f.embedded ? true : isInstalled(f.name, installed);
    return { ...f, installed: inst, suggest: f.embedded || inst ? null : closest(f.name, installed) };
  }).sort((a, b) => Number(a.embedded || a.installed) - Number(b.embedded || b.installed));
}

module.exports = { checkFonts, closest, fontsInEps };
