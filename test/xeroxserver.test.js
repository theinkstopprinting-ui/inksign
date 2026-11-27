// Xerox Server additions: SNMP status + paper check, smart scheduling, slip sheets, clicks, spot
// library, colour setup (gray as K, rich black, replace, calibration), swatch book pick, web job drop
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const dgram = require('dgram');
const { PDFDocument, StandardFonts, rgb, cmyk } = require('pdf-lib');
const gs = require('../electron/lib/ghostscript');
const snmp = require('../electron/lib/snmp');
const printerStatus = require('../electron/lib/printerStatus');
const colorTweaks = require('../electron/server/colorTweaks');
const slipSheet = require('../electron/server/slipSheet');
const spot = require('../electron/lib/spot');

test.after(() => gs.shutdown());

const { tlv, encOid, encInt, decode, children, decOid } = snmp._test;
const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { if (x[i] === undefined) return -1; if (y[i] === undefined) return 1; if (x[i] !== y[i]) return x[i] - y[i]; } return 0; };
// A fake printer SNMP agent answering GET / GETNEXT from a table
function fakeAgent(table) {
  const keys = Object.keys(table).sort(cmp);
  const enc = (v) => (v === undefined ? Buffer.from([0x80, 0]) : typeof v === 'number' ? encInt(v) : Buffer.isBuffer(v) ? tlv(0x04, v) : tlv(0x04, Buffer.from(String(v))));
  const sock = dgram.createSocket('udp4');
  sock.on('message', (m, rinfo) => {
    const top = children(decode(m).body);
    const pdu = top[2];
    const [rid, , , vbs] = children(pdu.body);
    const out = children(vbs.body).map((vb) => {
      const oid = decOid(children(vb.body)[0].body);
      if (pdu.tag === 0xa1) {
        const next = keys.find((k) => cmp(k, oid) > 0);
        return next ? tlv(0x30, Buffer.concat([encOid(next), enc(table[next])])) : tlv(0x30, Buffer.concat([encOid(oid), Buffer.from([0x82, 0])]));
      }
      return tlv(0x30, Buffer.concat([encOid(oid), enc(table[oid])]));
    });
    const resp = tlv(0x30, Buffer.concat([encInt(1), tlv(0x04, Buffer.from('public')), tlv(0xa2, Buffer.concat([tlv(0x02, rid.body), encInt(0), encInt(0), tlv(0x30, Buffer.concat(out))]))]));
    sock.send(resp, rinfo.port, rinfo.address);
  });
  return new Promise((r) => sock.bind(0, '127.0.0.1', () => r(sock)));
}
const O = printerStatus.OID;
const XEROX = {
  [O.sysDescr]: 'Xerox WorkCentre 7845', [O.sysName]: 'XRX7845', [O.hrStatus]: 3, [O.hrErrors]: Buffer.from([0x20, 0x00]), [O.lifeCount]: 123456,
  [`${O.supplyDesc}.1`]: 'Black Toner', [`${O.supplyMax}.1`]: 100, [`${O.supplyLevel}.1`]: 42,
  [`${O.supplyDesc}.2`]: 'Cyan Toner', [`${O.supplyMax}.2`]: 100, [`${O.supplyLevel}.2`]: 7,
  // Tray 1: letter, full ; Tray 2: letter, empty ; Tray 5 (bypass): 12x18
  [`${O.inputDimUnit}.1`]: 3, [`${O.inputFeed}.1`]: 85000, [`${O.inputXFeed}.1`]: 110000, [`${O.inputMax}.1`]: 520, [`${O.inputLevel}.1`]: 400, [`${O.inputName}.1`]: 'Tray 1', [`${O.inputMedia}.1`]: 'Plain',
  [`${O.inputDimUnit}.2`]: 3, [`${O.inputFeed}.2`]: 85000, [`${O.inputXFeed}.2`]: 110000, [`${O.inputMax}.2`]: 520, [`${O.inputLevel}.2`]: 0, [`${O.inputName}.2`]: 'Tray 2', [`${O.inputMedia}.2`]: 'Plain',
  [`${O.inputDimUnit}.5`]: 3, [`${O.inputFeed}.5`]: 120000, [`${O.inputXFeed}.5`]: 180000, [`${O.inputMax}.5`]: 100, [`${O.inputLevel}.5`]: -3, [`${O.inputName}.5`]: 'Bypass Tray', [`${O.inputMedia}.5`]: 'Cardstock',
  [`${O.alertDesc}.1`]: 'Cyan toner is low',
  '1.3.6.1.4.1.253.8.53.13.2.1.6.1.20.1': 99000, '1.3.6.1.4.1.253.8.53.13.2.1.6.1.20.33': 24456,
};

