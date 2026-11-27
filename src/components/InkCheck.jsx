import React, { useEffect, useState } from 'react';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Usage & costs › Real ink use: the HP's own lifetime ink counters, read every few hours, set against what
// InkSign estimated for the same jobs. The ratio can then correct every estimate (and the quotes).
export default function InkCheck() {
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState('');
  const load = async (snapNow) => { try { setRows(await api.hpUsage.check({ snapNow })); } catch (e) { setMsg(clean(e.message)); } };
  useEffect(() => { load(false); }, []);
  if (!rows || !rows.length) return null;
  return (
    <section className="card" style={{ marginBottom: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="card-title">Real ink use (from the HP's own counters)</h2>
        <button className="btn small" onClick={() => { setMsg('Reading the printers…'); load(true).then(() => setMsg('')); }}>Read now</button>
      </div>
      <p className="muted small">InkSign reads each HP's lifetime ink counters every few hours and compares them with its own estimates for the jobs printed in between. Once there's enough printing, use the ratio to correct the ink cost on every job and quote. Ink used by cleanings and maintenance is in the printer's numbers too.</p>
      <table className="table">
        <thead><tr><th>Printer</th><th>Since</th><th>Printer says</th><th>InkSign estimated</th><th>Ratio</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><b>{r.name}</b><div className="muted small">{r.reads} reading{r.reads === 1 ? '' : 's'}{r.lastRead ? ` · last ${new Date(r.lastRead).toLocaleString()}` : ''}</div></td>
              <td className="small">{r.since ? new Date(r.since).toLocaleDateString() : '—'}</td>
              <td>{r.actualMl != null ? `${r.actualMl.toFixed(0)} ml` : <span className="muted small">{r.reads ? 'needs 2 readings' : "hasn't answered yet"}</span>}</td>
              <td>{r.estMl.toFixed(0)} ml <span className="muted small">({r.jobs} jobs, {r.estSqFt.toFixed(0)} sq ft)</span></td>
              <td>{r.factor ? `× ${r.factor.toFixed(2)}` : <span className="muted small">not enough yet</span>}{r.using ? <div className="small">using × {r.using.toFixed(2)}</div> : null}</td>
              <td className="nowrap">
                {r.factor && <button className="btn small" onClick={async () => { try { await api.hpUsage.useFactor(r.id, r.factor); load(false); } catch (e) { setMsg(clean(e.message)); } }}>Use × {r.factor.toFixed(2)}</button>}
                {r.using && <button className="btn ghost small" onClick={async () => { try { await api.hpUsage.useFactor(r.id, 0); load(false); } catch (e) { setMsg(clean(e.message)); } }}>Stop</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {msg && <p className="small">{msg}</p>}
    </section>
  );
}
