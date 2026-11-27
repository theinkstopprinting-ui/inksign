// Minimal SNMP v2c client (GET / GETNEXT / walk) — enough to read a printer's standard Printer-MIB:
// status, alerts, toner levels, trays (what paper is loaded, how full) and page counters.
// No dependencies: BER encoding by hand over UDP port 161.
const dgram = require('dgram');

// ---------------------------------------------------------------- BER
function encLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  if (n < 0x100) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), encLen(body.length), body]);
function encInt(v) {
  const out = [];
  let n = Math.trunc(v);
  do { out.unshift(n & 0xff); n >>= 8; } while (n !== 0 && n !== -1);
  if ((v >= 0 && out[0] & 0x80) || (v < 0 && !(out[0] & 0x80))) out.unshift(v >= 0 ? 0 : 0xff);
  return tlv(0x02, Buffer.from(out));
}
function encOid(oid) {
  const p = String(oid).replace(/^\./, '').split('.').map(Number);
  if (p.length < 2 || p.some((x) => !Number.isFinite(x) || x < 0)) throw new Error(`Bad OID ${oid}`);
  const bytes = [40 * p[0] + p[1]];
  for (const x of p.slice(2)) {
    const b = [];
    let n = x;
    do { b.unshift(n & 0x7f); n = Math.floor(n / 128); } while (n > 0);
    for (let i = 0; i < b.length - 1; i++) b[i] |= 0x80;
    bytes.push(...b);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function decode(buf, pos = 0) {
  const tag = buf[pos];
  let len = buf[pos + 1];
  let off = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[off + i];
    off += n;
  }
  const body = buf.subarray(off, off + len);
  return { tag, body, end: off + len };
}
function children(body) {
  const out = [];
  let p = 0;
  while (p < body.length) { const d = decode(body, p); out.push(d); p = d.end; }
  return out;
}
function decOid(b) {
  const out = [Math.floor(b[0] / 40), b[0] % 40];
  let n = 0;
  for (let i = 1; i < b.length; i++) { n = n * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { out.push(n); n = 0; } }
  return out.join('.');
}
function decValue({ tag, body }) {
  switch (tag) {
    case 0x02: {
      if (!body.length) return 0;
      if (body.length <= 6) return body.readIntBE(0, body.length);
      let v = 0; for (const x of body) v = v * 256 + x; return v;
    }
    case 0x41: case 0x42: case 0x43: case 0x46: { let v = 0; for (const x of body) v = v * 256 + x; return v; }
    case 0x04: return Buffer.from(body);
    case 0x06: return decOid(body);
    case 0x05: return null;
    case 0x80: case 0x81: case 0x82: return undefined; // noSuchObject / noSuchInstance / endOfMibView
    default: return Buffer.from(body);
  }
}

let reqId = Math.floor(Math.random() * 1e6);
function message(community, pduTag, oids) {
  const id = (reqId = (reqId + 1) % 0x7fffffff);
  const vbs = tlv(0x30, Buffer.concat(oids.map((o) => tlv(0x30, Buffer.concat([encOid(o), Buffer.from([0x05, 0x00])])))));
  const pdu = tlv(pduTag, Buffer.concat([encInt(id), encInt(0), encInt(0), vbs]));
  return { id, buf: tlv(0x30, Buffer.concat([encInt(1), tlv(0x04, Buffer.from(community)), pdu])) };
}
function parseResponse(buf) {
  const top = children(decode(buf).body);
  const pdu = top[2];
  const [rid, status, , vbs] = children(pdu.body);
  return {
    id: decValue(rid), error: decValue(status),
    vars: children(vbs.body).map((vb) => { const [o, v] = children(vb.body); return { oid: decOid(o.body), value: decValue(v), tag: v.tag }; }),
  };
}

function request(host, community, pduTag, oids, { timeoutMs = 2500, retries = 1, port = 161 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const { id, buf } = message(community, pduTag, oids);
    let tries = 0, timer = null, done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); try { sock.close(); } catch { /* closed */ } if (err) reject(err); else resolve(val); };
    const send = () => {
      tries++;
      sock.send(buf, port, host, (e) => { if (e) finish(e); });
      timer = setTimeout(() => (tries <= retries ? send() : finish(new Error(`No SNMP answer from ${host} (is SNMP turned on in the printer, community "${community}"?)`))), timeoutMs);
    };
    sock.on('message', (m) => { try { const r = parseResponse(m); if (r.id === id) finish(null, r); } catch (e) { finish(e); } });
    sock.on('error', (e) => finish(e));
    send();
  });
}

async function get(host, oids, { community = 'public', ...o } = {}) {
  const list = Array.isArray(oids) ? oids : [oids];
  const out = {};
  for (let i = 0; i < list.length; i += 20) {
    const r = await request(host, community, 0xa0, list.slice(i, i + 20), o);
    for (const v of r.vars) out[v.oid] = v.value;
  }
  return Array.isArray(oids) ? out : out[String(oids).replace(/^\./, '')];
}

async function walk(host, base, { community = 'public', max = 300, ...o } = {}) {
  const root = String(base).replace(/^\./, '');
  const out = [];
  let cur = root;
  while (out.length < max) {
    const r = await request(host, community, 0xa1, [cur], o);
    const v = r.vars[0];
    if (!v || v.value === undefined || !(v.oid === root || v.oid.startsWith(`${root}.`))) break;
    out.push(v);
    if (v.oid === cur) break;
    cur = v.oid;
  }
  return out;
}

const text = (v) => (Buffer.isBuffer(v) ? v.toString('utf8').replace(/\0+$/, '').trim() : v == null ? '' : String(v));

module.exports = { get, walk, text, _test: { encOid, decOid, encInt, message, parseResponse, decode, children, tlv } };
