// Auto-impose (Press): one piece of artwork in, the best layout for the job out.
// InkSign tries every paper in the catalog, both ways round, with and without gutters, and ranks the
// layouts (sheets, cost, cuts, waste). The AI helper (optional, Anthropic API key in Settings) can read
// typed specs and look over the artwork. "Use this layout" sets Press up; the preview and quote follow.
import React, { useEffect, useMemo, useState } from 'react';
import { renderPages, b64ToBytes } from '../lib/pdfRender.js';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : d);
const LEVEL = { ok: '✓', warn: '!', bad: '✕' };

// a picture of a page with the trim (magenta) and safe area (cyan) drawn on, for the AI check
async function guidedPicture(url, pageW, pageH, bleed) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0);
  const k = c.width / pageW;
  g.lineWidth = Math.max(1.5, c.width / 500);
  g.setLineDash([8, 6]);
  g.strokeStyle = '#ff00ff'; g.strokeRect(bleed * k, bleed * k, c.width - 2 * bleed * k, c.height - 2 * bleed * k);
  const s = bleed + 0.125;
  g.strokeStyle = '#00b4ff'; g.strokeRect(s * k, s * k, c.width - 2 * s * k, c.height - 2 * s * k);
  return c.toDataURL('image/jpeg', 0.86);
}

// Stock that suits the piece: cards, postcards and tickets go on cover / card stock (not copy paper
// or labels); bigger pieces (flyers, letterhead) on anything but labels.
export function suitable(sheets, trimW, trimH) {
  const small = Math.max(trimW, trimH) <= 9.5 && Math.min(trimW, trimH) <= 6.5;
  const card = (s) => s.gsm >= 200 || (/card|cover|\b1[0-9]\s?pt\b/i.test(`${s.type} ${s.name}`) && !/lightweight/i.test(s.type));
  const out = sheets.filter((s) => !/label/i.test(`${s.type} ${s.name}`) && (!small || card(s)));
  return out.length ? out : sheets;
}

