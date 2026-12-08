import React, { useEffect, useMemo, useRef, useState } from 'react';
import { planCut, areaBox, usageReport, TOOL_PRESETS, MM } from '../lib/cutPlan.js';
import QuoteDialog from './QuoteDialog.jsx';
import MaterialsEditor from './MaterialsEditor.jsx';

// "Send to be Cut" — the cut window, laid out like VinylMaster's: General, Cutter control, Settings and
// Tiling / panels on the left; on the right the vinyl as it comes out of the cutter with the job on it.
// Area Test runs the blade (up) round the job; Cut Now sends it; Spool All parks every job in the queue.
const api = window.inksign;
const save = (k, v) => { try { window.localStorage.setItem(`inksign.cut.${k}`, JSON.stringify(v)); } catch { /* not saved */ } };
const load = (k, d) => { try { const v = JSON.parse(window.localStorage.getItem(`inksign.cut.${k}`) || 'null'); return v == null ? d : v; } catch { return d; } };
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const TABS = [['general', 'General'], ['control', 'Cutter control'], ['settings', 'Settings'], ['tiles', 'Tiling / panels']];

function Inches({ label, value, onChange, step = 0.125, min = 0, note }) {
  return (
    <label className="dz-field"><span>{label}</span>
      <div className="input-unit"><input type="number" step={step} min={min} value={+(value / MM).toFixed(3)} onChange={(e) => onChange((parseFloat(e.target.value) || 0) * MM)} /><em>in</em></div>
      {note && <small className="muted">{note}</small>}
    </label>
  );
}
const Check = ({ label, checked, onChange, title }) => (
  <label className="check" title={title}><input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} /> {label}</label>
);

