// Screen tests: opens the real InkSign (Electron) on a virtual screen with a fresh, empty data folder,
// visits every page in each look (Light, Dark, Midnight) and opens the main windows/dialogs.
// Fails if any screen throws an error, shows React's crash screen, or comes up blank.
// Saves a screenshot of each, so a person can look them over.
//
//   node scripts/ui-screens.js [outDir] [--looks=light,dark,midnight] [--only=home,queue]
// Needs the app built first (vite build). On Linux run it under xvfb-run.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const OUT = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(ROOT, 'ui-screens'));
const LOOKS = opt('looks', 'midnight,dark,light').split(',');
const ONLY = opt('only', '') ? opt('only', '').split(',') : null;

// Pages by their menu name, then extra screens opened from them
const PAGES = ['Home', 'Design & Cut', 'Press (Xerox)', 'Xerox Server', 'Job queue', 'History', 'Today', 'Orders', 'Rolls & stock', 'Mockup', 'Usage & costs', 'AI helper', 'Devices', 'Color', 'Settings'];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Errors that come from having no real printers / network here, not from the screens
const IGNORE = [/ERR_NAME_NOT_RESOLVED/, /net::ERR_/, /Failed to load resource/, /EHOSTUNREACH|ECONNREFUSED|ETIMEDOUT|ENETUNREACH/, /Autofill\./, /Electron Security Warning/];

// A two-sided business card with bleed (3.75 × 2.25" page), for the Press screens
async function businessCardPdf() {
  const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.HelveticaBold);
  const front = d.addPage([270, 162]);
  front.drawRectangle({ x: 0, y: 0, width: 270, height: 162, color: rgb(0.08, 0.2, 0.45) });
  front.drawText("JOE'S DELI", { x: 30, y: 90, size: 26, font: f, color: rgb(1, 1, 1) });
  front.drawText('(815) 555-0199  joesdeli.com', { x: 30, y: 60, size: 11, font: f, color: rgb(1, 0.85, 0.3) });
  const back = d.addPage([270, 162]);
  back.drawRectangle({ x: 0, y: 0, width: 270, height: 162, color: rgb(1, 0.85, 0.3) });
  back.drawText('Buy 9 subs, the 10th is free', { x: 30, y: 78, size: 14, font: f, color: rgb(0.08, 0.2, 0.45) });
  return Buffer.from(await d.save());
}

const launch = (dataDir) => _electron.launch({
  executablePath: require('electron'),
  args: [ROOT, `--user-data-dir=${dataDir}`, '--no-sandbox'],
  env: { ...process.env, INKSIGN_UI_TEST: '1' },
  timeout: 90000,
});

