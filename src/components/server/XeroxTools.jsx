import React, { useEffect, useState } from 'react';
import { cleanErr } from './common.js';

const api = window.inksign;
const x = (fn, ...args) => api.server.x(fn, ...args);
const pct = (v) => Math.round((Number(v) || 0) * 100);
const frac = (v) => Math.max(0, Math.min(100, Number(v) || 0)) / 100;
const money = (v) => `$${(Number(v) || 0).toFixed(2)}`;
const fmt = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const TABS = [['status', 'Status & meters'], ['costs', 'Click costs'], ['workflow', 'Slip sheets & scheduling'], ['vp', 'Virtual printers'], ['drop', 'Web job drop'], ['spots', 'Spot colors'], ['cal', 'Calibration'], ['align', 'Front/back alignment']];

function Num({ label, value, onChange, step = 0.01, suffix, width = 90 }) {
  return (
    <label className="mini-field"><span>{label}</span>
      <span className="row" style={{ gap: 4 }}><input type="number" step={step} value={value ?? ''} style={{ width }} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />{suffix && <span className="muted small">{suffix}</span>}</span>
    </label>
  );
}

function readFileText() {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.csv,.txt,.tsv';
    inp.onchange = () => { const f = inp.files[0]; if (!f) return resolve(null); const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(f); };
    inp.click();
  });
}

