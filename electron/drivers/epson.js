// Epson SureColor wide-format printers (SC-T2170 24" plotter, SC-F570 24" sublimation).
//
// For now jobs print through Epson's own Windows driver (see lib/epsonPrint.js): InkSign does the
// layout, nesting and tiling, renders the pages and hands them to the Epson queue; Epson's driver does
// the colour, dots and head. Paper type and quality come from the queue's Printing Preferences
// ("Epson settings" button below opens them).
//
// "Save what Epson's driver sends" prints InkSign's test page to a file instead of the printer — no
// paper or ink — so InkSign's own direct Epson driver can be matched to it, the same way the HP Latex
// and the 7900 DTF were matched to Flexi and AcroRIP.
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../transports');
const { makeTestPdf } = require('../lib/testPdf');
const E = require('../lib/epsonPrint');

const MODELS = {
  'epson-sc-t2170': {
    name: 'Epson SureColor SC-T2170', maxWidthIn: 24, driverMatch: /SC-T2100|SC-T2170/i,
    inks: ['Matte Black', 'Photo Black', 'Cyan', 'Magenta', 'Yellow'],
    note: 'Plans, posters and proofs on roll or cut sheets up to 24".',
  },
  'epson-sc-f570': {
    name: 'Epson SureColor SC-F570 (sublimation)', maxWidthIn: 24, driverMatch: /SC-F500|SC-F570|SC-F571/i,
    inks: ['Black', 'Cyan', 'Magenta', 'Yellow'],
    note: 'Dye-sublimation transfer paper up to 24". Prints come out mirrored only if the job is mirrored (turn on Mirror in the job).',
  },
};

const fields = [
  { key: 'model', label: 'Printer model', type: 'select', default: 'epson-sc-t2170',
    options: Object.entries(MODELS).map(([value, m]) => ({ value, label: `${m.name} (up to ${m.maxWidthIn}")` })) },
  { key: 'queue', label: 'Epson\'s Windows printer', type: 'printer', required: true, placeholder: '— choose the Epson printer —',
    help: 'The printer Epson\'s installer added to Windows (e.g. "EPSON SC-T2100 Series"). Paper type and quality are set in its Printing Preferences — use the Epson settings button.' },
  { key: 'host', label: 'Printer IP address', type: 'text',
    help: 'Used for the live status and ink levels. "Find the IP" reads it from Windows; otherwise it\'s on the printer\'s screen under Settings → Network Settings.' },
  { key: 'rollWidthIn', label: 'Roll width (in)', type: 'number', default: 24, help: 'The width of the roll you normally load. Jobs wider than this are refused.' },
  { key: 'dpi', label: 'Detail sent to the driver', type: 'select', default: '360',
    options: [{ value: '300', label: '300 dpi (fastest)' }, { value: '360', label: '360 dpi (Epson\'s native — normal)' }, { value: '720', label: '720 dpi (fine text and lines, slower)' }] },
];

const ACTIONS = [
  { id: 'findIp', label: 'Find the IP', help: 'Reads the printer\'s network address from its Windows printer.' },
  { id: 'prefs', label: 'Epson settings', help: 'Opens Epson\'s Printing Preferences on this PC: paper type, quality, roll or sheet.' },
  { id: 'capture', label: 'Save what Epson\'s driver sends (no printing)', help: 'Prints InkSign\'s test page to a file in Downloads\\InkSign captures — no paper or ink. Used to build InkSign\'s own Epson driver.' },
];

const modelOf = (cfg) => MODELS[cfg.model] || MODELS['epson-sc-t2170'];

function missing(cfg) { return cfg.queue ? [] : ['Epson\'s Windows printer']; }

async function checkStatus(cfg) {
  const miss = missing(cfg);
  if (miss.length) return { state: 'setup', message: `Needs setup: ${miss.join(', ')}` };
  if (T.IS_WIN) {
    const list = await T.listPrinters();
    if (!list.some((p) => p.name === cfg.queue)) return { state: 'error', message: `Windows has no printer called "${cfg.queue}" — install Epson's driver or pick the printer again` };
  }
  if (!cfg.host) return { state: 'ok', message: `Ready through Epson's driver (${cfg.queue}) — add the IP for ink levels` };
  try {
    const st = await require('../lib/printerStatus').status(cfg.host, { timeoutMs: 2500 });
    const ink = st.supplies.filter((s) => s.percent != null).map((s) => `${s.name.replace(/\s*ink.*$/i, '')} ${s.percent}%`).join(', ');
    const words = st.state === 'error' ? (st.errors[0] || st.alerts[0] || 'Needs attention') : st.state === 'busy' ? 'Printing' : st.state === 'warning' ? (st.errors[0] || 'Ready (check the panel)') : 'Ready';
    return { state: st.state === 'error' ? 'error' : st.state === 'busy' ? 'busy' : 'ok', message: `${words} at ${cfg.host}${ink ? ` — ink: ${ink}` : ''}`, supplies: st.supplies };
  } catch {
    const ok = await T.tcpReachable(cfg.host, 9100);
    return ok ? { state: 'ok', message: `Online at ${cfg.host}` } : { state: 'error', message: `No answer from ${cfg.host} — is the printer on and on the WiFi?` };
  }
}