export default function AutoImpose({ source, srcInfo, sheets, rates, product, startQty, startBleed, catalog, products, currentPaper, onUse, onClose }) {
  const [file, setFile] = useState(null);
  const [ai, setAi] = useState(null);
  const bleed0 = num(startBleed, 0.125);
  const [spec, setSpec] = useState({ trimW: product?.w || '', trimH: product?.h || '', bleed: bleed0, qty: startQty || 500, sides: (srcInfo?.pages || 1) > 1 ? 2 : 1, color: 'color', paper: 'suitable', butt: 'never' });
  const [plan, setPlan] = useState(null);
  const [pick, setPick] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [words, setWords] = useState('');
  const [aiNote, setAiNote] = useState('');
  const [art, setArt] = useState(null);
  const set = (k) => (e) => setSpec((s) => ({ ...s, [k]: e.target.type === 'number' ? e.target.value : e.target.value }));

  // measure the file once; a PDF without a product size gives the piece size (page minus bleed)
  useEffect(() => {
    api.ai.state().then(setAi).catch(() => setAi({ hasKey: false }));
    api.press.checkFile(source, { trimW: num(spec.trimW, 0), trimH: num(spec.trimH, 0), bleed: bleed0 }).then((f) => {
      setFile(f);
      if (!product && f.pageW) {
        // a page that is the finished size plus bleed gives the piece size; one that isn't is taken as the piece
        const w = f.pageW - 2 * bleed0, h = f.pageH - 2 * bleed0;
        const known = [[3.5, 2], [2, 3.5], [6, 4], [4, 6], [7, 5], [5, 7], [9, 6], [6, 9], [4, 9], [9, 4]].some(([a, b]) => Math.abs(a - w) < 0.02 && Math.abs(b - h) < 0.02);
        setSpec((s) => ({ ...s, trimW: +(known || w > 0.5 ? w : f.pageW).toFixed(3), trimH: +(known || h > 0.5 ? h : f.pageH).toFixed(3) }));
      }
    }).catch((e) => setErr(clean(e.message)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = sheets.find((s) => s.id === currentPaper);
  const sameStock = (s) => cur && s.gsm === cur.gsm && s.type === cur.type;
  const usable = useMemo(() => {
    if (spec.paper === 'any') return sheets;
    if (spec.paper === 'suitable') return suitable(sheets, num(spec.trimW, 0), num(spec.trimH, 0));
    if (spec.paper === 'same') return sheets.filter(sameStock);
    return sheets.filter((s) => s.id === spec.paper || (Array.isArray(spec.paper) && spec.paper.includes(s.id)));
  }, [sheets, spec.paper, spec.trimW, spec.trimH, currentPaper]); // eslint-disable-line react-hooks/exhaustive-deps
  // re-plan whenever the specs change
  useEffect(() => {
    if (!(num(spec.trimW, 0) > 0 && num(spec.trimH, 0) > 0) || !usable.length) { setPlan(null); return undefined; }
    const t = setTimeout(() => {
      api.press.plan({ trimW: num(spec.trimW), trimH: num(spec.trimH), bleed: num(spec.bleed, 0), qty: num(spec.qty, 1), sides: Number(spec.sides) === 2 ? 2 : 1, color: spec.color, butt: spec.butt }, usable, rates)
        .then((p) => { setPlan(p); setPick(0); setErr(''); })
        .catch((e) => { setPlan(null); setErr(clean(e.message)); });
    }, 200);
    return () => clearTimeout(t);
  }, [spec, usable, rates]);
  const checks = file ? file.checks : [];
  useEffect(() => {
    if (!file) return;
    api.press.checkFile(source, { trimW: num(spec.trimW, 0), trimH: num(spec.trimH, 0), bleed: num(spec.bleed, 0) }).then(setFile).catch(() => {});
  }, [spec.trimW, spec.trimH, spec.bleed]); // eslint-disable-line react-hooks/exhaustive-deps

  const readWords = async () => {
    setBusy('words'); setErr(''); setAiNote('');
    try {
      const r = await api.ai.parseSpecs(words, { catalog: catalog.map((c) => ({ id: c.id, name: c.name, size: c.size, weight: c.weight, type: c.type })), products: products.map((p) => ({ name: p.name, w: p.w, h: p.h })) });
      setSpec((s) => ({
        ...s,
        qty: r.qty || s.qty, sides: r.sides || s.sides, color: r.color || s.color,
        trimW: r.trimW || s.trimW, trimH: r.trimH || s.trimH,
        paper: r.paperIds?.length ? (r.paperIds.length === 1 ? r.paperIds[0] : r.paperIds) : s.paper,
        butt: r.butt === 'auto' ? 'auto' : s.butt,
      }));
      setAiNote(r.notes ? `Also asked for: ${r.notes}` : 'Specs filled in from what you typed — check them below.');
    } catch (e) { setErr(clean(e.message)); }
    setBusy('');
  };

  const checkArt = async () => {
    setBusy('art'); setErr(''); setArt(null);
    try {
      let pics;
      if (source.ext === 'pdf') pics = (await renderPages(b64ToBytes(source.base64), { maxPages: 2, width: 1100 })).images;
      else pics = [`data:image/${source.ext === 'png' ? 'png' : 'jpeg'};base64,${source.base64}`];
      const pw = file?.pageW || num(spec.trimW) + 2 * num(spec.bleed, 0), ph = file?.pageH || num(spec.trimH) + 2 * num(spec.bleed, 0);
      const guided = await Promise.all(pics.map((u) => guidedPicture(u, pw, ph, num(spec.bleed, 0))));
      setArt(await api.ai.checkArt(guided, { pageIn: [pw, ph], trimIn: [num(spec.trimW), num(spec.trimH)], bleed: num(spec.bleed, 0), sides: Number(spec.sides), fileCheck: checks.map((c) => c.text) }));
    } catch (e) { setErr(clean(e.message)); }
    setBusy('');
  };

  const chosen = plan?.options?.[pick];
  const use = () => chosen && onUse({ ...chosen, qty: num(spec.qty, 1), sides: Number(spec.sides), bleed: num(spec.bleed, 0), trimW: num(spec.trimW), trimH: num(spec.trimH), color: spec.color });
  const thumb = srcInfo?.thumbs?.[0];

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal dialog ai-impose" style={{ width: 'min(1040px, 95vw)' }}>
        <div className="modal-head"><h2>✨ Auto-impose</h2><button className="btn ghost small" onClick={onClose}>✕</button></div>
        <p className="muted small">Tell InkSign the job and it finds the best way to lay it out: every paper in your catalog, both ways round, with and without gutters — ranked by sheets{rates && (rates.color || rates.bw) ? ', cost' : ''}, cuts and waste.</p>

        <div className="ai-grid">
          <div className="ai-col">
            <div className="ai-file panel">
              {thumb && <img src={thumb} alt="" />}
              <div>
                <b>{source.name}</b>
                <div className="muted small">{file ? `${file.pageW.toFixed(3)} × ${file.pageH.toFixed(3)}" · ${file.pages} page${file.pages > 1 ? 's' : ''}` : 'Measuring…'}</div>
              </div>
            </div>

            <div className="tool-box panel">
              <div className="box-title">Describe the job {ai?.hasKey ? '(AI reads it)' : ''}</div>
              <textarea rows={2} placeholder="e.g. 500 business cards, 14pt gloss, both sides, full colour" value={words} onChange={(e) => setWords(e.target.value)} disabled={!ai?.hasKey} />
              {ai?.hasKey ? <button className="btn" disabled={!words.trim() || !!busy} onClick={readWords}>{busy === 'words' ? 'Reading…' : 'Fill in the specs from this'}</button>
                : <div className="help">Add your Anthropic API key in Settings › AI assistant to type the job in plain words. The layout below works without it.</div>}
              {aiNote && <div className="help">{aiNote}</div>}
            </div>

            <div className="tool-box panel">
              <div className="box-title">Specs</div>
              <div className="mini-row">
                <label className="mini-field"><span>Piece width (in)</span><input type="number" step="0.125" value={spec.trimW} onChange={set('trimW')} /></label>
                <label className="mini-field"><span>Height (in)</span><input type="number" step="0.125" value={spec.trimH} onChange={set('trimH')} /></label>
                <label className="mini-field"><span>Bleed (in)</span><input type="number" step="0.0625" value={spec.bleed} onChange={set('bleed')} /></label>
              </div>
              <div className="mini-row">
                <label className="mini-field"><span>Quantity</span><input type="number" min="1" value={spec.qty} onChange={set('qty')} /></label>
                <label className="mini-field"><span>Sides</span><select value={spec.sides} onChange={set('sides')}><option value={1}>One side</option><option value={2}>Both sides</option></select></label>
                <label className="mini-field"><span>Colour</span><select value={spec.color} onChange={set('color')}><option value="color">Colour</option><option value="gray">Black & white</option></select></label>
              </div>
              <label className="mini-field"><span>Paper</span>
                <select value={Array.isArray(spec.paper) ? spec.paper[0] : spec.paper} onChange={set('paper')}>
                  <option value="suitable">Let InkSign pick — stock that suits this piece</option>
                  {cur && cur.gsm > 0 && <option value="same">Same stock as now ({cur.name.replace(/^\S+\s/, '')}), any size</option>}
                  <option value="any">Any paper in the catalog</option>
                  {sheets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              {Array.isArray(spec.paper) && <div className="help">The AI picked {spec.paper.length} matching papers — InkSign chose the best of them.</div>}
              {spec.paper === 'suitable' && <div className="help">Trying {usable.map((x) => x.name).join(', ')}.</div>}
              <label className="check small"><input type="checkbox" checked={spec.butt === 'auto'} onChange={(e) => setSpec((s) => ({ ...s, butt: e.target.checked ? 'auto' : 'never' }))} /> Allow butting pieces together to save paper (no bleed on inside edges)</label>
            </div>

            <div className="tool-box panel">
              <div className="box-title">File check</div>
              <ul className="ai-checks">{checks.map((c, i) => <li key={i} className={`lv-${c.level}`}><i>{LEVEL[c.level]}</i>{c.text}</li>)}</ul>
              {ai?.hasKey && <button className="btn" disabled={!!busy} onClick={checkArt}>{busy === 'art' ? 'Looking it over…' : 'Check the artwork with AI'}</button>}
              {art && (<>
                <div className="ai-summary">{art.summary}</div>
                <ul className="ai-checks">{art.issues.map((c, i) => <li key={i} className={`lv-${c.level}`}><i>{LEVEL[c.level] || '•'}</i>{c.text}</li>)}</ul>
              </>)}
            </div>
          </div>

          <div className="ai-col">
            {err && <div className="notice-bar bad"><span>{err}</span></div>}
            {!plan && !err && <div className="empty small">Set the piece size to see layouts.</div>}
            {plan && (<>
              <div className="box-title" style={{ marginBottom: 6 }}>Best layout{plan.options.length > 1 ? ` — and ${plan.options.length - 1} other${plan.options.length > 2 ? 's' : ''}` : ''}</div>
              <div className="ai-options">
                {plan.options.map((o, i) => (
                  <button key={`${o.sheetId}-${o.gutter}`} className={`ai-option panel ${pick === i ? 'on' : ''}`} onClick={() => setPick(i)}>
                    <SheetSketch o={o} />
                    <div className="ai-option-main">
                      <div className="ai-option-top">
                        {i === 0 && <span className="badge pill pill-ok">Best</span>}
                        <b>{o.sheetName}</b>
                        <span className="ai-big">{o.perSheet} up</span>
                      </div>
                      <div className="ai-stats">
                        <span><b>{o.sheets}</b> sheets</span>
                        <span><b>{o.usedPct}%</b> used</span>
                        <span><b>{o.cuts}</b> cuts</span>
                        {o.hasCost && <span><b>${o.cost.toFixed(2)}</b> cost</span>}
                        {o.gutter === 'butt' && <span className="warn-text">butted</span>}
                      </div>
                      <div className="muted small">{o.why}</div>
                    </div>
                  </button>
                ))}
              </div>
              {plan.notes.map((n, i) => <div key={i} className="help" style={{ marginTop: 6 }}>{n}</div>)}
            </>)}
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!chosen} onClick={use}>{chosen ? `Use this layout — ${chosen.perSheet} up on ${chosen.sheetName}` : 'Use this layout'}</button>
        </div>
      </div>
    </div>
  );
}

// a little drawing of the sheet with the pieces on it
function SheetSketch({ o }) {
  const W = 56, H = Math.round((56 * o.sheetH) / o.sheetW);
  const cw = (W - 6) / o.cols, ch = (H - 6) / o.rows;
  const cells = [];
  for (let r = 0; r < o.rows; r++) for (let c = 0; c < o.cols; c++) cells.push(<rect key={`${r}-${c}`} x={3 + c * cw + (o.gutter === 'butt' ? 0 : 0.6)} y={3 + r * ch + (o.gutter === 'butt' ? 0 : 0.6)} width={cw - (o.gutter === 'butt' ? 0.3 : 1.2)} height={ch - (o.gutter === 'butt' ? 0.3 : 1.2)} rx="0.6" />);
  return <svg className="ai-sketch" viewBox={`0 0 ${W} ${H}`} width={W} height={H}><rect x="0.5" y="0.5" width={W - 1} height={H - 1} className="sheet" />{cells}</svg>;
}
