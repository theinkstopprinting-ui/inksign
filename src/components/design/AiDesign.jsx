// Design & Cut helpers for customer artwork and quick signs:
//   • PictureTools — clean up a logo (take the background off), enlarge a small picture, find its brand colours
//   • SignLayoutDialog — type the wording, get three sign layouts to pick from (AI)
import React, { useEffect, useMemo, useState } from 'react';
import { Modal } from './Dialogs.jsx';
import * as D from '../../lib/doc.js';
import { makeText } from '../../lib/docText.js';
import { rectangle, ellipse } from '../../lib/shapes.js';
import { toSvg } from '../../lib/docExport.js';
import { removeBackground, brandPalette, nearest, unsharp, edgeColor } from '../../lib/picture.js';
import { VINYL_LIBRARIES } from '../../lib/vinylColors.js';
import { Answer } from '../AiPage.jsx';

const api = window.inksign;
const MM = 25.4;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const loadImg = (src) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Couldn\'t read the picture')); im.src = src; });
async function pixels(src, max = 4000) {
  const im = await loadImg(src);
  const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
  const w = Math.max(1, Math.round(im.naturalWidth * k)), h = Math.max(1, Math.round(im.naturalHeight * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0, w, h);
  return { data: g.getImageData(0, 0, w, h).data, w, h, natW: im.naturalWidth, natH: im.naturalHeight };
}
function toUrl(data, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
  return c.toDataURL('image/png');
}
/** Enlarge in gentle steps (each ≤ 1.5×) with high-quality smoothing, then sharpen */
async function enlarge(src, factor, sharpen) {
  let im = await loadImg(src);
  let w = im.naturalWidth, h = im.naturalHeight;
  const W = Math.round(w * factor), H = Math.round(h * factor);
  let cur = im;
  while (w < W) {
    const nw = Math.min(W, Math.round(w * 1.5)), nh = Math.min(H, Math.round(h * 1.5));
    const c = document.createElement('canvas'); c.width = nw; c.height = nh;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(cur, 0, 0, nw, nh);
    cur = c; w = nw; h = nh;
  }
  const g = cur.getContext('2d');
  const d = g.getImageData(0, 0, w, h);
  const out = sharpen > 0 ? unsharp(d.data, w, h, sharpen) : d.data;
  return { src: toUrl(out, w, h), w, h };
}

const OK_PPI = 150;
const ppiOf = (o, pxW) => Math.round(pxW / (o.w / MM));

export function PictureTools({ obj, mode: startMode = 'clean', onApply, onClose }) {
  const [mode, setMode] = useState(startMode);
  const [px, setPx] = useState(null);
  const [err, setErr] = useState('');
  const [tol, setTol] = useState(18);
  const [everywhere, setEverywhere] = useState(false);
  const [preview, setPreview] = useState(null);
  const [factor, setFactor] = useState(2);
  const [sharp, setSharp] = useState(0.6);
  const [busy, setBusy] = useState(false);
  const [aiText, setAiText] = useState('');
  const [aiKey, setAiKey] = useState(false);
  useEffect(() => { pixels(obj.src).then(setPx).catch((e) => setErr(e.message)); api.ai.state().then((s) => setAiKey(!!s.hasKey)).catch(() => {}); }, [obj.src]);

  // background removal preview
  useEffect(() => {
    if (!px || mode !== 'clean') return undefined;
    const t = setTimeout(() => {
      const r = removeBackground(px.data, px.w, px.h, { tolerance: tol, everywhere });
      setPreview({ src: toUrl(r.data, px.w, px.h), removed: r.removed, color: r.color });
    }, 120);
    return () => clearTimeout(t);
  }, [px, tol, everywhere, mode]);

  const bgColor = useMemo(() => (px ? edgeColor(px.data, px.w, px.h) : null), [px]);
  const palette = useMemo(() => (px && mode === 'colors' ? brandPalette(px.data, px.w, px.h, { k: 7, skip: bgColor }) : []), [px, mode, bgColor]);
  const vinyl = VINYL_LIBRARIES['Oracal 651'];
  const nowPpi = obj.natPx ? ppiOf(obj, obj.natPx.w) : px ? ppiOf(obj, px.natW) : null;
  const suggest = nowPpi ? Math.min(4, Math.max(2, Math.ceil(OK_PPI / Math.max(1, nowPpi)))) : 2;
  useEffect(() => { if (mode === 'enlarge') setFactor(suggest); }, [mode, suggest]);

  const applyClean = () => { if (preview) { onApply({ src: preview.src, natPx: { w: px.w, h: px.h } }, `Background taken off (${Math.round(preview.removed * 100)}% of the picture). Undo with Ctrl+Z.`); } };
  const applyEnlarge = async () => {
    setBusy(true); setErr('');
    try {
      const r = await enlarge(obj.src, factor, sharp);
      onApply({ src: r.src, natPx: { w: r.w, h: r.h } }, `Enlarged to ${r.w} × ${r.h} px (${ppiOf(obj, r.w)} ppi at this size). Undo with Ctrl+Z.`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const askAi = async () => {
    setBusy(true); setErr('');
    try {
      const small = await (async () => { const im = await loadImg(obj.src); const k = Math.min(1, 900 / Math.max(im.naturalWidth, im.naturalHeight)); const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.88); })();
      const r = await api.ai.brandColors({ image: small, swatches: palette.map((c) => [c.hex, `${Math.round(c.share * 100)}%`]), vinyl: vinyl.map((v) => `${v.short} ${v.hex}`) });
      setAiText(r.text);
    } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  const cmyk = (rgb) => { const [r, g, b] = rgb.map((v) => v / 255); const k = 1 - Math.max(r, g, b); if (k >= 1) return [0, 0, 0, 100]; return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k].map((v) => Math.round(v * 100)); };

  return (
    <Modal title="Picture tools" wide onClose={onClose} foot={(
      <>
        <span className="muted small">{err}</span>
        <div className="row">
          <button className="btn" onClick={onClose}>Close</button>
          {mode === 'clean' && <button className="btn btn-primary" disabled={!preview} onClick={applyClean}>Take the background off</button>}
          {mode === 'enlarge' && <button className="btn btn-primary" disabled={busy || !px} onClick={applyEnlarge}>{busy ? 'Enlarging…' : `Enlarge ${factor}×`}</button>}
        </div>
      </>
    )}>
      <div className="seg" style={{ marginBottom: 12 }}>
        {[['clean', 'Clean up logo'], ['enlarge', 'Fix low resolution'], ['colors', 'Brand colours']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{l}</button>)}
      </div>
      {!px && !err && <div className="muted">Reading the picture…</div>}
      {px && mode === 'clean' && (
        <div className="pic-tool">
          <div className="pic-pair">
            <figure><img className="checker" src={obj.src} alt="" /><figcaption>Now</figcaption></figure>
            <figure><img className="checker" src={preview?.src || obj.src} alt="" /><figcaption>After</figcaption></figure>
          </div>
          <label className="mini-field"><span>How much counts as background: {tol}</span><input type="range" min="2" max="60" value={tol} onChange={(e) => setTol(Number(e.target.value))} /></label>
          <label className="check"><input type="checkbox" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} /> Also inside letters and shapes (the holes in O, A, R…)</label>
          <p className="muted small">Takes off the background colour{bgColor ? <> (<span className="swatch-dot" style={{ background: `rgb(${bgColor.join(',')})` }} /> found around the edge)</> : ''} from the edges in, and softens the edge so there's no white fringe. Then use Contour cut or Vectorize as usual.</p>
        </div>
      )}
      {px && mode === 'enlarge' && (
        <div className="pic-tool">
          <p>This picture is <b>{obj.natPx?.w || px.natW} × {obj.natPx?.h || px.natH} px</b>, which is <b className={nowPpi < 100 ? 'bad-text' : ''}>{nowPpi} ppi</b> at the size it's placed ({(obj.w / MM).toFixed(2)}″ wide). About {OK_PPI} ppi looks sharp up close; banners seen from a distance are fine at 60–100.</p>
          <div className="row">
            <label className="mini-field"><span>Enlarge</span><select className="btn" value={factor} onChange={(e) => setFactor(Number(e.target.value))}>{[2, 3, 4].map((f) => <option key={f} value={f}>{f}× → {ppiOf(obj, (obj.natPx?.w || px.natW) * f)} ppi</option>)}</select></label>
            <label className="mini-field"><span>Sharpen: {sharp.toFixed(1)}</span><input type="range" min="0" max="1.5" step="0.1" value={sharp} onChange={(e) => setSharp(Number(e.target.value))} /></label>
          </div>
          <p className="muted small"><b>Honest note:</b> enlarging smooths the jagged pixel steps so edges print clean, but it can't add detail that isn't in the picture. For a logo, <i>Images › Vectorize</i> gives perfectly sharp edges at any size; for a photo, ask the customer for the original.</p>
        </div>
      )}
      {px && mode === 'colors' && (
        <div className="pic-tool">
          <div className="brand-swatches">
            {palette.map((c) => {
              const v = nearest(c.hex, vinyl);
              const [C, M, Y, K] = cmyk(c.rgb);
              return (
                <div key={c.hex} className="brand-swatch">
                  <div className="chip" style={{ background: c.hex }} />
                  <div><b>{c.hex.toUpperCase()}</b> <span className="muted small">{Math.round(c.share * 100)}%</span></div>
                  <div className="muted small">RGB {c.rgb.join(', ')} · CMYK {C}/{M}/{Y}/{K}</div>
                  {v && <div className="small"><span className="swatch-dot" style={{ background: v.hex }} /> Oracal 651 {v.short}{v.delta > 12 ? <span className="muted"> (not a close match)</span> : ''}</div>}
                  <button className="btn ghost small" onClick={() => navigator.clipboard.writeText(c.hex)}>Copy</button>
                </div>
              );
            })}
            {!palette.length && <div className="muted">No colours found (the picture is see-through or a single colour).</div>}
          </div>
          <p className="muted small">Measured from the picture{bgColor ? ', leaving out the background' : ''}. CMYK here is a plain conversion — the printer's profile decides the real ink. Vinyl swatches on screen are close, not exact: check against the swatch book.</p>
          {aiKey && <button className="btn ai-btn" disabled={busy || !palette.length} onClick={askAi}>{busy ? 'Looking…' : '✨ Name them and find the brand colours'}</button>}
          {aiText && <Answer text={aiText} />}
        </div>
      )}
    </Modal>
  );
}

// ---- Sign layout from wording ----

function pickFont(fonts, weight) {
  const by = (re) => fonts.find((f) => re.test(f.name));
  if (weight === 'heavy') return by(/^arial black$/i) || by(/^impact$/i) || by(/^arial bold$/i) || fonts[0];
  if (weight === 'bold') return by(/^arial bold$/i) || by(/^calibri bold$/i) || by(/^arial black$/i) || fonts[0];
  return by(/^arial$/i) || by(/^calibri$/i) || fonts[0];
}

/** One layout (fractions of the page) → Design objects on this page */
export async function buildLayout(layout, page, fonts, { forCut = false } = {}) {
  const objs = [];
  const gid = D.newId();
  if (!forCut && layout.background && layout.background.toLowerCase() !== '#ffffff') {
    objs.push({ ...D.shapeFromPaths(rectangle(page.w, page.h), { x: 0, y: 0, name: 'Background', fill: { type: 'solid', color: layout.background } }), groupId: gid });
  }
  for (const s of layout.shapes || []) {
    const w = s.w * page.w, h = s.h * page.h, x = s.x * page.w, y = s.y * page.h;
    if (w < 1 || h < 1) continue;
    const r = (s.radius || 0) * page.h;
    let paths;
    if (s.kind === 'ellipse') paths = ellipse(w, h);
    else if (s.kind === 'border') {
      const t = Math.max(3, Math.min(w, h) * 0.035);
      paths = [...rectangle(w, h, r), ...rectangle(w - 2 * t, h - 2 * t, Math.max(0, r - t)).map((p) => p.map((q) => ({ x: q.x + t, y: q.y + t })))];
    } else paths = rectangle(w, h, r);
    paths = paths.map((p) => p.map((q) => ({ x: q.x + x, y: q.y + y })));
    objs.push({ ...D.shapeFromPaths(paths, { name: s.kind === 'border' ? 'Border' : 'Panel', fill: { type: 'solid', color: s.color }, fillRule: 'evenodd' }), groupId: gid });
  }
  for (const l of layout.lines || []) {
    const f = pickFont(fonts, l.weight);
    if (!f) break;
    let size = l.height * page.h;
    let o = await makeText({ x: 0, y: 0, text: l.text, font: f.file, fontName: f.name, sizeMm: size, align: 'center', fill: { type: 'solid', color: l.color } });
    const maxW = (l.maxWidth || 0.88) * page.w;
    if (o.w > maxW) { size *= maxW / o.w; o = await makeText({ x: 0, y: 0, text: l.text, font: f.file, fontName: f.name, sizeMm: size, align: 'center', fill: { type: 'solid', color: l.color } }); }
    objs.push({ ...o, groupId: gid, x: l.cx * page.w - o.w / 2, y: l.cy * page.h - o.h / 2 });
  }
  return objs;
}

export function SignLayoutDialog({ page, fonts, onUse, onClose }) {
  const [wording, setWording] = useState('');
  const [use, setUse] = useState('');
  const [colors, setColors] = useState('');
  const [forCut, setForCut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [opts, setOpts] = useState([]); // [{ layout, objs, svg }]
  const [hasKey, setHasKey] = useState(null);
  useEffect(() => { api.ai.state().then((s) => setHasKey(!!s.hasKey)).catch(() => setHasKey(false)); }, []);
  const wIn = +(page.w / MM).toFixed(2), hIn = +(page.h / MM).toFixed(2);
  const go = async () => {
    setBusy(true); setErr(''); setOpts([]);
    try {
      const layouts = await api.ai.signLayout({ wording, wIn, hIn, use, colors, forCut });
      const built = [];
      for (const l of layouts) {
        const objs = await buildLayout(l, page, fonts, { forCut });
        const svg = toSvg({ page: { ...page, color: forCut ? page.color : '#ffffff' }, objects: objs });
        built.push({ layout: l, objs, svg: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
      }
      setOpts(built);
    } catch (e) { setErr(clean(e.message)); }
    setBusy(false);
  };
  return (
    <Modal title="Sign layout from wording" wide onClose={onClose} foot={<><span className="muted small">{err}</span><button className="btn" onClick={onClose}>Close</button></>}>
      {hasKey === false ? <p className="muted">This uses the AI helper — add your Anthropic key in Settings › AI assistant first.</p> : (
        <>
          <p className="muted small">For this {wIn}″ × {hIn}″ page. Type the wording the customer wants; you get three layouts to pick from, made of ordinary text and shapes you can change.</p>
          <textarea className="btn sign-words" rows={4} value={wording} placeholder={'GRAND OPENING\nJoe\'s Pizza\nSat. June 21 · 11 am – 9 pm\n555-0142 · joespizza.com'} onChange={(e) => setWording(e.target.value)} />
          <div className="ai-form" style={{ marginTop: 8 }}>
            <label className="mini-field"><span>What it's for (optional)</span><input className="btn" value={use} placeholder="e.g. yard sign on a busy road" onChange={(e) => setUse(e.target.value)} /></label>
            <label className="mini-field"><span>Colours (optional)</span><input className="btn" value={colors} placeholder="e.g. red and black, their logo is navy" onChange={(e) => setColors(e.target.value)} /></label>
          </div>
          <label className="check" style={{ marginTop: 6 }}><input type="checkbox" checked={forCut} onChange={(e) => setForCut(e.target.checked)} /> Cut from vinyl (solid colours, no small text)</label>
          <div className="row" style={{ marginTop: 10 }}><button className="btn btn-primary" disabled={busy || !wording.trim() || !fonts.length} onClick={go}>{busy ? 'Designing…' : opts.length ? '✨ Three more' : '✨ Make layouts'}</button>{!fonts.length && <span className="muted small">No fonts found on this PC.</span>}</div>
          {opts.length > 0 && (
            <div className="sign-opts">
              {opts.map((o, i) => (
                <div key={i} className="sign-opt">
                  <img src={o.svg} alt="" style={{ aspectRatio: `${page.w} / ${page.h}`, background: forCut ? page.color : '#fff' }} />
                  <div className="row" style={{ justifyContent: 'space-between' }}><b>{o.layout.name}</b><button className="btn btn-primary small" onClick={() => onUse(o.objs, o.layout)}>Use this</button></div>
                </div>
              ))}
            </div>
          )}
          <p className="muted small">Check the spelling of names, numbers and addresses before it's made — the AI is told to keep your wording exactly, but read it anyway.</p>
        </>
      )}
    </Modal>
  );
}