// Some jobs in the queue and history so those screens show something: the shop's machines (made on
// the first start), each paused, with held, failed and finished jobs and their pictures.
function seed(dataDir) {
  const devices = JSON.parse(fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8'));
  for (const d of devices) d.state = { ...(d.state || {}), paused: d.name === 'HP Latex 115' };
  fs.writeFileSync(path.join(dataDir, 'devices.json'), JSON.stringify(devices, null, 1));
  const pics = path.join(dataDir, 'job-pictures');
  fs.mkdirSync(pics, { recursive: true });
  const pic = (id, color, label) => {
    fs.writeFileSync(path.join(pics, `${id}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="120" height="80" fill="${color}"/><text x="60" y="48" font-size="18" font-family="Arial" font-weight="bold" fill="#fff" text-anchor="middle">${label}</text></svg>`);
    return `${id}.svg`;
  };
  const hp = devices.find((d) => d.name === 'HP Latex 335'), g = devices.find((d) => /Graphtec/.test(d.name));
  const now = Date.now(), H = 3600 * 1000;
  const job = (o) => ({ id: o.id, deviceId: o.dev.id, deviceName: o.dev.name, action: o.action || 'file', filePath: '', user: 'John', createdAt: now - o.ago, updatedAt: now - o.ago, order: now - o.ago, info: o.info, thumb: pic(o.id, o.color, o.label), ...o.extra, name: o.name, status: o.status, message: o.message });
  const jobs = [
    job({ id: 'seed-1', dev: hp, name: 'Grand Opening banner 3x8', status: 'held', message: 'Held — waiting for you to release it', ago: 0.5 * H, color: '#c2410c', label: 'GRAND OPENING', info: { wIn: 96, hIn: 36, setup: 'Banner 13 oz · 10 pass' } }),
    job({ id: 'seed-2', dev: hp, name: 'PinnacleLive CX Arc poster x2', status: 'held', message: 'Held — waiting for you to release it', ago: 0.4 * H, color: '#24123a', label: 'PINNACLE', info: { wIn: 46, hIn: 24.6, setup: 'Adhesive vinyl · 12 pass' } }),
    job({ id: 'seed-3', dev: hp, name: 'Window perf — Main St Deli', status: 'done', message: 'Printed 18.2 sq ft', ago: 3 * H, color: '#166534', label: 'DELI', info: { wIn: 48, hIn: 54 }, extra: { finishedAt: now - 2.8 * H } }),
    job({ id: 'seed-4', dev: hp, name: 'Yard signs 24x18 (40)', status: 'error', message: 'The printer is out of Magenta', ago: 5 * H, color: '#1d4ed8', label: 'VOTE', info: { wIn: 24, hIn: 18, pages: 40 }, extra: { finishedAt: now - 4.9 * H } }),
    job({ id: 'seed-5', dev: g, name: 'Truck door lettering', action: 'paths', status: 'done', message: 'Sent 27,805 bytes (GP-GL)', ago: 6 * H, color: '#111827', label: 'ACME', info: { wIn: 28.2, hIn: 11.6 }, extra: { finishedAt: now - 6 * H } }),
  ];
  fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify(jobs, null, 1));
  // a placeholder AI key, so the AI buttons and pages show (nothing is sent — no AI button is pressed)
  fs.writeFileSync(path.join(dataDir, 'ai-key.bin'), 'P1sk-ant-screen-test');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inksign-ui-'));
  // first start makes the shop's machines; then add test jobs and start again
  const first = await launch(dataDir);
  await (await first.firstWindow()).waitForSelector('.sidebar', { timeout: 60000 });
  await first.close();
  seed(dataDir);
  const app = await launch(dataDir);
  const w = await app.firstWindow();
  await w.setViewportSize({ width: 1366, height: 860 });
  const problems = [];
  let where = 'start';
  w.on('pageerror', (e) => problems.push(`${where}: ${e.message}`));
  w.on('console', (m) => { if (m.type() === 'error' && !IGNORE.some((r) => r.test(m.text()))) problems.push(`${where}: console: ${m.text().slice(0, 300)}`); });
  await w.waitForSelector('.sidebar', { timeout: 60000 });

  const shot = async (name) => {
    await w.waitForTimeout(700);
    const file = path.join(OUT, `${name}.png`);
    await w.screenshot({ path: file });
    // a page that crashed shows nothing in the content area
    const text = await w.evaluate(() => (document.querySelector('main.content')?.innerText || '').trim().length);
    const crashed = await w.evaluate(() => !!document.querySelector('#root') && !document.querySelector('.sidebar'));
    if (crashed) problems.push(`${name}: the app's screen went blank (crashed)`);
    return { file, text };
  };

  const results = [];
  for (const look of LOOKS) {
    await w.evaluate((t) => window.InkTheme && window.InkTheme.set({ theme: t }), look);
    for (const page of PAGES) {
      if (ONLY && !ONLY.includes(slug(page))) continue;
      where = `${look}/${page}`;
      await w.click(`.sidebar .nav-item:has-text("${page}")`);
      await w.waitForTimeout(900);
      const r = await shot(`${look}-${slug(page)}`);
      if (!r.text && !['Design & Cut', 'Press (Xerox)', 'Mockup'].includes(page)) problems.push(`${where}: the page is empty`);
      results.push(`${where}`);
    }
  }
  // Windows opened from the pages (first look only): Press › Auto-impose with a business card, a device's setup
  if (!ONLY || ONLY.includes('flows')) {
    const look = LOOKS[0];
    await w.evaluate((t) => window.InkTheme && window.InkTheme.set({ theme: t }), look);
    const card = path.join(dataDir, 'Card for Joe.pdf');
    fs.writeFileSync(card, await businessCardPdf());
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, card);
    where = `${look}/Press auto-impose`;
    await w.click('.sidebar .nav-item:has-text("Press (Xerox)")');
    await w.click('button:has-text("Open PDF or image")');
    await w.waitForTimeout(2500);
    await shot(`${look}-press-card`);
    await w.click('button:has-text("Auto-impose")');
    await w.waitForSelector('.ai-impose .ai-option', { timeout: 15000 }).catch(() => problems.push(`${where}: no layouts were offered`));
    await shot(`${look}-press-autoimpose`);
    await w.click('.ai-impose .modal-foot .btn-primary').catch(() => problems.push(`${where}: couldn't use the layout`));
    await w.waitForTimeout(1500);
    await shot(`${look}-press-after-autoimpose`);
    where = `${look}/Device setup`;
    await w.click('.sidebar .nav-item:has-text("Devices")');
    await w.click('button:has-text("Finish setup")').catch(() => problems.push(`${where}: no Finish setup button`));
    await shot(`${look}-device-setup`);
    await w.keyboard.press('Escape');
    results.push('flows');
  }
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  const report = { pages: results.length, problems };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  console.log(`Opened ${results.length} screens; screenshots in ${OUT}`);
  if (problems.length) { console.error(`PROBLEMS (${problems.length}):\n  ${problems.join('\n  ')}`); process.exit(1); }
  console.log('All screens OK');
})().catch((e) => { console.error('Screen test failed:', e); process.exit(1); });
