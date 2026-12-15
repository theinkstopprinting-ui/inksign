// AI helper page: ask anything, today's summary, print problem doctor, ink & media advisor, and
// email → quote. Everything here uses the shop's Anthropic key (Settings › AI assistant) and only
// sends what's shown in "What it's told" to Anthropic.
import React, { useEffect, useRef, useState } from 'react';
import QuoteDialog from './QuoteDialog.jsx';
import { TEMPLATES } from '../lib/templates.js';
import { DEFAULT_PRODUCTS } from '../lib/pressProducts.js';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const TABS = [
  ['ask', 'Ask InkSign', 'Questions about the software, printing, vinyl, media or colour'],
  ['day', 'Today\'s summary', 'What\'s due, waiting, stuck and done — and what to do next'],
  ['doctor', 'Print problem doctor', 'Banding, colour, smearing, cutter troubles — likely causes and fixes'],
  ['media', 'Ink & media advisor', 'What to make a job on, from your own stock first'],
  ['email', 'Email to quote', 'Paste a customer\'s email — get the order lines, questions and a reply'],
];

const day0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** What InkSign knows right now, trimmed to what helps (no customer emails or phone numbers). */
export async function gatherShop({ devices = [], jobs = [] } = {}) {
  const name = (id) => devices.find((d) => d.id === id)?.name || id;
  const out = {
    now: new Date().toLocaleString(),
    machines: devices.map((d) => ({ name: d.name, kind: d.kind, driver: d.driver, state: d.state || 'ready' })),
    queue: jobs.filter((j) => j.status !== 'done' || (j.finishedAt || 0) > day0()).slice(-60).map((j) => ({ job: j.name || j.title || j.order?.label || 'job', machine: name(j.deviceId), status: j.status, error: j.error || undefined, order: j.order?.number || undefined })),
  };
  const tries = [
    api.inkflow.orders().then((orders) => {
      out.orders = (orders || []).slice(0, 60).map((o) => ({
        number: o.number, customer: o.customer, job: o.nickname || undefined, status: o.status,
        due: o.dueDate ? new Date(o.dueDate).toDateString() : 'no date',
        proof: o.proof ? `${o.proof.status}${o.proof.sentAt ? ` (sent ${new Date(o.proof.sentAt).toDateString()})` : ''}` : undefined,
        items: (o.items || []).map((it) => `${it.qty || 1} × ${it.name}${it.widthIn ? ` ${it.widthIn}×${it.heightIn}"` : ''}${it.material ? ` on ${it.material}` : ''} — ${it.status}`),
      }));
    }).catch((e) => { out.ordersError = clean(e.message); }),
    api.shopflow.rolls().then((rolls) => { out.rolls = (rolls || []).map((r) => ({ material: r.materialName, widthIn: r.widthIn, feetLeft: Math.round(r.remainingFeet), reorderAt: r.reorderFeet || undefined })); }).catch(() => {}),
    api.settings.get().then((s) => { out.mediaPresets = (s?.wideMedia || []).map((m) => m.name); }).catch(() => {}),
    api.history.list().then((h) => { out.doneToday = (h || []).filter((x) => (x.finishedAt || 0) > day0()).slice(-30).map((x) => ({ job: x.name, machine: x.deviceName || name(x.deviceId) })); }).catch(() => {}),
    api.maint.list().then((m) => { out.maintenance = (m || []).filter((t) => t.due || t.overdue).slice(0, 20).map((t) => ({ machine: t.deviceName, task: t.name || t.title, overdue: !!t.overdue })); }).catch(() => {}),
  ];
  await Promise.all(tries);
  return out;
}

function NeedKey({ goSettings }) {
  return (
    <div className="card ai-needkey">
      <h2 className="card-title">Add your Anthropic key first</h2>
      <p className="muted">The AI helper uses your shop's own Anthropic API key. It's kept on this PC only, encrypted, and only ever sent to Anthropic.</p>
      {goSettings && <button className="btn btn-primary" onClick={goSettings}>Open Settings › AI assistant</button>}
    </div>
  );
}

const pickPhotos = (onPics) => {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
  inp.onchange = async () => {
    const pics = await Promise.all([...inp.files].slice(0, 3).map((f) => shrinkFile(f)));
    onPics(pics.filter(Boolean));
  };
  inp.click();
};
/** A photo from the phone/camera, made small enough to send (1400 px JPEG) */
export function shrinkFile(file, max = 1400) {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => {
      const im = new Image();
      im.onload = () => {
        const k = Math.min(1, max / Math.max(im.width, im.height));
        const c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.85));
      };
      im.onerror = () => res(null);
      im.src = r.result;
    };
    r.onerror = () => res(null);
    r.readAsDataURL(file);
  });
}