// Live printer status: state, alerts, toner, trays
export function LiveStatus({ compact = false }) {
  const [l, setL] = useState(null);
  useEffect(() => {
    let live = true;
    const go = (force) => x('live', force).then((r) => live && setL(r)).catch((e) => live && setL({ error: cleanErr(e) }));
    go(true);
    const t = setInterval(() => go(false), 30000);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!l) return compact ? null : <div className="muted small">Asking the Xerox…</div>;
  if (!l.status) return compact ? <div className="xs-bar muted small" title={l.error}>Xerox status: not available{l.error ? ` — ${l.error}` : ''}</div> : <div className="muted small">{l.error}</div>;
  const s = l.status;
  const label = { ready: 'Ready', busy: 'Printing', warning: 'Ready — check', error: 'Needs attention' }[s.state];
  const toner = s.supplies.filter((x2) => /toner|drum|waste|fuser/i.test(x2.name) || s.supplies.length <= 8);
  if (compact) {
    return (
      <div className={`xs-bar xs-${s.state}`}>
        <b>{label}</b>
        {[...s.errors, ...s.alerts].slice(0, 2).map((a, i) => <span key={i} className="xs-alert">{a}</span>)}
        <span className="xs-toners">{toner.filter((t) => /toner/i.test(t.name)).map((t) => (
          <span key={t.name} title={`${t.name}: ${t.percent ?? '?'}%`} className="xs-toner"><i style={{ height: `${t.percent ?? 0}%`, background: /cyan/i.test(t.name) ? '#00a3d9' : /magenta/i.test(t.name) ? '#d6007e' : /yellow/i.test(t.name) ? '#f2c500' : '#222' }} /></span>
        ))}</span>
        <span className="xs-trays">{s.trays.map((t) => <span key={t.index} className={t.empty ? 'warn-text' : ''} title={`${t.name}: ${t.media || ''} ${t.widthIn ? `${t.widthIn}×${t.heightIn}"` : ''}`}>{t.name.replace(/^Tray\s*/i, 'T')}{t.empty ? ' empty' : t.percent != null ? ` ${t.percent}%` : ''}</span>)}</span>
      </div>
    );
  }
  return (
    <div>
      <div className={`xs-bar xs-${s.state}`}><b>{label}</b> <span className="muted small">{s.model} · {s.status} · {fmt(l.at)}</span></div>
      {[...s.errors, ...s.alerts].length > 0 && <ul className="small">{[...new Set([...s.errors, ...s.alerts])].map((a) => <li key={a}>{a}</li>)}</ul>}
      <div className="xt-grid">
        <div>
          <div className="box-title">Supplies</div>
          {s.supplies.map((t) => (
            <div key={t.name} className="xt-supply small"><span>{t.name}</span><span className="xt-meter"><i style={{ width: `${t.percent ?? 0}%` }} /></span><b>{t.percent != null ? `${t.percent}%` : t.level === -3 ? 'OK' : '?'}</b></div>
          ))}
        </div>
        <div>
          <div className="box-title">Trays</div>
          <table className="table small"><tbody>{s.trays.map((t) => (
            <tr key={t.index}><td>{t.name}</td><td>{t.widthIn ? `${t.widthIn} × ${t.heightIn}"` : ''}</td><td>{t.media}</td><td className={t.empty ? 'warn-text' : ''}>{t.empty ? 'Empty' : t.percent != null ? `${t.percent}%` : t.hasSome ? 'Has paper' : ''}</td></tr>
          ))}</tbody></table>
        </div>
      </div>
      <div className="muted small">Page counter: <b>{s.totalImpressions?.toLocaleString() ?? '?'}</b> impressions</div>
    </div>
  );
}

export default function XeroxTools({ catalog = [], owner, onClose, start = 'status' }) {
  const [tab, setTab] = useState(start);
  const [cfg, setCfg] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [meters, setMeters] = useState(null);
  const [counters, setCounters] = useState(null);
  const [info, setInfo] = useState(null);
  const [swatch, setSwatch] = useState({ pick: [], paper: '', step: 5, sets: null, text: '', target: '' , spot: '' });
  const [cal, setCal] = useState({ paper: '', text: '', result: null });
  const [alignPaper, setAlignPaper] = useState('');
  useEffect(() => {
    x('config').then(setCfg).catch((e) => setMsg(cleanErr(e)));
    api.server.info().then(setInfo).catch(() => {});
  }, []);
  useEffect(() => { if (tab === 'status') x('meterLog').then(setMeters).catch(() => {}); }, [tab]);
  if (!cfg) return null;
  const firstPaper = catalog[0]?.id || '';

  const set = (k, v) => setCfg((c) => ({ ...c, [k]: typeof v === 'function' ? v(c[k]) : v }));
  const save = async (keys, note = 'Saved.') => {
    setMsg('');
    try { setCfg(await x('save', Object.fromEntries(keys.map((k) => [k, cfg[k]])))); setMsg(note); window.dispatchEvent(new Event('inksign-settings')); } catch (e) { setMsg(cleanErr(e)); }
  };
  const doing = async (label, fn) => {
    setBusy(label); setMsg('');
    try { const r = await fn(); if (typeof r === 'string') setMsg(r); } catch (e) { setMsg(cleanErr(e)); } finally { setBusy(''); }
  };
  const paperSel = (value, onChange, allowBlank) => (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {allowBlank && <option value="">{allowBlank}</option>}
      {catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
  const cl = cfg.clicks;
  const setCl = (k, v) => set('clicks', (c) => ({ ...c, [k]: v }));
  const dropUrls = (info?.addresses || []).map((a) => `http://${a}/drop`);

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal dialog xt-modal">
        <div className="modal-head"><h2>Xerox tools</h2><button className="btn ghost" onClick={onClose}>✕</button></div>
        <div className="seg xt-tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setMsg(''); }}>{l}</button>)}</div>
        <div className="xt-body">

          {tab === 'status' && (<>
            <LiveStatus />
            <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={cfg.paperCheck} disabled={!owner} onChange={(e) => { set('paperCheck', e.target.checked); }} /> Paper check — before each job, hold it if its tray is empty or has a different size loaded</label>
            <div className="row" style={{ gap: 8 }}>
              <label className="mini-field"><span>SNMP community</span><input type="text" value={cfg.snmp.community} style={{ width: 120 }} onChange={(e) => set('snmp', { community: e.target.value })} /></label>
              {owner && <button className="btn small" onClick={() => save(['paperCheck', 'snmp'])}>Save</button>}
            </div>
            <div className="box-title" style={{ marginTop: 12 }}>Meter reads and clicks</div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn small" disabled={!!busy} onClick={() => doing('m', async () => { const r = await x('meterRead'); setMeters(await x('meterLog')); return `Meter read: ${r.total?.toLocaleString() ?? '?'} total${Object.entries(r.counters).map(([k, v]) => ` · ${k} ${v?.toLocaleString() ?? '?'}`).join('')}`; })}>Read the meters now</button>
              <span className="muted small">Read once a day automatically.</span>
            </div>
            {meters && (
              <table className="table small" style={{ marginTop: 6 }}>
                <thead><tr><th>Month</th><th className="num">Jobs</th><th className="num">Color clicks</th><th className="num">B&W clicks</th><th className="num">Click cost</th><th className="num">Printer counter</th></tr></thead>
                <tbody>{meters.months.map((m) => <tr key={m.month}><td>{m.month}</td><td className="num">{m.jobs}</td><td className="num">{m.color.toLocaleString()}</td><td className="num">{m.bw.toLocaleString()}</td><td className="num">{money(m.cost)}</td><td className="num">{m.printerClicks != null ? m.printerClicks.toLocaleString() : '—'}</td></tr>)}</tbody>
              </table>
            )}
            <div className="help">InkSign counts clicks from the jobs it prints (sheets bigger than legal count twice). The printer counter also includes copies and prints that didn't go through InkSign — the difference shows how much was done at the panel.</div>
            {owner && (<>
              <div className="box-title" style={{ marginTop: 10 }}>Xerox billing counters</div>
              <div className="help">The 7845 keeps color and black counters in its own area. "Find counters" lists the numbers it reports — match them to Machine Status → Billing Information on the panel and name the ones you want read.</div>
              {cfg.meterOids.map((m, i) => (
                <div key={i} className="row" style={{ gap: 6 }}>
                  <input type="text" value={m.name} placeholder="Name (e.g. Color impressions)" onChange={(e) => set('meterOids', (l) => l.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} />
                  <code className="small">{m.oid}</code>
                  <button className="btn ghost small" onClick={() => set('meterOids', (l) => l.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <div className="row" style={{ gap: 6 }}>
                <button className="btn small" disabled={!!busy} onClick={() => doing('f', async () => { const r = await x('findCounters'); setCounters(r); return r.length ? `${r.length} counters found.` : 'The printer did not list any counters.'; })}>Find counters</button>
                <button className="btn small" onClick={() => save(['meterOids'])}>Save counters</button>
              </div>
              {counters && <div className="xt-counters">{counters.map((c) => (
                <div key={c.oid} className="small row" style={{ gap: 6 }}><b className="num" style={{ minWidth: 90 }}>{c.value.toLocaleString()}</b><code>{c.oid}</code>
                  <button className="btn ghost small" disabled={cfg.meterOids.some((m) => m.oid === c.oid)} onClick={() => set('meterOids', (l) => [...l, { name: '', oid: c.oid }])}>Use</button></div>
              ))}</div>}
            </>)}
          </>)}

          {tab === 'costs' && (<>
            <p className="muted small">What each print costs you, for job costs, usage and Xerox quotes (Press → Quote). Your Xerox lease or service contract lists the click rates.</p>
            <div className="xt-form">
              <Num label="Color click" value={cl.color} onChange={(v) => setCl('color', v)} step={0.001} suffix="$ / impression" />
              <Num label="Black & white click" value={cl.bw} onChange={(v) => setCl('bw', v)} step={0.001} suffix="$ / impression" />
              <label className="check"><input type="checkbox" checked={cl.largeDouble} onChange={(e) => setCl('largeDouble', e.target.checked)} /> Sheets bigger than legal (11×17, 12×18) count as 2 clicks</label>
              <div className="box-title">Quotes</div>
              <Num label="Markup on cost" value={cl.markupPct} onChange={(v) => setCl('markupPct', v)} step={5} suffix="%" />
              <Num label="Setup fee per job" value={cl.setupFee} onChange={(v) => setCl('setupFee', v)} suffix="$" />
              <Num label="Minimum price" value={cl.minimum} onChange={(v) => setCl('minimum', v)} suffix="$" />
              <Num label="Cutting, per sheet" value={cl.cutPerSheet} onChange={(v) => setCl('cutPerSheet', v)} suffix="$" />
              <Num label="Staple, per set" value={cl.stapleEach} onChange={(v) => setCl('stapleEach', v)} suffix="$" />
              <Num label="Fold / booklet, per set" value={cl.foldEach} onChange={(v) => setCl('foldEach', v)} suffix="$" />
              <Num label="Hole punch, per set" value={cl.punchEach} onChange={(v) => setCl('punchEach', v)} suffix="$" />
            </div>
            <div className="help">Paper cost per sheet is set on each paper in the Paper catalog.</div>
            {owner && <button className="btn btn-primary" onClick={() => save(['clicks'])}>Save costs</button>}
          </>)}

          {tab === 'workflow' && (<>
            <div className="box-title">Slip sheet</div>
            <label className="check"><input type="checkbox" checked={cfg.slip.on} onChange={(e) => set('slip', (s) => ({ ...s, on: e.target.checked }))} /> Print a slip sheet in front of every job</label>
            <div className="help">Job name, order, customer, copies, paper, finishing, notes, the cutting guide and a barcode of the order number (Code 39 — any USB scanner reads it). Proofs and charts don't get one.</div>
            <div className="row" style={{ gap: 8 }}>
              <label className="mini-field"><span>Slip paper</span>{paperSel(cfg.slip.catalogId, (v) => set('slip', (s) => ({ ...s, catalogId: v })), 'Same paper as the job')}</label>
              <label className="mini-field"><span>Shop name on it</span><input type="text" value={cfg.slip.shop} onChange={(e) => set('slip', (s) => ({ ...s, shop: e.target.value }))} /></label>
            </div>
            <div className="help">Tip: load a colored paper (e.g. goldenrod) in a tray and add it to the catalog — slip sheets are easy to spot in the output tray.</div>
            <div className="box-title" style={{ marginTop: 10 }}>Smart scheduling</div>
            <label className="check"><input type="checkbox" checked={cfg.schedule.groupByPaper} onChange={(e) => set('schedule', { groupByPaper: e.target.checked })} /> Group by paper — after a job, print the waiting jobs on the same paper before switching</label>
            <div className="help">Rush ("Print next") jobs always go first. Jobs can also be set to print at a time: select them in the Job Center → Print at…</div>
            {owner && <button className="btn btn-primary" onClick={() => save(['slip', 'schedule'])}>Save</button>}
          </>)}

          {tab === 'vp' && (<>
            <p className="muted small">Like Fiery virtual printers: each is a Windows printer with its own settings. Print to "InkSign 7845 - Booklets" from Word and the job arrives as a booklet on the right paper. The settings here win over what the Windows print dialog said.</p>
            {cfg.virtualPrinters.map((v, i) => {
              const up = (patch) => set('virtualPrinters', (l) => l.map((y, j) => (j === i ? { ...y, ...patch } : y)));
              const upP = (k, patch) => up({ props: { ...v.props, [k]: typeof patch === 'object' && !Array.isArray(patch) ? { ...(v.props?.[k] || {}), ...patch } : patch } });
              return (
                <div key={v.id} className="xt-vp">
                  <div className="row" style={{ gap: 6 }}>
                    <label className="mini-field"><span>Name</span><input type="text" value={v.name} onChange={(e) => up({ name: e.target.value })} /></label>
                    <Num label="Port" value={v.port} onChange={(val) => up({ port: val })} step={1} width={80} />
                    <label className="check"><input type="checkbox" checked={v.hold !== false} onChange={(e) => up({ hold: e.target.checked })} /> Hold</label>
                    <button className="btn ghost small" onClick={() => set('virtualPrinters', (l) => l.filter((_, j) => j !== i))}>Remove</button>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <label className="mini-field"><span>Paper</span>{paperSel(v.props?.media?.catalogId || '', (val) => upP('media', { catalogId: val }), 'As printed')}</label>
                    <label className="mini-field"><span>Sides</span><select value={v.props?.sides || ''} onChange={(e) => up({ props: { ...v.props, sides: e.target.value || undefined } })}><option value="">As printed</option><option value="one">1-sided</option><option value="two">2-sided</option></select></label>
                    <label className="mini-field"><span>Layout</span><select value={v.props?.layout?.mode || ''} onChange={(e) => upP('layout', e.target.value ? { mode: e.target.value } : { mode: undefined })}><option value="">As printed</option><option value="none">Normal</option><option value="booklet">Booklet</option><option value="nup">N-up</option><option value="repeat">Step & repeat</option><option value="cutstack">Cut & stack</option></select></label>
                    <label className="mini-field"><span>Color</span><select value={v.props?.color?.mode || ''} onChange={(e) => upP('color', e.target.value ? { mode: e.target.value } : {})}><option value="">As printed</option><option value="color">Color</option><option value="gray">Black & white</option></select></label>
                    <label className="mini-field"><span>Fold</span><select value={v.props?.finishing?.fold || ''} onChange={(e) => upP('finishing', e.target.value ? { fold: e.target.value } : {})}><option value="">As printed</option><option value="None">None</option><option value="BiFoldStaple">Booklet fold + staple</option><option value="BiFold">Booklet fold</option></select></label>
                    <label className="mini-field"><span>Staple</span><select value={v.props?.finishing?.staple || ''} onChange={(e) => upP('finishing', e.target.value ? { staple: e.target.value } : {})}><option value="">As printed</option><option value="None">None</option><option value="SinglePortrait">1 staple</option><option value="DualLandscape">2 staples</option></select></label>
                  </div>
                </div>
              );
            })}
            <div className="row" style={{ gap: 8 }}>
              <button className="btn small" onClick={() => set('virtualPrinters', (l) => [...l, { id: `vp${Date.now()}`, name: l.length ? `Preset ${l.length + 1}` : 'Booklets', port: 9110 + l.length, hold: true, props: l.length ? {} : { sides: 'two', layout: { mode: 'booklet' }, finishing: { fold: 'BiFoldStaple' } } }])}>+ Add a virtual printer</button>
              {owner && <button className="btn btn-primary small" onClick={() => save(['virtualPrinters'], 'Saved — the server is listening on the new ports.')}>Save</button>}
              {info?.isWindows && <button className="btn small" disabled={!!busy} onClick={() => doing('p', async () => `Added ${(await api.server.addPrinters({})).join(', ')} to this PC.`)}>Add them to this PC</button>}
            </div>
            <div className="help">Each PC: Xerox Server → Setup → Add printers (or the button above). Open the new ports in the firewall on the server PC (Setup → Firewall).</div>
          </>)}

          {tab === 'drop' && (<>
            <p className="muted small">A page anyone on the shop's network can open on a phone or laptop to send a PDF, JPG or PNG straight into the Held queue — with their name, phone, copies, paper and notes. Nothing prints until someone here releases it.</p>
            <label className="check"><input type="checkbox" checked={cfg.drop.on} onChange={(e) => set('drop', (d) => ({ ...d, on: e.target.checked }))} /> Turn on web job drop</label>
            <label className="mini-field"><span>Shop code (people type it to send)</span><input type="text" value={cfg.drop.pin} onChange={(e) => set('drop', (d) => ({ ...d, pin: e.target.value.replace(/\s/g, '') }))} style={{ width: 140 }} /></label>
            {owner && <button className="btn btn-primary small" onClick={() => (cfg.drop.on && cfg.drop.pin.length < 4 ? setMsg('Use a shop code of at least 4 characters.') : save(['drop']))}>Save</button>}
            {cfg.drop.on && <div className="help">Address: {dropUrls.length ? dropUrls.map((u) => <code key={u} style={{ marginRight: 8 }}>{u}</code>) : 'shown on the server PC'}. It's on the shop network only — to take jobs from customers outside, put it behind your website or InkFlow.</div>}
          </>)}

          {tab === 'spots' && (<>
            <p className="muted small">Spot colors in a PDF (PANTONE 186 C…) print with these CMYK values instead of the file's own — tune them on this Xerox once and every job matches. Names match without caring about spaces or capitals.</p>
            <table className="table small xt-spots">
              <thead><tr><th /><th>Name</th><th>C</th><th>M</th><th>Y</th><th>K</th><th /><th /></tr></thead>
              <tbody>{cfg.spots.map((sp, i) => (
                <tr key={i}>
                  <td><input type="checkbox" checked={swatch.pick.includes(sp.name)} onChange={(e) => setSwatch((w) => ({ ...w, pick: e.target.checked ? [...w.pick, sp.name] : w.pick.filter((n) => n !== sp.name) }))} /></td>
                  <td><input type="text" value={sp.name} onChange={(e) => set('spots', (l) => l.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} /></td>
                  {[0, 1, 2, 3].map((k) => <td key={k}><input type="number" min={0} max={100} value={pct(sp.cmyk[k])} style={{ width: 52 }} onChange={(e) => set('spots', (l) => l.map((y, j) => (j === i ? { ...y, cmyk: y.cmyk.map((v, q) => (q === k ? frac(e.target.value) : v)) } : y)))} /></td>)}
                  <td><span className="xt-chip" style={{ background: `rgb(${[0, 1, 2].map((k) => Math.round(255 * (1 - sp.cmyk[k]) * (1 - sp.cmyk[3]))).join(',')})` }} /></td>
                  <td><button className="btn ghost small" onClick={() => set('spots', (l) => l.filter((_, j) => j !== i))}>✕</button></td>
                </tr>
              ))}</tbody>
            </table>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn small" onClick={() => set('spots', (l) => [...l, { name: 'PANTONE ', cmyk: [0, 0, 0, 0] }])}>+ Add a spot color</button>
              {owner && <button className="btn btn-primary small" onClick={() => save(['spots'], 'Spot library saved — jobs use it from now on.')}>Save library</button>}
            </div>
            <div className="box-title" style={{ marginTop: 12 }}>Swatch book</div>
            <div className="help">Tick spot colors above, print the swatch book: patch 1 is the current CMYK, the others are small steps around it. Pick the patch that matches the chip in your swatch book — by eye, or with the Nix.</div>
            <div className="row" style={{ gap: 8 }}>
              <label className="mini-field"><span>Paper</span>{paperSel(swatch.paper || firstPaper, (v) => setSwatch((w) => ({ ...w, paper: v })))}</label>
              <Num label="Step" value={swatch.step} onChange={(v) => setSwatch((w) => ({ ...w, step: v }))} step={1} suffix="%" width={60} />
              <button className="btn small" disabled={!!busy || !swatch.pick.length} onClick={() => doing('sw', async () => {
                const spots = cfg.spots.filter((s) => swatch.pick.includes(s.name));
                const r = await x('swatchPrint', { spots, catalogId: swatch.paper || firstPaper, step: (Number(swatch.step) || 5) / 100 });
                setSwatch((w) => ({ ...w, sets: r.sets, spot: r.sets[0]?.name || '' }));
                return `Swatch book sent to the Xerox (${r.sets.length} page${r.sets.length > 1 ? 's' : ''}).`;
              })}>Print swatch book</button>
            </div>
            {swatch.sets && (<div className="xt-pick">
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <label className="mini-field"><span>Color</span><select value={swatch.spot} onChange={(e) => setSwatch((w) => ({ ...w, spot: e.target.value }))}>{swatch.sets.map((s) => <option key={s.name}>{s.name}</option>)}</select></label>
                <label className="mini-field"><span>Use patch #</span><input type="number" min={1} style={{ width: 60 }} onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  const set1 = swatch.sets.find((s) => s.name === swatch.spot); const p = set1?.patches.find((q) => q.n === Number(e.currentTarget.value));
                  if (p) { set('spots', (l) => l.map((y) => (y.name === swatch.spot ? { ...y, cmyk: p.cmyk } : y))); setMsg(`${swatch.spot} → patch ${p.n} (${p.cmyk.map(pct).join('/')}). Save the library to keep it.`); }
                }} /></label>
              </div>
              <div className="help">With the Nix: the color you want as L a b (read the swatch-book chip with the Nix, or type the published Lab), then the readings of the patches in order.</div>
              <div className="row" style={{ gap: 6 }}>
                <input type="text" placeholder="Target L a b, e.g. 43.5 63.2 33.1" value={swatch.target} onChange={(e) => setSwatch((w) => ({ ...w, target: e.target.value }))} style={{ width: 220 }} />
                <button className="btn small" onClick={async () => { try { const m = await api.nix.measure(); if (m && !m.ok && m.error) throw new Error(m.error); if (m?.lab) setSwatch((w) => ({ ...w, target: m.lab.map((v) => v.toFixed(2)).join(' ') })); } catch (e) { setMsg(cleanErr(e)); } }}>Read target with the Nix</button>
              </div>
              <textarea rows={4} className="code-input" placeholder="Patch readings (Nix app CSV export, or one 'L a b' line per patch)" value={swatch.text} onChange={(e) => setSwatch((w) => ({ ...w, text: e.target.value }))} />
              <div className="row" style={{ gap: 6 }}>
                <button className="btn small" onClick={async () => { const t = await readFileText(); if (t) setSwatch((w) => ({ ...w, text: t })); }}>Open CSV…</button>
                <button className="btn btn-primary small" disabled={!!busy} onClick={() => doing('pk', async () => {
                  const target = (swatch.target.match(/-?\d+(\.\d+)?/g) || []).map(Number);
                  if (target.length !== 3) throw new Error('Type the target as three numbers: L a b');
                  const set1 = swatch.sets.find((s) => s.name === swatch.spot);
                  const best = await x('swatchPick', { patches: set1.patches, text: swatch.text, target });
                  set('spots', (l) => l.map((y) => (y.name === swatch.spot ? { ...y, cmyk: best.cmyk } : y)));
                  return `Closest: patch ${best.n} (${best.cmyk.map(pct).join('/')}), ΔE ${best.dE}. ${best.dE > 3 ? 'Still visibly off — print a new swatch book around it with a smaller step. ' : ''}Save the library to keep it.`;
                })}>Pick the closest</button>
              </div>
            </div>)}
          </>)}

          {tab === 'cal' && (<>
            <p className="muted small">Calibration brings the Xerox back to the same response it had when its profiles were made: print the 49-patch chart (each toner from 5 to 100 %), read it with the Nix, and InkSign makes curves for that paper. Do it weekly, or when prints look off. Profiles (Profile maker) are made on the calibrated printer.</p>
            <table className="table small"><thead><tr><th>Paper</th><th>Calibrated</th><th>Full strength at (C/M/Y/K)</th><th /></tr></thead>
              <tbody>{catalog.map((c) => { const k = cfg.calibration[c.id]; return (
                <tr key={c.id}><td>{c.name}</td><td>{k ? fmt(k.at) : <span className="muted">Not yet</span>}</td><td>{k?.inks ? 'CMYK'.split('').map((ch) => `${k.inks[ch]?.fullAt ?? '?'}%`).join(' / ') : ''}</td>
                  <td>{k && owner && <button className="btn ghost small" onClick={() => doing('cc', async () => { await x('calClear', c.id); setCfg(await x('config')); return `Calibration removed for ${c.name}.`; })}>Remove</button>}</td></tr>
              ); })}</tbody>
            </table>
            <div className="row" style={{ gap: 8 }}>
              <label className="mini-field"><span>Paper</span>{paperSel(cal.paper || firstPaper, (v) => setCal((q) => ({ ...q, paper: v })))}</label>
              <button className="btn small" disabled={!!busy} onClick={() => doing('cp', async () => { await x('calChart', { catalogId: cal.paper || firstPaper }); return 'Calibration chart sent to the Xerox (printed without the current curves).'; })}>Print calibration chart</button>
            </div>
            <textarea rows={5} className="code-input" placeholder="Nix readings of the chart, patch 1 to 49 (Nix app CSV export, or one 'L a b' line per patch)" value={cal.text} onChange={(e) => setCal((q) => ({ ...q, text: e.target.value }))} />
            <div className="row" style={{ gap: 6 }}>
              <button className="btn small" onClick={async () => { const t = await readFileText(); if (t) setCal((q) => ({ ...q, text: t })); }}>Open CSV…</button>
              {owner && <button className="btn btn-primary small" disabled={!!busy || !cal.text.trim()} onClick={() => doing('cb', async () => {
                const r = await x('calBuild', { catalogId: cal.paper || firstPaper, text: cal.text });
                setCfg(await x('config')); setCal((q) => ({ ...q, result: r }));
                return `Calibrated from ${r.readings} readings. ${r.problems.length ? `Check: ${r.problems[0]}` : ''}`;
              })}>Make curves</button>}
            </div>
            {cal.result && <div className="small">Each toner reaches full strength at: {'CMYK'.split('').map((ch) => `${ch} ${cal.result.inks[ch].fullAt}%`).join(', ')}. Jobs on this paper print through the new curves (Job properties → Color can turn it off per job).</div>}
          </>)}

          {tab === 'align' && (<>
            <p className="muted small">If the back of a 2-sided job doesn't line up with the front, print the alignment sheet, fold it or hold it to a light, and read how far off the back is. Enter the move per paper — every 2-sided job on that paper is shifted.</p>
            <div className="row" style={{ gap: 8 }}>
              <label className="mini-field"><span>Paper</span>{paperSel(alignPaper || firstPaper, setAlignPaper)}</label>
              <button className="btn small" disabled={!!busy} onClick={() => doing('al', async () => { await x('printAlignment', { catalogId: alignPaper || firstPaper }); return 'Alignment sheet sent to the Xerox (2-sided).'; })}>Print alignment sheet</button>
            </div>
            {(() => {
              const id = alignPaper || firstPaper;
              const sh = cfg.imageShift[id] || { fx: 0, fy: 0, bx: 0, by: 0 };
              const up = (k, v) => set('imageShift', (m) => ({ ...m, [id]: { ...sh, [k]: Number(v) || 0 } }));
              return (<div className="xt-form">
                <div className="row" style={{ gap: 8 }}>
                  <Num label="Front → right" value={sh.fx} onChange={(v) => up('fx', v)} step={0.1} suffix="mm" width={70} />
                  <Num label="Front ↑ up" value={sh.fy} onChange={(v) => up('fy', v)} step={0.1} suffix="mm" width={70} />
                  <Num label="Back → right" value={sh.bx} onChange={(v) => up('bx', v)} step={0.1} suffix="mm" width={70} />
                  <Num label="Back ↑ up" value={sh.by} onChange={(v) => up('by', v)} step={0.1} suffix="mm" width={70} />
                </div>
                <div className="help">Right / up as you look at that side. Negative moves left / down. Usually only the back needs moving.</div>
                {owner && <button className="btn btn-primary small" onClick={() => save(['imageShift'], 'Saved — 2-sided jobs on this paper are shifted from now on.')}>Save</button>}
              </div>);
            })()}
          </>)}
        </div>
        {msg && <div className="studio-msg">{msg}</div>}
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
