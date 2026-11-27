// Network API of the InkSign Print Server, used by InkSign on the other shop PCs (like Command
// WorkStation talking to a Fiery). Every request carries the server key shown in
// Settings → Print server on the server PC.
const http = require('http');
const crypto = require('crypto');

const MAX_BODY = 700 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Job is too big to send (700 MB limit)'), { status: 413 })); req.destroy(); }
      else chunks.push(d);
    });
    req.on('end', () => {
      if (!size) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('Bad request'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Web job drop: customers / staff upload a PDF from a browser (phone, laptop) into the Hold queue
const DROP_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Send a print job</title><style>
body{font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:18px;background:#f4f5f7;color:#1c1f24}
h1{font-size:22px;margin:4px 0 14px}label{display:block;margin:10px 0 4px;font-weight:600;font-size:14px}
input,select,textarea{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c8ccd2;border-radius:8px;font-size:16px;background:#fff}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:10px;background:#1f6feb;color:#fff;font-size:17px;font-weight:600}
button:disabled{opacity:.5}.m{color:#5b6270;font-size:13px}.ok{background:#e6f4ea;border:1px solid #8bc79a;padding:12px;border-radius:8px;margin-top:14px}
.err{background:#fdecea;border:1px solid #e3a39b;padding:12px;border-radius:8px;margin-top:14px}
</style></head><body><h1>Send a print job</h1>
<div class=m>PDF, JPG or PNG. It waits in the shop's queue until we check it and print it.</div>
<form id=f><label>Your name</label><input id=who required maxlength=60>
<label>Phone or email</label><input id=contact maxlength=80>
<label>Job name</label><input id=name required maxlength=80 placeholder="e.g. Flyers for Saturday">
<label>File</label><input id=file type=file accept=".pdf,.jpg,.jpeg,.png" required>
<label>Copies</label><input id=copies type=number min=1 max=10000 value=1>
<label>Paper</label><select id=paper><option value="">Whatever you recommend</option></select>
<label>2-sided?</label><select id=sides><option value=one>1-sided</option><option value=two>2-sided</option></select>
<label>Notes</label><textarea id=notes rows=3 maxlength=500></textarea>
<label>Shop code</label><input id=pin type=password inputmode=numeric required>
<button id=go>Send</button></form><div id=msg></div>
<script>
const $=s=>document.querySelector(s);
fetch('/drop/api/papers').then(r=>r.json()).then(l=>{for(const p of l){const o=document.createElement('option');o.value=p.id;o.textContent=p.name;$('#paper').appendChild(o)}}).catch(()=>{});
$('#f').onsubmit=async e=>{e.preventDefault();const f=$('#file').files[0];if(!f)return;$('#go').disabled=true;$('#msg').innerHTML='<div class=m>Sending…</div>';
const b64=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=no;r.readAsDataURL(f)});
try{const r=await fetch('/drop/api/job',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:$('#pin').value,who:$('#who').value,contact:$('#contact').value,name:$('#name').value,copies:$('#copies').value,paper:$('#paper').value,sides:$('#sides').value,notes:$('#notes').value,fileName:f.name,file:b64})});
const j=await r.json();if(j.error)throw new Error(j.error);$('#msg').innerHTML='<div class=ok>Got it — <b>'+j.name.replace(/[<>&]/g,'')+'</b> is in our queue. We will be in touch.</div>';$('#f').reset()}
catch(err){$('#msg').innerHTML='<div class=err>'+String(err.message).replace(/[<>&]/g,'')+'</div>'}finally{$('#go').disabled=false}};
</script></body></html>`;

async function dropToPdf(buf, fileName) {
  if (/^%PDF-/.test(buf.subarray(0, 8).toString('latin1'))) return buf;
  const { PDFDocument } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
  if (!isPng && !isJpg) throw Object.assign(new Error(`${fileName || 'That file'} isn't a PDF, JPG or PNG`), { status: 400 });
  const img = isPng ? await doc.embedPng(buf) : await doc.embedJpg(buf);
  // 300 dpi
  const w = (img.width / 300) * 72, h = (img.height / 300) * 72;
  doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  return Buffer.from(await doc.save());
}
const dropTries = new Map(); // ip -> { n, at } — slows down PIN guessing

function start({ server, port, getKey, version, log, asUser }) {
  const srv = http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      if (p === '/api/ping') return send(200, { ok: true, app: 'InkSign Print Server', version, name: server.config().serverName });
      // ---- web job drop (its own shop code, not the server key) ----
      if (p === '/drop' || p.startsWith('/drop/')) {
        const drop = server.xcfg().drop;
        if (!drop.on || !drop.pin) return send(404, { error: 'Web job drop is turned off' });
        if (req.method === 'GET' && (p === '/drop' || p === '/drop/')) return send(200, DROP_HTML, 'text/html; charset=utf-8');
        if (req.method === 'GET' && p === '/drop/api/papers') return send(200, server.state().catalog.map((c) => ({ id: c.id, name: c.name })));
        if (req.method === 'POST' && p === '/drop/api/job') {
          const ip = req.socket.remoteAddress || '';
          const t = dropTries.get(ip) || { n: 0, at: 0 };
          if (t.n >= 8 && Date.now() - t.at < 10 * 60 * 1000) return send(429, { error: 'Too many wrong codes — try again in 10 minutes' });
          const b = await readBody(req);
          if (!safeEqual(String(b.pin || ''), drop.pin)) { dropTries.set(ip, { n: t.n + 1, at: Date.now() }); await new Promise((r) => setTimeout(r, 900)); return send(403, { error: 'Wrong shop code' }); }
          dropTries.delete(ip);
          if (!b.file) return send(400, { error: 'Choose a file' });
          const pdf = await dropToPdf(Buffer.from(String(b.file), 'base64'), b.fileName);
          const who = String(b.who || '').slice(0, 60);
          const notes = [who && `From ${who}`, b.contact && `Contact: ${String(b.contact).slice(0, 80)}`, b.notes && String(b.notes).slice(0, 500)].filter(Boolean).join('\n');
          const papers = server.state().catalog;
          const props = {
            copies: Math.max(1, Math.min(10000, Math.round(Number(b.copies) || 1))), sides: b.sides === 'two' ? 'two' : 'one', notes,
            ...(b.paper && papers.some((c) => c.id === b.paper) ? { media: { catalogId: b.paper } } : {}),
          };
          const job = await server.submit({ name: String(b.name || 'Web job').slice(0, 80), user: who || 'Web', from: 'Web job drop', pdf, props, hold: true, source: 'web' });
          if (log) log(`Web job drop: "${job.name}" from ${who || 'someone'} is in the Hold queue`);
          return send(200, { ok: true, name: job.name });
        }
        return send(404, { error: 'Not found' });
      }
      if (!safeEqual(req.headers['x-inksign-key'], getKey())) return send(401, { error: 'Wrong print server key — copy it from Settings → Print server on the server PC' });
      const user = String(req.headers['x-inksign-user'] || '').slice(0, 40) || null;
      const run = (fn) => (asUser ? asUser(user, fn) : fn());
      let m;
      if (req.method === 'GET' && p === '/api/state') return send(200, server.state());
      if (req.method === 'GET' && p === '/api/capabilities') return send(200, server.capabilities());
      if (req.method === 'POST' && p === '/api/jobs') {
        const b = await readBody(req);
        const job = await run(() => server.submit({
          name: b.name, user: b.user || user, from: b.from || req.socket.remoteAddress?.replace(/^::ffff:/, ''), props: b.props, hold: !!b.hold, inkflow: b.inkflow || null,
          pdf: b.pdf ? Buffer.from(b.pdf, 'base64') : null, ps: b.ps ? Buffer.from(b.ps, 'base64') : null, source: b.source || 'inksign',
        }));
        return send(200, job);
      }
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/action$/)) && req.method === 'POST') {
        const b = await readBody(req);
        return send(200, await run(() => server.action(m[1], b.act, b.arg)));
      }
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/props$/)) && req.method === 'PUT') {
        const b = await readBody(req);
        return send(200, await run(() => server.setProps(m[1], b.props, b.name)));
      }
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/preview$/)) && req.method === 'POST') {
        const b = await readBody(req);
        return send(200, await server.preview(m[1], b.props || null));
      }
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/thumb$/)) && req.method === 'GET') {
        const png = server.thumb(m[1]);
        return png ? send(200, png, 'image/png') : send(404, { error: 'No thumbnail' });
      }
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/file$/)) && req.method === 'GET') return send(200, server.original(m[1]), 'application/pdf');
      if (req.method === 'POST' && p === '/api/check') { const b = await readBody(req); return send(200, { problems: server.checkProps(b.props || {}) }); }
      if (req.method === 'PUT' && p === '/api/catalog') { const b = await readBody(req); return send(200, run(() => server.saveCatalog(b.list))); }
      if (req.method === 'PUT' && p === '/api/trays') { const b = await readBody(req); return send(200, run(() => server.saveTrays(b.trays))); }
      if (req.method === 'GET' && p === '/api/profiling/patches') return send(200, server.profPatches(url.searchParams.get('kind') === 'topup' ? 'topup' : 'main', url.searchParams.get('n')));
      if (req.method === 'GET' && p === '/api/profiling/topups') return send(200, server.profTopups());
      if ((m = p.match(/^\/api\/profiling\/(chart|check|build|topup-build)$/)) && req.method === 'POST') {
        const b = await readBody(req);
        const fn = { chart: 'profChart', check: 'profCheck', build: 'profBuild', 'topup-build': 'profTopupBuild' }[m[1]];
        return send(200, await run(() => server[fn](b)));
      }
      if ((m = p.match(/^\/api\/x\/(\w+)$/)) && req.method === 'POST') {
        const b = await readBody(req);
        return send(200, { result: await run(() => server.x(m[1], b.args || [])) ?? null });
      }
      if (req.method === 'POST' && p === '/api/pause') { const b = await readBody(req); return send(200, { paused: server.setPaused(b.paused) }); }
      return send(404, { error: 'Not found' });
    } catch (e) {
      return send(e.status || 500, { error: e.message });
    }
  });
  srv.on('error', (e) => log && log(`Print server network port ${port}: ${e.message}`));
  srv.listen(port, '0.0.0.0');
  return srv;
}

module.exports = { start };
