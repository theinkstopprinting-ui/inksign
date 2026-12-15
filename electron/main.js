const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const store = require('./store');
const queue = require('./queue');
const drivers = require('./drivers');
const T = require('./transports');
const fs = require('fs');
const fonts = require('./fonts');
const inkflow = require('./inkflow');
const watchFolders = require('./watchFolders');
const updates = require('./updates');
const shop = require('./shop');
const printSrv = require('./server');
const capture = require('./capture');
const { generate } = require('./lib/cutterLang');
const { buildPrintCutPdf, toMarkOrigin, markDistances } = require('./lib/printCutPdf');
const { impose } = require('./lib/impose');
const { layoutWide, buildWidePdf } = require('./lib/wideFormat');
const { PDFDocument } = require('pdf-lib');

let win = null;
// Self-test of an installed copy: InkSign.exe --smoke-test=C:\path\result.json
const smokeArg = process.argv.find((a) => a.startsWith('--smoke-test='));
const smoke = smokeArg ? require('./smoke').start(smokeArg.slice('--smoke-test='.length)) : null;

// notices shown in the app also go to the log file (for support files)
function notifyUi(m) {
  try { require('./log').log('note', m); } catch { /* no log */ }
  if (win && !win.isDestroyed()) win.webContents.send('app:notice', m);
}
process.on('uncaughtException', (e) => { try { require('./log').log('error', 'Uncaught:', e); } catch { /* no log */ } });
process.on('unhandledRejection', (e) => { try { require('./log').log('error', 'Unhandled:', e instanceof Error ? e : String(e)); } catch { /* no log */ } });

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640,
    backgroundColor: '#000000', title: 'InkSign', show: !smoke,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.removeMenu();
  // errors from the screens go to the log too
  win.webContents.on('console-message', (_e, level, message, line, source) => { if (level >= 3) require('./log').log('ui', `${message} (${String(source || '').split('/').pop()}:${line})`); });
  win.webContents.on('render-process-gone', (_e, d) => require('./log').log('error', 'Screen crashed:', d.reason));
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