function Photos({ pics, setPics }) {
  return (
    <div className="ai-photos">
      {pics.map((p, i) => <div key={i} className="ai-photo"><img src={p} alt="" /><button className="btn ghost small" title="Remove" onClick={() => setPics(pics.filter((_, j) => j !== i))}>✕</button></div>)}
      {pics.length < 3 && <button className="btn" onClick={() => pickPhotos((x) => setPics([...pics, ...x].slice(0, 3)))}>📷 Add a photo</button>}
    </div>
  );
}

/** Plain text answer with light formatting: **bold**, bullets, paragraphs */
export function Answer({ text }) {
  const lines = String(text || '').split('\n');
  const out = [];
  let list = [];
  const flush = () => { if (list.length) { out.push(<ul key={`u${out.length}`}>{list.map((l, i) => <li key={i}>{fmt(l)}</li>)}</ul>); list = []; } };
  for (const l of lines) {
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(l);
    if (m) { list.push(m[1]); continue; }
    flush();
    if (!l.trim()) continue;
    const h = /^#{1,4}\s+(.*)$/.exec(l);
    out.push(h ? <h4 key={out.length}>{fmt(h[1])}</h4> : <p key={out.length}>{fmt(l)}</p>);
  }
  flush();
  return <div className="ai-answer">{out}</div>;
}
function fmt(s) {
  return String(s).split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : p));
}

function AskTab({ devices, jobs }) {
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const [pics, setPics] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [useShop, setUseShop] = useState(true);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);
  const send = async (q = text) => {
    if (!q.trim() || busy) return;
    const next = [...msgs, { role: 'user', text: q.trim(), images: pics }];
    setMsgs(next); setText(''); setPics([]); setBusy(true); setErr('');
    try {
      const ctx = useShop ? await gatherShop({ devices, jobs }) : null;
      const r = await api.ai.chat(next.map((m) => ({ role: m.role, text: m.text, images: m.images })), ctx);
      setMsgs([...next, { role: 'assistant', text: r.text }]);
    } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  const starters = ['How do I set up a print & cut sticker job?', 'Which jobs are late and what should I do first?', 'What\'s the best way to make a 4×8 coroplast sign last outdoors?', 'Why would vinyl letters lift off after a week?'];
  return (
    <div className="ai-chat">
      <div className="ai-msgs">
        {!msgs.length && (
          <div className="ai-starters">
            <p className="muted">Ask about InkSign, a job, a machine, materials or colour. It can see your machines, queue, orders and rolls if you leave "Use my shop's info" on.</p>
            {starters.map((s) => <button key={s} className="btn" onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`ai-msg ${m.role}`}>
            {m.images?.length ? <div className="ai-photos small">{m.images.map((p, j) => <img key={j} src={p} alt="" />)}</div> : null}
            {m.role === 'assistant' ? <Answer text={m.text} /> : <div>{m.text}</div>}
          </div>
        ))}
        {busy && <div className="ai-msg assistant muted">Thinking…</div>}
        <div ref={end} />
      </div>
      {err && <div className="notice-bar bad"><span>{err}</span></div>}
      {pics.length > 0 && <Photos pics={pics} setPics={setPics} />}
      <div className="ai-compose">
        <textarea className="btn" rows={2} placeholder="Ask anything…  (Enter to send, Shift+Enter for a new line)" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <div className="col">
          <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => send()}>Send</button>
          <button className="btn" title="Add a photo" onClick={() => pickPhotos((x) => setPics([...pics, ...x].slice(0, 3)))}>📷</button>
        </div>
      </div>
      <div className="row small muted">
        <label className="check"><input type="checkbox" checked={useShop} onChange={(e) => setUseShop(e.target.checked)} /> Use my shop's info (machines, queue, orders, rolls)</label>
        {msgs.length > 0 && <button className="btn ghost small" onClick={() => { setMsgs([]); setErr(''); }}>New conversation</button>}
      </div>
    </div>
  );
}

function DayTab({ devices, jobs }) {
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { const data = await gatherShop({ devices, jobs }); setR({ ...(await api.ai.daySummary(data)), at: new Date() }); } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <p className="muted" style={{ margin: 0 }}>Reads your InkFlow orders, proofs, the job queue, rolls and machines, and writes a short plan for the day.</p>
        <button className="btn btn-primary" disabled={busy} onClick={go}>{busy ? 'Reading the shop…' : r ? 'Write it again' : '✨ Summarise my day'}</button>
      </div>
      {err && <div className="notice-bar bad" style={{ marginTop: 10 }}><span>{err}</span></div>}
      {r && (
        <>
          <Answer text={r.text} />
          <div className="row small muted"><span>Written {r.at.toLocaleTimeString()}</span><button className="btn ghost small" onClick={() => navigator.clipboard.writeText(r.text)}>Copy</button></div>
        </>
      )}
    </div>
  );
}

