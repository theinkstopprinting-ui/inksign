// Live status of the Xerox (or any printer with the standard Printer-MIB) over SNMP: ready /
// printing / error, alerts on the panel, toner levels, each tray's paper and how full it is, and the
// page counters (meter reads). Also the "is the right paper in the tray?" check before a job prints.
const snmp = require('./snmp');

const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0',
  sysName: '1.3.6.1.2.1.1.5.0',
  hrStatus: '1.3.6.1.2.1.25.3.5.1.1.1', // hrPrinterStatus
  hrErrors: '1.3.6.1.2.1.25.3.5.1.2.1', // hrPrinterDetectedErrorState (bit string)
  lifeCount: '1.3.6.1.2.1.43.10.2.1.4.1.1', // prtMarkerLifeCount (impressions)
  supplyDesc: '1.3.6.1.2.1.43.11.1.1.6.1',
  supplyMax: '1.3.6.1.2.1.43.11.1.1.8.1',
  supplyLevel: '1.3.6.1.2.1.43.11.1.1.9.1',
  inputDimUnit: '1.3.6.1.2.1.43.8.2.1.3.1',
  inputFeed: '1.3.6.1.2.1.43.8.2.1.4.1',
  inputXFeed: '1.3.6.1.2.1.43.8.2.1.5.1',
  inputMax: '1.3.6.1.2.1.43.8.2.1.9.1',
  inputLevel: '1.3.6.1.2.1.43.8.2.1.10.1',
  inputMedia: '1.3.6.1.2.1.43.8.2.1.12.1',
  inputName: '1.3.6.1.2.1.43.8.2.1.13.1',
  inputDesc: '1.3.6.1.2.1.43.8.2.1.18.1',
  inputMediaType: '1.3.6.1.2.1.43.8.2.1.21.1',
  alertDesc: '1.3.6.1.2.1.43.18.1.1.8.1',
  xeroxCounters: '1.3.6.1.4.1.253.8.53.13.2', // Xerox billing / usage counters (model dependent)
};

const STATUS = { 1: 'other', 2: 'unknown', 3: 'idle', 4: 'printing', 5: 'warming up' };
const ERR_BITS = [
  [0, 0x80, 'Paper low'], [0, 0x40, 'Out of paper'], [0, 0x20, 'Toner low'], [0, 0x10, 'Out of toner'],
  [0, 0x08, 'Door open'], [0, 0x04, 'Paper jam'], [0, 0x02, 'Offline'], [0, 0x01, 'Needs service'],
  [1, 0x80, 'A tray is missing'], [1, 0x40, 'Output tray missing'], [1, 0x20, 'Toner cartridge missing'],
  [1, 0x10, 'Output tray nearly full'], [1, 0x08, 'Output tray full'], [1, 0x04, 'A tray is empty'], [1, 0x02, 'Maintenance overdue'],
];

const tail = (oid, base) => oid.slice(base.length + 1);
async function column(host, base, o) {
  const rows = await snmp.walk(host, base, o).catch(() => []);
  return Object.fromEntries(rows.map((r) => [tail(r.oid, base), r.value]));
}

// tray number from a name like "Tray 3", "Bypass Tray" (Xerox calls the bypass Tray 5)
function trayKey(name, index) {
  const t = String(name || '');
  if (/bypass|manual|mpt|multi/i.test(t)) return 'Tray5';
  const m = t.match(/(\d+)/);
  return m ? `Tray${m[1]}` : `Tray${index}`;
}

// prtInputDimUnit: 3 = ten thousandths of an inch, 4 = micrometers
const toIn = (v, unit) => (v == null || v < 0 ? null : unit === 4 ? v / 25400 : v / 10000);

async function trays(host, o = {}) {
  const [unit, feed, xfeed, max, level, media, name, desc, mtype] = await Promise.all([
    column(host, OID.inputDimUnit, o), column(host, OID.inputFeed, o), column(host, OID.inputXFeed, o), column(host, OID.inputMax, o),
    column(host, OID.inputLevel, o), column(host, OID.inputMedia, o), column(host, OID.inputName, o), column(host, OID.inputDesc, o), column(host, OID.inputMediaType, o),
  ]);
  return Object.keys({ ...level, ...name }).sort((a, b) => Number(a) - Number(b)).map((i) => {
    const nm = snmp.text(name[i]) || snmp.text(desc[i]) || `Tray ${i}`;
    const w = toIn(xfeed[i], unit[i]), h = toIn(feed[i], unit[i]);
    const lv = level[i], mx = max[i];
    return {
      index: Number(i), key: trayKey(nm, i), name: nm, media: snmp.text(media[i]), mediaType: snmp.text(mtype[i]),
      widthIn: w ? Math.round(w * 100) / 100 : null, heightIn: h ? Math.round(h * 100) / 100 : null,
      // level: -3 = some paper (amount unknown), -2 = unknown, 0 = empty
      level: lv, max: mx, percent: lv >= 0 && mx > 0 ? Math.round((lv / mx) * 100) : lv === -3 ? null : null,
      empty: lv === 0, hasSome: lv === -3 || lv > 0,
    };
  });
}