test('SNMP: status, toner, trays and the paper check', async () => {
  const agent = await fakeAgent(XEROX);
  const o = { port: agent.address().port, timeoutMs: 1500 };
  const st = await printerStatus.status('127.0.0.1', o);
  assert.strictEqual(st.model, 'Xerox WorkCentre 7845');
  assert.strictEqual(st.totalImpressions, 123456);
  assert.strictEqual(st.state, 'warning'); // toner low only
  assert.deepStrictEqual(st.errors, ['Toner low']);
  assert.deepStrictEqual(st.alerts, ['Cyan toner is low']);
  assert.deepStrictEqual(st.supplies.map((x) => [x.name, x.percent]), [['Black Toner', 42], ['Cyan Toner', 7]]);
  assert.deepStrictEqual(st.trays.map((t) => [t.key, t.widthIn, t.heightIn, t.empty]), [['Tray1', 11, 8.5, false], ['Tray2', 11, 8.5, true], ['Tray5', 18, 12, false]]);
  const letter = { name: 'Letter bond', w: 612, h: 792 };
  assert.deepStrictEqual(printerStatus.paperProblems(letter, 'Tray1', st.trays), []);
  assert.match(printerStatus.paperProblems(letter, 'Tray2', st.trays)[0], /Tray 2 is empty/);
  assert.match(printerStatus.paperProblems({ name: 'Card', w: 864, h: 1296 }, 'Tray1', st.trays)[0], /has 11 × 8.5" paper loaded — this job needs 12.00 × 18.00"/);
  assert.deepStrictEqual(printerStatus.paperProblems({ name: 'Card', w: 864, h: 1296 }, null, st.trays), []);
  assert.match(printerStatus.paperProblems({ name: 'Tabloid', w: 792, h: 1224 }, null, st.trays)[0], /No tray has/);
  const m = await printerStatus.meters('127.0.0.1', [{ name: 'Color', oid: '1.3.6.1.4.1.253.8.53.13.2.1.6.1.20.33' }], o);
  assert.deepStrictEqual([m.total, m.counters.Color], [123456, 24456]);
  const found = await printerStatus.findCounters('127.0.0.1', o);
  assert.strictEqual(found.length, 2);
  agent.close();
});

test('slip sheet: Code 39 barcode and job page', async () => {
  const bc = slipSheet.code39('IF-1042');
  assert.strictEqual(bc.text, 'IF-1042');
  assert.strictEqual(bc.bars.length, 9 * 5); // start + 7 chars + stop = 9 characters, 5 bars each
  const pdf = await slipSheet.slipPdf({ id: 'abc', name: 'Cards — Jane', order: 'IF-1042', copies: 2 }, { cutGuide: [{ step: 1, text: 'Cut 0.25″ from the top' }] });
  assert.strictEqual((await PDFDocument.load(pdf)).getPageCount(), 1);
});