async function printBytes(cfg, pdf, { jobName, options = {}, progress, signal, toFile } = {}) {
  const m = modelOf(cfg);
  const roll = Math.min(m.maxWidthIn, Number(options.rollWidthIn) || Number(cfg.rollWidthIn) || m.maxWidthIn);
  const sizes = await E.pageSizes(pdf);
  for (const [i, s] of sizes.entries()) {
    if (Math.min(s.wIn, s.hIn) > roll + 0.01) throw new Error(`Page ${i + 1} (${s.wIn.toFixed(1)}" × ${s.hIn.toFixed(1)}") is wider than the ${roll}" roll either way`);
  }
  let last = 0;
  const r = await E.printPdf(pdf, {
    queue: cfg.queue, dpi: Number(options.dpi || cfg.dpi) || 360, jobName, toFile, signal,
    onProgress: (f, text) => { if (progress && Date.now() - last > 700) { last = Date.now(); progress(text, f); } },
  });
  const area = sizes.reduce((s, p) => s + p.wIn * p.hIn, 0);
  if (toFile) return { ...r, message: `Saved what Epson's driver sends to ${path.basename(toFile)} (${((r.bytes || 0) / 1048576).toFixed(1)} MB) — nothing was printed` };
  return { ...r, message: `Sent to ${cfg.queue}: ${sizes.length} page${sizes.length > 1 ? 's' : ''}, ${(area / 144).toFixed(1)} sq ft — paper type and quality from Epson's Printing Preferences` };
}

async function testPdf(cfg, deviceName) {
  const w = Math.min(10, Number(cfg.rollWidthIn) || 10);
  return makeTestPdf({ widthIn: w, heightIn: 6, title: `InkSign test — ${deviceName || modelOf(cfg).name}`, subtitle: `Printed through Epson's driver · ${new Date().toLocaleString()}` });
}

async function sendTest(cfg, { jobName = 'InkSign test', deviceName, progress, signal } = {}) {
  return printBytes(cfg, await testPdf(cfg, deviceName), { jobName, progress, signal });
}

const TYPES = ['.pdf', '.png', '.jpg', '.jpeg'];
async function imageToPdf(file) {
  const { PDFDocument } = require('pdf-lib');
  const bytes = fs.readFileSync(file);
  const doc = await PDFDocument.create();
  const img = /\.png$/i.test(file) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const ppi = require('../lib/preflight')[/\.png$/i.test(file) ? 'pngInfo' : 'jpegInfo'](bytes)?.dpi || 150;
  const w = (img.width / ppi) * 72, h = (img.height / ppi) * 72;
  doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  return Buffer.from(await doc.save());
}

async function sendFile(cfg, filePath, ctx = {}) {
  const ext = path.extname(filePath).toLowerCase();
  if (!TYPES.includes(ext)) throw new Error(`The Epson prints ${TYPES.join(', ')}`);
  const pdf = ext === '.pdf' ? fs.readFileSync(filePath) : await imageToPdf(filePath);
  return printBytes(cfg, pdf, { jobName: ctx.jobName || path.basename(filePath), options: ctx.options || {}, progress: ctx.progress, signal: ctx.signal });
}

// Buttons in the device's settings. Each returns { message, patch? } (patch = settings to fill in).
async function action(id, cfg, { deviceName } = {}) {
  if (id === 'findIp') {
    if (!cfg.queue) throw new Error('Pick Epson\'s Windows printer first');
    const a = await E.queueAddress(cfg.queue);
    if (a?.host) return { message: `Found ${a.host} (port ${a.port})`, patch: { host: a.host } };
    if (a?.wsd) return { message: 'Windows reaches this printer by WSD, which has no fixed address — read the IP on the printer\'s screen (Settings → Network Settings) and type it in.' };
    return { message: `Windows doesn't list an address for this printer${a?.port ? ` (port ${a.port})` : ''} — read it on the printer's screen and type it in.` };
  }
  if (id === 'prefs') {
    if (!cfg.queue) throw new Error('Pick Epson\'s Windows printer first');
    if (!T.IS_WIN) throw new Error('Epson\'s settings open on the Windows PCs only');
    require('child_process').spawn('rundll32.exe', ['printui.dll,PrintUIEntry', '/e', '/n', cfg.queue], { detached: true, stdio: 'ignore' }).unref();
    return { message: 'Epson\'s Printing Preferences are open on this PC — set the paper type and quality there and press OK.' };
  }
  if (id === 'capture') {
    if (!cfg.queue) throw new Error('Pick Epson\'s Windows printer first');
    const dir = path.join(os.homedir(), 'Downloads', 'InkSign captures');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const file = path.join(dir, `${cfg.model || 'epson'} test ${stamp}.prn`);
    const r = await printBytes(cfg, await testPdf(cfg, deviceName), { jobName: 'InkSign capture', toFile: file });
    return { message: r.message, file };
  }
  throw new Error(`Unknown action ${id}`);
}

function describe(cfg) { return `${modelOf(cfg).name} · Epson driver · ${cfg.dpi || 360} dpi`; }

module.exports = {
  id: 'epson', name: 'Epson SureColor — through Epson\'s Windows driver', kind: 'printer',
  fields, actions: ACTIONS, fileTypes: TYPES, missing, checkStatus, sendTest, sendFile, printBytes, action, describe, MODELS,
};