async function status(host, o = {}) {
  const base = await snmp.get(host, [OID.sysDescr, OID.sysName, OID.hrStatus, OID.hrErrors, OID.lifeCount], o);
  const errBuf = base[OID.hrErrors];
  const errors = [];
  if (Buffer.isBuffer(errBuf)) for (const [byte, bit, label] of ERR_BITS) if (errBuf[byte] & bit) errors.push(label);
  const [desc, max, level, alerts, tr] = await Promise.all([
    column(host, OID.supplyDesc, o), column(host, OID.supplyMax, o), column(host, OID.supplyLevel, o), column(host, OID.alertDesc, o), trays(host, o),
  ]);
  const supplies = Object.keys(desc).map((i) => {
    const mx = max[i], lv = level[i];
    return { name: snmp.text(desc[i]), percent: mx > 0 && lv >= 0 ? Math.round((lv / mx) * 100) : null, level: lv, max: mx };
  });
  const st = STATUS[base[OID.hrStatus]] || 'unknown';
  const alertList = [...new Set(Object.values(alerts).map(snmp.text).filter(Boolean))];
  const bad = errors.filter((e) => !/low|nearly|overdue/i.test(e));
  return {
    at: Date.now(), model: snmp.text(base[OID.sysDescr]), name: snmp.text(base[OID.sysName]),
    state: bad.length ? 'error' : st === 'printing' ? 'busy' : errors.length ? 'warning' : 'ready',
    status: st, errors, alerts: alertList, supplies, trays: tr, totalImpressions: base[OID.lifeCount] ?? null,
  };
}

// Meter read: the standard total plus any Xerox counters chosen in setup (color / black impressions…)
async function meters(host, extra = [], o = {}) {
  const oids = [OID.lifeCount, ...extra.map((x) => x.oid).filter(Boolean)];
  const v = await snmp.get(host, oids, o);
  const out = { at: Date.now(), total: v[OID.lifeCount] ?? null, counters: {} };
  for (const x of extra) if (x.oid) out.counters[x.name || x.oid] = typeof v[x.oid] === 'number' ? v[x.oid] : null;
  return out;
}

// Every numeric counter in the Xerox usage area, to match against the panel's Billing Information
async function findCounters(host, o = {}) {
  const rows = await snmp.walk(host, OID.xeroxCounters, { ...o, max: 600 });
  return rows.filter((r) => typeof r.value === 'number' && r.value > 0).map((r) => ({ oid: r.oid, value: r.value }));
}

/**
 * Is the job's paper loaded? paper = { name, w, h (points), tray }, tray = the PPD key (Tray1…)
 * Returns problems (empty tray, wrong size loaded) — nothing when the printer can't tell.
 */
function paperProblems(paper, trayKeyWanted, liveTrays) {
  const out = [];
  if (!liveTrays || !liveTrays.length) return out;
  const wIn = paper.w / 72, hIn = paper.h / 72;
  const fits = (t) => t.widthIn && t.heightIn && [[t.widthIn, t.heightIn], [t.heightIn, t.widthIn]].some(([a, b]) => Math.abs(a - wIn) < 0.12 && Math.abs(b - hIn) < 0.12);
  const sizeText = (t) => `${t.widthIn} × ${t.heightIn}"`;
  if (trayKeyWanted) {
    const t = liveTrays.find((x) => x.key === trayKeyWanted);
    if (!t) return out;
    if (t.empty) out.push(`${t.name} is empty — load ${paper.name}`);
    else if (t.widthIn && t.heightIn && !fits(t)) out.push(`${t.name} has ${sizeText(t)} paper loaded — this job needs ${wIn.toFixed(2)} × ${hIn.toFixed(2)}" (${paper.name})`);
    return out;
  }
  // tray picked automatically: some tray must have this size and not be empty
  const known = liveTrays.filter((t) => t.widthIn && t.heightIn);
  if (known.length && !known.some((t) => fits(t) && !t.empty)) out.push(`No tray has ${wIn.toFixed(2)} × ${hIn.toFixed(2)}" paper loaded (${paper.name})`);
  return out;
}

module.exports = { status, trays, meters, findCounters, paperProblems, trayKey, OID };