async function spotDoc() {
  const d = await PDFDocument.create();
  const p = d.addPage([300, 100]);
  p.drawRectangle({ x: 0, y: 0, width: 100, height: 100, color: rgb(0.5, 0.5, 0.5) });
  p.drawRectangle({ x: 100, y: 0, width: 100, height: 100, color: cmyk(0.2, 0.2, 0.2, 1) });
  const key = spot.spotColorSpace(d, p, 'PANTONE 186 C', [0, 1, 0.8, 0.05]);
  spot.fillSpot(p, key, [[{ x: 200, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 200, y: 100 }]]);
  return Buffer.from(await d.save());
}
// render a PostScript job to CMYK and read three pixels (left, middle, right square)
async function pixels(psBuf) {
  const r = await gs.run(['-sDEVICE=tiff32nc', '-r10', '-sOutputFile=/out/o.tif', '/in/j.ps'], { files: { '/in/j.ps': psBuf }, outputs: ['/out/o.tif'] });
  const tif = r.out['/out/o.tif'];
  // uncompressed tiff32nc: find the strip by its offset tag (273); one strip at 10 dpi
  const le = tif[0] === 0x49;
  const u16 = (o) => (le ? tif.readUInt16LE(o) : tif.readUInt16BE(o));
  const u32 = (o) => (le ? tif.readUInt32LE(o) : tif.readUInt32BE(o));
  const ifd = u32(4);
  let off = 0, w = 0;
  for (let i = 0; i < u16(ifd); i++) {
    const e = ifd + 2 + i * 12;
    const tag = u16(e), type = u16(e + 2);
    const val = type === 3 ? u16(e + 8) : u32(e + 8);
    if (tag === 256) w = val;
    if (tag === 273) off = val;
  }
  const row = 7;
  return [5, 20, 35].map((x) => [...tif.subarray(off + (row * w + x) * 4, off + (row * w + x) * 4 + 4)]);
}

test('colour: spot library, gray as K, rich black, replace, calibration curves', async () => {
  const pdf = await spotDoc();
  assert.deepStrictEqual(await colorTweaks.findSpots(pdf), [{ name: 'PANTONE 186 C', cmyk: [0, 1, 0.8, 0.05] }]);
  const d = await PDFDocument.load(pdf);
  assert.deepStrictEqual(colorTweaks.applySpots(d, [{ name: 'pantone  186-c', cmyk: [0, 0.9, 0.7, 0] }]), ['PANTONE 186 C']);
  const ps0 = await gs.pdfToPs(Buffer.from(await d.save()), {});
  const plain = await pixels(ps0);
  assert.ok(Math.abs(plain[2][1] - 230) <= 2 && Math.abs(plain[2][2] - 179) <= 2 && plain[2][0] === 0 && plain[2][3] === 0, 'spot prints with the library CMYK');
  assert.ok(plain[0][0] > 50 && plain[0][1] > 50, 'gray RGB uses all toners by default');
  assert.deepStrictEqual(plain[1], [51, 51, 51, 255]);
  const t1 = await pixels(colorTweaks.injectHeader(ps0, colorTweaks.psHeader({ grayK: true, richBlack: 'pureK' })));
  assert.ok(t1[0][0] === 0 && t1[0][1] === 0 && t1[0][2] === 0 && Math.abs(t1[0][3] - 128) <= 1, 'gray → black toner only');
  assert.deepStrictEqual(t1[1], [0, 0, 0, 255], 'rich black → pure K');
  const t2 = await pixels(colorTweaks.injectHeader(ps0, colorTweaks.psHeader({ replace: [{ from: { cmyk: [0, 0.9, 0.7, 0] }, to: [1, 0, 0, 0] }, { from: { rgb: [0.5, 0.5, 0.5] }, to: [0, 0, 1, 0] }] })));
  assert.deepStrictEqual(t2[0], [0, 0, 255, 0], 'RGB colour replaced');
  const curves = { C: colorTweaks.CURVE_X.map((x) => Math.min(1, x * 1.6)) };
  const t3 = await pixels(colorTweaks.injectHeader(ps0, colorTweaks.psHeader({ curves })));
  assert.ok(t3[1][0] > plain[1][0] + 20, 'cyan curve raises cyan');
  assert.deepStrictEqual(t3[1].slice(1), plain[1].slice(1), 'other toners untouched');
  assert.strictEqual(colorTweaks.psHeader({}), '');
});