function registerIpc() {
  ipcMain.handle('catalog', () => drivers.catalog());
  ipcMain.handle('devices:list', () => store.getDevices());
  ipcMain.handle('devices:fieldOptions', async (_e, driverId, key, cfg) => {
    if (driverId === 'hp-latex' && key === 'hpMedia' && cfg?.host) await require('./lib/hpMedia').refreshPrinterMedia(cfg.host);
    return drivers.fieldOptions(driverId, key, cfg);
  });
  ipcMain.handle('devices:action', async (_e, driverId, actionId, cfg, deviceName) => {
    const r = await drivers.action(driverId, actionId, cfg, { deviceName });
    if (r && r.file) shell.showItemInFolder(r.file);
    return r;
  });
  // Device setup and calibration are owner-only when sign-in is on
  ipcMain.handle('devices:save', (_e, d) => { shop.requireOwner(); const r = store.saveDevice(d); shop.changed(); return r; });
  ipcMain.handle('devices:delete', (_e, id) => { shop.requireOwner(); store.deleteDevice(id); shop.changed(); });
  ipcMain.handle('devices:status', async (_e, id) => {
    const d = store.getDevice(id);
    if (!d) return { state: 'error', message: 'Device not found' };
    try { return await drivers.get(d.driver).checkStatus(d.config); }
    catch (e) { return { state: 'error', message: e.message }; }
  });

  ipcMain.handle('system:printers', () => T.listPrinters());
  ipcMain.handle('system:comports', () => T.listComPorts());
  ipcMain.handle('system:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('jobs:list', () => store.getJobs());
  ipcMain.handle('jobs:sendTest', (_e, deviceId) => queue.add({ deviceId, action: 'test' }));
  ipcMain.handle('jobs:sendFile', async (_e, deviceId) => {
    const d = store.getDevice(deviceId);
    if (!d) throw new Error('Device not found');
    const types = drivers.get(d.driver).fileTypes.map((t) => t.replace('.', ''));
    const r = await dialog.showOpenDialog(win, {
      title: `Send a file to ${d.name}`, properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Supported files', extensions: types }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((filePath) => queue.add({ deviceId, action: 'file', filePath }));
  });
  ipcMain.handle('jobs:sendCut', (_e, deviceId, { name, panels, overrides, inkflow: ifl }) => {
    const d = store.getDevice(deviceId);
    if (!d) throw new Error('Device not found');
    if (d.kind !== 'cutter') throw new Error(`${d.name} is not a cutter`);
    const dir = path.join(app.getPath('userData'), 'cutjobs');
    fs.mkdirSync(dir, { recursive: true });
    return panels.map((p) => {
      const file = path.join(dir, `${store.newId()}.json`);
      fs.writeFileSync(file, JSON.stringify({ paths: p.paths, overrides: overrides || {} }));
      // A new vinyl color waits until it's loaded: held with a "load … vinyl" message, released from the queue.
      return queue.add({ deviceId, action: 'paths', filePath: file, name: panels.length > 1 ? `${name} — ${p.name}` : name, inkflow: ifl, hold: !!p.hold, holdMessage: p.holdMessage, meta: p.meta || null });
    });
  });

  ipcMain.handle('files:savePng', async (_e, name, dataUrl) => {
    const r = await dialog.showSaveDialog(win, { title: 'Save picture', defaultPath: `${String(name || 'mockup').replace(/[\\/:*?"<>|]+/g, '-')}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(String(dataUrl).split(',')[1], 'base64'));
    return r.filePath;
  });

  // Proofs to InkFlow: builds the same PDF the job prints (or takes a PNG mockup) and attaches it to the order.
  ipcMain.handle('proof:send', async (_e, orderId, { kind, name, note, payload, sendForApproval, message }) => {
    let bytes;
    if (kind === 'png') bytes = Buffer.from(String(payload.dataUrl).split(',')[1], 'base64');
    else if (kind === 'wide') bytes = (await buildWidePdf(layoutWide({ items: payload.items, ...payload.opts }), { showGrommets: true, white: payload.opts.white ? { ...payload.opts.white } : null })).pdf;
    else if (kind === 'press') bytes = (await impose(pressSource(payload.src), payload.opts)).pdf;
    else if (kind === 'printcut') bytes = await buildPrintCutPdf({ ...payload.job, cutContour: true });
    else if (kind === 'design') bytes = await require('./lib/proofPdf').buildProofPdf(payload.scene, { shop: store.getSettings().shopName || 'The Ink Stop', ...payload.info });
    else throw new Error('Unknown proof');
    bytes = Buffer.from(bytes);
    // the customer's approval page shows a picture: the PNG itself, or the PDF's first page drawn
    let preview = null;
    if (sendForApproval) {
      if (bytes.subarray(0, 4).toString('latin1') === '%PDF') {
        const g = await require('./lib/ghostscript').run(['-sDEVICE=png16m', '-r110', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', '-dFirstPage=1', '-dLastPage=1', '-o', '/out/p.png', '/in/p.pdf'], { files: { '/in/p.pdf': bytes }, outputs: ['/out/p.png'] });
        preview = g.out && g.out['/out/p.png'] ? Buffer.from(g.out['/out/p.png']) : null;
        if (!preview) throw new Error('Couldn\'t draw a picture of the proof for the customer');
      } else preview = bytes;
    }
    return inkflow.sendProof(store.getSettings().inkflow || {}, orderId, { name, note, bytes, preview, sendForApproval, message });
  });
  // Variable data: one page per row on the template, returned as a PDF to impose
  ipcMain.handle('vdp:build', async (_e, template, o) => {
    const { buildVdp, numberRows } = require('./lib/vdp');
    let tpl = null;
    if (template) {
      const bytes = Buffer.from(template.base64, 'base64');
      tpl = template.ext === 'pdf' ? { pdf: bytes } : { image: { bytes, png: template.ext === 'png' } };
    }
    const rows = o.source === 'csv' ? (o.rows || []) : numberRows(o.numbers || {});
    // Only fonts from the installed-fonts list may be read
    const installed = new Set((await fonts.listFonts()).map((f) => f.file));
    for (const f of o.fields || []) if (f.fontFile && !installed.has(f.fontFile)) delete f.fontFile;
    const pdf = await buildVdp({ template: tpl, rows, fields: o.fields, widthIn: o.widthIn, heightIn: o.heightIn, bleedIn: o.bleedIn, imageDir: o.imageDir || null });
    return { base64: pdf.toString('base64'), pages: rows.length, missingImages: pdf.missingImages || [] };
  });
  ipcMain.handle('vdp:pickImageDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Folder with the pictures named in the list', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('vdp:openCsv', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Open a list', properties: ['openFile'], filters: [{ name: 'CSV / text', extensions: ['csv', 'txt', 'tsv'] }] });
    return r.canceled ? null : fs.readFileSync(r.filePaths[0], 'utf8');
  });
  ipcMain.handle('preflight:check', (_e, items, opts) => require('./lib/preflight').preflight(items, opts));

  // ---- Color management: ICC profiles ----
  const profDir = () => { const d = path.join(app.getPath('userData'), 'profiles'); fs.mkdirSync(d, { recursive: true }); return d; };
  const wasmPath = () => require.resolve('lcms-wasm/dist/lcms.wasm');
  ipcMain.handle('color:wasm', () => fs.readFileSync(wasmPath()));
  ipcMain.handle('color:profiles', () => store.getSettings().iccProfiles || []);
  ipcMain.handle('color:pickProfile', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Add an ICC color profile', properties: ['openFile'], filters: [{ name: 'ICC profile', extensions: ['icc', 'icm'] }] });
    if (r.canceled) return null;
    return { fileName: path.basename(r.filePaths[0]), bytes: fs.readFileSync(r.filePaths[0]) };
  });
  ipcMain.handle('color:addProfile', (_e, { fileName, bytes, name, space }) => {
    shop.requireOwner();
    const id = store.newId();
    fs.writeFileSync(path.join(profDir(), `${id}.icc`), Buffer.from(bytes));
    const list = [...(store.getSettings().iccProfiles || []), { id, fileName, name: name || fileName, space }];
    store.saveSettings({ iccProfiles: list });
    return list;
  });
  ipcMain.handle('color:removeProfile', (_e, id) => {
    shop.requireOwner();
    try { fs.unlinkSync(path.join(profDir(), `${id}.icc`)); } catch { /* already gone */ }
    const s = store.getSettings();
    const list = (s.iccProfiles || []).filter((p) => p.id !== id);
    const assigned = Object.fromEntries(Object.entries(s.colorProfiles || {}).filter(([, v]) => v.profileId !== id));
    store.saveSettings({ iccProfiles: list, colorProfiles: assigned });
    return list;
  });
  ipcMain.handle('color:profileBytes', (_e, id) => fs.readFileSync(path.join(profDir(), `${String(id).replace(/[^\w-]/g, '')}.icc`)));

  // ---- Clip-art library ----
  ipcMain.handle('library:list', () => store.getLibrary());
  ipcMain.handle('library:save', (_e, item) => { const r = store.saveLibraryItem(item); shop.changed(); return r; });
  ipcMain.handle('library:delete', (_e, id) => { store.deleteLibraryItem(id); shop.changed(); });

  // ---- Live cutter control ----
  const cutterOf = (id) => {
    const d = store.getDevice(id);
    if (!d || d.kind !== 'cutter') throw new Error('Pick a cutter');
    return d;
  };
  const pushDevice = (d) => { if (win && !win.isDestroyed()) win.webContents.send('devices:update', d); return d; };
  ipcMain.handle('cutter:jog', async (_e, id, { dx = 0, dy = 0, to } = {}) => {
    const d = cutterOf(id);
    const st = d.state || {};
    const maxY = (Number(d.config.mediaWidthIn) || 24) * 25.4;
    let x = to ? to.x : (Number(st.jogX) || 0) + dx;
    let y = to ? to.y : (Number(st.jogY) || 0) + dy;
    x = Math.max(0, Math.min(x, 50000)); y = Math.max(0, Math.min(y, maxY));
    await drivers.get(d.driver).jog(d.config, x, y);
    return pushDevice(store.setDeviceState(id, { jogX: x, jogY: y }));
  });
  ipcMain.handle('cutter:setStart', (_e, id, here) => {
    const d = cutterOf(id);
    const st = d.state || {};
    const patch = here ? { startX: Number(st.jogX) || 0, startY: Number(st.jogY) || 0, rollUsedMm: 0 } : { startX: 0, startY: 0, jogX: 0, jogY: 0, rollUsedMm: 0 };
    return pushDevice(store.setDeviceState(id, patch));
  });
  ipcMain.handle('cutter:roll', (_e, id, patch) => pushDevice(store.setDeviceState(cutterOf(id).id, {
    ...(patch.continueRoll !== undefined ? { continueRoll: !!patch.continueRoll } : {}),
    ...(patch.newRoll ? { rollUsedMm: 0, rollLoadedAt: Date.now() } : {}),
    ...(patch.rollUsedMm !== undefined ? { rollUsedMm: Math.max(0, Number(patch.rollUsedMm) || 0) } : {}),
  })));
  ipcMain.handle('cutter:pause', (_e, id, paused) => { cutterOf(id); queue.setPaused(id, paused); return pushDevice(store.getDevice(id)); });
  ipcMain.handle('cutter:cancel', async (_e, id) => {
    const d = cutterOf(id);
    const n = queue.cancelWaiting(id);
    let spooled = 0;
    try { spooled = await drivers.get(d.driver).cancelSpool(d.config); } catch { /* not a printer-queue cutter */ }
    return { cancelled: n, spooled };
  });
  ipcMain.handle('files:openArt', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import artwork', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Artwork', extensions: ['svg', 'pdf', 'ai', 'dxf', 'eps', 'png', 'jpg', 'jpeg'] }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((f) => {
      const ext = path.extname(f).toLowerCase().slice(1);
      const name = path.basename(f, path.extname(f));
      const buf = fs.readFileSync(f);
      if (ext === 'svg' || ext === 'dxf') return { name, ext, text: buf.toString('utf8') };
      if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') return { name, ext, dataUrl: `data:image/${ext === 'png' ? 'png' : 'jpeg'};base64,${buf.toString('base64')}` };
      // .ai saved with "PDF compatible" starts with %PDF; true EPS / old AI do not.
      const isPdf = buf.subarray(0, 1024).toString('latin1').includes('%PDF');
      if (ext === 'eps' || !isPdf) return { name, ext, error: 'EPS and older Illustrator files need a PostScript reader. Save as PDF or SVG instead (Illustrator: Save As > PDF, or keep "Create PDF Compatible File" checked).' };
      return { name, ext, base64: buf.toString('base64') };
    });
  });
  // ---- Design workspace ----
  // Open artwork to edit: PDF / AI / EPS come back as a PDF with text outlined and CutContour marked
  ipcMain.handle('design:openArt', async (_e, multi = true) => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import artwork', properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'Artwork', extensions: ['pdf', 'ai', 'eps', 'svg', 'dxf', 'png', 'jpg', 'jpeg'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (r.canceled) return [];
    const { prepareArt } = require('./lib/artPrep');
    const gs = require('./lib/ghostscript');
    const out = [];
    for (const f of r.filePaths) {
      const ext = path.extname(f).toLowerCase().slice(1);
      const name = path.basename(f, path.extname(f));
      const buf = fs.readFileSync(f);
      try {
        if (ext === 'svg' || ext === 'dxf') out.push({ name, ext, text: buf.toString('utf8') });
        else if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') out.push({ name, ext, dataUrl: `data:image/${ext === 'png' ? 'png' : 'jpeg'};base64,${buf.toString('base64')}` });
        else {
          const prep = await prepareArt(buf, ext, gs);
          out.push({ name, ext, base64: prep.pdf.toString('base64'), notes: prep.notes });
        }
      } catch (e) { out.push({ name, ext, error: e.message }); }
    }
    return out;
  });
  const designDir = () => { const d = path.join(app.getPath('userData'), 'designjobs'); fs.mkdirSync(d, { recursive: true }); return d; };
  const safeName = (s) => String(s || 'design').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60);
  ipcMain.handle('design:export', async (_e, format, scene, name, text) => {
    const filters = { pdf: [{ name: 'PDF', extensions: ['pdf'] }], eps: [{ name: 'EPS', extensions: ['eps'] }], svg: [{ name: 'SVG', extensions: ['svg'] }] }[format];
    if (!filters) throw new Error('Unknown format');
    const r = await dialog.showSaveDialog(win, { title: `Export ${format.toUpperCase()}`, defaultPath: `${safeName(name)}.${format}`, filters });
    if (r.canceled || !r.filePath) return null;
    if (format === 'svg') { fs.writeFileSync(r.filePath, String(text)); return r.filePath; }
    const { buildDesignPdf } = require('./lib/designPdf');
    // several pages: one scene per page, joined into one PDF
    const pdf = Array.isArray(scene) ? await joinedPdf(scene, 'spot', name) : (await buildDesignPdf(scene, { cut: 'spot', title: name })).pdf;
    if (format === 'pdf') { fs.writeFileSync(r.filePath, pdf); return r.filePath; }
    const gs = require('./lib/ghostscript');
    const g = await gs.run(['-sDEVICE=eps2write', '-dNoOutputFonts', '-sOutputFile=/out/art.eps', '/in/art.pdf'], { files: { '/in/art.pdf': pdf }, outputs: ['/out/art.eps'] });
    if (g.code !== 0 || !g.out['/out/art.eps']) throw new Error('Could not write the EPS file');
    fs.writeFileSync(r.filePath, g.out['/out/art.eps']);
    return r.filePath;
  });
  // one PDF from several page scenes (multi-page designs)
  const joinedPdf = async (scenes, cut, title) => {
    const { buildDesignPdf } = require('./lib/designPdf');
    const { PDFDocument } = require('pdf-lib');
    const out = await PDFDocument.create();
    out.setTitle(title || 'InkSign design'); out.setCreator('InkSign');
    for (const sc of scenes) {
      const one = await PDFDocument.load((await buildDesignPdf(sc, { cut, title })).pdf);
      for (const pg of await out.copyPages(one, one.getPageIndices())) out.addPage(pg);
    }
    return Buffer.from(await out.save({ useObjectStreams: false }));
  };
  ipcMain.handle('design:pagesPdf', async (_e, scenes, cut, title) => (await joinedPdf(scenes, cut || 'omit', title)).toString('base64'));
  // ---- HP real ink use: the printer's own counters, read every few hours, against InkSign's estimates ----
  const hpSnap = async () => {
    const { usageTotals } = require('./lib/hpStatus');
    for (const d of store.getDevices().filter((x) => x.driver === 'hp-latex' && x.config?.host)) {
      try {
        const t = await usageTotals(d.config.host, { timeoutMs: 8000 });
        if (t.totalMl == null && t.areaSqFt == null) continue;
        const snaps = [...(d.state?.usageSnaps || []), { at: Date.now(), totalMl: t.totalMl, inkMl: t.inkMl, areaSqFt: t.areaSqFt }].slice(-120);
        store.setDeviceState(d.id, { usageSnaps: snaps });
      } catch { /* asleep or off — try again later */ }
    }
  };
  setTimeout(hpSnap, 90 * 1000);
  setInterval(hpSnap, 4 * 3600 * 1000);
  ipcMain.handle('hp:inkCheck', async (_e, { snapNow } = {}) => {
    if (snapNow) await hpSnap();
    const usage = store.getUsage();
    const factors = store.getSettings().inkFactor || {};
    return store.getDevices().filter((x) => x.driver === 'hp-latex').map((d) => {
      const snaps = (store.getDevice(d.id).state?.usageSnaps || []).filter((s) => s.totalMl != null);
      const first = snaps[0], last = snaps[snaps.length - 1];
      const est = first && last ? usage.filter((u) => u.deviceName === d.name && u.date >= first.at && u.date <= last.at) : [];
      const estMl = est.reduce((s, u) => s + (Number(u.inkMl) || 0), 0);
      const actualMl = first && last ? last.totalMl - first.totalMl : null;
      const estSqFt = est.reduce((s, u) => s + (Number(u.printedSqFt) || 0), 0);
      return { id: d.id, name: d.name, since: first?.at || null, lastRead: last?.at || null, reads: snaps.length, actualMl, estMl, estSqFt, jobs: est.length,
        factor: actualMl != null && estMl > 5 ? actualMl / estMl : null, using: Number(factors[d.id]) || null, perColor: last?.inkMl || null };
    });
  });
  ipcMain.handle('hp:useFactor', (_e, id, factor) => {
    shop.requireOwner();
    const f = { ...(store.getSettings().inkFactor || {}) };
    if (factor > 0) f[id] = Math.round(factor * 1000) / 1000; else delete f[id];
    store.saveSettings({ inkFactor: f });
    return f;
  });

  // ---- shared design library: a folder every shop PC can see (Nextcloud) with designs + pictures ----
  const libDir = () => (store.getSettings().library || {}).folder || '';
  ipcMain.handle('slib:state', () => ({ folder: libDir() }));
  ipcMain.handle('slib:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Shared design library folder (in Nextcloud, so every PC sees it)', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.saveSettings({ library: { ...(store.getSettings().library || {}), folder: r.filePaths[0] } });
    return r.filePaths[0];
  });
  ipcMain.handle('slib:list', () => {
    const dir = libDir();
    if (!dir || !fs.existsSync(dir)) return [];
    const out = [];
    const walk = (d, depth) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory() && depth < 2 && !f.name.startsWith('.')) walk(p, depth + 1);
        else if (f.isFile() && f.name.endsWith('.inksign')) {
          const st = fs.statSync(p);
          let thumb = null, meta = {};
          try { const t = `${p}.thumb.svg`; if (fs.existsSync(t) && fs.statSync(t).size < 400000) thumb = fs.readFileSync(t, 'utf8'); } catch { /* no picture */ }
          try { meta = JSON.parse(fs.readFileSync(`${p}.meta.json`, 'utf8')); } catch { /* none */ }
          out.push({ file: p, name: path.basename(f.name, '.inksign'), folder: path.relative(dir, d), mtime: st.mtimeMs, size: st.size, thumb, ...meta });
        }
      }
    };
    walk(dir, 0);
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, 2000);
  });
  ipcMain.handle('slib:save', (_e, name, data, thumbSvg, meta, overwrite) => {
    const dir = libDir();
    if (!dir) throw new Error('Pick the shared library folder first');
    fs.mkdirSync(dir, { recursive: true });
    let file = path.join(dir, `${safeName(name || 'Design')}.inksign`);
    if (!overwrite) for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${safeName(name || 'Design')} (${i}).inksign`);
    fs.writeFileSync(file, JSON.stringify(data));
    if (thumbSvg && thumbSvg.length < 400000) fs.writeFileSync(`${file}.thumb.svg`, thumbSvg); else fs.rmSync(`${file}.thumb.svg`, { force: true });
    fs.writeFileSync(`${file}.meta.json`, JSON.stringify({ ...(meta || {}), savedBy: shop.userName ? shop.userName() : '', savedOn: require('os').hostname() }));
    return file;
  });
  ipcMain.handle('slib:open', (_e, file) => {
    const dir = libDir();
    const real = path.resolve(file);
    if (!dir || !real.startsWith(path.resolve(dir))) throw new Error('That file is not in the shared library');
    return { path: real, data: JSON.parse(fs.readFileSync(real, 'utf8')) };
  });

  // ---- support file: what Claude needs to see a problem, in one file (no passwords or secrets) ----
  ipcMain.handle('support:make', async (_e, rendererInfo) => {
    const redact = (o) => JSON.parse(JSON.stringify(o, (k, v) => (/secret|password|pin$|^pin|token|apikey|api_key/i.test(k) && typeof v === 'string' && v ? '(hidden)' : v)));
    const s = redact(store.getSettings());
    const data = {
      kind: 'inksign-support', at: new Date().toISOString(), version: app.getVersion(), electron: process.versions.electron,
      os: `${require('os').type()} ${require('os').release()} ${process.arch}`, host: require('os').hostname(), memoryGb: Math.round(require('os').totalmem() / 1e9),
      settings: { ...s, iccProfiles: (s.iccProfiles || []).map((p) => ({ id: p.id, name: p.name })) },
      devices: redact(store.getDevices().map((d) => ({ ...d, state: d.state ? { ...d.state, usageSnaps: (d.state.usageSnaps || []).slice(-3) } : null }))),
      jobs: store.getJobs().slice(-200).map((j) => ({ id: j.id, name: j.name, device: j.deviceName, action: j.action, status: j.status, message: j.message, at: j.updatedAt, meta: j.meta, options: j.options })),
      usage: store.getUsage().slice(-50),
      renderer: rendererInfo || null,
      log: require('./log').tail(600),
    };
    const d = new Date();
    const name = `InkSign-support_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.json`;
    const file = path.join(app.getPath('downloads'), name);
    fs.writeFileSync(file, JSON.stringify(data, null, 1));
    shell.showItemInFolder(file);
    return file;
  });

  // ---- backup & restore (Settings › Backup) ----
  const backup = require('./backup');
  const dataDir = () => app.getPath('userData');
  ipcMain.handle('backup:state', () => {
    const b = store.getSettings().backup || {};
    return { folder: b.folder || '', auto: !!b.auto, last: b.folder ? backup.lastBackup(b.folder) : null };
  });
  ipcMain.handle('backup:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Where should backups go? (your Nextcloud folder is a good place)', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('backup:now', (_e, localStore, folder) => {
    const f = folder || (store.getSettings().backup || {}).folder;
    if (!f) throw new Error('Pick the backup folder first');
    return backup.write(f, backup.collect(dataDir(), localStore || {}));
  });
  ipcMain.handle('backup:restore', async () => {
    shop.requireOwner();
    const b = store.getSettings().backup || {};
    const r = await dialog.showOpenDialog(win, { title: 'Restore InkSign from a backup', defaultPath: b.folder || undefined, filters: [{ name: 'InkSign backup', extensions: ['inksign-backup'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const data = backup.read(r.filePaths[0]);
    const out = backup.restore(dataDir(), data);
    return { ...out, from: r.filePaths[0], at: data.at, host: data.host };
  });
  // the daily automatic backup (the renderer sends its saved presets with it)
  ipcMain.handle('backup:auto', (_e, localStore) => {
    const b = store.getSettings().backup || {};
    if (!b.auto || !b.folder) return null;
    const last = backup.lastBackup(b.folder);
    if (last && Date.now() - last.at < 20 * 3600 * 1000) return null;
    try { return backup.write(b.folder, backup.collect(dataDir(), localStore || {})); } catch (e) { return { error: e.message }; }
  });
  // crash recovery: the open designs with unsaved changes, written every so often
  const autoFile = () => path.join(app.getPath('userData'), 'autosave', 'designs.json');
  ipcMain.handle('design:autosave', (_e, data) => {
    const f = autoFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!data || !data.tabs || !data.tabs.length) { fs.rmSync(f, { force: true }); return; }
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(data));
    fs.renameSync(`${f}.tmp`, f);
  });
  ipcMain.handle('design:recover', () => { try { return JSON.parse(fs.readFileSync(autoFile(), 'utf8')); } catch { return null; } });
  ipcMain.handle('design:dropRecovery', () => { fs.rmSync(autoFile(), { force: true }); });
  // RIP and print the design: builds the PDF and queues it on the printer (HP Latex, Xerox, …)
  ipcMain.handle('design:print', async (_e, deviceId, scene, job = {}) => {
    const d = store.getDevice(deviceId);
    if (!d || d.kind !== 'printer') throw new Error('Pick a printer');
    const { buildDesignPdf } = require('./lib/designPdf');
    // Through Flexi the cut line rides along as CutContour; printed directly by InkSign it is left off
    const { pdf } = await buildDesignPdf(scene, { cut: job.keepCutLines ? 'spot' : 'omit', title: job.name });
    const file = path.join(designDir(), `${safeName(job.name)}-${Date.now()}.pdf`);
    fs.writeFileSync(file, pdf);
    const options = {};
    if (d.driver === 'hp-latex') {
      if (job.hpMediaId) options.mediaId = job.hpMediaId;
      if (job.hpModeKey) options.modeKey = job.hpModeKey;
      options.orientation = job.orientation || 'auto';
    }
    return queue.add({ deviceId, action: 'file', filePath: file, name: job.name || 'Design', options, inkflow: job.inkflow || null });
  });
  // ---- Print window (Flexi's RIP and Print): ask the printer what's loaded, then print a laid-out job ----
  ipcMain.handle('print:printerState', async (_e, deviceId) => {
    const d = store.getDevice(deviceId);
    if (!d) throw new Error('Printer not found');
    if (d.driver !== 'hp-latex' || !d.config.host) throw new Error(`${d.name} can't report its media — type the media size instead`);
    const st = await require('./lib/hpStatus').printerState(d.config.host);
    const M = require('./lib/hpMedia');
    const list = M.listMedia(d.config.host);
    const match = st.media && st.media.mediaKey ? list.find((m) => String(m.id) === String(st.media.mediaKey)) : null;
    return { ...st, mediaMatch: match ? { id: match.id, name: match.name } : null };
  });
  ipcMain.handle('print:wake', async (_e, deviceId) => {
    const d = store.getDevice(deviceId);
    if (!d || d.driver !== 'hp-latex' || !d.config.host) throw new Error('Only the HP Latex can be woken from here');
    return require('./lib/hpStatus').wakeAndWait(d.config.host);
  });
  ipcMain.handle('print:fieldOptions', async (_e, deviceId, key, patch) => {
    const d = store.getDevice(deviceId);
    if (!d) return [];
    // the HP media list: ask the printer for its presets first, so ones made on the printer appear
    if (d.driver === 'hp-latex' && key === 'hpMedia' && d.config.host) await require('./lib/hpMedia').refreshPrinterMedia(d.config.host);
    return drivers.fieldOptions(d.driver, key, { ...d.config, ...(patch || {}) });
  });
  ipcMain.handle('print:refreshHpMedia', async (_e, deviceId) => {
    const d = store.getDevice(deviceId);
    if (!d || d.driver !== 'hp-latex' || !d.config.host) throw new Error('Only an HP Latex printer has media presets to read');
    const r = await require('./lib/hpMedia').refreshPrinterMedia(d.config.host, { maxAgeMs: 0, timeoutMs: 8000 });
    if (!r || Date.now() - r.at > 15000) throw new Error(`Couldn't read the presets from ${d.name} — is it switched on and awake? (Wake it from the print window, then try again.)`);
    return { count: r.list.length, custom: r.list.filter((m) => !/^\d+$/.test(m.id)).map((m) => m.name) };
  });
  // The final print PDF a job sends: the artwork, laid out on the roll for roll printers
  const buildPrintPdf = async (d, source, layout, job) => {
    let src;
    if (source.scene) src = (await require('./lib/designPdf').buildDesignPdf(source.scene, { cut: job.keepCutLines ? 'spot' : 'omit', title: job.name })).pdf;
    else if (source.pdfBase64) src = Buffer.from(source.pdfBase64, 'base64');
    else if (source.filePath) src = fs.readFileSync(source.filePath);
    else throw new Error('Nothing to print');
    const roll = ['hp-latex', 'flexi-hotfolder', 'epson'].includes(d.driver);
    if (roll && layout) return (await require('./lib/printLayout').buildLayoutPdf(src, { ...layout, name: job.name })).pdf;
    return src;
  };
  // "Preview what prints": that PDF drawn by the RIP's own engine, with the job's colour profile
  ipcMain.handle('print:ripPreview', async (_e, deviceId, source, layout, job = {}) => {
    const d = store.getDevice(deviceId);
    if (!d || d.kind !== 'printer') throw new Error('Pick a printer');
    const pdf = await buildPrintPdf(d, source, layout, job);
    let icc = null, iccName = '';
    if (d.driver === 'hp-latex') {
      try { const r = require('./drivers/hpLatex').resolve(d.config || {}, { mediaId: job.hpMediaId, modeKey: job.hpModeKey, icc: job.icc }); icc = r.icc; iccName = r.iccName; } catch (e) { iccName = `profile not found (${e.message})`; }
    }
    const r = await require('./lib/ripPreview').ripPreview(pdf, { icc, intent: job.intent != null && job.intent !== '' ? Number(job.intent) : 0, removeCut: d.driver === 'hp-latex' ? !job.keepCutLines : false });
    return { ...r, iccName, driver: d.driver };
  });
  ipcMain.handle('print:send', async (_e, deviceId, source, layout, job = {}) => {
    const d = store.getDevice(deviceId);
    if (!d || d.kind !== 'printer') throw new Error('Pick a printer');
    const pdf = await buildPrintPdf(d, source, layout, job);
    const file = path.join(designDir(), `${safeName(job.name)}-${Date.now()}.pdf`);
    fs.writeFileSync(file, pdf);
    const options = {};
    if (d.driver === 'hp-latex') {
      Object.assign(options, { orientation: 'across', offsetIn: (Number(job.rightMarginMm) || 0) / 25.4, removeCut: !job.keepCutLines });
      if (job.mediaWidthMm) options.rollWidthIn = job.mediaWidthMm / 25.4;
      if (job.hpMediaId) options.mediaId = job.hpMediaId;
      if (job.hpModeKey) options.modeKey = job.hpModeKey;
      if (job.icc) options.icc = job.icc;
      if (job.intent != null && job.intent !== '') options.intent = Number(job.intent);
    }
    if (d.driver === 'epson' && job.mediaWidthMm) options.rollWidthIn = job.mediaWidthMm / 25.4;
    const repeat = Math.max(1, Math.min(50, Math.round(Number(job.repeat) || 1)));
    const c = job.cost || null;
    const usage = c ? { kind: 'wide', media: job.media || '', rollWidthIn: (job.mediaWidthMm || 0) / 25.4, lengthFt: c.feet || 0, mediaSqFt: c.mediaSqFt || 0, printedSqFt: c.printedSqFt || 0, inkMl: c.inkMl || 0, mediaCost: c.mediaCost || 0, inkCost: c.inkCost || 0 } : null;
    const feet = layout ? (layout.usedL || 0) / 25.4 / 12 : 0;
    const out = [];
    for (let i = 0; i < repeat; i++) {
      out.push(queue.add({ deviceId, action: 'file', filePath: file, name: repeat > 1 ? `${job.name || 'Print'} (${i + 1} of ${repeat})` : (job.name || 'Print'),
        options, hold: job.sendMode === 'hold', holdMessage: job.sendMode === 'hold' ? 'Held — press Release to print' : undefined, inkflow: job.inkflow || null,
        usage,
        meta: layout ? { feet, rollId: job.rollId || undefined, costCents: c ? Math.round(((c.mediaCost || 0) + (c.inkCost || 0)) * 100) : 0, costNote: `${job.media || 'Media'} ${feet.toFixed(1)} ft + ink — ${job.name || 'Print'}` } : null }));
    }
    return out;
  });
  // ---- HP Latex profile maker (Nix Mini, InkRIP's profile maker) ----
  const hpProf = require('./color/hpProfiling');
  hpProf.init({ store, queue, gs: require('./lib/ghostscript'), profilesDir: () => path.join(app.getPath('userData'), 'profiles') });
  ipcMain.handle('hpprof:patches', (_e, kind, n) => hpProf.patchList(kind, n));
  ipcMain.handle('hpprof:chart', (_e, o) => hpProf.printChart(o));
  ipcMain.handle('hpprof:check', (_e, o) => hpProf.check(o));
  ipcMain.handle('hpprof:build', (_e, o) => { shop.requireOwner(); return hpProf.build(o); });
  ipcMain.handle('hpprof:topups', () => hpProf.topups());
  ipcMain.handle('hpprof:topupBuild', (_e, o) => { shop.requireOwner(); return hpProf.topupBuild(o); });
  // the customer proof as a PDF to save (File › Save proof PDF…)
  ipcMain.handle('design:saveProof', async (_e, scene, info) => {
    const pdf = await require('./lib/proofPdf').buildProofPdf(scene, { shop: store.getSettings().shopName || 'The Ink Stop', ...info });
    const r = await dialog.showSaveDialog(win, { title: 'Save the proof', defaultPath: `${safeName(info.title || 'Design')} proof.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, pdf);
    return r.filePath;
  });
  ipcMain.handle('design:pdfBytes', async (_e, scene, cut) => {
    const { buildDesignPdf } = require('./lib/designPdf');
    return (await buildDesignPdf(scene, { cut: cut || 'spot' })).pdf.toString('base64');
  });
  ipcMain.handle('files:openSvg', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import artwork', properties: ['openFile', 'multiSelections'], filters: [{ name: 'SVG artwork', extensions: ['svg'] }] });
    if (r.canceled) return [];
    return r.filePaths.map((f) => ({ name: path.basename(f, path.extname(f)), text: fs.readFileSync(f, 'utf8') }));
  });
  ipcMain.handle('files:saveCut', async (_e, deviceId, { name, panels, overrides }) => {
    const ov = Object.fromEntries(Object.entries(overrides || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined));
    const d = store.getDevice(deviceId);
    if (!d) throw new Error('Device not found');
    const r = await dialog.showSaveDialog(win, { title: 'Save cut file', defaultPath: `${name}.plt`, filters: [{ name: 'Cut file', extensions: [d.config.language === 'gpgl' ? 'gpgl' : 'plt'] }] });
    if (r.canceled || !r.filePath) return [];
    const ext = path.extname(r.filePath), base = r.filePath.slice(0, -ext.length || undefined);
    return panels.map((p) => {
      const out = panels.length > 1 ? `${base} ${p.name}${ext}` : r.filePath;
      fs.writeFileSync(out, Buffer.from(generate(p.paths, { ...d.config, ...ov }), 'latin1'));
      return out;
    });
  });
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:save', (_e, patch) => {
    shop.requireOwner();
    const r = store.saveSettings(patch);
    startWatchers();
    if ('phone' in patch) shop.startPhone();
    if ('shared' in patch) shop.startShared();
    shop.changed();
    return r;
  });

  // ---- InkFlow ----
  const iflCfg = () => store.getSettings().inkflow || {};
  ipcMain.handle('inkflow:test', (_e, cfg) => inkflow.test(cfg || iflCfg()));
  ipcMain.handle('inkflow:orders', (_e, id) => inkflow.listOrders(iflCfg(), id));
  ipcMain.handle('inkflow:files', async (_e, files) => {
    const out = [];
    for (const f of files || []) {
      const { name, buf } = await inkflow.downloadFile(iflCfg(), f);
      const ext = path.extname(name).toLowerCase().slice(1).replace('jpeg', 'jpg');
      const item = { name: path.basename(name, path.extname(name)), ext, base64: buf.toString('base64') };
      if (ext === 'pdf') {
        try { const pg = (await PDFDocument.load(buf, { ignoreEncryption: true })).getPage(0); item.widthIn = pg.getWidth() / 72; item.heightIn = pg.getHeight() / 72; } catch { /* not readable by pdf-lib */ }
      }
      if (ext === 'svg' || ext === 'dxf') item.text = buf.toString('utf8');
      out.push(item);
    }
    return out;
  });
  // Today: each order item's artwork downloaded and checked (size, bleed, resolution, fonts, cut lines),
  // kept for 30 minutes so the board can refresh without downloading everything again
  const artCheck = require('./lib/artCheck');
  ipcMain.handle('inkflow:checkArt', (_e, items) => artCheck.checkItems(items, { download: (f) => inkflow.downloadFile(iflCfg(), f) }));
  ipcMain.handle('inkflow:report', (_e, orderId, payload) => inkflow.reportStatus(iflCfg(), orderId, payload));

  // ---- Updates ----
  ipcMain.handle('updates:state', () => updates.getState());
  ipcMain.handle('updates:check', () => updates.check({ updateUrl: store.getSettings().updateUrl, inkflow: store.getSettings().inkflow }));
  ipcMain.handle('updates:install', () => updates.install());
  ipcMain.handle('files:saveJob', async (_e, name, data) => {
    const r = await dialog.showSaveDialog(win, { title: 'Save InkSign job', defaultPath: `${name || 'job'}.inksign`, filters: [{ name: 'InkSign job', extensions: ['inksign'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, JSON.stringify(data));
    return r.filePath;
  });
  ipcMain.handle('files:openJob', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Open InkSign job', properties: ['openFile'], filters: [{ name: 'InkSign job', extensions: ['inksign'] }] });
    if (r.canceled) return null;
    return { path: r.filePaths[0], data: JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')) };
  });
  // ---- Print & cut ----
  ipcMain.handle('files:openImages', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Add artwork to print', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
    if (r.canceled) return [];
    return r.filePaths.map((f) => {
      const ext = path.extname(f).toLowerCase();
      return { name: path.basename(f, ext), dataUrl: `data:image/${ext === '.png' ? 'png' : 'jpeg'};base64,${fs.readFileSync(f).toString('base64')}` };
    });
  });
  const printDir = () => { const d = path.join(app.getPath('userData'), 'printjobs'); fs.mkdirSync(d, { recursive: true }); return d; };
  const safe = (s) => String(s || 'job').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60);
  ipcMain.handle('printcut:print', async (_e, deviceId, job) => {
    const d = store.getDevice(deviceId);
    if (!d || d.kind !== 'printer') throw new Error('Pick a printer');
    const pdf = await buildPrintCutPdf({ ...job, cutContour: job.route === 'flexi' });
    const file = path.join(printDir(), `${safe(job.name)}-${Date.now()}.pdf`);
    fs.writeFileSync(file, pdf);
    return queue.add({ deviceId, action: 'file', filePath: file, name: `${job.name} (print)`, inkflow: job.inkflow ? { ...job.inkflow, status: 'printed' } : null });
  });
  // One cut job per frame (a sheet is one frame; a long roll has several segments, each with its own
  // four marks). The first segment goes straight to the cutter; the rest wait in the queue until you've
  // fed to that segment and scanned its marks, then press Release.
  const registeredCut = (deviceId, job) => {
    const d = store.getDevice(deviceId);
    if (!d || d.kind !== 'cutter') throw new Error('Pick a cutter');
    if (!job.marks || !(job.marks.size > 0)) throw new Error('This layout has no registration marks to cut from.');
    const frames = job.frames && job.frames.length ? job.frames : [{ y0: 0, h: job.sheetH }];
    const frameCuts = job.frameCuts && job.frameCuts.length ? job.frameCuts : [job.cutPaths || []];
    const cal = { rotate: d.config.regRotate, offsetXmm: d.config.regOffsetXmm, offsetYmm: d.config.regOffsetYmm };
    const rot = ((Number(cal.rotate) || 0) % 360 + 360) % 360;
    const dir = path.join(app.getPath('userData'), 'cutjobs');
    fs.mkdirSync(dir, { recursive: true });
    const n = frames.length;
    const jobs = [];
    frames.forEach((frame, i) => {
      const cuts = frameCuts[i] || [];
      if (!cuts.length) return;
      const paths = toMarkOrigin(cuts, job.sheetW, frame, job.marks.margin, cal);
      const dist = markDistances(job.sheetW, frame, job.marks.margin);
      const [dx, dy] = rot === 90 || rot === 270 ? [dist.dy, dist.dx] : [dist.dx, dist.dy];
      const file = path.join(dir, `${store.newId()}.json`);
      fs.writeFileSync(file, JSON.stringify({ paths, overrides: { ...(job.overrides || {}), keepOrigin: true, markDxMm: dx, markDyMm: dy } }));
      const last = i === n - 1;
      jobs.push(queue.add({
        meta: { cutMm: cuts.reduce((s, q) => s + q.reduce((a, pt, k) => (k ? a + Math.hypot(pt.x - q[k - 1].x, pt.y - q[k - 1].y) : 0), 0), 0) },
        deviceId, action: 'paths', filePath: file,
        name: n > 1 ? `${job.name} (contour cut, segment ${i + 1} of ${n})` : `${job.name} (contour cut)`,
        hold: i > 0,
        holdMessage: `Feed to segment ${i + 1}, scan its marks, then press Release`,
        inkflow: job.inkflow && last ? { ...job.inkflow, status: 'cut' } : null,
      }));
    });
    if (!jobs.length) throw new Error('Nothing to cut.');
    return jobs;
  };
  ipcMain.handle('printcut:cut', (_e, deviceId, job) => registeredCut(deviceId, job));

  // ---- Barcode jobs (VinylMaster's Barcode Controller, InkSign's way) ----
  // A print & cut job can carry a job number, printed as a barcode beside its marks. The cut lines are kept
  // under that number, so at the cutter — today or next week — you scan or type the number and the right
  // cut comes up, whatever order the prints are loaded in.
  const jobDir = () => { const d = path.join(app.getPath('userData'), 'barcode-jobs'); fs.mkdirSync(d, { recursive: true }); return d; };
  const jobFile = (no) => path.join(jobDir(), `${String(no).replace(/\D/g, '').padStart(6, '0')}.json`);
  ipcMain.handle('printcut:newJobNo', () => {
    const next = Math.max(100001, Number(store.getSettings().nextCutJobNo) || 100001);
    store.saveSettings({ nextCutJobNo: next + 1 });
    return String(next);
  });
  ipcMain.handle('printcut:saveJob', (_e, no, job) => {
    fs.writeFileSync(jobFile(no), JSON.stringify({ no: String(no), savedAt: Date.now(), cuts: 0, ...job }));
    return String(no);
  });
  ipcMain.handle('printcut:savedJobs', () => fs.readdirSync(jobDir()).filter((f) => /^\d+\.json$/.test(f)).map((f) => {
    try { const j = JSON.parse(fs.readFileSync(path.join(jobDir(), f), 'utf8')); return { no: j.no, name: j.name, savedAt: j.savedAt, cuts: j.cuts || 0, lastCutAt: j.lastCutAt || null, wIn: j.sheetW / 25.4, hIn: j.sheetH / 25.4 }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.savedAt - a.savedAt).slice(0, 200));
  ipcMain.handle('printcut:cutSaved', (_e, deviceId, no, overrides) => {
    const digits = String(no || '').replace(/\D/g, '');
    if (!digits) throw new Error('Type or scan the job number printed beside the barcode');
    const f = jobFile(digits);
    if (!fs.existsSync(f)) throw new Error(`No saved cut for job ${digits}. It may have been printed from another computer, or before barcodes were switched on.`);
    const job = JSON.parse(fs.readFileSync(f, 'utf8'));
    const jobs = registeredCut(deviceId, { ...job, name: `${job.name} #${job.no}`, overrides: { ...(job.overrides || {}), ...(overrides || {}) } });
    fs.writeFileSync(f, JSON.stringify({ ...job, cuts: (job.cuts || 0) + 1, lastCutAt: Date.now() }));
    return { name: job.name, no: job.no, jobs: jobs.length };
  });
  ipcMain.handle('printcut:deleteSaved', (_e, no) => { fs.rmSync(jobFile(no), { force: true }); });

  // Area Test: blade up, once round where the job will land (same start point as the real cut)
  ipcMain.handle('cutter:areaTest', async (_e, id, paths, overrides) => {
    const d = cutterOf(id);
    const ov = Object.fromEntries(Object.entries(overrides || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined));
    const st = d.state || {};
    const shift = ov.absolute ? {} : { shiftX: (Number(st.startX) || 0) + (st.continueRoll ? (Number(st.rollUsedMm) || 0) : 0), shiftY: Number(st.startY) || 0 };
    return drivers.get(d.driver).areaTest({ ...d.config, ...ov, ...shift }, paths);
  });
  // Poll size: read the loaded media size from the cutter
  ipcMain.handle('cutter:sensorCheck', async (_e, id, level) => {
    const d = cutterOf(id);
    if (d.config?.hpglStyle !== 'titan') throw new Error('The sensor check is for the Titan');
    if (store.getJobs().some((j) => j.deviceId === id && j.status === 'sending')) throw new Error(`${d.name} is busy with a job — wait for it to finish`);
    return drivers.get(d.driver).sensorCheck(d.config, level);
  });
  ipcMain.handle('cutter:pollSize', async (_e, id) => {
    const d = cutterOf(id);
    return drivers.get(d.driver).pollSize(d.config);
  });
  ipcMain.handle('printcut:savePdf', async (_e, job) => {
    const r = await dialog.showSaveDialog(win, { title: 'Save print file', defaultPath: `${safe(job.name)}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, await buildPrintCutPdf({ ...job, cutContour: true }));
    return r.filePath;
  });
  // ---- Press (Xerox imposition) ----
  ipcMain.handle('press:open', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Open a print file', properties: ['openFile'], filters: [{ name: 'PDF or image', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }] });
    if (r.canceled) return null;
    const f = r.filePaths[0], ext = path.extname(f).toLowerCase();
    return { name: path.basename(f, ext), ext: ext.slice(1), base64: fs.readFileSync(f).toString('base64') };
  });
  const pressSource = (src) => {
    const bytes = Buffer.from(src.base64, 'base64');
    if (src.ext === 'pdf') return { pdf: bytes };
    if (src.cmyk) return { cmyk: { w: src.cmyk.w, h: src.cmyk.h, bytes: Buffer.from(src.cmyk.base64, 'base64') }, trimW: (src.widthIn || 3.5) * 72, trimH: (src.heightIn || 2) * 72 };
    return { image: { bytes, png: src.ext === 'png' }, trimW: (src.widthIn || 3.5) * 72, trimH: (src.heightIn || 2) * 72 };
  };
  // Auto-impose: rank layouts on every catalog paper (plain maths), check the file, and the optional AI helper
  ipcMain.handle('press:plan', (_e, spec, sheets, rates) => require('./lib/autoImpose').plan(spec, sheets, rates));
  ipcMain.handle('press:checkFile', async (_e, src, spec) => {
    let pageW, pageH, pages = 1;
    if (src.ext === 'pdf') {
      const d = await PDFDocument.load(Buffer.from(src.base64, 'base64'), { ignoreEncryption: true });
      const p = d.getPage(0); const cb = p.getCropBox(); const turned = [90, 270].includes(((p.getRotation().angle % 360) + 360) % 360);
      [pageW, pageH] = turned ? [cb.height / 72, cb.width / 72] : [cb.width / 72, cb.height / 72];
      pages = d.getPageCount();
    } else { pageW = Number(src.widthIn) || 0; pageH = Number(src.heightIn) || 0; }
    return { pageW, pageH, pages, checks: require('./lib/autoImpose').checkFile({ pageW, pageH, pages }, spec) };
  });
  const ai = require('./ai');
  ai.init({ dir: app.getPath('userData'), safeStorage: require('electron').safeStorage });
  require('./lib/hpMedia').init({ dir: app.getPath('userData') });
  ipcMain.handle('ai:state', () => ai.state());
  ipcMain.handle('ai:setKey', (_e, key) => { shop.requireOwner(); return ai.setKey(key); });
  ipcMain.handle('ai:test', () => ai.test());
  ipcMain.handle('ai:parseSpecs', (_e, text, ctx) => ai.parseSpecs(text, ctx));
  ipcMain.handle('ai:checkArt', (_e, images, facts) => ai.checkArt(images, facts));
  ipcMain.handle('ai:chat', (_e, messages, ctx) => ai.chat(messages, ctx));
  ipcMain.handle('ai:doctor', (_e, input) => ai.doctor(input));
  ipcMain.handle('ai:advise', (_e, input) => ai.advise(input));
  ipcMain.handle('ai:proofMessage', (_e, input) => ai.proofMessage(input));
  ipcMain.handle('ai:daySummary', (_e, data) => ai.daySummary(data));
  ipcMain.handle('ai:emailToJob', (_e, text, ctx) => ai.emailToJob(text, ctx));
  ipcMain.handle('ai:signLayout', (_e, input) => ai.signLayout(input));
  ipcMain.handle('ai:brandColors', (_e, input) => ai.brandColors(input));

  ipcMain.handle('press:impose', async (_e, src, opts) => {
    const r = await impose(pressSource(src), opts);
    return { info: r.info, base64: r.pdf.toString('base64') };
  });
  ipcMain.handle('press:send', async (_e, deviceId, src, opts, job) => {
    const d = store.getDevice(deviceId);
    if (!d || d.driver !== 'network-printer') throw new Error('Pick a network printer (Xerox)');
    const r = await impose(pressSource(src), opts);
    const file = path.join(printDir(), `${safe(job.name)}-${Date.now()}.pdf`);
    fs.writeFileSync(file, r.pdf);
    return queue.add({ deviceId, action: 'file', filePath: file, name: job.name, copies: job.copies, options: job.options, hold: job.hold, inkflow: job.inkflow });
  });
  // Learn from Flexi: capture what Flexi sends a machine
  capture.init({ dataDir: app.getPath('userData'), notify: (r) => { if (win && !win.isDestroyed()) win.webContents.send('capture:event', r); } });
  ipcMain.handle('capture:state', () => capture.state());
  ipcMain.handle('capture:listen', (_e, o) => capture.listen(o));
  ipcMain.handle('capture:stop', () => capture.stop());
  ipcMain.handle('capture:kit', async () => { const r = await capture.kit(); shell.openPath(r.folder); return r; });
  ipcMain.handle('capture:openFolder', () => shell.openPath(capture.state().folder));
  ipcMain.handle('capture:import', async (_e, machine) => {
    const r = await dialog.showOpenDialog(win, { title: `Pick the file Flexi saved for ${machine}`, properties: ['openFile'] });
    if (r.canceled) return null;
    return capture.importFile(machine, r.filePaths[0]);
  });
  // Press page -> InkSign Print Server: the server imposes, applies paper / finishing / color and prints
  ipcMain.handle('press:toServer', async (_e, src, props, job) => {
    const { loadSource } = require('./lib/impose');
    const doc = await loadSource(pressSource(src));
    const pdf = src.ext === 'pdf' ? Buffer.from(src.base64, 'base64') : Buffer.from(await doc.save());
    return printSrv.backend().submit({ name: job.name, user: shop.userName(), from: require('os').hostname(), props, hold: !!job.hold, inkflow: job.inkflow || null, pdf, source: 'press' });
  });
  ipcMain.handle('press:save', async (_e, src, opts, name) => {
    const r = await impose(pressSource(src), opts);
    const out = await dialog.showSaveDialog(win, { title: 'Save imposed PDF', defaultPath: `${safe(name)} imposed.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (out.canceled || !out.filePath) return null;
    fs.writeFileSync(out.filePath, r.pdf);
    return out.filePath;
  });
  // ---- Wide format (HP via Flexi) ----
  ipcMain.handle('wide:open', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Add print files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF or image', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }] });
    if (r.canceled) return [];
    const out = [];
    for (const f of r.filePaths) {
      const ext = path.extname(f).toLowerCase().slice(1).replace('jpeg', 'jpg');
      const buf = fs.readFileSync(f);
      let widthIn = null, heightIn = null;
      if (ext === 'pdf') {
        const d = await PDFDocument.load(buf, { ignoreEncryption: true });
        const pg = d.getPage(0);
        widthIn = pg.getWidth() / 72; heightIn = pg.getHeight() / 72;
      }
      out.push({ name: path.basename(f, path.extname(f)), ext, base64: buf.toString('base64'), widthIn, heightIn });
    }
    return out;
  });
  const stripLayout = (L) => ({
    lengthIn: L.lengthIn, rollWidthIn: L.rollWidthIn, printableW: L.printableW, printedSqFt: L.printedSqFt, mediaSqFt: L.mediaSqFt,
    pieces: L.pieces.map((p) => ({ itemId: p.item.id, label: p.label, x: p.x, y: p.y, pw: p.pw, ph: p.ph, rotated: p.rotated, extraRot: p.extraRot, tiles: p.tiles, crop: p.cropAcross, w: p.w, h: p.h, outerW: p.outerW, outerH: p.outerH, hem: p.hem })),
  });
  ipcMain.handle('wide:layout', (_e, items, opts) => stripLayout(layoutWide({ items, ...opts })));
  ipcMain.handle('wide:send', async (_e, deviceId, items, opts, job) => {
    const d = store.getDevice(deviceId);
    if (!d || !['hp-latex', 'flexi-hotfolder'].includes(d.driver)) throw new Error('Pick an HP Latex printer');
    const L = layoutWide({ items, ...opts });
    const { pdf } = await buildWidePdf(L, { showGrommets: true, white: opts.white ? { ...opts.white } : null });
    const file = path.join(printDir(), `${safe(job.name)}-${Date.now()}.pdf`);
    fs.writeFileSync(file, pdf);
    const st = store.getSettings();
    const media = st.wideMedia.find((m) => m.name === job.media) || {};
    const inkMl = L.printedSqFt * (Number(media.inkMlPerSqFt) || 0);
    const usage = {
      kind: 'wide', media: job.media || '', rollWidthIn: L.rollWidthIn, lengthFt: L.lengthIn / 12,
      mediaSqFt: L.mediaSqFt, printedSqFt: L.printedSqFt, inkMl,
      mediaCost: L.mediaSqFt * (Number(media.costPerSqFt) || 0), inkCost: inkMl * (Number(st.inkCostPerMl) || 0),
    };
    // HP direct: the layout's x runs along the roll; the job can pick its own HP media / print mode
    const options = { media: job.media, orientation: 'along' };
    if (job.hpMediaId) options.mediaId = job.hpMediaId;
    if (job.hpModeKey) options.modeKey = job.hpModeKey;
    return queue.add({ deviceId, action: 'file', filePath: file, name: job.name, options, usage, inkflow: job.inkflow, meta: job.rollId ? { rollId: job.rollId, feet: L.lengthIn / 12 } : null });
  });
  ipcMain.handle('wide:save', async (_e, items, opts, name) => {
    const L = layoutWide({ items, ...opts });
    const { pdf } = await buildWidePdf(L, { showGrommets: true, white: opts.white ? { ...opts.white } : null });
    const out = await dialog.showSaveDialog(win, { title: 'Save print PDF', defaultPath: `${safe(name)}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (out.canceled || !out.filePath) return null;
    fs.writeFileSync(out.filePath, pdf);
    return out.filePath;
  });
  ipcMain.handle('usage:list', () => store.getUsage());
  ipcMain.handle('usage:export', async () => {
    const rows = store.getUsage();
    const out = await dialog.showSaveDialog(win, { title: 'Export usage', defaultPath: 'InkSign usage.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (out.canceled || !out.filePath) return null;
    const cols = ['date', 'deviceName', 'jobName', 'media', 'rollWidthIn', 'lengthFt', 'mediaSqFt', 'printedSqFt', 'inkMl', 'mediaCost', 'inkCost'];
    const esc = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : `"${String(v ?? '').replace(/"/g, '""')}"`);
    const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => (c === 'date' ? `"${new Date(r.date).toLocaleString()}"` : esc(r[c]))).join(','))].join('\r\n');
    fs.writeFileSync(out.filePath, csv);
    return out.filePath;
  });
  ipcMain.handle('jobs:release', (_e, id) => queue.release(id));
  ipcMain.handle('fonts:list', () => fonts.listFonts());
  // fonts in a customer's PDF / AI / EPS that aren't embedded and aren't on this PC
  ipcMain.handle('fonts:check', async (_e, base64, ext) => require('./lib/pdfFonts').checkFonts(Buffer.from(base64, 'base64'), ext, await fonts.listFonts()));
  ipcMain.handle('fonts:read', (_e, file) => fonts.readFont(file));
  ipcMain.handle('jobs:retry', (_e, id) => queue.retry(id));
  ipcMain.handle('jobs:remove', (_e, id) => queue.remove(id));
  ipcMain.handle('jobs:clearFinished', (_e, deviceId) => queue.clearFinished(deviceId || null));
  // ---- Job queue page: per machine, with pictures, reorder, move, cancel ----
  ipcMain.handle('jobs:cancel', (_e, id) => queue.cancelJob(id));
  ipcMain.handle('jobs:move', (_e, id, where) => queue.move(id, where));
  ipcMain.handle('jobs:reassign', (_e, id, deviceId) => queue.reassign(id, deviceId));
  ipcMain.handle('jobs:reprint', (_e, id) => queue.reprint(id));
  ipcMain.handle('jobs:cutShapes', (_e, id) => queue.cutShapes(id));
  ipcMain.handle('jobs:recutPart', (_e, id, indices) => queue.recutPart(id, indices));
  ipcMain.handle('jobs:pause', (_e, deviceId, paused) => { queue.setPaused(deviceId, paused); return store.getDevice(deviceId); });
  ipcMain.handle('jobs:cancelWaiting', (_e, deviceId) => queue.cancelWaiting(deviceId));
  ipcMain.handle('jobs:thumb', (_e, name) => require('./lib/jobThumb').thumbDataUrl(thumbDir(), name));
  // What an HP is doing right now, without waking it (the queue page asks every few seconds)
  ipcMain.handle('jobs:printerLive', async (_e, deviceId) => {
    const d = store.getDevice(deviceId);
    if (!d || d.driver !== 'hp-latex' || !d.config.host) return null;
    try {
      const st = await require('./lib/hpStatus').printerState(d.config.host, { noWake: true, timeoutMs: 5000 });
      const errors = (st.alerts || []).filter((a) => a.current && a.severity === 'Error');
      return {
        state: errors.length ? 'error' : /powersave/i.test(st.status || '') ? 'sleep' : /print|process|busy/i.test(st.status || '') ? 'printing' : 'ok',
        text: errors.length ? errors.map((a) => a.text).join(' · ') : (st.statusText || 'Ready'),
        media: st.media ? { name: st.media.mediaType || '', widthMm: st.media.widthMm || 0 } : null,
        lowInk: (st.ink || []).filter((k) => k.percent != null && k.percent < 15).map((k) => k.code),
      };
    } catch (e) {
      return /asleep/i.test(e.message) ? { state: 'sleep', text: 'Asleep (power save)' } : { state: 'offline', text: e.message };
    }
  });
}

const thumbDir = () => path.join(app.getPath('userData'), 'job-pictures');
function setupJobPictures() {
  const J = require('./lib/jobThumb');
  const { nativeImage } = require('electron');
  const resizeImage = (buf, max) => {
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const k = Math.min(1, max / Math.max(width, height));
    return img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'good' }).toPNG();
  };
  queue.setThumbMaker(
    (job) => J.makeJobThumb(job, { dir: thumbDir(), gs: require('./lib/ghostscript'), resizeImage }),
    (name) => J.removeThumb(thumbDir(), name),
  );
}

function startWatchers() {
  watchFolders.start({
    getConfig: () => store.getSettings().watchFolders || [],
    getDevice: (id) => store.getDevice(id),
    getDriver: (id) => drivers.get(id),
    addJob: (j) => queue.add(j),
    log: (m) => { if (win && !win.isDestroyed()) notifyUi(m); },
  });
}

// Links like inksign://order/1234 from InkFlow open that order here.
function handleLink(url) {
  if (!url || !/^inksign:\/\//i.test(url)) return;
  const m = url.match(/^inksign:\/\/(?:open\/)?order\/([^/?#]+)/i);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
    win.webContents.send('inkflow:open', m ? decodeURIComponent(m[1]) : null);
  } else pendingLink = url;
}
let pendingLink = process.argv.find((a) => /^inksign:\/\//i.test(a)) || null;

if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else if (smoke) {
  app.whenReady().then(async () => {
    await smoke.ready;
    store.init(app.getPath('userData'));
    smoke.configure(store);
    queue.init(store, drivers, () => {}, () => {});
    queue.setUserSource(() => shop.userName());
    registerIpc();
    shop.register(ipcMain);
    shop.init({ store, queue, drivers, inkflow, app, dir: app.getPath('userData'), notice: () => {}, reloadUi: () => {} });
    printSrv.init({ app, store, shop, inkflow, transports: T, ipcMain, dialog, getWin: () => win, notice: () => {} });
    createWindow();
    smoke.run({ getWin: () => win, printSrv, store });
  });
} else {
  app.on('second-instance', (_e, argv) => handleLink(argv.find((a) => /^inksign:\/\//i.test(a))));
  app.on('open-url', (e, url) => { e.preventDefault(); handleLink(url); });
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient('inksign', process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient('inksign');

  app.whenReady().then(() => {
    store.init(app.getPath('userData'));
    require('./log').init(app.getPath('userData'));
    require('./log').log('info', `InkSign ${app.getVersion()} started on ${require('os').hostname()}`);
    queue.init(store, drivers, (job) => { if (win && !win.isDestroyed()) win.webContents.send('jobs:update', job); }, (job) => {
      shop.onJobDone(job).catch(() => {}); // meters, roll stock, real costs, history
      if (job.status === 'error') require('./log').log('job', `${job.name} on ${job.deviceName}: ${job.message}`);
      // Tell InkFlow when an order's job is done
      if (job.status !== 'done' && job.status !== 'warning') return;
      if (!job.inkflow?.orderId) return;
      const cfg = store.getSettings().inkflow || {};
      if (!cfg.url || !cfg.secret || cfg.autoReport === false) return;
      // a gang sheet carries several orders (job.inkflow.also), each with its share of the sheet
      for (const o of [job.inkflow, ...(job.inkflow.also || [])]) {
        if (!o || !o.orderId) continue;
        const share = Number(o.share) || (job.inkflow.also ? 0 : 1);
        inkflow.reportStatus(cfg, o.orderId, {
          itemId: o.itemId, status: job.inkflow.status || o.status || 'printed', job: job.id, device: job.deviceName,
          note: `${job.name} on ${job.deviceName} (InkSign)${job.inkflow.also ? ` — gang sheet, ${Math.round(share * 100)}% of it` : ''}`,
          ...(job.usage ? { sqft: job.usage.mediaSqFt * (share || 1), cost: ((job.usage.mediaCost || 0) + (job.usage.inkCost || 0)) * (share || 1), media: job.usage.media } : {}),
        })
          .catch((e) => { if (win && !win.isDestroyed()) notifyUi(`Couldn't update InkFlow: ${e.message}`); });
      }
    });
    queue.setDeviceNotifier((d) => { if (win && !win.isDestroyed()) win.webContents.send('devices:update', d); });
    queue.setUserSource(() => shop.userName());
    setupJobPictures();
    registerIpc();
    shop.register(ipcMain);
    createWindow();
    startWatchers();
    shop.init({
      store, queue, drivers, inkflow, app, dir: app.getPath('userData'),
      notice: (m) => { if (win && !win.isDestroyed()) notifyUi(m); },
      reloadUi: () => { if (win && !win.isDestroyed()) win.webContents.send('app:reload'); },
    });
    printSrv.init({
      app, store, shop, inkflow, transports: T, ipcMain, dialog, getWin: () => win,
      notice: (m) => { if (win && !win.isDestroyed()) notifyUi(m); },
    });
    updates.init((st) => { if (win && !win.isDestroyed()) win.webContents.send('updates:state', st); });
    const autoCheck = () => updates.check({ updateUrl: store.getSettings().updateUrl, inkflow: store.getSettings().inkflow }).catch(() => {});
    setTimeout(autoCheck, 8000);
    setInterval(autoCheck, 6 * 60 * 60 * 1000);
    win.webContents.once('did-finish-load', () => { if (pendingLink) { const l = pendingLink; pendingLink = null; setTimeout(() => handleLink(l), 1500); } });
  });
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { try { printSrv.stopServer(); capture.stop(); } catch { /* already stopped */ } });