function DoctorTab({ devices, jobs }) {
  const [machine, setMachine] = useState(devices[0]?.name || '');
  const [media, setMedia] = useState('');
  const [problem, setProblem] = useState('');
  const [pics, setPics] = useState([]);
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr(''); setR(null);
    try {
      const dev = devices.find((d) => d.name === machine);
      const recent = jobs.filter((j) => !dev || j.deviceId === dev.id).slice(-6).map((j) => ({ job: j.name || j.title, status: j.status, error: j.error, settings: j.settings || j.opts || undefined }));
      setR(await api.ai.doctor({ problem, machine: dev ? `${dev.name} (${dev.driver})` : machine, media, recent, images: pics }));
    } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  return (
    <div className="card">
      <div className="ai-form">
        <label className="mini-field"><span>Machine</span>
          <select className="btn" value={machine} onChange={(e) => setMachine(e.target.value)}>{devices.map((d) => <option key={d.id}>{d.name}</option>)}<option value="">Other / not listed</option></select>
        </label>
        <label className="mini-field"><span>Media or vinyl (optional)</span><input className="btn" value={media} placeholder="e.g. 13 oz banner, Oracal 651" onChange={(e) => setMedia(e.target.value)} /></label>
      </div>
      <label className="mini-field" style={{ marginTop: 8 }}><span>What's wrong?</span>
        <textarea className="btn" rows={3} value={problem} placeholder="e.g. Light horizontal lines across solid blue areas, every 1/2 inch, started this morning" onChange={(e) => setProblem(e.target.value)} />
      </label>
      <Photos pics={pics} setPics={setPics} />
      <div className="row" style={{ marginTop: 8 }}><button className="btn btn-primary" disabled={busy || (!problem.trim() && !pics.length)} onClick={go}>{busy ? 'Looking into it…' : '✨ Find the cause'}</button><span className="muted small">A close-up photo of the problem helps a lot.</span></div>
      {err && <div className="notice-bar bad" style={{ marginTop: 10 }}><span>{err}</span></div>}
      {r && (
        <div className="ai-result">
          {r.stopNow && <div className="notice-bar bad"><span><b>Stop first:</b> {r.stopNow}</span></div>}
          <p><b>{r.summary}</b></p>
          {r.causes.map((c, i) => (
            <div key={i} className={`ai-cause lk-${c.likelihood}`}>
              <div className="ai-cause-head"><span className="ai-tag">{c.likelihood}</span> <b>{c.cause}</b></div>
              <ol>{(c.steps || []).map((s, j) => <li key={j}>{s}</li>)}</ol>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MediaTab({ devices }) {
  const [job, setJob] = useState('');
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr(''); setR(null);
    try {
      const shop = await gatherShop({ devices, jobs: [] });
      const stock = [...(shop.rolls || []).map((x) => `${x.material} ${x.widthIn}" roll (${x.feetLeft} ft left)`), ...(shop.mediaPresets || []).map((m) => `HP media preset: ${m}`)];
      setR(await api.ai.advise({ job, stock, machines: shop.machines }));
    } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  return (
    <div className="card">
      <label className="mini-field"><span>Describe the job</span>
        <textarea className="btn" rows={3} value={job} placeholder="e.g. Full-colour wrap on the back doors of a white Ford Transit, has rivets, needs 3+ years outside" onChange={(e) => setJob(e.target.value)} />
      </label>
      <div className="row" style={{ marginTop: 8 }}><button className="btn btn-primary" disabled={busy || !job.trim()} onClick={go}>{busy ? 'Checking your stock…' : '✨ What should I make it on?'}</button><span className="muted small">Looks at your InkFlow rolls and HP media presets first.</span></div>
      {err && <div className="notice-bar bad" style={{ marginTop: 10 }}><span>{err}</span></div>}
      {r && (
        <div className="ai-result">
          <p><b>{r.summary}</b></p>
          {r.picks.map((p, i) => (
            <div key={i} className="ai-cause">
              <div className="ai-cause-head">{i === 0 && <span className="ai-tag good">best</span>} <b>{p.what}</b> {p.inStock === true && <span className="ai-tag">in stock</span>} {p.machine && <span className="muted small">· {p.machine}</span>}</div>
              <div>{p.why}</div>
              {p.settings && <div className="muted small">Settings: {p.settings}</div>}
            </div>
          ))}
          {r.avoid && <p className="muted"><b>Avoid:</b> {r.avoid}</p>}
          {r.lifespan && <p className="muted"><b>How long it lasts:</b> {r.lifespan}</p>}
        </div>
      )}
    </div>
  );
}

function EmailTab() {
  const [text, setText] = useState('');
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [quote, setQuote] = useState(false);
  const go = async () => {
    setBusy(true); setErr(''); setR(null);
    try {
      const products = [...TEMPLATES.map((t) => `${t.name} ${t.w}×${t.h}" (${t.kind})`), ...DEFAULT_PRODUCTS.map((p) => p.name)].slice(0, 80);
      setR(await api.ai.emailToJob(text, { products }));
    } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  const lineText = (it) => `${it.description}${it.widthIn && it.heightIn ? ` — ${it.widthIn}″ × ${it.heightIn}″` : ''}${it.material ? `, ${it.material}` : ''}${it.sides === 2 ? ', 2 sides' : ''}${it.notes ? ` (${it.notes})` : ''}`;
  return (
    <div className="card">
      <label className="mini-field"><span>Paste the customer's email</span>
        <textarea className="btn" rows={7} value={text} placeholder="Hi, we need two banners for our grand opening on the 21st…" onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="row" style={{ marginTop: 8 }}><button className="btn btn-primary" disabled={busy || text.trim().length < 10} onClick={go}>{busy ? 'Reading it…' : '✨ Turn it into a job'}</button></div>
      {err && <div className="notice-bar bad" style={{ marginTop: 10 }}><span>{err}</span></div>}
      {r && (
        <div className="ai-result">
          <div className="ai-form">
            <div><div className="section-label">Customer</div><div>{[r.customer.name, r.customer.company].filter(Boolean).join(' · ') || <span className="muted">not given</span>}</div><div className="muted small">{[r.customer.email, r.customer.phone].filter(Boolean).join(' · ')}</div></div>
            <div><div className="section-label">Job</div><div>{r.title || '—'}</div>{r.dueDate && <div className="muted small">Needed by {new Date(`${r.dueDate}T12:00`).toDateString()}</div>}</div>
          </div>
          <table className="table" style={{ marginTop: 10 }}>
            <thead><tr><th>Qty</th><th>What</th></tr></thead>
            <tbody>{r.items.map((it, i) => <tr key={i}><td>{it.qty}</td><td>{lineText(it)}</td></tr>)}</tbody>
          </table>
          {r.questions.length > 0 && (<><div className="section-label" style={{ marginTop: 10 }}>Still need to ask</div><ul>{r.questions.map((q, i) => <li key={i}>{q}</li>)}</ul></>)}
          {r.reply && (
            <>
              <div className="section-label" style={{ marginTop: 10 }}>Reply to send</div>
              <textarea className="btn" rows={6} style={{ width: '100%' }} value={r.reply} onChange={(e) => setR({ ...r, reply: e.target.value })} />
            </>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn" onClick={() => navigator.clipboard.writeText(r.reply)}>Copy the reply</button>
            <button className="btn btn-primary" disabled={!r.items.length} onClick={() => setQuote(true)}>Make an InkFlow quote…</button>
          </div>
          {quote && (
            <QuoteDialog
              lines={r.items.map((it) => ({ description: lineText(it), quantity: Math.max(1, it.qty || 1), unitPriceCents: 0 }))}
              defaultName={r.title} initialQuery={r.customer.email || r.customer.company || r.customer.name || ''}
              onClose={() => setQuote(false)} />
          )}
          <p className="muted small">Prices start at $0 — fill them in before you create the quote. If the customer isn't in InkFlow yet, add them there first.</p>
        </div>
      )}
    </div>
  );
}

export default function AiPage({ devices = [], jobs = [], goSettings }) {
  const [tab, setTab] = useState('ask');
  const [hasKey, setHasKey] = useState(null);
  useEffect(() => { api.ai.state().then((s) => setHasKey(!!s.hasKey)).catch(() => setHasKey(false)); }, []);
  return (
    <div className="page ai-page">
      <header className="page-head">
        <div><h1>✨ AI helper</h1><p className="muted">{TABS.find((t) => t[0] === tab)[2]}</p></div>
      </header>
      <div className="seg ai-tabs">{TABS.map(([id, label]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div>
      {hasKey === false ? <NeedKey goSettings={goSettings} /> : (
        <>
          {tab === 'ask' && <AskTab devices={devices} jobs={jobs} />}
          {tab === 'day' && <DayTab devices={devices} jobs={jobs} />}
          {tab === 'doctor' && <DoctorTab devices={devices} jobs={jobs} />}
          {tab === 'media' && <MediaTab devices={devices} />}
          {tab === 'email' && <EmailTab />}
        </>
      )}
      <p className="muted small ai-privacy">Uses your shop's Anthropic key. What you type, any photos, and (when switched on) a summary of your machines, queue, orders and rolls go to Anthropic to get the answer — customers' emails and phone numbers from InkFlow are left out. Check anything important before acting on it.</p>
    </div>
  );
}
