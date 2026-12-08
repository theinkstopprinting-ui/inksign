// Today: every unfinished order item, by the machine that makes it and by due date, with what each
// machine already has waiting. "Do next" opens the artwork where it's made.
import React, { useEffect, useMemo, useState } from 'react';
import { TARGETS, guessTarget, DONE, openItem } from './Orders.jsx';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const LANES = [
  { id: 'wide', title: 'HP Latex — banners & signs', kinds: ['printer'], match: (d) => /latex|hp/i.test(`${d.name} ${d.driver}`) },
  { id: 'printcut', title: 'Print & cut — stickers & decals', kinds: ['printer', 'cutter'], match: () => false },
  { id: 'studio', title: 'Vinyl cutters', kinds: ['cutter'], match: (d) => d.kind === 'cutter' },
  { id: 'press', title: 'Xerox 7845', kinds: ['printer'], match: (d) => /xerox|7845/i.test(`${d.name} ${d.driver}`) },
];
const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export default function Today({ jobs = [], devices = [], openIn }) {
  const [orders, setOrders] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [over, setOver] = useState({}); // machine picked by hand for an item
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
      <div className="today-head">
        <div><b>{items.length}</b> items to make · <span className="t-late">{counts.late} late</span> · <span className="t-today">{counts.today} due today</span></div>
        <button className="btn small" onClick={load}>Refresh</button>
      </div>
      {err && <div className="error">{err}</div>}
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
              {!mine.length && <div className="muted small today-empty">Nothing waiting.</div>}
              {mine.map((x, i) => (
                <div key={`${x.o.id}:${x.it.id}`} className={`today-card t-${x.when}`}>
                  <div className="today-card-top">
                    <b>{x.o.number}</b><span className="muted"> {x.o.customer}</span>
                    <span className={`today-due t-${x.when}`}>{x.when === 'none' ? 'no due date' : x.when === 'late' ? `late · ${new Date(x.due).toLocaleDateString()}` : x.when === 'today' ? 'today' : x.when === 'tomorrow' ? 'tomorrow' : new Date(x.due).toLocaleDateString()}</span>
                  </div>
                  <div className="today-item">{x.it.name}</div>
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