// synthetic Nix readings: white paper + ramps that saturate early
function labFor(c) {
  const ink = [[55, -37, -50], [48, 74, -3], [89, -5, 93], [16, 0, 0]];
  let L = 95, a = 0, b = 0;
  c.forEach((v, i) => { const t = 1 - Math.exp(-3 * v); L += (ink[i][0] - 95) * t; a += ink[i][1] * t; b += ink[i][2] * t; });
  return [L, a, b];
}
test('calibration and swatch pick from Nix readings', () => {
  const patches = colorTweaks.calPatches();
  assert.strictEqual(patches.length, 49);
  const text = `Patch,L,a,b\n${patches.map((p, i) => `${i + 1},${labFor(p).map((v) => v.toFixed(2)).join(',')}`).join('\n')}`;
  const cal = colorTweaks.calFromReadings(text);
  assert.strictEqual(cal.readings, 49);
  for (const ch of 'CMYK') {
    assert.strictEqual(cal.curves[ch].length, 13);
    assert.ok(cal.curves[ch][6] < 0.5, `${ch}: 50 % needs less toner when the toner builds fast`);
  }
  const sw = colorTweaks.swatchPatches([0, 0.9, 0.7, 0]);
  assert.ok(sw.length >= 18 && sw[0].cmyk.join() === '0,0.9,0.7,0');
  const target = labFor(sw[4].cmyk);
  const r = sw.map((p) => `${p.n}: ${labFor(p.cmyk).map((v) => v.toFixed(2)).join(' ')}`).join('\n');
  const best = colorTweaks.pickClosest(sw, r, target);
  assert.strictEqual(best.n, 5);
  assert.strictEqual(best.dE, 0);
});

// ---- the server ----
async function doc(n, w = 612, h = 792) {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= n; i++) d.addPage([w, h]).drawText(`Page ${i}`, { x: 100, y: 100, size: 30, font: f });
  return Buffer.from(await d.save());
}
const CAT = [
  { id: 'let', name: 'Letter bond', size: 'Letter', type: 'Plain', color: 'White', tray: 'Tray1', costPerSheet: 0.02 },
  { id: 'let2', name: 'Letter from tray 2', size: 'Letter', type: 'Plain', color: 'White', tray: 'Tray2' },
  { id: 'card', name: '12x18 card', size: '12x18', type: 'HeavyweightCardstock', color: 'White', tray: 'Tray5' },
];
const until = async (fn, ms = 60000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 100)); } };