// The vinyl coming out of the cutter toward you: the cutter is along the top, the origin is at its
// right-hand end, the roll runs down the picture and "across" is right to left. Lettering is drawn the
// way it comes out on the vinyl. Drag the job to place it on the roll.
function Preview({ job, mediaMm, pos, onMove }) {
  const svg = useRef(null);
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  if (!job) return <div className="cw-empty">Nothing to cut.</div>;
  const media = Math.max(mediaMm || 0, job.h + pos.y, 50);
  const len = Math.max(job.w + pos.x + 20, media * 0.45);
  const pad = media * 0.12;
  const X = (y) => media - y;          // across the roll, from the right edge
  const Y = (x) => x;                  // along the roll, down from the cutter
  const d = job.paths.map((p) => `M${p.map((q) => `${X(q.y).toFixed(2)},${Y(q.x).toFixed(2)}`).join('L')}`).join('');
  const sw = media / 500;
  const fs = media / 28;
  const stroke = job.color && /^#/.test(job.color) && job.color.toLowerCase() !== '#ffffff' ? job.color : '#111111';
  const over = mediaMm > 0 && job.h + pos.y > mediaMm + 0.01;
  const rulerStep = [1, 2, 6, 12, 24].find((n) => (media / MM) / n <= 14) || 48;
  // dragging: screen millimetres come from the drawing's own scale, so it tracks the pointer exactly
  const toMm = (e) => { const m = svg.current.getScreenCTM(); return { x: (e.clientX - m.e) / m.a, y: (e.clientY - m.f) / m.d }; };
  const down = (e) => { if (!onMove) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { at: toMm(e), pos }; setDragging(true); };
  const move = (e) => {
    if (!drag.current) return;
    const now = toMm(e), st = drag.current;
    const maxY = mediaMm > 0 ? Math.max(0, mediaMm - job.h) : Infinity;
    let y = Math.min(maxY, Math.max(0, st.pos.y - (now.x - st.at.x)));
    const x = Math.max(0, st.pos.x + (now.y - st.at.y));
    const mid = mediaMm > 0 ? (mediaMm - job.h) / 2 : -1;
    if (mid >= 0 && Math.abs(y - mid) < media * 0.012) y = mid;      // snaps to the middle of the roll
    onMove({ x, y });
  };
  const up = () => { drag.current = null; setDragging(false); };
  const centered = mediaMm > 0 && Math.abs(pos.y - (mediaMm - job.h) / 2) < 0.05;
  return (
    <svg ref={svg} className="cw-svg" viewBox={`${-pad * 1.6} ${-pad * 1.5} ${media + pad * 3.1} ${len + pad * 2}`} preserveAspectRatio="xMidYMid meet">
      <rect x={0} y={0} width={media} height={len} fill="#fdfdfb" stroke="#9aa0aa" strokeWidth={sw} />
      {over && <rect x={X(job.h + pos.y)} y={Y(pos.x)} width={job.h + pos.y - mediaMm} height={job.w} fill="rgba(255,90,95,.35)" />}
      {/* rulers from the origin: inches across (right to left) and down the roll */}
      <g style={{ stroke: 'var(--ink-muted)', fill: 'var(--ink-muted)' }} strokeWidth={sw * 0.8} fontSize={fs * 0.62} fontFamily="system-ui, sans-serif">
        {Array.from({ length: Math.floor(media / MM) + 1 }, (_, i) => {
          const major = i % rulerStep === 0;
          return <g key={`ra${i}`}><line x1={X(i * MM)} y1={0} x2={X(i * MM)} y2={major ? fs * 0.7 : fs * 0.3} />{major && i > 0 && <text x={X(i * MM) + fs * 0.12} y={fs * 1.3} stroke="none">{i}</text>}</g>;
        })}
        {Array.from({ length: Math.floor(len / MM) + 1 }, (_, i) => {
          const major = i % rulerStep === 0;
          return <g key={`rl${i}`}><line x1={media} y1={Y(i * MM)} x2={media - (major ? fs * 0.7 : fs * 0.3)} y2={Y(i * MM)} />{major && i > 0 && <text x={media - fs * 0.85} y={Y(i * MM) + fs * 0.7} textAnchor="end" stroke="none">{i}</text>}</g>;
        })}
      </g>
      {/* middle of the roll */}
      {mediaMm > 0 && <line x1={media / 2} y1={0} x2={media / 2} y2={len} stroke={centered ? '#22a565' : '#c3c8d1'} strokeWidth={sw * (centered ? 1.6 : 0.8)} strokeDasharray={`${sw * 8} ${sw * 6}`} />}
      {/* the job: drag it to place it */}
      <g transform={`translate(${-pos.y} ${pos.x})`} style={{ cursor: onMove ? (dragging ? 'grabbing' : 'grab') : 'default' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <rect x={X(job.h)} y={0} width={job.h} height={job.w} fill={dragging ? 'rgba(47,111,237,.10)' : 'rgba(47,111,237,.04)'} stroke="#2f6fed" strokeWidth={sw * 0.9} strokeDasharray={`${sw * 5} ${sw * 4}`} />
        <path d={d} fill="none" stroke={stroke} strokeWidth={sw * 1.4} strokeLinejoin="round" pointerEvents="none" />
      </g>
      {/* origin arrows: red = down the roll, blue = across */}
      <path d={`M${media},0V${pad * 0.9}`} stroke="#e5482b" strokeWidth={sw * 2.2} fill="none" />
      <path d={`M${media},0H${media - pad * 0.9}`} stroke="#2f6fed" strokeWidth={sw * 2.2} fill="none" />
      {/* the cutter */}
      <rect x={-pad * 0.9} y={-pad * 0.55} width={media + pad * 1.8} height={pad * 0.55} rx={pad * 0.12} fill="#2b3340" />
      <rect x={-pad * 1.25} y={-pad * 0.62} width={pad * 0.5} height={pad * 0.7} rx={pad * 0.1} fill="#3d6bd6" />
      <rect x={media + pad * 0.75} y={-pad * 0.62} width={pad * 0.5} height={pad * 0.7} rx={pad * 0.1} fill="#3d6bd6" />
      <circle cx={media} cy={0} r={sw * 5} fill="#e5482b" />
      {/* sizes */}
      <g style={{ stroke: 'var(--ink-muted)', fill: 'var(--ink-muted)' }} strokeWidth={sw} fontSize={fs} fontFamily="system-ui, sans-serif">
        <line x1={X(job.h + pos.y)} y1={-pad * 0.85} x2={X(pos.y)} y2={-pad * 0.85} />
        <text x={X(pos.y + job.h / 2)} y={-pad * 0.85 - fs * 0.45} textAnchor="middle" stroke="none">{(job.h / MM).toFixed(2)} in across{pos.y > 0.05 ? ` · ${(pos.y / MM).toFixed(2)} in from the right` : ''}</text>
        <line x1={-pad * 0.55} y1={Y(pos.x)} x2={-pad * 0.55} y2={Y(job.w + pos.x)} />
        <text transform={`translate(${-pad * 0.75} ${Y(pos.x + job.w / 2)}) rotate(-90)`} textAnchor="middle" stroke="none">{(job.w / MM).toFixed(2)} in of roll</text>
      </g>
    </svg>
  );
}

export default function CutWindow({ devices, jobs: queueJobs = [], groupsFor, hasCutLines, hasSelection, defaultName, onClose, onSent, inkflow, makeProof }) {
  const cutters = devices.filter((d) => d.kind === 'cutter');
  const [deviceId, setDeviceId] = useState(load('cutter', '') || cutters[0]?.id || '');
  const dev = cutters.find((d) => d.id === deviceId) || cutters[0];
  const [tab, setTab] = useState('general');
  const [name, setName] = useState(defaultName || 'Cut job');
  const [what, setWhat] = useState(hasCutLines ? 'cut' : 'color');
  const [onlySel, setOnlySel] = useState(false);
  const [hold, setHold] = useState(true);
  const [advance, setAdvance] = useState(true);
  const [absolute, setAbsolute] = useState(false);
  const [mediaMm, setMediaMm] = useState((Number(dev?.config?.mediaWidthIn) || 24) * MM);
  useEffect(() => { setMediaMm((Number(dev?.config?.mediaWidthIn) || 24) * MM); }, [dev?.id]);
  const [o, setO] = useState(() => ({
    rotate: false, mirror: false, copies: 1, copyGapMm: 6.35, weldOverlaps: false, weedBox: false, speedWeed: false,
    weedOffsetMm: load('weedOffsetMm', 5), weedLines: false, weedLineSpacingMm: load('weedLineSpacingMm', 76.2), weedLineDir: 'vertical', easyLift: false, regMarks: false, cutHolesFirst: true, passes: 1, dash: null,
    autoTile: false, tileLengthMm: 0, tileOverlapMm: 10,
  }));
  const set = (patch) => setO((v) => ({ ...v, ...patch }));
  const [pos, setPos] = useState({ x: 0, y: 0 });
  // cutting condition
  const [mine, setMine] = useState(() => load('presets', []));
  const presets = [...TOOL_PRESETS, ...mine];
  const [preset, setPreset] = useState('');
  const [force, setForce] = useState('');
  const [speed, setSpeed] = useState('');
  const [overcut, setOvercut] = useState(Number(dev?.config?.overcutMm ?? 0.5));
  const usePreset = (n) => {
    setPreset(n);
    const p = presets.find((x) => x.name === n);
    if (!p) return;
    setForce(p.force ?? ''); setSpeed(p.speed ?? ''); setOvercut(p.overcutMm ?? 0.5);
    set({ passes: p.passes || 1, dash: p.dash || null });
  };
  const [newName, setNewName] = useState('');
  const savePreset = () => {
    const n = newName.trim();
    if (!n) return;
    setNewName('');
    const next = [...mine.filter((p) => p.name !== n), { name: n, force, speed, overcutMm: overcut, passes: o.passes, dash: o.dash }];
    setMine(next); save('presets', next); setPreset(n);
  };
  const dropPreset = () => { const next = mine.filter((p) => p.name !== preset); setMine(next); save('presets', next); setPreset(''); };

  // Vinyl type (Settings › materials): its cost per foot, and the force / speed / overcut saved for it
  const [settings, setSettings] = useState(null);
  const [editMaterials, setEditMaterials] = useState(false);
  useEffect(() => { api.settings.get().then(setSettings).catch(() => {}); }, []);
  const [materialId, setMaterialId] = useState(() => load(`material.${deviceId}`, ''));
  const material = settings?.materials.find((m) => m.id === materialId) || null;
  const useMaterial = (id) => {
    setMaterialId(id); save(`material.${dev?.id}`, id);
    const m = settings?.materials.find((x) => x.id === id);
    if (!m) return;
    setPreset('');
    setForce(m.force ?? ''); setSpeed(m.speed ?? ''); setOvercut(m.overcutMm ?? 0.5);
    set({ mirror: !!m.mirror });
  };
  useEffect(() => { if (settings && materialId && material) useMaterial(materialId); }, [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveToMaterial = async () => {
    if (!material) return;
    const next = settings.materials.map((m) => (m.id === material.id ? { ...m, force, speed, overcutMm: overcut } : m));
    await api.settings.save({ materials: next });
    setSettings({ ...settings, materials: next });
    setMsg(`Saved force / speed / overcut to ${material.name}`);
  };
  // InkFlow roll stock: which roll each vinyl color comes off
  const [rolls, setRolls] = useState([]);
  const [rollMap, setRollMap] = useState({});
  useEffect(() => { api.shopflow.rolls().then(setRolls).catch(() => setRolls([])); }, []);
  const [quoting, setQuoting] = useState(false);

  const [page, setPage] = useState(0);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const groups = useMemo(() => groupsFor(what === 'all' ? 'all' : what, onlySel), [what, onlySel]);
  const plan = useMemo(() => planCut(groups, { ...o, separate: what !== 'all', mediaWidthMm: Math.max(0, mediaMm - pos.y) }), [groups, o, what, mediaMm, pos.y]);
  const jobs = plan.jobs;
  const cur = jobs[Math.min(page, Math.max(0, jobs.length - 1))];
  useEffect(() => { if (page > jobs.length - 1) setPage(0); }, [jobs.length]);
  const report = useMemo(() => usageReport(plan, mediaMm), [plan, mediaMm]);
  // cost: vinyl used (+3″ lead on each piece) and labor, priced with Settings › pricing
  const leadFt = 0.25;
  const jobFeet = (j) => j.w / MM / 12 + leadFt;
  const costPerFt = Number(material?.costPerFt) || 0;
  const estimate = useMemo(() => {
    if (!settings || !jobs.length) return null;
    const pr = settings.pricing || {};
    const feet = jobs.reduce((s, j) => s + jobFeet(j), 0);
    const materialCost = feet * costPerFt;
    const laborMin = (Number(pr.setupMin) || 0) + (plan.totalCutMm / MM / 12) * (Number(pr.weedMinPerFt) || 0) * 0.25 + feet * (Number(pr.weedMinPerFt) || 0);
    const labor = (laborMin / 60) * (Number(pr.laborPerHour) || 0);
    const price = Math.max(Number(pr.minimum) || 0, (materialCost + labor) * (Number(pr.markup) || 1));
    return { feet, materialCost, laborMin, labor, price };
  }, [settings, jobs, costPerFt, plan.totalCutMm]); // eslint-disable-line react-hooks/exhaustive-deps
  const colorKeys = [...new Set(jobs.map((j) => j.color || '_all'))];
  const rollFor = (j) => rollMap[j.color || '_all'] || rollMap._all || '';
  const quoteLines = () => [{
    description: `${name || 'Vinyl lettering / decal'}${colorKeys.length > 1 ? ` (${colorKeys.length} colors)` : ''}`,
    quantity: 1, unitPriceCents: Math.round((estimate?.price || 0) * 100),
    widthIn: Math.round(((cur?.w || 0) / MM) * 100) / 100, heightIn: Math.round(((cur?.h || 0) / MM) * 100) / 100,
    material: material?.name || '', notes: `${(estimate?.feet || 0).toFixed(1)} ft vinyl, ${(plan.totalCutMm / MM / 12).toFixed(0)} ft cut`,
  }];
  const overrides = { speed, force, overcutMm: overcut, posXmm: pos.x || '', posYmm: pos.y || '', absolute: absolute || '', advanceMm: advance ? '' : 0 };

  const run = async (fn) => {
    setErr(''); setMsg('');
    if (!dev) { setErr('Add a cutter under Devices first'); return; }
    if (!jobs.length) { setErr('Nothing to cut'); return; }
    setBusy(true);
    try { await fn(); } catch (e) { setErr(clean(e.message)); } finally { setBusy(false); }
  };
  const panelsOut = (holdAll) => jobs.map((j, i) => ({
    name: j.name,
    paths: j.paths,
    hold: holdAll || (hold && i > 0),
    holdMessage: holdAll ? 'Spooled — press Release to cut' : j.color ? `Load ${j.name} vinyl, then press Release` : 'Load the next panel, then press Release',
    meta: {
      cutMm: j.cutMm, rollId: rollFor(j) || undefined, feet: jobFeet(j),
      costCents: Math.round(jobFeet(j) * costPerFt * 100), costNote: `${material?.name || 'Vinyl'} ${jobFeet(j).toFixed(1)} ft — ${j.name}`,
    },
  }));
  const [weedTimer, setWeedTimer] = useState(() => load('weedTimer', false));
  const tooWide = () => plan.warnings.some((w) => /wider than/.test(w));
  const send = (holdAll) => run(async () => {
    if (tooWide() && !window.confirm(`${plan.warnings.find((w) => /wider than/.test(w))}\n\nCut it anyway?`)) return;
    save('cutter', dev.id); save('weedOffsetMm', o.weedOffsetMm); save('weedLineSpacingMm', o.weedLineSpacingMm);
    await api.jobs.sendCut(dev.id, { name, panels: panelsOut(holdAll), overrides, inkflow: inkflow || undefined });
    if (inkflow && weedTimer && !holdAll) {
      save('weedTimer', true);
      try { await api.timers.start({ task: 'Weeding', orderId: inkflow.orderId, orderLabel: inkflow.label || null }); window.dispatchEvent(new Event('inksign-timers')); } catch { /* timer is optional */ }
    } else if (inkflow) save('weedTimer', weedTimer);
    onSent(holdAll ? `Spooled ${jobs.length} cut job${jobs.length > 1 ? 's' : ''} for ${dev.name} — release them from the Job queue` : `Sent ${jobs.length} cut job${jobs.length > 1 ? 's' : ''} to ${dev.name}`);
    onClose();
  });
  // Poll size (Flexi's button beside the material size): the cutter says how wide the loaded vinyl is
  const [polling, setPolling] = useState(false);
  const [polled, setPolled] = useState(null);
  const [pollErr, setPollErr] = useState('');
  useEffect(() => { setPolled(null); setPollErr(''); }, [dev?.id]);
  const pollSize = async () => {
    setPolling(true); setPollErr('');
    try { const r = await api.cutter.pollSize(dev.id); setPolled(r); setMediaMm(r.acrossMm); } catch (e) { setPolled(null); setPollErr(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } finally { setPolling(false); }
  };
  // read the roll as soon as the window opens (and when you pick another cutter) — unless it's busy cutting
  const [autoRead, setAutoRead] = useState(() => load('autoReadRoll', true));
  useEffect(() => {
    if (!dev || !autoRead || !dev.config?.connection) return;
    if (queueJobs.some((j) => j.deviceId === dev.id && j.status === 'sending')) { setPollErr(`${dev.name} is cutting — press Read from cutter when it's done`); return; }
    pollSize();
  }, [dev?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Titan mark sensor check (read only)
  const [sensorLevel, setSensorLevel] = useState(50);
  const [sensor, setSensor] = useState(null);
  const sensorCheck = async () => {
    setErr(''); setSensor(null); setBusy(true);
    try { setSensor(await api.cutter.sensorCheck(dev.id, sensorLevel)); } catch (e) { setErr(clean(e.message)); } finally { setBusy(false); }
  };
  const areaTest = () => run(async () => {
    const r = await api.cutter.areaTest(dev.id, [areaBox(cur)], overrides);
    setMsg(`${r.message}. Watch the blade go round ${jobs.length > 1 ? `“${cur.name}”` : 'the job'} — nothing is cut.`);
  });
  const saveFile = () => run(async () => {
    const files = await api.files.saveCut(dev.id, { name, panels: panelsOut(false), overrides });
    if (files.length) setMsg(`Saved ${files.length} cut file${files.length > 1 ? 's' : ''}`);
  });

  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="modal-back">
      <div className="modal dialog cw">
        <div className="modal-head"><h2>Send to be Cut</h2><button className="btn ghost small" onClick={onClose}>✕</button></div>
        <div className="cw-body">
          <div className="cw-left">
            <div className="cw-tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>

            {tab === 'general' && (
              <div className="cw-pane">
                {!cutters.length && <p className="warn-text">No cutters set up yet — add one under Devices.</p>}
                <fieldset><legend>Vinyl cutter</legend>
                  <div className="dz-form">
                    <label className="dz-field"><span>Cutter</span><select value={dev?.id || ''} onChange={(e) => setDeviceId(e.target.value)}>{cutters.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
                    <label className="dz-field"><span>Media width</span>
                      <div className="cw-poll">
                        <div className="input-unit"><input type="number" step={1} min={0} value={+(mediaMm / MM).toFixed(3)} onChange={(e) => { setMediaMm((parseFloat(e.target.value) || 0) * MM); setPolled(null); }} /><em>in</em></div>
                        <button className="btn" disabled={polling || !dev} onClick={pollSize} title="Ask the cutter how wide the loaded vinyl is (the pinch rollers must be set and the cutter showing READY)">{polling ? 'Reading…' : 'Read from cutter'}</button>
                      </div>
                      <small className={pollErr ? 'error' : 'muted'}>{pollErr || (polled ? `The cutter reports ${(polled.acrossMm / MM).toFixed(2)}″ across${polled.alongMm > 0 ? `, ${polled.alongMm > 3000 ? 'a roll' : `${(polled.alongMm / MM).toFixed(1)}″ long`}` : ''}` : 'What you can cut across the roll')}</small>
                    </label>
                    <label className="dz-field"><span>Vinyl</span>
                      <div className="cw-poll">
                        <select value={materialId} onChange={(e) => useMaterial(e.target.value)}>
                          <option value="">— not set —</option>
                          {(settings?.materials || []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.costPerFt ? ` · $${Number(m.costPerFt).toFixed(2)}/ft` : ''}</option>)}
                        </select>
                        <button className="btn" onClick={() => setEditMaterials(true)} title="Vinyl types, their cost and cut settings, and pricing">Edit…</button>
                      </div>
                      <small className="muted">{material ? `Sets force${material.force ? ` ${material.force}` : ''}, speed${material.speed ? ` ${material.speed}` : ''}, overcut ${material.overcutMm ?? 0.5} mm${material.mirror ? ', mirrored' : ''}` : 'Pick it to use its saved cut settings and cost'}</small>
                    </label>
                    <label className="dz-field"><span>Job name</span><input type="text" value={name} onChange={(e) => setName(e.target.value)} /></label>
                    <label className="dz-field"><span>Quantity</span><div className="input-unit"><input type="number" min={1} step={1} value={o.copies} onChange={(e) => set({ copies: Math.max(1, parseInt(e.target.value, 10) || 1) })} /><em>copies</em></div></label>
                    {o.copies > 1 && <Inches label="Space between copies" value={o.copyGapMm} onChange={(v) => set({ copyGapMm: v })} step={0.0625} />}
                  </div>
                  <div className="cw-checks">
                    <Check label="Rotate 90°" checked={o.rotate} onChange={(v) => set({ rotate: v })} />
                    <Check label="Mirror" checked={o.mirror} onChange={(v) => set({ mirror: v })} title="Heat transfer, or lettering that goes on the inside of glass" />
                    <Check label="Advance after plot" checked={advance} onChange={setAdvance} title="Feed past the job when it's done" />
                    <Check label="Absolute (position)" checked={absolute} onChange={setAbsolute} title="Cut from the cutter's origin, ignoring 'start next job here' and the roll position" />
                  </div>
                </fieldset>
                <fieldset><legend>General options</legend>
                  <div className="dz-form cw-one">
                    <label className="dz-field"><span>What to cut</span>
                      <select value={what} onChange={(e) => setWhat(e.target.value)}>
                        {hasCutLines && <option value="cut">Cut lines only (CutContour)</option>}
                        <option value="color">Separate by color — one job per vinyl color</option>
                        <option value="all">All colors combined in one job</option>
                      </select>
                    </label>
                  </div>
                  <div className="cw-checks">
                    {hasSelection && <Check label="Only what's selected" checked={onlySel} onChange={setOnlySel} />}
                    <Check label="Registration marks" checked={o.regMarks} onChange={(v) => set({ regMarks: v })} title="Small squares in the same spot on every color, so the layers line up when you apply them" />
                    <Check label="Auto weed-box" checked={o.weedBox} onChange={(v) => set({ weedBox: v })} title="A box around the job" />
                    <Check label="Auto speed-weed" checked={o.speedWeed} onChange={(v) => set({ speedWeed: v })} title="The box plus a line between each row, so the waste pulls off in strips" />
                    <Check label="Weed lines" checked={o.weedLines} onChange={(v) => set({ weedLines: v })} title="Cuts across the waste every few inches so big jobs peel off in sections" />
                    {jobs.length > 1 && <Check label="Hold each new color until it's loaded" checked={hold} onChange={setHold} />}
                    {inkflow && <Check label={`Start a weeding timer for order ${inkflow.label || ''}`} checked={weedTimer} onChange={setWeedTimer} title="Starts when you press Cut Now — stop it from the sidebar when the weeding's done" />}
                  </div>
                  {o.weedLines && (
                    <div className="dz-form">
                      <Inches label="Weed line every" value={o.weedLineSpacingMm} onChange={(v) => set({ weedLineSpacingMm: Math.max(12.7, v) })} step={0.5} />
                      <label className="dz-field"><span>Weed lines run</span><select value={o.weedLineDir} onChange={(e) => set({ weedLineDir: e.target.value })}><option value="vertical">Across the roll</option><option value="horizontal">Along the roll</option></select></label>
                    </div>
                  )}
                </fieldset>
                {rolls.length > 0 && (
                  <fieldset><legend>Roll stock (InkFlow)</legend>
                    <div className="dz-form cw-one">
                      {colorKeys.map((k) => (
                        <label key={k} className="dz-field"><span>{k === '_all' ? 'Take the vinyl off' : `${jobs.find((j) => (j.color || '_all') === k)?.name || k} comes off`}</span>
                          <select value={rollMap[k] || ''} onChange={(e) => setRollMap((m) => ({ ...m, [k]: e.target.value }))}>
                            <option value="">Don't track</option>
                            {rolls.map((r) => <option key={r.id} value={r.id}>{r.widthIn}″ {r.materialName}{r.color ? ` ${r.color}` : ''} — {Math.round(r.remainingFeet)} ft left</option>)}
                          </select>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                <fieldset><legend>Text options</legend>
                  <div className="cw-checks">
                    <Check label="Easy-lift weed marks" checked={o.easyLift} onChange={(v) => set({ easyLift: v })} title="A short cut inside every hole (O, A, e…) so the middles lift out quickly" />
                    <Check label="Weld text" checked={o.weldOverlaps} onChange={(v) => set({ weldOverlaps: v })} title="Letters that overlap become one outline — script and cursive fonts" />
                  </div>
                </fieldset>
              </div>
            )}

            {tab === 'control' && (
              <div className="cw-pane">
                <fieldset><legend>Cutting condition</legend>
                  <div className="dz-form cw-one">
                    <label className="dz-field"><span>Preset</span>
                      <select value={preset} onChange={(e) => usePreset(e.target.value)}>
                        <option value="">— none: use what's set here —</option>
                        <optgroup label="Built in">{TOOL_PRESETS.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</optgroup>
                        {mine.length > 0 && <optgroup label="Yours">{mine.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</optgroup>}
                      </select>
                    </label>
                  </div>
                  <div className="btn-row">
                    <input type="text" className="cw-newpreset" value={newName} placeholder="Name it (the vinyl or blade)" onChange={(e) => setNewName(e.target.value)} />
                    <button className="btn small" disabled={!newName.trim()} onClick={savePreset}>Save as my preset</button>
                    {mine.some((p) => p.name === preset) && <button className="btn small ghost" onClick={dropPreset}>Delete preset</button>}
                  </div>
                </fieldset>
                <fieldset><legend>Force / speed</legend>
                  <div className="dz-form">
                    <label className="dz-field"><span>Force</span><input type="number" value={force} placeholder="cutter's panel setting" onChange={(e) => setForce(e.target.value)} /></label>
                    <label className="dz-field"><span>Speed</span><input type="number" value={speed} placeholder="cutter's panel setting" onChange={(e) => setSpeed(e.target.value)} /></label>
                    <label className="dz-field"><span>Overcut</span><div className="input-unit"><input type="number" step={0.1} min={0} value={overcut} onChange={(e) => setOvercut(parseFloat(e.target.value) || 0)} /><em>mm</em></div><small className="muted">How far past the start each closed shape keeps cutting</small></label>
                    <label className="dz-field"><span>Passes</span><div className="input-unit"><input type="number" min={1} max={5} step={1} value={o.passes} onChange={(e) => set({ passes: Math.max(1, Math.min(5, parseInt(e.target.value, 10) || 1)) })} /><em>times</em></div></label>
                  </div>
                  <p className="muted small">Leave force and speed empty to use what's set on the cutter. Blade offset is set on the cutter's own panel.</p>
                  <Check label="Cut holes first (insides before outsides, shortest travel)" checked={o.cutHolesFirst} onChange={(v) => set({ cutHolesFirst: v })} />
                  {material && <button className="btn small" onClick={saveToMaterial} title="Next time you pick this vinyl, these settings come with it">Save these settings to “{material.name}”</button>}
                </fieldset>
                <fieldset><legend>Roll size</legend>
                  <Check label="Read the roll size from the cutter when this window opens" checked={autoRead} onChange={(v) => { save('autoReadRoll', v); setAutoRead(v); setMsg(v ? 'The roll is read each time this window opens' : 'Press Read from cutter when you want it'); }} />
                </fieldset>
                {dev?.config?.hpglStyle === 'titan' && (
                  <fieldset><legend>Mark sensor check (Titan)</legend>
                    <p className="muted small">Sets the sensor light level and asks for one reading. Nothing moves and nothing is cut. Park the sensor over white vinyl, press Read, then over a black mark and press Read again, and send both answers to Claude so the barcode reader can be finished.</p>
                    <div className="btn-row">
                      <label className="dz-field" style={{ width: 120 }}><span>Light level</span><input type="number" min={10} max={100} value={sensorLevel} onChange={(e) => setSensorLevel(parseInt(e.target.value, 10) || 50)} /></label>
                      <button className="btn small" disabled={busy || !dev} onClick={sensorCheck}>Read sensor</button>
                    </div>
                    {sensor && <pre className="cw-sensor">{sensor.steps.map((s) => `${s.cmd.padEnd(14)} (${s.what})  →  ${s.shown || '(no answer)'}`).join('\n')}</pre>}
                  </fieldset>
                )}
              </div>
            )}

            {tab === 'settings' && (
              <div className="cw-pane">
                <fieldset><legend>Position</legend>
                  <div className="dz-form">
                    <Inches label="Position X (along the roll)" value={pos.x} onChange={(v) => setPos((p) => ({ ...p, x: v }))} />
                    <Inches label="Position Y (across the roll)" value={pos.y} onChange={(v) => setPos((p) => ({ ...p, y: v }))} />
                  </div>
                  <button className="btn small" onClick={() => setPos({ x: 0, y: 0 })}>Reset</button>
                </fieldset>
                <fieldset><legend>Options</legend>
                  <div className="dz-form cw-one"><Inches label="Weed box offset" value={o.weedOffsetMm} onChange={(v) => set({ weedOffsetMm: v })} step={0.0625} note="How far outside the art the weed box is cut" /></div>
                </fieldset>
                <fieldset><legend>Perforation cut</legend>
                  <Check label="Cut as a dashed line (pounce patterns, tear-off, fold lines)" checked={!!o.dash} onChange={(v) => set({ dash: v ? { cutMm: 20, gapMm: 1 } : null })} />
                  {o.dash && (
                    <div className="dz-form">
                      <label className="dz-field"><span>Dash length</span><div className="input-unit"><input type="number" step={0.5} min={0.5} value={o.dash.cutMm} onChange={(e) => set({ dash: { ...o.dash, cutMm: parseFloat(e.target.value) || 1 } })} /><em>mm</em></div></label>
                      <label className="dz-field"><span>Gap length</span><div className="input-unit"><input type="number" step={0.1} min={0.2} value={o.dash.gapMm} onChange={(e) => set({ dash: { ...o.dash, gapMm: parseFloat(e.target.value) || 0.2 } })} /><em>mm</em></div></label>
                    </div>
                  )}
                </fieldset>
              </div>
            )}

            {tab === 'tiles' && (
              <div className="cw-pane">
                <fieldset><legend>General options</legend>
                  <Check label="Automatic tiling — split a job that's too big into panels" checked={o.autoTile} onChange={(v) => set({ autoTile: v })} />
                  <div className="dz-form">
                    <Inches label="Vinyl width" value={mediaMm} onChange={setMediaMm} step={1} />
                    <Inches label="Vinyl length" value={o.tileLengthMm} onChange={(v) => set({ tileLengthMm: v })} step={1} note="Longest panel to cut in one go — 0 = no limit" />
                    <Inches label="Tile overlap" value={o.tileOverlapMm} onChange={(v) => set({ tileOverlapMm: v })} step={0.0625} />
                  </div>
                </fieldset>
                <p className="muted small">Each panel becomes its own job and waits in the queue until you load it and press Release. Shapes that cross a panel edge are cut on both panels, with the overlap for lining them up.</p>
              </div>
            )}
          </div>

          <div className="cw-right">
            <div className="cw-pager">
              <button className="btn ghost small" disabled={page <= 0} onClick={() => setPage(page - 1)}>◀</button>
              <span>{cur ? (<>{cur.color && <i style={{ background: cur.color }} />}{jobs.length > 1 ? `${cur.name} · ${page + 1} of ${jobs.length}` : what === 'all' ? 'All colors combined' : cur.name}</>) : '—'}</span>
              <button className="btn ghost small" disabled={page >= jobs.length - 1} onClick={() => setPage(page + 1)}>▶</button>
            </div>
            <div className="cw-stage canvas-area"><Preview job={cur} mediaMm={mediaMm} pos={pos} onMove={setPos} /></div>
            {cur && (
              <div className="cw-place">
                <span className="muted small">Place on the roll — drag the job, or:</span>
                <button className="btn small" disabled={!(mediaMm > cur.h)} title="Right-hand edge, where the cutter starts" onClick={() => setPos((p) => ({ ...p, y: 0 }))}>Right edge</button>
                <button className="btn small" disabled={!(mediaMm > cur.h)} title="Middle of the roll" onClick={() => setPos((p) => ({ ...p, y: Math.max(0, (mediaMm - cur.h) / 2) }))}>Center on roll</button>
                <button className="btn small" disabled={!(mediaMm > cur.h)} title="Left-hand edge of the roll" onClick={() => setPos((p) => ({ ...p, y: Math.max(0, mediaMm - cur.h) }))}>Left edge</button>
                <button className="btn small" disabled={!pos.x && !pos.y} title="Back to the cutter's origin" onClick={() => setPos({ x: 0, y: 0 })}>Reset</button>
              </div>
            )}
            <div className="cw-stats">
              {dev ? <b>{dev.name}, {(mediaMm / MM).toFixed(0)}″</b> : null}
              <span>{jobs.length} job{jobs.length !== 1 ? 's' : ''}</span>
              <span>{(plan.totalCutMm / MM / 12).toFixed(1)} ft of cutting</span>
              <span>{(plan.mediaMm / MM / 12).toFixed(2)} ft of vinyl ({report.reduce((s, r) => s + r.sqFt, 0).toFixed(2)} sq ft)</span>
            </div>
            {plan.warnings.map((w) => <div key={w} className="warn-text small">⚠ {w}</div>)}
            {estimate && (
              <div className="cw-cost">
                <span>Vinyl {estimate.feet.toFixed(1)} ft{costPerFt ? ` · $${estimate.materialCost.toFixed(2)}` : ' · pick the vinyl for its cost'}</span>
                <span>Labor ~{Math.round(estimate.laborMin)} min · ${estimate.labor.toFixed(2)}</span>
                <b>Suggested price ${estimate.price.toFixed(2)}</b>
                <button className="btn small" onClick={() => setQuoting(true)}>Quote…</button>
              </div>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <span className={err ? 'error' : 'muted small'}>{err || msg}</span>
          <div className="row">
            <button className="btn" disabled={busy || !cur} onClick={saveFile}>Save cut file…</button>
            <button className="btn" disabled={busy || !cur} onClick={areaTest} title="The blade stays up and runs once round the outside of the job, so you can see it fits">Area Test</button>
            <button className="btn btn-primary" disabled={busy || !cur} onClick={() => send(false)}>{busy ? 'Sending…' : 'Cut Now'}</button>
            <button className="btn" disabled={busy || !cur} onClick={() => send(true)} title="Park every job in the queue, held, to cut later">Spool All</button>
            <button className="btn ghost" onClick={onClose}>Cancel</button>
          </div>
        </div>
      </div>
      {quoting && <QuoteDialog lines={quoteLines()} defaultName={name} makeProof={makeProof} onClose={() => setQuoting(false)} />}
      {editMaterials && settings && (
        <MaterialsEditor settings={settings} onClose={() => setEditMaterials(false)}
          onSave={async (patch) => { await api.settings.save(patch); const s = await api.settings.get(); setSettings(s); setEditMaterials(false); }} />
      )}
    </div>
  );
}
