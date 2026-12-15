// Today: every unfinished order item, by the machine that makes it and by due date, with what each
// machine already has waiting. "Do next" opens the artwork where it's made.
import React, { useEffect, useMemo, useState } from 'react';
import { TARGETS, guessTarget, DONE, openItem, ProofChip } from './Orders.jsx';
import { gatherShop, Answer } from './AiPage.jsx';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const LANES = [
  { id: 'wide', title: 'HP Latex — banners & signs', kinds: ['printer'], match: (d) => /latex|hp/i.test(`${d.name} ${d.driver}`) },
  { id: 'printcut', title: 'Print & cut — stickers & decals', kinds: ['printer', 'cutter'], match: () => false },
  { id: 'studio', title: 'Vinyl cutters', kinds: ['cutter'], match: (d) => d.kind === 'cutter' },
  { id: 'press', title: 'Xerox 7845', kinds: ['printer'], match: (d) => /xerox|7845/i.test(`${d.name} ${d.driver}`) },
];
const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export default function Today({ jobs = [], devices = [], openIn, goSettings }) {
  const [orders, setOrders] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [over, setOver] = useState({}); // machine picked by hand for an item
  const [art, setArt] = useState({}); // artwork check per item: { level, notes }
  const [aiKey, setAiKey] = useState(false);
  const [summary, setSummary] = useState(null); // { busy } | { text } | { error }
  useEffect(() => { api.ai.state().then((st) => setAiKey(!!st.hasKey)).catch(() => {}); }, []);
  const summarise = async () => {
    setSummary({ busy: true });
    try { setSummary(await api.ai.daySummary(await gatherShop({ devices, jobs }))); } catch (e) { setSummary({ error: clean(e.message) }); }
  };
  const load = async () => { setErr(''); try { setOrders(await api.inkflow.orders()); } catch (e) { setErr(clean(e.message)); setOrders([]); } };
  useEffect(() => { load(); const t = setInterval(load, 120000); return () => clearInterval(t); }, []);

  const today = startOfDay(Date.now());
  const items = useMemo(() => (orders || []).flatMap((o) => (o.items || [])
    .filter((it) => !DONE.includes(it.status))
    .map((it) => {
      const due = o.dueDate ? new Date(o.dueDate).getTime() : null;
      const day = due ? startOfDay(due) : null;
      return { o, it, lane: over[`${o.id}:${it.id}`] || guessTarget(it), due, when: day == null ? 'none' : day < today ? 'late' : day === today ? 'today' : day <= today + 86400000 ? 'tomorrow' : 'later' };
    }))
    .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity)), [orders, today, over]);

  // check each item's artwork in the background (cached on the main side)
  useEffect(() => {
    if (!items.length) return undefined;
    let live = true;
    const list = items.map((x) => ({ key: `${x.o.id}:${x.it.id}`, files: x.it.files || [], widthIn: x.it.widthIn, heightIn: x.it.heightIn, target: x.lane }));
    api.inkflow.checkArt(list).then((r) => { if (live) setArt((a) => ({ ...a, ...r })); }).catch(() => {});
    return () => { live = false; };
  }, [items.map((x) => `${x.o.id}:${x.it.id}:${x.lane}:${(x.it.files || []).length}`).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  const waiting = (lane) => {
    const devs = devices.filter((d) => lane.match(d));
    return jobs.filter((j) => devs.some((d) => d.id === j.deviceId) && ['queued', 'held', 'sending'].includes(j.status));
  };
  const doNext = async (x) => {
    setBusy(`${x.o.id}:${x.it.id}`);
    try { await openItem(openIn, x.o, x.it, x.lane); } catch (e) { setErr(clean(e.message)); }
    setBusy('');
  };
  const counts = { late: items.filter((x) => x.when === 'late').length, today: items.filter((x) => x.when === 'today').length };

  return (
    <div className="page today">
      <header className="page-head">
        <div>
          <h1>Today</h1>
          <p className="muted">Every unfinished InkFlow order item, sorted by the machine that makes it and when it's due.</p>
        </div>
        <div className="row">
          <div className="stat-pills">
            <span className="stat-pill"><b>{items.length}</b> to make</span>
            <span className={`stat-pill ${counts.late ? 'bad' : ''}`}><b>{counts.late}</b> late</span>
            <span className={`stat-pill ${counts.today ? 'warn' : ''}`}><b>{counts.today}</b> due today</span>
          </div>
          {aiKey && <button className="btn ai-btn" onClick={summarise} disabled={summary?.busy}>{summary?.busy ? 'Reading the shop…' : '✨ Summarise my day'}</button>}
          <button className="btn" onClick={load}>Refresh</button>
        </div>
      </header>
      {summary && !summary.busy && (
        <div className="card today-summary">
          <div className="row" style={{ justifyContent: 'space-between' }}><b>Today at a glance</b><button className="btn ghost small" onClick={() => setSummary(null)}>✕</button></div>
          {summary.error ? <div className="error">{summary.error}</div> : <Answer text={summary.text} />}
        </div>
      )}
      {err && (/address|inkflow/i.test(err)
        ? <div className="notice-bar"><span>{err}</span>{goSettings && <button className="btn small" onClick={goSettings}>Open Settings</button>}</div>
        : <div className="notice-bar bad"><span>{err}</span><button className="btn small" onClick={load}>Try again</button></div>)}
      {orders === null && <div className="muted">Loading orders from InkFlow…</div>}
      <div className="today-lanes">
        {LANES.map((lane) => {
          const mine = items.filter((x) => x.lane === lane.id);
          const w = waiting(lane);
          return (
            <section key={lane.id} className="today-lane panel">
              <div className="today-lane-head">
                <b>{lane.title}</b>
                <span className="muted small">{mine.length} to do{w.length ? ` · ${w.length} in the queue` : ''}</span>
              </div>
              {!mine.length && <div className="muted small today-empty">Nothing to make here.</div>}
              {mine.map((x, i) => (
                <div key={`${x.o.id}:${x.it.id}`} className={`today-card t-${x.when}`}>
                  <div className="today-card-top">
                    <b>{x.o.number}</b><span className="muted"> {x.o.customer}</span>
                    <span className={`today-due t-${x.when}`}>{x.when === 'none' ? 'no due date' : x.when === 'late' ? `late · ${new Date(x.due).toLocaleDateString()}` : x.when === 'today' ? 'today' : x.when === 'tomorrow' ? 'tomorrow' : new Date(x.due).toLocaleDateString()}</span>
                  </div>
                  <div className="today-item">{x.it.name}</div>
                  {x.o.proof && <div><ProofChip proof={x.o.proof} /></div>}
                  <ArtBadge check={art[`${x.o.id}:${x.it.id}`]} />
                  <div className="muted small">{[x.it.qty && `Qty ${x.it.qty}`, x.it.widthIn && x.it.heightIn && `${x.it.widthIn}×${x.it.heightIn}″`, x.it.material].filter(Boolean).join(' · ')}</div>
                  <div className="today-card-foot">
                    <select className="btn small" value={x.lane} onChange={(e) => setOver((m) => ({ ...m, [`${x.o.id}:${x.it.id}`]: e.target.value }))}>
                      {TARGETS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                    <button className={`btn small ${i === 0 ? 'primary' : ''}`} disabled={!!busy || !(x.it.files || []).length} onClick={() => doNext(x)} title={(x.it.files || []).length ? 'Open the artwork where it is made' : 'No artwork on this item yet'}>
                      {busy === `${x.o.id}:${x.it.id}` ? 'Opening…' : i === 0 ? 'Do next' : 'Open'}
                    </button>
                  </div>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

// artwork check result on a Today card: ready / check / problem, with the reasons on hover and click
function ArtBadge({ check }) {
  const [open, setOpen] = useState(false);
  if (!check) return <div className="art-badge wait">Checking artwork…</div>;
  const text = check.level === 'ok' ? 'Artwork ready' : check.level === 'warn' ? `Artwork: ${check.notes.length} thing${check.notes.length > 1 ? 's' : ''} to check` : 'Artwork problem';
  return (
    <div className={`art-badge ${check.level}`}>
      <button type="button" onClick={() => setOpen((o) => !o)} title={check.notes.map((n) => n.text).join('\n')}>{check.level === 'ok' ? '✓' : check.level === 'warn' ? '!' : '✕'} {text}</button>
      {open && check.notes.length > 0 && <ul>{check.notes.map((n, i) => <li key={i}>{n.text}</li>)}</ul>}
    </div>
  );
}