test('server: paper check, scheduling, slip sheets, clicks, tools over the network, web drop', async () => {
  const agent = await fakeAgent(XEROX);
  const received = [];
  const fake = net.createServer((s) => { const c = []; s.on('data', (d) => c.push(d)); s.on('end', () => received.push(Buffer.concat(c).toString('latin1'))); });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inksign-x-'));
  let settings = { paperCatalog: CAT, printServer: { holdPort: 0, printPort: 0, clicks: { color: 0.08, bw: 0.01 } } };
  const devices = [{ id: 'x', name: 'Xerox 7845', driver: 'network-printer', config: { host: '127.0.0.1', port: fake.address().port, model: 'xerox-7845', snmpPort: agent.address().port } }];
  const store = { getSettings: () => settings, saveSettings: (p) => { settings = { ...settings, ...p }; }, getDevices: () => devices };
  delete require.cache[require.resolve('../electron/server/printServer')];
  const srv = require('../electron/server/printServer');
  const done = [];
  srv.init({ dir, store, gs, ppdLib: require('../electron/lib/ppd'), transports: require('../electron/transports'), userName: () => 'Owner', onFinished: (j) => done.push(j), log: () => {} });
  const pdf = await doc(2);

  // paper check: tray 2 is empty → held with the reason
  const j2 = await srv.submit({ name: 'Tray2 job', pdf, props: { media: { catalogId: 'let2' } } });
  await until(() => srv.state().jobs.find((x) => x.id === j2.id).status === 'held');
  assert.match(srv.state().jobs.find((x) => x.id === j2.id).message, /Paper check: Tray 2 is empty/);
  assert.strictEqual(received.length, 0);

  // slip sheet in front, clicks counted (2 pages × 3 copies, colour)
  srv.x('save', [{ slip: { on: true } }]);
  const j1 = await srv.submit({ name: 'Flyers', pdf, props: { copies: 3, media: { catalogId: 'let' } }, inkflow: { orderId: 'o1', label: 'IF-7' } });
  await until(() => srv.state().jobs.find((x) => x.id === j1.id).status === 'printed');
  assert.strictEqual(received.length, 2);
  assert.ok(received[0].includes('(slip sheet)') && received[1].includes('"Flyers"'));
  const pj = srv.state().jobs.find((x) => x.id === j1.id);
  assert.deepStrictEqual(pj.clicks, { color: 6, bw: 0 });
  assert.strictEqual(pj.clickCost, 0.48);
  assert.strictEqual(done[0].clickCost, 0.48);
  srv.x('save', [{ slip: { on: false } }]);

  // print at a later time: waits; clearing the time + print sends it
  const later = await srv.submit({ name: 'Later', pdf, hold: true, props: { media: { catalogId: 'let' } } });
  await srv.action(later.id, 'printAt', new Date(Date.now() + 3600e3).toISOString());
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(srv.state().jobs.find((x) => x.id === later.id).status, 'waiting');
  assert.strictEqual(received.length, 2);
  await assert.rejects(srv.action(later.id, 'printAt', '2001-01-01T00:00:00Z'), /later than now/);

  // the meter log knows this month's clicks; meter read over SNMP
  const r = await srv.x('meterRead');
  assert.strictEqual(r.total, 123456);
  const log = srv.x('meterLog');
  assert.strictEqual((await log).months[0].color, 6);

  // tools and web drop over the network API
  const http = require('../electron/server/http');
  const api = http.start({ server: srv, port: 0, getKey: () => 'secret', version: 'test' });
  await new Promise((res) => api.once('listening', res));
  const base = `http://127.0.0.1:${api.address().port}`;
  const client = require('../electron/server/client').make({ address: `127.0.0.1:${api.address().port}`, key: 'secret' });
  const lv = await client.x('live', [true]);
  assert.strictEqual(lv.status.model, 'Xerox WorkCentre 7845');
  assert.deepStrictEqual((await client.x('spotsInFile', [(await spotDoc()).toString('base64')])).map((x) => x.name), ['PANTONE 186 C']);
  assert.strictEqual((await fetch(`${base}/drop`)).status, 404, 'drop is off until turned on');
  srv.x('save', [{ drop: { on: true, pin: '4321' } }]);
  assert.match(await (await fetch(`${base}/drop`)).text(), /Send a print job/);
  const papers = await (await fetch(`${base}/drop/api/papers`)).json();
  assert.strictEqual(papers.length, 3);
  const bad = await fetch(`${base}/drop/api/job`, { method: 'POST', body: JSON.stringify({ pin: '1', name: 'x', file: pdf.toString('base64') }) });
  assert.strictEqual(bad.status, 403);
  const ok = await (await fetch(`${base}/drop/api/job`, { method: 'POST', body: JSON.stringify({ pin: '4321', who: 'Sam', contact: '555', name: 'Menus', copies: 40, paper: 'let', sides: 'two', file: pdf.toString('base64') }) })).json();
  assert.strictEqual(ok.name, 'Menus');
  const dj = srv.state().jobs.find((x) => x.name === 'Menus');
  assert.strictEqual(dj.queue, 'held');
  assert.strictEqual(dj.props.copies, 40);
  assert.match(dj.props.notes, /From Sam/);

  api.close();
  srv.stop();
  fake.close();
  agent.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
