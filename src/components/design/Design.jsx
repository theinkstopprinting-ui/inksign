// Design: InkSign's layout and design workspace, laid out like VinylMaster DSR: the same menus (File,
// Edit, View, Layout, Arrange, Objects, Effects, Images, Text, Curves, Colors, Tools, Window, Help), a
// main icon toolbar, a page / selection bar, design tabs, a two-column toolbox on the left, the color
// palette down the right edge and view switches along the bottom. Opens and edits PDF, AI, EPS, SVG, DXF and pictures;
// prints (HP Latex direct, Xerox, Flexi hot folder), cuts, and does print & cut with marks.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import * as D from '../../lib/doc.js';
import * as FX from '../../lib/docEffects.js';
import { toScene, toSvg, cutGroups, cropScene } from '../../lib/docExport.js';
import PrintWindow from '../PrintWindow.jsx';
import { pdfToObjects, asGroup } from '../../lib/pdfObjects.js';
import { placePdfPage } from '../../lib/pdfPlace.js';
import { makeText, retext, toOutlines, changeCase, serialText } from '../../lib/docText.js';
import { qrPaths, code128Paths } from '../../lib/barcode.js';
import { importSvg } from '../../lib/importSvg.js';
import { importDxf } from '../../lib/importVector.js';
import { analyzeImage } from '../../lib/image.js';
import { makeMask, traceToPaths } from '../../lib/trace.js';
import { offsetPaths } from '../../lib/offset.js';
import { simplify, ENVELOPES } from '../../lib/design.js';
import { SHAPES } from '../../lib/shapes.js';
import { nest } from '../../lib/nest.js';
import Canvas from './Canvas.jsx';
import { PageProps, ObjectProps, FillStroke, ObjectList, SIGN_SWATCHES, PAGE_PRESETS, MM, setUnits } from './Panels.jsx';
import Icon from './icons.jsx';
import ContourPanel from './ContourPanel.jsx';
import { VINYL_LIBRARIES } from '../../lib/vinylColors.js';
import { SYMBOLS, LAYOUTS } from '../../lib/symbols.js';
import AlignTest from './AlignTest.jsx';
import { TEMPLATES, templateSetup } from '../../lib/templates.js';
import { preflightDoc } from '../../lib/docPreflight.js';
import { PictureTools, SignLayoutDialog } from './AiDesign.jsx';
import { parseList, fillText, fieldsIn } from '../../lib/nameList.js';
import * as PG from '../../lib/pages.js';
import { ParamDialog, PrintCutDialog, JobInfo, Modal } from './Dialogs.jsx';
import CutWindow from '../CutWindow.jsx';
import ProofButton from '../ProofButton.jsx';
import { imageToCmyk, printerProfile, softProof } from '../../lib/color.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const api = window.inksign;
const SW_KEY = 'inksign.dz.swatches';
const OPT_KEY = 'inksign.dz.view';
const loadJson = (k, d) => { try { return JSON.parse(window.localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const saveJson = (k, v) => { try { window.localStorage.setItem(k, JSON.stringify(v)); } catch { /* not saved */ } };

// more vinyl / print colors for the palette down the right edge (after the sign colors)
const MORE_SWATCHES = [
  ['#ed1c24', 'Process red'], ['#8b0000', 'Burgundy'], ['#f7941d', 'Light orange'], ['#fdb913', 'Golden yellow'], ['#fff9ae', 'Cream'], ['#c4d600', 'Lime tree'],
  ['#009b77', 'Teal'], ['#40e0d0', 'Turquoise'], ['#00ffff', 'Cyan'], ['#6cace4', 'Ice blue'], ['#1b3f94', 'Royal blue'], ['#2e1a47', 'Deep violet'],
  ['#9b59b6', 'Lavender'], ['#ff00ff', 'Magenta'], ['#f8a3bc', 'Soft pink'], ['#c68642', 'Tan'], ['#4a2c17', 'Dark brown'], ['#f5f5dc', 'Beige'],
  ['#808080', 'Middle gray'], ['#2b2b2b', 'Charcoal'],
];
const UNITS = { in: { k: 25.4, dp: 3, step: 0.125, mark: '″' }, mm: { k: 1, dp: 1, step: 1, mark: ' mm' }, cm: { k: 10, dp: 2, step: 0.1, mark: ' cm' } };
const SHORTCUTS = [
  ['Ctrl+N / O / S', 'New, open, save'], ['Ctrl+I', 'Import artwork'], ['Ctrl+P', 'RIP and Print'], ['Ctrl+L', 'Send to be Cut'],
  ['Ctrl+Z / Y', 'Undo, redo'], ['Ctrl+X / C / V', 'Cut, copy, paste'], ['Ctrl+D', 'Duplicate'], ['Del', 'Delete'], ['Ctrl+A', 'Select all'],
  ['Ctrl+G / Shift+G', 'Group, ungroup'], ['Ctrl+K / Shift+K', 'Compound, break apart'], ['Ctrl+W', 'Weld'], ['Ctrl+Q', 'Convert text to curves'],
  ['Ctrl+E', 'Center on the page'], ['Ctrl+M', 'Mirror'], ['Ctrl+] / [', 'Forward, backward (Shift: front, back)'],
  ['Ctrl+0 / 1 / 2', 'Fit page, actual size, zoom to selection'], ['Ctrl+= / -', 'Zoom in, out'], ['Ctrl+Shift+W', 'Wireframe'],
  ['Arrows', 'Nudge (Shift: 10 × as far)'], ['V N T R E L P I Z H', 'Select, nodes, text, rectangle, ellipse, line, pen, eyedropper, zoom, pan'],
  ['Space', 'Hold to pan'], ['Enter', 'Edit the selected text'], ['Esc', 'Select nothing'],
];

const TOOLS = [
  ['select', 'select', 'Select (V) — click, drag, Shift-click to add; Ctrl-drag copies'],
  ['node', 'node', 'Edit nodes (N)'],
  ['text', 'text', 'Text (T) — click where the text goes'],
  ['rect', 'rect', 'Rectangle (R) — Shift for a square, Alt from the center'],
  ['ellipse', 'ellipse', 'Ellipse (E) — Shift for a circle'],
  ['shape', 'star', 'Shapes — star, polygon, arrow, heart…'],
  ['line', 'line', 'Line (L) — Shift keeps it straight'],
  ['pen', 'pen', 'Pen / Bézier (P)'],
  ['eyedropper', 'eyedropper', 'Eyedropper (I) — copy a shape\'s colors to the selection'],
  ['zoom', 'zoom', 'Zoom (Z) — click to zoom in, Alt-click out, drag a box'],
  ['pan', 'pan', 'Pan (H) — or hold Space'],
];
const KEY_TOOLS = { v: 'select', n: 'node', t: 'text', r: 'rect', e: 'ellipse', l: 'line', p: 'pen', i: 'eyedropper', z: 'zoom', h: 'pan' };

function imageToDataUrl(img) {
  if (!img) return null;
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d');
  if (img.bitmap) ctx.drawImage(img.bitmap, 0, 0);
  else if (img.data) {
    const n = img.width * img.height;
    const out = new Uint8ClampedArray(n * 4);
    const src = img.data;
    if (img.kind === 3 || src.length === n * 4) out.set(src);
    else if (img.kind === 2 || src.length === n * 3) for (let i = 0; i < n; i++) { out[i * 4] = src[i * 3]; out[i * 4 + 1] = src[i * 3 + 1]; out[i * 4 + 2] = src[i * 3 + 2]; out[i * 4 + 3] = 255; }
    else if (img.kind === 1) {
      const rowBytes = Math.ceil(img.width / 8);
      for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
        const bit = (src[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const v = bit ? 255 : 0, i = y * img.width + x;
        out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255;
      }
    } else return null;
    ctx.putImageData(new ImageData(out, img.width, img.height), 0, 0);
  } else return null;
  return c.toDataURL('image/png');
}
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

export default function Design({ devices, jobs = [], active, onJobsSent, incoming, go, onDevicesChanged }) {
  const [doc, setDoc] = useState(() => D.newDoc({ widthIn: 24, heightIn: 12 }));
  const [sel, setSel] = useState([]);
  const [tool, setTool] = useState('select');
  const [shapeKind, setShapeKind] = useState('star');
  const [view, setView] = useState({ z: 2, vx: 60, vy: 60 });
  const [opts, setOpts] = useState(() => ({ showGrid: false, gridIn: 0.25, snapGrid: false, snapGuides: true, snapObjects: true, wire: false, newFill: { type: 'solid', color: '#000000' }, newStroke: { color: null, width: 0 }, ...loadJson(OPT_KEY, {}) }));
  const [tab, setTab] = useState('props');
  const [fonts, setFonts] = useState([]);
  const [swatches, setSwatches] = useState(() => loadJson(SW_KEY, []));
  const [menu, setMenu] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [msg, setMsg] = useState('');
  const [cursor, setCursor] = useState(null);
  const [textEdit, setTextEdit] = useState(null); // { id?: string, x, y, text }
  const [ghost, setGhost] = useState(null); // contour preview drawn on the page
  const [palette, setPalette] = useState(() => loadJson('inksign.dz.palette', 'sign'));
  const traceCache = useRef(new Map());
  const [filePath, setFilePath] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [welcome, setWelcome] = useState(true);
  const [newSize, setNewSize] = useState({ w: 24, h: 12 });
  const canvas = useRef(null);
  const hist = useRef(D.history(120));
  const docRef = useRef(doc);
  docRef.current = doc;
  const gesture = useRef(false);
  const lastKey = useRef({ key: null, t: 0 });
  const clip = useRef(null);
  const [, force] = useState(0);
  // design tabs: the one on screen lives in the state above; the others wait in `parked`
  const [tabs, setTabs] = useState([{ id: 1 }]);
  const [tabId, setTabId] = useState(1);
  const tabSeq = useRef(1);
  const parked = useRef(new Map());
  const st = useRef({});
  st.current = { tabId, filePath, dirty, view, sel, tabs };
  const unit = UNITS[opts.units] ? opts.units : 'in';
  const U = UNITS[unit];
  setUnits(unit); // the side panels, rulers and dialogs read this
  const len = (mm) => `${+(mm / U.k).toFixed(unit === 'in' ? 2 : U.dp)}${U.mark}`;

  useEffect(() => saveJson(OPT_KEY, { showGrid: opts.showGrid, gridIn: opts.gridIn, snapGrid: opts.snapGrid, snapGuides: opts.snapGuides, snapObjects: opts.snapObjects, showPage: opts.showPage, units: opts.units, nudgeIn: opts.nudgeIn }), [opts]);
  useEffect(() => saveJson(SW_KEY, swatches), [swatches]);
  useEffect(() => {
    api.fonts.list().then((f) => setFonts(f || [])).catch(() => setFonts([]));
  }, []);
  const defaultFont = useMemo(() => fonts.find((x) => /^arial black$/i.test(x.name)) || fonts.find((x) => /^arial bold$/i.test(x.name)) || fonts.find((x) => /^arial$/i.test(x.name)) || fonts[0], [fonts]);
  // the first time the Design page is shown, fit the page in the window
  const fitted = useRef(false);
  useEffect(() => { if (active && !fitted.current) { fitted.current = true; setTimeout(() => canvas.current?.fit(), 60); } }, [active]);
  const flash = (t) => { setMsg(t); if (t) setTimeout(() => setMsg((m) => (m === t ? '' : m)), 6000); };

  // ---- history & changes ----
  const begin = useCallback(() => { if (!gesture.current) { hist.current.push(docRef.current); gesture.current = true; } }, []);
  const commit = useCallback(() => { gesture.current = false; setDirty(true); force((n) => n + 1); }, []);
  const live = useCallback((d) => { docRef.current = d; setDoc(d); }, []);
  /** apply(fn, coalesceKey): one undo step; repeated calls with the same key within 1.5 s share it */
  // A design the customer approved is locked: the first change asks before going ahead
  const lockOk = () => {
    const a = docRef.current.approved;
    if (!a || !a.locked) return true;
    if (!window.confirm(`The customer approved this design${a.by ? ` (${a.by})` : ''} on ${new Date(a.at).toLocaleDateString()}. Change it anyway? It will no longer match the approved proof.`)) return false;
    docRef.current = { ...docRef.current, approved: { ...a, locked: false } };
    return true;
  };
  const apply = useCallback((fn, key) => {
    if (!lockOk()) return;
    const now = Date.now();
    const same = key && lastKey.current.key === key && now - lastKey.current.t < 1500;
    if (!same) hist.current.push(docRef.current);
    lastKey.current = { key, t: now };
    const next = fn(docRef.current);
    if (next && next !== docRef.current) { docRef.current = next; setDoc(next); setDirty(true); force((n) => n + 1); }
  }, []);
  /** run an effect that returns { doc, ids } */
  const fx = (fn) => {
    if (!lockOk()) return null;
    try {
      hist.current.push(docRef.current);
      const r = fn(docRef.current);
      docRef.current = r.doc; setDoc(r.doc); setSel(r.ids || []); setDirty(true); force((n) => n + 1);
      return r;
    } catch (e) { hist.current.undo(docRef.current); flash(e.message); return null; }
  };
  const undo = () => { const p = hist.current.undo(docRef.current); if (p) { live(p); setSel((s) => s.filter((id) => p.objects.some((o) => o.id === id))); force((n) => n + 1); } };
  const redo = () => { const p = hist.current.redo(docRef.current); if (p) { live(p); force((n) => n + 1); } };

  // ---- design tabs ----
  const blank = () => D.newDoc({ widthIn: docRef.current.page.w / MM, heightIn: docRef.current.page.h / MM });
  const isEmpty = () => !docRef.current.objects.length && !st.current.dirty;
  const show = (id, s) => {
    hist.current = s.hist || D.history(120);
    live(s.doc); setSel(s.sel || []); setFilePath(s.filePath || null); setDirty(!!s.dirty); setTabId(id); setTextEdit(null);
    if (s.view) setView(s.view); else setTimeout(() => canvas.current?.fit(), 30);
    force((n) => n + 1);
  };
  const park = () => { const c = st.current; parked.current.set(c.tabId, { doc: docRef.current, filePath: c.filePath, dirty: c.dirty, hist: hist.current, view: c.view, sel: c.sel }); };
  const addTab = (d, path = null, isDirty = false) => {
    park();
    const id = ++tabSeq.current;
    setTabs((t) => [...t, { id }]);
    show(id, { doc: d, filePath: path, dirty: isDirty });
  };
  const switchTab = (id) => {
    if (id === st.current.tabId || !parked.current.has(id)) return;
    park();
    const s = parked.current.get(id);
    parked.current.delete(id);
    show(id, s);
  };
  const closeTab = (id) => {
    const cur = id === st.current.tabId;
    const s = cur ? { dirty: st.current.dirty, doc: docRef.current } : parked.current.get(id);
    if (!s) return;
    if (s.dirty && !window.confirm(`Close “${s.doc.name}” without saving it?`)) return;
    const list = st.current.tabs;
    if (list.length === 1) { show(id, { doc: blank() }); setWelcome(true); return; }
    const i = list.findIndex((t) => t.id === id);
    setTabs(list.filter((t) => t.id !== id));
    if (cur) { const n = list[i + 1] || list[i - 1]; const ns = parked.current.get(n.id); parked.current.delete(n.id); show(n.id, ns); } else parked.current.delete(id);
  };

  const selObjs = useMemo(() => doc.objects.filter((o) => sel.includes(o.id)), [doc, sel]);
  const stats = useMemo(() => D.jobStats(doc), [doc]);
  const needSel = (n = 1) => { if (selObjs.length < n) { flash(n > 1 ? `Select ${n} or more objects first` : 'Select something first'); return false; } return true; };

  // ---- text ----
  const onText = async (o, patch) => {
    try {
      const n = await retext(o, patch);
      apply((d) => ({ ...d, objects: d.objects.map((x) => (x.id === o.id ? n : x)) }));
    } catch (e) { flash(`Font problem: ${e.message}`); }
  };
  const createText = async (pt, text) => {
    if (!defaultFont) { flash('No fonts found on this PC'); return; }
    try {
      const o = await makeText({ x: pt.x, y: pt.y, text, font: (opts.lastFont || defaultFont).file, fontName: (opts.lastFont || defaultFont).name, sizeMm: opts.lastSize || 25.4, fill: { ...opts.newFill, type: opts.newFill.type === 'none' ? 'solid' : opts.newFill.type, color: opts.newFill.color || '#000000' } });
      apply((d) => ({ ...d, objects: [...d.objects, o] }));
      setSel([o.id]);
      setTab('props');
    } catch (e) { flash(`Font problem: ${e.message}`); }
  };
  const commitTextEdit = async () => {
    const t = textEdit;
    setTextEdit(null);
    if (!t) return;
    if (t.id) { const o = docRef.current.objects.find((x) => x.id === t.id); if (o && t.text !== o.text) await onText(o, { text: t.text }); return; }
    if (t.text.trim()) await createText({ x: t.x, y: t.y }, t.text);
    setTool('select');
  };
  const toOutlinesIds = (ids) => apply((d) => ({ ...d, objects: d.objects.map((o) => (ids.includes(o.id) && o.type === 'text' ? toOutlines(o) : o)) }));

  // ---- import ----
  const addImported = (objs, name, { center = true, keepPlace = false } = {}) => {
    if (!objs.length) return;
    let list = asGroup(objs).map((o) => ({ ...o, name: o.name === 'Shape' || o.name === 'Line' ? `${name}` : o.name }));
    const b = D.selBounds(list);
    if (!keepPlace && center && b) {
      const d = docRef.current;
      // too big for the page? bring it down to fit
      const k = Math.min(1, (d.page.w * 0.95) / b.w, (d.page.h * 0.95) / b.h);
      const tmp = { ...d, objects: list };
      let moved = k < 1 ? D.scaleSel(tmp, list.map((o) => o.id), k, k, { x: b.minX, y: b.minY }) : tmp;
      const nb = D.selBounds(moved.objects);
      moved = D.move(moved, list.map((o) => o.id), (d.page.w - nb.w) / 2 - nb.minX, (d.page.h - nb.h) / 2 - nb.minY);
      list = moved.objects;
      if (k < 1) flash(`${name} was bigger than the page — scaled to ${Math.round(k * 100)}%. Change the size in Properties.`);
    }
    apply((d) => ({ ...d, objects: [...d.objects, ...list] }));
    setSel(list.map((o) => o.id));
  };
  // PDF / AI / EPS come in placed as-is (they print exactly as the file); "Edit PDF as shapes" opens them
  // as editable shapes. Cut lines in the file (CutContour) also come in as cut lines on top.
  const importPdfFile = async (f, page = 1) => {
    const bytes = b64ToBytes(f.base64);
    const pl = await placePdfPage(pdfjs, bytes, f.base64, { page, name: f.name });
    let cuts = [];
    try { cuts = (await pdfToObjects(pdfjs, bytes, { page })).objects.filter((o) => o.cut); } catch { /* no readable cut lines */ }
    const notes = [...(f.notes || [])];
    if (pl.pages > 1 && page === 1) notes.push(`${pl.pages} pages — opened page 1 (File › Import page…)`);
    if (cuts.length) notes.push(`${cuts.length} cut line${cuts.length > 1 ? 's' : ''} from the file`);
    return { objs: [pl.object, ...cuts], notes, pageSize: pl.page, pages: pl.pages };
  };
  // A placed PDF → editable shapes, in the same place and size (patterns, see-through effects and
  // dashed lines may not come across exactly — the placed PDF is what prints true)
  const editPdfAsShapes = async (o) => {
    if (!o || !o.pdf) return;
    if (o.flipX || o.flipY) { flash('Turn off the flip first, then open it as shapes'); return; }
    setBusy('Opening the PDF as shapes…');
    try {
      const r = await pdfToObjects(pdfjs, b64ToBytes(o.pdf.base64), { page: o.pdf.page || 1, imageToDataUrl });
      const objs = r.objects.filter((x) => !(x.fill?.color === '#ffffff' && !x.stroke?.color && x.w > r.page.w * 0.98 && x.h > r.page.h * 0.98));
      if (!objs.length) throw new Error('Nothing on that page could be read as shapes');
      let list = asGroup(objs);
      const ids = list.map((x) => x.id);
      let tmp = { ...docRef.current, objects: list };
      tmp = D.scaleSel(tmp, ids, o.w / o.bw, o.h / o.bh, { x: 0, y: 0 });
      tmp = D.move(tmp, ids, o.x, o.y);
      if (o.rot) tmp = D.rotateSel(tmp, ids, o.rot, { x: o.x + o.w / 2, y: o.y + o.h / 2 });
      list = tmp.objects;
      apply((d) => { const all = [...d.objects]; const i = all.findIndex((x) => x.id === o.id); all.splice(i < 0 ? all.length : i, i < 0 ? 0 : 1, ...list); return { ...d, objects: all }; });
      setSel(ids);
      flash('Opened as shapes — check patterns, see-through effects and dashed lines; Undo puts the exact PDF back');
    } catch (e) { flash(e.message); }
    setBusy('');
  };
  const importFiles = async (files, { asNewDoc = false } = {}) => {
    setBusy('Opening artwork…');
    try {
      for (const f of files) {
        try {
          if (f.error) throw new Error(f.error);
          if (f.ext === 'svg') {
            const r = importSvg(f.text);
            const objs = [];
            let run = null;
            r.paths.forEach((p, i) => {
              const c = r.colors[i] && r.colors[i] !== 'none' ? r.colors[i] : '#000000';
              if (run && run.color === c) run.paths.push(p); else { run = { color: c, paths: [p] }; objs.push(run); }
            });
            addImported(objs.map((g) => D.shapeFromPaths(g.paths, { name: f.name, fill: { type: 'solid', color: g.color }, cut: /^#?(ff00ff|ec008c)$/i.test(g.color.replace('#', '')) })).map((o) => (o.cut ? { ...o, fill: { type: 'none' }, stroke: { color: D.CUT_COLOR, width: 0 } } : o)), f.name);
          } else if (f.ext === 'dxf') {
            const r = importDxf(f.text);
            addImported([D.shapeFromPaths(r.paths, { name: f.name, fill: { type: 'none' }, stroke: { color: '#000000', width: 0.35 } })], f.name);
            if (r.assumedInches) flash(`${f.name}: the DXF has no units — read as inches`);
          } else if (f.dataUrl) {
            const a = await analyzeImage(f.dataUrl, 64);
            const ppi = 150;
            const o = D.imageObject({ src: f.dataUrl, natW: (a.pxW / ppi) * MM, natH: (a.pxH / ppi) * MM, name: f.name });
            o.natPx = { w: a.pxW, h: a.pxH };
            addImported([o], f.name);
          } else if (f.base64) {
            const r = await importPdfFile(f);
            if (asNewDoc && files.length === 1) {
              const nd = { ...D.newDoc({ name: f.name }), page: { w: r.pageSize.w, h: r.pageSize.h, color: '#ffffff' } };
              const objs = asGroup(r.objs);
              if (isEmpty()) { hist.current = D.history(120); live({ ...nd, objects: objs }); setFilePath(null); } else addTab({ ...nd, objects: objs });
              setSel(objs.map((o) => o.id)); setDirty(true); setWelcome(false);
              setTimeout(() => canvas.current?.fit(), 30);
            } else addImported(r.objs, f.name, { center: true });
            if (r.notes.length) flash(`${f.name}: ${r.notes.join(' · ')}`);
            // missing fonts: not embedded and not on this PC → they came in as a stand-in font
            let missing = [];
            try { missing = (await api.design.checkFonts(f.base64, f.ext)).filter((x) => !x.embedded && !x.installed); } catch { /* can't read its fonts */ }
            if (missing.length) setDialog({ kind: 'fonts', file: f.name, list: missing, pages: r.pages > 1 ? { file: f, pages: r.pages } : null });
            else if (r.pages > 1) setDialog({ kind: 'pdfpages', file: f, pages: r.pages });
          }
        } catch (e) { flash(`${f.name}: ${e.message}`); }
      }
    } finally { setBusy(''); }
  };
  const doImport = async (asNewDoc = false) => {
    const files = await api.design.openArt(true);
    if (files && files.length) await importFiles(files, { asNewDoc });
  };

  // ---- files ----
  // a new or opened design gets its own tab, so nothing on screen is ever thrown away
  const newDoc = () => { if (!isEmpty()) addTab(blank()); setWelcome(true); };
  const save = async () => {
    const p = await api.files.saveJob(doc.name, { kind: 'inksign-design', version: 1, doc: PG.syncPages(docRef.current) });
    if (p) { setFilePath(p); setDirty(false); flash(`Saved ${p}`); }
  };
  const open = async () => {
    const r = await api.files.openJob();
    if (!r) return;
    if (r.data?.kind !== 'inksign-design' || !r.data.doc) { flash('That .inksign file is a Cut Studio job — open it in Vinyl (Cut Studio).'); return; }
    if (isEmpty()) { hist.current = D.history(120); live(r.data.doc); setSel([]); setFilePath(r.path); setDirty(false); } else addTab(r.data.doc, r.path);
    setWelcome(false);
    setTimeout(() => canvas.current?.fit(), 30);
  };
  const exportAs = async (fmt) => {
    try {
      const many = fmt === 'pdf' && PG.pageCount(doc) > 1;
      const p = fmt === 'svg' ? await api.design.exportFile('svg', null, doc.name, toSvg(doc)) : await api.design.exportFile(fmt, many ? pageScenes() : toScene(doc), doc.name);
      if (p) flash(`Exported ${p}`);
    } catch (e) { flash(e.message); }
  };

  // ---- clipboard ----
  const copy = () => { if (!selObjs.length) return; clip.current = JSON.parse(JSON.stringify(selObjs)); };
  const paste = () => {
    if (!clip.current) return;
    const gmap = new Map();
    const objs = clip.current.map((o) => {
      let groupId = o.groupId;
      if (groupId) { if (!gmap.has(groupId)) gmap.set(groupId, D.newId()); groupId = gmap.get(groupId); }
      return { ...o, id: D.newId(), x: o.x + 6.35, y: o.y + 6.35, groupId };
    });
    clip.current = objs.map((o) => ({ ...o }));
    apply((d) => ({ ...d, objects: [...d.objects, ...objs] }));
    setSel(objs.map((o) => o.id));
  };
  const del = () => { if (!sel.length) return; apply((d) => D.remove(d, sel)); setSel([]); };
  const dup = () => { if (!needSel()) return; const r = D.duplicate(docRef.current, sel); hist.current.push(docRef.current); live(r.doc); setSel(r.ids); setDirty(true); };

  // ---- color from swatches ----
  const setFillColor = (c, vinyl) => {
    if (vinyl && selObjs.length) { apply((d) => D.update(d, sel, (o) => (o.type === 'image' ? {} : { fill: { type: 'solid', color: c, vinyl }, cut: false }))); flash(vinyl); return; }
    if (!selObjs.length) { setOpts((o) => ({ ...o, newFill: c ? { type: 'solid', color: c, ...(vinyl ? { vinyl } : {}) } : { type: 'none' } })); flash(c ? `New shapes will use ${vinyl || 'this fill'}` : 'New shapes will have no fill'); return; }
    apply((d) => D.update(d, sel, (o) => (o.type === 'image' ? {} : { fill: c ? { type: 'solid', color: c } : { type: 'none' }, cut: false })));
  };
  const setStrokeColor = (c) => {
    if (!selObjs.length) { setOpts((o) => ({ ...o, newStroke: c ? { color: c, width: 0.5 } : { color: null, width: 0 } })); return; }
    apply((d) => D.update(d, sel, (o) => (o.type === 'image' ? {} : { stroke: c ? { color: c, width: o.stroke?.width > 0 ? o.stroke.width : 0.5 } : { color: null, width: 0 } })));
  };
  const makeCut = () => { if (!needSel()) return; apply((d) => D.update(d, sel, (o) => (o.type === 'image' ? {} : { cut: true, prevFill: o.fill, fill: { type: 'none' }, stroke: { color: D.CUT_COLOR, width: 0 } }))); };
  const pickFrom = (src) => {
    if (!selObjs.length) { setOpts((o) => ({ ...o, newFill: src.fill, newStroke: src.stroke })); flash('Picked — new shapes will use these colors'); return; }
    apply((d) => D.update(d, sel, (o) => (o.type === 'image' ? {} : { fill: src.fill, stroke: src.stroke, cut: src.cut })));
  };

  // ---- picture tracing ----
  const tracePlaced = async (o, { mode, threshold }) => {
    const a = await analyzeImage(o.src, 1200);
    const mask = makeMask(a.data, a.w, a.h, { mode, threshold, tolerance: 40 });
    return traceToPaths(mask, a.w, a.h, { widthMm: o.bw, minAreaPx: 30 }).map((p) => p.map((q) => D.placePoint(o, q)));
  };
  const traceImage = async (o, { mode, threshold, offsetMm, asCut }) => {
    const placed = await tracePlaced(o, { mode, threshold });
    if (!placed.length) throw new Error('Nothing found — try another setting');
    if (asCut) {
      const out = offsetPaths(placed, Math.max(0.01, offsetMm), { outerOnly: true, corners: 'round' });
      return D.shapeFromPaths(out, { name: 'CutContour', fill: { type: 'none' }, stroke: { color: D.CUT_COLOR, width: 0 }, cut: true });
    }
    return D.shapeFromPaths(placed, { name: `${o.name} (traced)`, fill: { type: 'solid', color: '#000000' }, fillRule: 'evenodd' });
  };

  // ---- artwork handed over from the Orders page: opens in its own design tab, linked to the order ----
  const lastIncoming = useRef(0);
  useEffect(() => {
    if (!incoming || incoming.target !== 'design' || incoming.seq === lastIncoming.current) return;
    lastIncoming.current = incoming.seq;
    const files = (incoming.files || []).map((f) => {
      if (f.ext === 'svg' || f.ext === 'dxf') return { name: f.name, ext: f.ext, text: f.text };
      if (f.ext === 'png' || f.ext === 'jpg' || f.ext === 'jpeg') return { name: f.name, ext: f.ext, dataUrl: `data:image/${f.ext === 'png' ? 'png' : 'jpeg'};base64,${f.base64}` };
      if (f.ext === 'pdf' || f.ext === 'ai' || f.ext === 'eps') return { name: f.name, ext: f.ext, base64: f.base64 };
      return { name: f.name, error: `${f.name}: this kind of file can't be opened here` };
    });
    const d = { ...blank(), name: incoming.name || 'Order', order: incoming.inkflow ? { ...incoming.inkflow, label: incoming.label } : undefined };
    if (d.order && loadJson('inksign.dz.autoTimer', true) && !(timers.running || []).some((r) => r.orderId === d.order.orderId)) startTimer('Design / layout', d.order);
    if (isEmpty()) { hist.current = D.history(120); live(d); setFilePath(null); setSel([]); } else addTab(d);
    setWelcome(false);
    importFiles(files).then(() => { setDirty(true); setTimeout(() => canvas.current?.fit(), 60); flash(`${incoming.label ? `Order ${incoming.label}: ` : ''}artwork opened — ${incoming.want === 'printcut' ? 'use Print & Cut when it is laid out' : incoming.want === 'studio' ? 'use Cut when it is laid out' : 'use Print when it is laid out'}`); });
  }, [incoming]);

  // ---- proof approval from InkFlow: shown in the status bar; an approved design is locked ----
  const [approval, setApproval] = useState(null);
  useEffect(() => {
    const ord = doc.order;
    setApproval(null);
    if (!ord?.orderId) return undefined;
    let stop = false;
    const check = async () => {
      try {
        const list = await api.inkflow.orders(ord.orderId);
        const o = (list || []).find((x) => x.id === ord.orderId);
        if (stop || !o) return;
        const a = o.approval || null;
        setApproval(a);
        // an approval newer than the proof sent from here → lock this version
        const sent = docRef.current.proofSent;
        if (a && a.status === 'approved' && sent && a.respondedAt && new Date(a.respondedAt).getTime() >= sent.at && !docRef.current.approved) {
          docRef.current = { ...docRef.current, approved: { at: new Date(a.respondedAt).getTime(), by: a.signer || '', sig: sent.sig, locked: true } };
          setDoc(docRef.current); setDirty(true);
          flash(`Order ${ord.label}: the customer approved the proof${a.signer ? ` (${a.signer})` : ''} — the design is locked`);
        }
        if (a && a.status === 'revisions_requested' && sent && a.respondedAt && new Date(a.respondedAt).getTime() >= sent.at) flash(`Order ${ord.label}: the customer asked for changes${a.notes ? ` — “${a.notes.slice(0, 120)}”` : ''}`);
      } catch { /* InkFlow offline */ }
    };
    check();
    const t = setInterval(check, 120000);
    return () => { stop = true; clearInterval(t); };
  }, [doc.order?.orderId, tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  const changedSinceApproval = doc.approved && doc.approved.sig !== designSig(doc);

  // ---- labor timer for the order this design belongs to (shows in the status bar) ----
  const [timers, setTimers] = useState({ running: [] });
  const loadTimers = useCallback(() => api.timers.list().then(setTimers).catch(() => {}), []);
  useEffect(() => {
    loadTimers();
    const i = setInterval(loadTimers, 30000);
    window.addEventListener('inksign-timers', loadTimers);
    return () => { clearInterval(i); window.removeEventListener('inksign-timers', loadTimers); };
  }, [loadTimers]);
  const orderTimer = doc.order ? (timers.running || []).find((r) => r.orderId === doc.order.orderId) : null;
  const startTimer = async (task = 'Design / layout', order = docRef.current.order) => {
    if (!order) return;
    try { await api.timers.start({ task, orderId: order.orderId, orderLabel: order.label || null }); window.dispatchEvent(new Event('inksign-timers')); } catch (e) { flash(e.message); }
  };
  const stopTimer = async () => {
    if (!orderTimer) return;
    try {
      const r = await api.timers.stop(orderTimer.id, {});
      window.dispatchEvent(new Event('inksign-timers'));
      if (r.entry) flash(`${r.entry.task}: ${r.entry.minutes} min ($${(r.entry.costCents / 100).toFixed(2)})${r.entry.sentToInkFlow ? ' added to the order' : ''}`);
    } catch (e) { flash(e.message); }
  };
  const [autoTimer, setAutoTimer] = useState(() => loadJson('inksign.dz.autoTimer', true));

  // ---- gang sheets: several designs (each with its own order) nested on one sheet ----
  // What gets reported to InkFlow: one order, or every order on a gang sheet with its share of the sheet
  const orderLink = (d) => {
    if (d.gang && d.gang.length) {
      const total = d.gang.reduce((s, g) => s + g.area, 0) || 1;
      const list = d.gang.filter((g) => g.order).map((g) => ({ orderId: g.order.orderId, itemId: g.order.itemId, label: g.order.label, share: g.area / total }));
      if (!list.length) return undefined;
      return { ...list[0], also: list.slice(1), label: list.map((o) => o.label).join(', ') };
    }
    return d.order;
  };
  const allTabs = () => tabs.map((t) => ({ id: t.id, doc: t.id === tabId ? docRef.current : parked.current.get(t.id)?.doc })).filter((t) => t.doc);
  const makeGang = ({ picks, widthMm, gapMm }) => {
    const units = [];
    const tagged = [];
    for (const p of picks) {
      const src = allTabs().find((t) => t.id === p.id)?.doc;
      if (!src) continue;
      const vis = src.objects.filter((o) => !o.hidden);
      if (!vis.length) continue;
      for (let c = 0; c < Math.max(1, p.copies); c++) {
        const gid = D.newId();
        const objs = vis.map((o) => ({ ...JSON.parse(JSON.stringify(o)), id: D.newId(), groupId: gid, gangOf: p.id }));
        const b = D.selBounds(objs);
        units.push({ id: units.length, ids: objs.map((o) => o.id), w: b.w, h: b.h, b, tab: p.id });
        tagged.push(...objs);
      }
    }
    if (!units.length) throw new Error('Pick designs that have something on them');
    const margin = 12.7;
    let out = { ...D.newDoc({ name: `Gang sheet — ${picks.length} jobs` }), page: { w: widthMm, h: 100, color: '#ffffff' }, objects: tagged };
    const placed = nest(units.map((u) => ({ id: u.id, w: u.h, h: u.w })), widthMm - 2 * margin, { gap: gapMm, allowRotate: true });
    if (placed.length < units.length) throw new Error('A design is wider than the sheet — make the sheet wider');
    for (const pl of placed) {
      const u = units[pl.id];
      if (pl.rotated) out = D.rotateSel(out, u.ids, 90, { x: u.b.cx, y: u.b.cy });
      const nb = D.selBounds(out.objects.filter((o) => u.ids.includes(o.id)));
      out = D.move(out, u.ids, margin + pl.y - nb.minX, margin + pl.x - nb.minY);
    }
    const all = D.selBounds(out.objects);
    out = { ...out, page: { ...out.page, h: Math.ceil((all.maxY + margin) / 6.35) * 6.35 } };
    // each order's share of the sheet = the area of its pieces
    out.gang = picks.map((p) => {
      const src = allTabs().find((t) => t.id === p.id)?.doc;
      const area = units.filter((u) => u.tab === p.id).reduce((s, u) => s + u.w * u.h, 0);
      return { name: src?.name || 'Design', copies: p.copies, area, order: src?.order || null };
    });
    addTab(out, null, true);
    setWelcome(false);
    setTimeout(() => canvas.current?.fit(), 40);
    const linked = out.gang.filter((g) => g.order).length;
    flash(`Gang sheet ${(out.page.w / MM).toFixed(1)}″ × ${(out.page.h / MM).toFixed(1)}″ — ${units.length} pieces from ${picks.length} designs${linked ? `; costs split across ${linked} order${linked > 1 ? 's' : ''}` : ''}`);
  };

  // ---- soft proof: the design as the chosen printer will print it (View › Soft proof) ----
  const [proofDev, setProofDev] = useState('');
  const [proof, setProof] = useState(null);
  const [proofNote, setProofNote] = useState('');
  const proofCache = useRef(new Map());
  useEffect(() => {
    if (!proofDev) { setProof(null); setProofNote(''); return undefined; }
    let stop = false;
    const t = setTimeout(async () => {
      try {
        const prof = printerProfile(await api.settings.get(), proofDev);
        if (!prof) { setProof(null); setProofNote('No profile picked for that printer on the Color page'); return; }
        const key = (s) => `${prof.profileId}|${prof.intent}|${s}`;
        const colors = new Map(), images = new Map();
        const hexes = new Set();
        for (const o of doc.objects) {
          if (o.fill?.color) hexes.add(o.fill.color.toLowerCase());
          if (o.fill?.color2) hexes.add(o.fill.color2.toLowerCase());
          if (o.stroke?.color) hexes.add(o.stroke.color.toLowerCase());
        }
        hexes.add('#ffffff');
        const list = [...hexes].filter((h) => /^#[0-9a-f]{6}$/.test(h));
        const todo = list.filter((h) => !proofCache.current.has(key(h)));
        if (todo.length) {
          const px = new Uint8Array(todo.length * 4);
          todo.forEach((h, i) => { px[i * 4] = parseInt(h.slice(1, 3), 16); px[i * 4 + 1] = parseInt(h.slice(3, 5), 16); px[i * 4 + 2] = parseInt(h.slice(5, 7), 16); px[i * 4 + 3] = 255; });
          const r = await softProof(px, prof.profileId, Number(prof.intent) || 0);
          todo.forEach((h, i) => proofCache.current.set(key(h), { hex: `#${[0, 1, 2].map((k) => r.rgba[i * 4 + k].toString(16).padStart(2, '0')).join('')}`, out: !!r.gamut[i] }));
        }
        let outN = 0;
        for (const h of list) { const v = proofCache.current.get(key(h)); colors.set(h, v.hex); if (v.out) outN++; }
        for (const o of doc.objects.filter((x) => x.type === 'image' && !x.hidden)) {
          const k = key(`img:${o.src.length}:${o.src.slice(-48)}`);
          if (!proofCache.current.has(k)) {
            const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = o.src; });
            const sc = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
            const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(img.naturalWidth * sc)); cv.height = Math.max(1, Math.round(img.naturalHeight * sc));
            const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0, cv.width, cv.height);
            const data = cx.getImageData(0, 0, cv.width, cv.height);
            const r = await softProof(new Uint8Array(data.data.buffer.slice(0)), prof.profileId, Number(prof.intent) || 0);
            data.data.set(r.rgba); cx.putImageData(data, 0, 0);
            proofCache.current.set(k, cv.toDataURL('image/png'));
          }
          images.set(o.src, proofCache.current.get(k));
        }
        if (stop) return;
        setProof({ colors, images });
        setProofNote(`Soft proof: ${prof.profile.name}${outN ? ` — ${outN} color${outN > 1 ? 's' : ''} can't be printed exactly` : ''}`);
      } catch (e) { if (!stop) { setProof(null); setProofNote(`Soft proof failed: ${e.message}`); } }
    }, 250);
    return () => { stop = true; clearTimeout(t); };
  }, [proofDev, doc.objects]);

  // ---- sign symbols & text layouts (Objects › Sign symbols) ----
  const placeAt = () => ({ x: doc.page.w / 2, y: doc.page.h / 2 }); // the middle of the page
  const addSymbol = (s) => {
    const size = Math.min(doc.page.w, doc.page.h) * 0.3;
    const k = size / 100;
    const at = placeAt();
    const gid = D.newId();
    const objs = s.parts().map((part, i) => {
      const paths = part.paths.map((p) => p.map((q) => ({ x: at.x - size / 2 + q.x * k, y: at.y - size / 2 + q.y * k })));
      return { ...D.shapeFromPaths(paths, { name: `${s.name}${i ? ` (${i + 1})` : ''}`, fill: { type: 'solid', color: part.color || s.color || '#111111' }, stroke: { color: null, width: 0 }, fillRule: 'evenodd' }), groupId: gid };
    });
    apply((d) => ({ ...d, objects: [...d.objects, ...objs] }));
    setSel(objs.map((o) => o.id)); setDialog(null);
    flash(`${s.name} added — it's ordinary shapes: resize, recolor, weld or cut it like anything else`);
  };
  const addLayout = async (l) => {
    if (!defaultFont) { flash('No font found'); return; }
    const at = placeAt();
    const scale = Math.min(doc.page.w, doc.page.h) / 300;
    const made = [];
    let y = 0;
    for (const [text, sizeMm] of l.lines) {
      const o = await makeText({ x: 0, y: 0, text, font: defaultFont.file, fontName: defaultFont.name, sizeMm: sizeMm * Math.max(0.4, scale), fill: { type: 'solid', color: '#111111' } });
      made.push({ o, y });
      y += o.h + sizeMm * Math.max(0.4, scale) * 0.35;
    }
    const total = y;
    const gid = D.newId();
    const objs = made.map(({ o, y: oy }) => ({ ...o, groupId: gid, x: at.x - o.w / 2, y: at.y - total / 2 + oy }));
    apply((d) => ({ ...d, objects: [...d.objects, ...objs] }));
    setSel(objs.map((o) => o.id)); setDialog(null);
    flash(`${l.name} layout added — double-click any line to change the wording`);
  };

  // ---- shared design library (Nextcloud folder every PC sees) ----
  const thumbSvg = (d) => {
    // the design as a small SVG picture; big embedded photos are left out to keep it light
    const svg = toSvg({ ...d, objects: d.objects.filter((o) => !o.hidden && !(o.type === 'image' && o.src.length > 250000)) });
    return svg.length < 400000 ? svg : null;
  };
  const saveToLibrary = async () => {
    const st = await api.library.state();
    if (!st.folder) { setDialog({ kind: 'library' }); flash('Pick the shared library folder first'); return; }
    try {
      const d = PG.syncPages(docRef.current);
      const f = await api.library.save(d.name, { kind: 'inksign-design', version: 1, doc: d }, thumbSvg(d), { order: d.order?.label || '', w: d.page.w, h: d.page.h });
      setFilePath(f); setDirty(false);
      flash(`Saved to the shared library: ${f}`);
    } catch (e) { flash(e.message); }
  };
  const openFromLibrary = async (file) => {
    try {
      const r = await api.library.open(file);
      if (!r.data || r.data.kind !== 'inksign-design') throw new Error('That is not an InkSign design');
      if (isEmpty()) { hist.current = D.history(120); live(r.data.doc); setSel([]); setFilePath(r.path); setDirty(false); } else addTab(r.data.doc, r.path);
      setWelcome(false); setDialog(null);
      setTimeout(() => canvas.current?.fit(), 40);
    } catch (e) { flash(e.message); }
  };

  // ---- pages ----
  const pageScenes = () => PG.pagesOf(docRef.current).map((_, i) => toScene(PG.docForPage(docRef.current, i)));
  const goPage = (i) => { live(PG.goToPage(docRef.current, i)); setSel([]); };
  const newPage = (copy = false) => { const d = docRef.current; apply(() => PG.addPage(d, { objects: copy ? d.objects.map((o) => ({ ...JSON.parse(JSON.stringify(o)), id: D.newId(), groupId: o.groupId ? `${o.groupId}p` : o.groupId })) : [] })); setSel([]); };
  const dropPage = () => {
    if (PG.pageCount(doc) < 2) return;
    if (doc.objects.length && !window.confirm(`Delete page ${PG.pageIndex(doc) + 1} and everything on it?`)) return;
    apply((d) => PG.removePage(d)); setSel([]);
  };
  const printAllPages = async () => {
    const n = PG.pageCount(docRef.current);
    setBusy(`Getting ${n} pages ready…`);
    try {
      const b64 = await api.design.pagesPdf(pageScenes(), 'omit', docRef.current.name);
      setDialog({ kind: 'printwin', scene: null, pdf: b64, preview: b64, whole: true, w: docRef.current.page.w, h: docRef.current.page.h });
    } catch (e) { flash(e.message); } finally { setBusy(''); }
  };

  // ---- preflight: checked before printing or cutting; the full list is under Tools › Preflight ----
  const preflightNote = (purpose) => {
    const rows = preflightDoc(docRef.current, { purpose });
    const bad = rows.filter((r) => r.level === 'error' || r.level === 'warn');
    if (bad.length) flash(`Preflight: ${bad[0].text}${bad.length > 1 ? ` (+${bad.length - 1} more — Tools › Preflight)` : ''}`);
  };

  // ---- templates ----
  const fromTemplate = (t) => {
    const s = templateSetup(t);
    let d = { ...D.newDoc({ name: t.name }), page: { w: s.page.w, h: s.page.h, color: '#ffffff' }, guides: s.guides };
    if (s.hemMm > 0 || s.grommetMm > 0) d = FX.bannerFinish(d, { hemMm: s.hemMm, grommets: s.grommetMm > 0, spacingMm: s.grommetMm || 609.6 }).doc;
    if (s.marks) d = { ...d, marks: s.marks };
    if (isEmpty()) { hist.current = D.history(120); live(d); setFilePath(null); setSel([]); } else addTab(d);
    setDirty(false); setWelcome(false); setDialog(null);
    setTimeout(() => canvas.current?.fit(), 40);
    flash(`${t.name}: ${t.kind}${s.hemMm ? ` — hems shown by the fold guides` : ''}${s.marks ? ' — registration marks placed' : ''}`);
  };

  // ---- crash recovery: open designs with unsaved changes are written every 20 s ----
  const rev = useRef(0);
  useEffect(() => { rev.current += 1; }, [doc]);
  const lastSaved = useRef('');
  useEffect(() => {
    const t = setInterval(() => {
      const c = st.current;
      const all = [{ id: c.tabId, doc: docRef.current, filePath: c.filePath, dirty: c.dirty }, ...[...parked.current.entries()].map(([id, s]) => ({ id, doc: s.doc, filePath: s.filePath, dirty: s.dirty }))];
      const keep = all.filter((x) => x.dirty && (x.doc.objects.length || (x.doc.sheets || []).some((s) => s.objects.length)));
      const sig = `${rev.current}|${keep.map((x) => x.id).join(',')}`;
      if (sig === lastSaved.current) return;
      lastSaved.current = sig;
      api.design.autosave(keep.length ? { at: Date.now(), tabs: keep.map((x) => ({ doc: PG.syncPages(x.doc), filePath: x.filePath })) } : null).catch(() => {});
    }, 20000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [recovery, setRecovery] = useState(null);
  useEffect(() => { api.design.recover().then((r) => { if (r && r.tabs && r.tabs.length) setRecovery(r); }).catch(() => {}); }, []);
  const restore = () => {
    const r = recovery;
    setRecovery(null);
    r.tabs.forEach((t, i) => {
      if (i === 0 && isEmpty()) { hist.current = D.history(120); live(t.doc); setFilePath(t.filePath || null); setDirty(true); } else addTab(t.doc, t.filePath || null, true);
    });
    setWelcome(false);
    setTimeout(() => canvas.current?.fit(), 40);
    flash(`Restored ${r.tabs.length} design${r.tabs.length > 1 ? 's' : ''} — save ${r.tabs.length > 1 ? 'them' : 'it'} to keep`);
  };
  const discardRecovery = () => { setRecovery(null); api.design.dropRecovery().catch(() => {}); };

  // ---- Xerox color: pictures converted to the Xerox's CMYK with the profile picked on the Color page ----
  const colorize = async (scene, printer) => {
    if (!printer || printer.driver !== 'network-printer') return scene;
    const prof = printerProfile(await api.settings.get(), printer.id);
    if (!prof) return scene;
    const conv = new Map();
    const items = [];
    for (const it of scene.items) {
      if (it.kind !== 'image') { items.push(it); continue; }
      if (!conv.has(it.dataUrl)) conv.set(it.dataUrl, await imageToCmyk(it.dataUrl, prof.profileId, prof.intent));
      items.push({ ...it, cmyk: conv.get(it.dataUrl), cmykKey: it.dataUrl.slice(-64) + it.dataUrl.length });
    }
    return { ...scene, items };
  };

  // ---- customer proof: the art on a letter sheet with its size, colors and a PROOF watermark ----
  const colorName = (hex) => {
    const h = String(hex || '').toLowerCase();
    const hit = [...SIGN_SWATCHES, ...MORE_SWATCHES].find(([c]) => c.toLowerCase() === h);
    return hit ? hit[1] : h;
  };
  const proofOf = () => {
    const d = docRef.current;
    const vis = d.objects.filter((o) => !o.hidden);
    const art = vis.filter((o) => !o.cut);
    const b = D.selBounds(art.length ? art : vis);
    const colors = [...new Set(art.flatMap((o) => [o.fill?.type === 'solid' ? (o.fill.vinyl || colorName(o.fill.color)) : null, o.stroke?.color && o.stroke.width > 0 ? colorName(o.stroke.color) : null]).filter(Boolean))];
    return { scene: cropScene(toScene(d), b), info: { title: d.name, wMm: b.w, hMm: b.h, colors, order: d.order?.label || '' } };
  };
  const makeProof = async () => {
    if (!docRef.current.objects.some((o) => !o.hidden)) throw new Error('Nothing to proof yet');
    const p = proofOf();
    // remember what was proofed, so an approval that comes back later can be matched to this version
    docRef.current = { ...docRef.current, proofSent: { at: Date.now(), sig: designSig(docRef.current) } };
    setDoc(docRef.current); setDirty(true);
    return { kind: 'design', name: `${docRef.current.name} proof.pdf`, note: 'Design proof from InkSign', payload: p };
  };
  const saveProof = async () => {
    if (!doc.objects.some((o) => !o.hidden)) { flash('Nothing to proof yet'); return; }
    const p = proofOf();
    try { const f = await api.design.saveProof(p.scene, p.info); if (f) flash(`Saved ${f}`); } catch (e) { flash(e.message); }
  };

  // ---- Create Cut Contour panel + registration marks on the design ----
  const contourCompute = async (p) => {
    const objs = docRef.current.objects.filter((o) => sel.includes(o.id) && !o.hidden);
    const traced = {};
    if (p.images) for (const o of objs.filter((x) => x.type === 'image' && !x.cut)) {
      const k = [o.id, o.src.length, p.traceMode, p.threshold, o.x, o.y, o.w, o.h, o.rot, o.flipX, o.flipY].join('|');
      if (!traceCache.current.has(k)) { if (traceCache.current.size > 40) traceCache.current.clear(); traceCache.current.set(k, await tracePlaced(o, { mode: p.traceMode, threshold: p.threshold })); }
      if (traceCache.current.get(k).length) traced[o.id] = traceCache.current.get(k);
    }
    const b = D.selBounds(objs);
    const off = p.mode === 'pct' && b ? (p.pct / 100) * Math.min(b.w, b.h) : p.dist;
    return FX.contourPaths(docRef.current, sel, { offsetMm: off, corners: p.corners, keepHoles: p.keepHoles, traced });
  };
  const contourApply = (paths, p) => { const r = fx((d) => FX.contourApply(d, sel, paths, { output: p.output, color: p.color })); if (r) flash(p.output === 'fill' ? 'Outline added behind the art' : 'Cut contour added'); };
  const hasTitan = devices.some((d) => d.kind === 'cutter' && d.config?.hpglStyle === 'titan');
  const marksDlg = () => PD('regmarks', 'Registration marks', [
    { key: 'size', label: 'Mark size', type: 'in', default: doc.marks?.size || (hasTitan ? 26 : 10.16), help: hasTitan ? 'The Titan reads 26 mm (1.02″) marks' : '' },
    { key: 'margin', label: 'In from the page edge', type: 'in', default: doc.marks?.margin || 10.16 },
    { key: 'fit', label: `Fit the page around ${sel.length ? 'the selected art' : 'all the art'}, with room for the marks`, type: 'bool', default: !doc.marks && doc.objects.length > 0 },
    { key: 'room', label: 'Space between the art and the marks', type: 'in', default: 3.175 },
  ], (v) => {
    if (!(v.size > 0)) throw new Error('The marks need a size');
    apply((d) => {
      const marks = { margin: Math.max(0, v.margin), size: v.size, thickness: hasTitan ? 1 : 0.5 };
      const list = sel.length ? sel : d.objects.filter((o) => !o.hidden).map((o) => o.id);
      const base2 = v.fit && list.length ? D.fitPageToSel(d, list, marks.margin + marks.size + 2 + Math.max(0, v.room)) : d;
      return { ...base2, marks };
    });
    if (v.fit) setTimeout(() => canvas.current?.fit(), 30);
  });
  const removeMarks = () => apply((d) => { const { marks: _m, ...rest } = d; return rest; });

  // ---- menus ----
  const ids = sel;
  const S = (n) => selObjs.length >= n;
  const PD = (id, title, fields, onOk, extra = {}) => setDialog({ kind: 'param', id, title, fields, onOk, ...extra });
  const textObjs = selObjs.filter((o) => o.type === 'text');

  const base = {
    File: [
      ['New', newDoc, 'Ctrl+N'], ['Open…', open, 'Ctrl+O'], ['Save…', save, 'Ctrl+S'], null,
      ['Import…', () => doImport(false), 'Ctrl+I'], ['Open PDF / AI / EPS as a new design…', () => doImport(true)], null,
      ['Export PDF…', () => exportAs('pdf')], ['Export EPS…', () => exportAs('eps')], ['Export SVG…', () => exportAs('svg')], null,
      ['Document setup…', () => { setSel([]); setTab('props'); }],
      ['RIP and Print…', () => openPrint('art'), 'Ctrl+P'], ['RIP and Print the whole page…', () => openPrint('page')], ['Cut / Plot…', () => setDialog({ kind: 'cut' }), 'Ctrl+L'], ['Print & Cut…', () => setDialog({ kind: 'printcut' })], null,
      ['Job info…', () => setDialog({ kind: 'jobinfo' })],
    ],
    Edit: [
      ['Undo', undo, 'Ctrl+Z', !hist.current.canUndo], ['Redo', redo, 'Ctrl+Y', !hist.current.canRedo], null,
      ['Cut', () => { copy(); del(); }, 'Ctrl+X', !S(1)], ['Copy', copy, 'Ctrl+C', !S(1)], ['Paste', paste, 'Ctrl+V', !clip.current], ['Duplicate', dup, 'Ctrl+D', !S(1)], ['Delete', del, 'Del', !S(1)], null,
      ['Select all', () => setSel(doc.objects.filter((o) => !o.locked && !o.hidden).map((o) => o.id)), 'Ctrl+A'],
      ['Select none', () => setSel([]), 'Esc'],
      ['Select same color', () => { const c = JSON.stringify(selObjs[0]?.fill); setSel(doc.objects.filter((o) => JSON.stringify(o.fill) === c && !o.locked && !o.hidden).map((o) => o.id)); }, '', !S(1)],
      ['Select all cut lines', () => setSel(doc.objects.filter((o) => o.cut).map((o) => o.id))],
      ['Invert selection', () => setSel(doc.objects.filter((o) => !sel.includes(o.id) && !o.locked && !o.hidden).map((o) => o.id))],
    ],
    Arrange: [
      ['Group', () => apply((d) => D.group(d, ids)), 'Ctrl+G', !S(2)], ['Ungroup', () => apply((d) => D.ungroup(d, ids)), 'Ctrl+Shift+G', !selObjs.some((o) => o.groupId)],
      ['Compound (join into one shape)', () => fx((d) => FX.compound(d, ids)), 'Ctrl+K', !S(2)], ['Break apart', () => fx((d) => FX.breakApart(d, ids)), 'Ctrl+Shift+K', !S(1)], null,
      ['Bring to front', () => apply((d) => D.reorder(d, ids, 'front')), 'Ctrl+Shift+]', !S(1)], ['Bring forward', () => apply((d) => D.reorder(d, ids, 'forward')), 'Ctrl+]', !S(1)],
      ['Send backward', () => apply((d) => D.reorder(d, ids, 'backward')), 'Ctrl+[', !S(1)], ['Send to back', () => apply((d) => D.reorder(d, ids, 'back')), 'Ctrl+Shift+[', !S(1)], null,
      ['Align left', () => apply((d) => D.align(d, ids, 'left')), '', !S(1)], ['Align centers (horizontal)', () => apply((d) => D.align(d, ids, 'hcenter')), '', !S(1)], ['Align right', () => apply((d) => D.align(d, ids, 'right')), '', !S(1)],
      ['Align top', () => apply((d) => D.align(d, ids, 'top')), '', !S(1)], ['Align middles (vertical)', () => apply((d) => D.align(d, ids, 'vcenter')), '', !S(1)], ['Align bottom', () => apply((d) => D.align(d, ids, 'bottom')), '', !S(1)],
      ['Center on page', () => apply((d) => D.align(D.align(d, ids, 'hcenter', true), ids, 'vcenter', true)), 'Ctrl+E', !S(1)],
      ['Fit to page…', () => PD('fit', 'Fit to page', [
        { key: 'mode', label: 'Fit', type: 'select', options: [['auto', 'Whichever fits first'], ['width', 'To the page width'], ['height', 'To the page height'], ['stretch', 'Stretch to fill the page']], default: 'auto' },
        { key: 'margin', label: 'Page margin', type: 'in', default: 6.35 },
      ], (v) => apply((d) => D.fitToPage(d, ids, v.mode, v.margin))), '', !S(1)],
      ['Fit page to selected…', () => PD('fitpage', 'Fit the page to what\'s selected', [{ key: 'pad', label: 'Padding around it', type: 'in', default: 0 }],
        (v) => apply((d) => D.fitPageToSel(d, ids, v.pad))), '', !S(1)],
      ['Scale by %…', () => PD('scalepct', 'Scale selected', [{ key: 'pct', label: 'Scale', type: 'num', default: 100, unit: '%' }],
        (v) => { if (!(v.pct > 0)) throw new Error('Type a percentage above 0'); const b = D.selBounds(selObjs); apply((d) => D.scaleSel(d, ids, v.pct / 100, v.pct / 100, { x: b.cx, y: b.cy })); }), '', !S(1)], null,
      ['Distribute across', () => apply((d) => D.distribute(d, ids, 'h')), '', !S(3)], ['Distribute down', () => apply((d) => D.distribute(d, ids, 'v')), '', !S(3)],
      ['Spacing…', () => PD('spacing', 'Spacing', [{ key: 'axis', label: 'Direction', type: 'select', options: [['h', 'Across'], ['v', 'Down']], default: 'h' }, { key: 'gap', label: 'Space between', type: 'in', default: 6.35 }],
        (v) => apply((d) => D.distribute(d, ids, v.axis, v.gap))), '', !S(2)], null,
      ['Rotate 90° right', () => { const b = D.selBounds(selObjs); apply((d) => D.rotateSel(d, ids, 90, { x: b.cx, y: b.cy })); }, '', !S(1)],
      ['Rotate 90° left', () => { const b = D.selBounds(selObjs); apply((d) => D.rotateSel(d, ids, -90, { x: b.cx, y: b.cy })); }, '', !S(1)],
      ['Mirror horizontal', () => apply((d) => D.mirror(d, ids, 'h')), 'Ctrl+M', !S(1)], ['Mirror vertical', () => apply((d) => D.mirror(d, ids, 'v')), '', !S(1)],
      ['Clear transform (straighten)', () => apply((d) => D.update(d, ids, (o) => ({ rot: 0, flipX: false, flipY: false, w: o.bw, h: o.bh }))), '', !S(1)], null,
      ['Lock', () => apply((d) => D.setAll(d, ids, { locked: true })), 'Ctrl+Alt+L', !S(1)], ['Unlock all', () => apply((d) => D.setAll(d, d.objects.map((o) => o.id), { locked: false }))],
      ['Hide', () => { apply((d) => D.setAll(d, ids, { hidden: true })); setSel([]); }, '', !S(1)], ['Show all', () => apply((d) => D.setAll(d, d.objects.map((o) => o.id), { hidden: false }))], null,
      ['Step and repeat…', () => PD('step', 'Step and repeat', [
        { key: 'cols', label: 'Across', type: 'num', default: 3, unit: 'copies' }, { key: 'rows', label: 'Down', type: 'num', default: 2, unit: 'copies' },
        { key: 'gapX', label: 'Space across', type: 'in', default: 6.35 }, { key: 'gapY', label: 'Space down', type: 'in', default: 6.35 },
      ], (v) => fx((d) => D.stepRepeat(d, ids, { cols: Math.max(1, Math.round(v.cols)), rows: Math.max(1, Math.round(v.rows)), gapX: v.gapX, gapY: v.gapY }))), '', !S(1)],
      ['Fill the page with copies…', () => PD('fillpage', 'Fill the page', [{ key: 'gap', label: 'Space between', type: 'in', default: 6.35 }, { key: 'margin', label: 'Page margin', type: 'in', default: 6.35 }],
        (v) => fx((d) => D.fillPage(d, ids, v.gap, v.margin))), '', !S(1)],
      ['Circle array…', () => PD('circle', 'Circle array', [
        { key: 'count', label: 'Copies around', type: 'num', default: 8, unit: 'in all' }, { key: 'radius', label: 'Radius', type: 'in', default: 76.2 },
        { key: 'start', label: 'Starting angle', type: 'num', default: 0, unit: '°' }, { key: 'sweep', label: 'Arc to fill', type: 'num', default: 360, unit: '°' },
        { key: 'rotate', label: 'Turn each copy to face out', type: 'bool', default: true },
      ], (v) => fx((d) => D.circleArray(d, ids, { count: Math.max(2, Math.round(v.count)), radius: v.radius, startDeg: v.start, sweepDeg: v.sweep, rotate: v.rotate }))), '', !S(1)],
      ['Auto serialize…', () => setDialog({ kind: 'serial' }), '', textObjs.length !== 1],
      ['Nest on the page', () => nestSel(), '', !S(2)],
    ],
    Text: [
      ['Edit text', () => { const o = textObjs[0]; if (o) startEditText(o); }, 'Enter', textObjs.length !== 1],
      ['Find and replace…', () => PD('find', 'Find and replace', [{ key: 'find', label: 'Find', type: 'text', default: '' }, { key: 'repl', label: 'Replace with', type: 'text', default: '' }, { key: 'all', label: 'Whole design (not just what\'s selected)', type: 'bool', default: true }],
        async (v) => {
          if (!v.find) throw new Error('Type what to find');
          const targets = docRef.current.objects.filter((o) => o.type === 'text' && (v.all || sel.includes(o.id)) && o.text.includes(v.find));
          if (!targets.length) throw new Error(`“${v.find}” isn't in any text`);
          const made = await Promise.all(targets.map((o) => retext(o, { text: o.text.split(v.find).join(v.repl) })));
          apply((d) => ({ ...d, objects: d.objects.map((o) => made.find((m) => m.id === o.id) || o) }));
          flash(`Replaced in ${made.length} text object${made.length > 1 ? 's' : ''}`);
        }, { okLabel: 'Replace all' })],
      ['UPPER CASE', () => caseAll('upper'), '', !textObjs.length], ['lower case', () => caseAll('lower'), '', !textObjs.length], ['Title Case', () => caseAll('title'), '', !textObjs.length], ['Sentence case', () => caseAll('sentence'), '', !textObjs.length], null,
      ['Convert to outlines', () => toOutlinesIds(ids), 'Ctrl+Q', !textObjs.length],
      ['Split lines into separate pieces', async () => {
        const multi = textObjs.filter((o) => o.text.split('\n').filter((l) => l.trim()).length > 1);
        if (!multi.length) { flash('Select text with more than one line'); return; }
        const made = [];
        for (const o of multi) {
          const lines = o.text.split('\n').filter((l) => l.trim());
          const step = o.h / lines.length;
          for (let i = 0; i < lines.length; i++) {
            const t = await retext({ ...o, arc: null }, { text: lines[i] });
            const x = o.align === 'center' ? o.x + (o.w - t.w) / 2 : o.align === 'right' ? o.x + o.w - t.w : o.x;
            made.push({ ...t, id: D.newId(), groupId: null, name: lines[i].slice(0, 30), x, y: o.y + i * step });
          }
        }
        const gone = multi.map((o) => o.id);
        apply((d) => ({ ...d, objects: [...d.objects.filter((o) => !gone.includes(o.id)), ...made] }));
        setSel(made.map((o) => o.id));
        flash(`${made.length} pieces — each line can now be cut, sized or nested on its own`);
      }, '', !textObjs.length], null,
      ['QR code…', () => PD('qr', 'QR code', [{ key: 'text', label: 'Link or text', type: 'textarea', default: 'https://' }, { key: 'size', label: 'Size', type: 'in', default: 50.8 }, { key: 'level', label: 'Error correction', type: 'select', options: [['L', 'Low (7%)'], ['M', 'Medium (15%)'], ['Q', 'Quartile (25%)'], ['H', 'High (30%) — survives scuffs, logos on top']], default: 'M' }, { key: 'color', label: 'Color', type: 'color', default: '#000000' }],
        (v) => { const q = qrPaths(v.text, { sizeMm: v.size, level: v.level }); addCentered(D.shapeFromPaths(q.paths, { name: 'QR code', fill: { type: 'solid', color: v.color } })); })],
      ['Barcode (Code 128)…', () => PD('bar', 'Barcode — Code 128', [{ key: 'text', label: 'What it says', type: 'text', default: '' }, { key: 'w', label: 'Width', type: 'in', default: 63.5 }, { key: 'h', label: 'Bar height', type: 'in', default: 19.05 }, { key: 'color', label: 'Color', type: 'color', default: '#000000' }],
        (v) => { const c = code128Paths(v.text, { widthMm: v.w, heightMm: v.h }); addCentered(D.shapeFromPaths(c.paths, { name: `Barcode ${v.text}`, fill: { type: 'solid', color: v.color } })); })],
    ],
    Effects: [
      ...FX.COMBINE.map((c) => [`Combine › ${c.name}`, () => fx((d) => FX.combine(d, ids, c.id)), c.id === 'weld' ? 'Ctrl+W' : '', !S(c.id === 'weld' || c.id === 'weldColor' || c.id === 'fuse' ? 1 : 2), c.help]),
      null,
      ['Outline…', () => PD('outline', 'Outline', [
        { key: 'dist', label: 'Distance', type: 'in', default: 3.175, help: 'Negative goes inside' }, { key: 'corners', label: 'Corners', type: 'select', options: [['round', 'Round'], ['miter', 'Sharp'], ['square', 'Square']], default: 'round' },
        { key: 'outer', label: 'Outer edge only (fill letter holes)', type: 'bool', default: true }, { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
      ], (v) => fx((d) => FX.outline(d, ids, { distMm: v.dist, corners: v.corners, outerOnly: v.outer, color: v.color }))), '', !S(1)],
      ['Create cut contour…', () => contourCutDlg()],
      ['Rectangle contour cut…', () => PD('rectcut', 'Rectangle contour cut', [{ key: 'margin', label: 'Space around the art', type: 'in', default: 3.175 }, { key: 'radius', label: 'Corner radius', type: 'in', default: 0 }],
        (v) => fx((d) => FX.rectContourCut(d, ids, { marginMm: v.margin, radiusMm: v.radius }))), '', !S(1)],
      ['Page contour cut…', () => PD('pagecut', 'Page contour cut', [{ key: 'margin', label: 'In from the page edge', type: 'in', default: 0 }, { key: 'radius', label: 'Corner radius', type: 'in', default: 0 }],
        (v) => fx((d) => FX.pageContourCut(d, { marginMm: v.margin, radiusMm: v.radius })))],
      null,
      ['Shadow…', () => PD('shadow', 'Shadow', [
        { key: 'kind', label: 'Kind', type: 'select', options: [['drop', 'Drop shadow'], ['block', 'Block (3D extrude)'], ['cast', 'Cast (on the ground)']], default: 'drop' },
        { key: 'dx', label: 'Right', type: 'in', default: 3.175 }, { key: 'dy', label: 'Down', type: 'in', default: 3.175 }, { key: 'color', label: 'Color', type: 'color', default: '#555555' },
      ], (v) => fx((d) => FX.shadow(d, ids, { kind: v.kind, dxMm: v.dx, dyMm: v.dy, color: v.color }))), '', !S(1)],
      ['Blend…', () => PD('blend', 'Blend', [{ key: 'steps', label: 'Steps in between', type: 'num', default: 5 }], (v) => fx((d) => FX.blend(d, ids, { steps: Math.max(1, Math.round(v.steps)) }))), '', selObjs.length !== 2],
      ['Distort…', () => PD('distort', 'Distort (envelope)', [{ key: 'kind', label: 'Shape', type: 'select', options: ENVELOPES.map((e) => [e.id, e.name]), default: 'arch' }, { key: 'amount', label: 'Amount', type: 'num', default: 30, unit: '%' }],
        (v) => fx((d) => FX.distort(toOutlinesDoc(d, ids), ids, v.kind, v.amount))), '', !S(1)],
      ['Stripe…', () => PD('stripe', 'Stripe', [{ key: 'count', label: 'Stripes', type: 'num', default: 3 }, { key: 'gap', label: 'Stripe thickness', type: 'in', default: 3.175 }, { key: 'dir', label: 'Direction', type: 'select', options: [['h', 'Across'], ['v', 'Up and down']], default: 'h' }, { key: 'color', label: 'Color', type: 'color', default: '#ffffff' }],
        (v) => fx((d) => FX.stripe(d, ids, { count: Math.max(1, Math.round(v.count)), gapMm: v.gap, direction: v.dir, color: v.color }))), '', !S(1)],
      ['Reduce nodes…', () => PD('simplify', 'Reduce nodes', [{ key: 'tol', label: 'Tolerance', type: 'in', default: 0.1, step: 0.01, help: 'Bigger = smoother, fewer nodes' }],
        (v) => apply((d) => D.update(d, ids, (o) => (o.type === 'shape' ? { paths: simplify(o.paths, v.tol * (o.bw / o.w || 1)) } : {})))), '', !S(1)],
      null,
      ['Rhinestone fill…', () => PD('stones', 'Rhinestone fill', [{ key: 'hole', label: 'Stone hole', type: 'in', default: 3.1, step: 0.01 }, { key: 'gap', label: 'Space between', type: 'in', default: 0.8, step: 0.01 }, { key: 'mode', label: 'Where', type: 'select', options: [['outline', 'Along the outline'], ['fill', 'Fill inside'], ['both', 'Both']], default: 'outline' }],
        (v) => { const r = fx((d) => FX.rhinestoneFill(d, ids, { holeMm: v.hole, gapMm: v.gap, mode: v.mode })); if (r) flash(`${r.count} stones`); }), '', !S(1)],
      ['Rectangle finisher (grommets)…', () => PD('rfin', 'Rectangle finisher', [
        { key: 'page', label: 'Around the whole page', type: 'bool', default: true }, { key: 'inset', label: 'In from the edge', type: 'in', default: 19.05 },
        { key: 'spacing', label: 'Space between grommets', type: 'in', default: 609.6 }, { key: 'dia', label: 'Mark size', type: 'in', default: 9.525 },
      ], (v) => { const r = fx((d) => FX.rectFinisher(d, ids, { usePage: v.page, insetMm: v.inset, spacingMm: v.spacing, diaMm: v.dia })); if (r) flash(`${r.count} grommet marks`); })],
      ['Shape finisher (grommets)…', () => PD('sfin', 'Shape finisher', [{ key: 'inset', label: 'In from the edge', type: 'in', default: 19.05 }, { key: 'spacing', label: 'Space between grommets', type: 'in', default: 304.8 }, { key: 'dia', label: 'Mark size', type: 'in', default: 9.525 }],
        (v) => { const r = fx((d) => FX.shapeFinisher(d, ids, { insetMm: v.inset, spacingMm: v.spacing, diaMm: v.dia })); if (r) flash(`${r.count} grommet marks`); }), '', !S(1)],
      ['Trim marks…', () => PD('trim', 'Trim marks', [{ key: 'page', label: 'At the page corners', type: 'bool', default: !S(1) }, { key: 'off', label: 'Gap from the art', type: 'in', default: 3.175 }, { key: 'len', label: 'Length', type: 'in', default: 6.35 }],
        (v) => fx((d) => FX.trimMarks(d, ids, { usePage: v.page, offsetMm: v.off, lengthMm: v.len })))],
      null,
      ['Trace picture to shapes…', () => traceDlg(false), '', !(selObjs.length === 1 && selObjs[0].type === 'image' && !selObjs[0].pdf)],
      ['Edit PDF as shapes', () => editPdfAsShapes(selObjs[0]), '', !(selObjs.length === 1 && selObjs[0].type === 'image' && selObjs[0].pdf)],
    ],
    View: [
      ['Fit page', () => canvas.current?.fit(), 'Ctrl+0'], ['Zoom to selection', () => canvas.current?.fitSelection(), 'Ctrl+2', !S(1)], ['Actual size', () => canvas.current?.actual(), 'Ctrl+1'],
      ['Zoom in', () => canvas.current?.zoomBy(1.4), 'Ctrl+='], ['Zoom out', () => canvas.current?.zoomBy(1 / 1.4), 'Ctrl+-'], null,
      [`${opts.wire ? '✓ ' : ''}Wireframe (outlines only)`, () => setOpts((o) => ({ ...o, wire: !o.wire })), 'Ctrl+Shift+W'],
      [`${opts.showGrid ? '✓ ' : ''}Show grid`, () => setOpts((o) => ({ ...o, showGrid: !o.showGrid }))],
      ['Grid spacing…', () => PD('grid', 'Grid', [{ key: 'g', label: 'Grid spacing', type: 'in', default: 6.35 }], (v) => setOpts((o) => ({ ...o, gridIn: Math.max(0.01, v.g / MM) })))],
      [`${opts.snapGrid ? '✓ ' : ''}Snap to grid`, () => setOpts((o) => ({ ...o, snapGrid: !o.snapGrid }))],
      [`${opts.snapGuides ? '✓ ' : ''}Snap to guides & page`, () => setOpts((o) => ({ ...o, snapGuides: !o.snapGuides }))],
      [`${opts.snapObjects ? '✓ ' : ''}Snap to objects`, () => setOpts((o) => ({ ...o, snapObjects: !o.snapObjects }))], null,
      ['Add guide…', () => PD('guide', 'Add guide', [{ key: 'axis', label: 'Guide', type: 'select', options: [['x', 'Up and down (vertical)'], ['y', 'Across (horizontal)']], default: 'x' }, { key: 'pos', label: 'At', type: 'in', default: 25.4 }],
        (v) => apply((d) => ({ ...d, guides: { ...d.guides, [v.axis]: [...d.guides[v.axis], v.pos] } })))],
      ['Clear guides', () => apply((d) => ({ ...d, guides: { x: [], y: [] } }))],
    ],
  };
  // ---- the menu bar, in VinylMaster's order; `pick` takes commands from the set above by name ----
  const pick = (m, ...names) => names.map((n) => {
    if (n === null) return null;
    const it = base[m].find((x) => x && x[0].replace(/^✓ /, '').startsWith(n));
    if (!it) console.warn(`Design menu: no "${n}" in ${m}`);
    return it;
  }).filter((x) => x !== undefined);
  const check = (on, label) => `${on ? '✓ ' : ''}${label}`;
  const pic = selObjs.length === 1 && selObjs[0].type === 'image' ? selObjs[0] : null;
  const sendCut = ['Send to be Cut…', () => { preflightNote('cut'); setDialog({ kind: 'cut' }); }, 'Ctrl+L'];
  const wizard = ['Contour Cutting Wizard (Print & Cut)…', () => { preflightNote('printcut'); setDialog({ kind: 'printcut' }); }];
  const swapPage = () => apply((d) => ({ ...d, page: { ...d.page, w: d.page.h, h: d.page.w } }));
  const pageSetup = () => PD('pagesetup', 'Page setup', [
    { key: 'w', label: 'Width', type: 'in', default: doc.page.w }, { key: 'h', label: 'Height', type: 'in', default: doc.page.h },
    { key: 'color', label: 'Page (material) color', type: 'color', default: doc.page.color || '#ffffff' },
  ], (v) => { if (!(v.w >= 5 && v.h >= 5)) throw new Error('The page needs a width and a height'); apply((d) => ({ ...d, page: { ...d.page, w: v.w, h: v.h, color: v.color } })); setTimeout(() => canvas.current?.fit(), 30); });
  const nudgeDlg = () => PD('nudge', 'Nudge distance', [{ key: 'n', label: 'Each arrow key press moves', type: 'in', default: (opts.nudgeIn || 0.1) * MM, step: 0.01, help: 'Hold Shift to move 10 × as far' }],
    (v) => { if (!(v.n > 0)) throw new Error('Type a distance above 0'); setOpts((o) => ({ ...o, nudgeIn: v.n / MM })); });
  const menus = {
    File: [
      ...pick('File', 'New', 'Open…', 'Save…'), ['Open from the shared library…', () => setDialog({ kind: 'library' })], ['Save to the shared library', saveToLibrary], ['New from template…', () => setDialog({ kind: 'templates' })], ['Close this design', () => closeTab(tabId)], null,
      ...pick('File', 'Import…', 'Open PDF', null, 'Export PDF', 'Export EPS', 'Export SVG', null),
      sendCut, wizard, ...pick('File', 'RIP and Print…', 'RIP and Print the whole'), null,
      ['Gang up open designs on one sheet…', () => setDialog({ kind: 'gang' }), '', tabs.length < 2], ['RIP and Print all pages…', printAllPages, '', PG.pageCount(doc) < 2], ['Send proof to the customer (InkFlow)…', () => setDialog({ kind: 'proof' })], ['Save proof PDF…', saveProof], null, ...pick('File', 'Job info'),
    ],
    Edit: base.Edit,
    View: [
      ...pick('View', 'Fit page', 'Zoom to selection', 'Actual size', 'Zoom in', 'Zoom out', null, 'Wireframe'),
      [check(opts.showPage !== false, 'Show the page'), () => setOpts((o) => ({ ...o, showPage: o.showPage === false }))],
      ...pick('View', 'Show grid', null, 'Snap to grid', 'Snap to guides', 'Snap to objects'), null,
      ...Object.keys(UNITS).map((u) => [check(unit === u, `Units: ${u === 'in' ? 'inches' : u === 'mm' ? 'millimeters' : 'centimeters'}`), () => setOpts((o) => ({ ...o, units: u }))]),
    ],
    Layout: [
      ['Page setup…', pageSetup], ['Switch page orientation', swapPage], ...pick('Arrange', 'Fit page to selected'), null,
      ...pick('View', 'Grid spacing', 'Add guide'),
      ['Guides through the page center', () => apply((d) => ({ ...d, guides: { x: [...d.guides.x, d.page.w / 2], y: [...d.guides.y, d.page.h / 2] } }))],
      ...pick('View', 'Clear guides'), null,
      ...pick('Arrange', 'Step and repeat', 'Fill the page', 'Circle array', 'Nest on the page', 'Auto serialize'), null,
      ['Banner hems & grommets…', () => PD('banner', 'Banner hems & grommets', [
        { key: 'hem', label: 'Hem on each side (0 = none)', type: 'in', default: 25.4, help: 'The page grows by this much on every side and fold guides are added' },
        { key: 'grom', label: 'Add grommet marks', type: 'bool', default: true },
        { key: 'sp', label: 'Grommets about every', type: 'in', default: 609.6 },
      ], (v) => { fx((d) => FX.bannerFinish(d, { hemMm: Math.max(0, v.hem), grommets: !!v.grom, spacingMm: Math.max(50, v.sp) })); setTimeout(() => canvas.current?.fit(), 30); })],
      null,
      ['Add a page', () => newPage(false)], ['Duplicate this page', () => newPage(true)], ['Delete this page', dropPage, '', PG.pageCount(doc) < 2],
    ],
    Arrange: [
      ...pick('Arrange', 'Bring to front', 'Bring forward', 'Send backward', 'Send to back', null, 'Align left', 'Align centers', 'Align right', 'Align top', 'Align middles', 'Align bottom', 'Center on page', null,
        'Distribute across', 'Distribute down', 'Spacing…', null),
      ['Move by…', () => PD('moveby', 'Move', [{ key: 'dx', label: 'Right (minus = left)', type: 'in', default: 25.4 }, { key: 'dy', label: 'Down (minus = up)', type: 'in', default: 0 }],
        (v) => apply((d) => D.move(d, ids, v.dx, v.dy))), '', !S(1)],
      ['Rotate by…', () => PD('rotby', 'Rotate', [{ key: 'deg', label: 'Angle (clockwise)', type: 'num', default: 45, unit: '°' }],
        (v) => { const b = D.selBounds(selObjs); apply((d) => D.rotateSel(d, ids, v.deg, { x: b.cx, y: b.cy })); }), '', !S(1)],
      ...pick('Arrange', 'Scale by', 'Fit to page', null, 'Rotate 90° right', 'Rotate 90° left', 'Mirror horizontal', 'Mirror vertical', 'Clear transform'),
    ],
    Objects: [
      ...pick('Arrange', 'Group', 'Ungroup', null), ...pick('Edit', 'Duplicate'), ...pick('Arrange', 'Lock', 'Unlock all', 'Hide', 'Show all'), null,
      ['Object list', () => setTab('objects')], ['Object properties', () => setTab('props')], null,
      ['Sign symbols & layouts…', () => setDialog({ kind: 'symbols' })],
    ],
    Effects: [
      ...pick('Effects', 'Outline…'),
      ['Outlining module (outlines + inline)…', () => PD('outlines', 'Outlining module', [
        { key: 'n', label: 'Outlines', type: 'select', default: '2', options: [['0', 'None'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']] },
        { key: 'd', label: 'Each outline', type: 'in', default: 3.175 },
        { key: 'c1', label: 'First outline color', type: 'color', default: '#ffffff' },
        { key: 'c2', label: 'Second outline color', type: 'color', default: '#000000' },
        { key: 'in', label: 'Inline width (0 = none)', type: 'in', default: 0 },
        { key: 'ic', label: 'Inline color', type: 'color', default: '#ffffff' },
      ], (v) => fx((d) => FX.outlineSet(d, ids, { count: Number(v.n), distMm: Math.max(0.1, v.d), colors: [v.c1, v.c2], inlineMm: Math.max(0, v.in), inlineColor: v.ic }))), '', !S(1)],
      ...pick('Effects', 'Shadow…', 'Blend…', 'Distort…', 'Stripe…', null, 'Rhinestone'),
      ['Stencil bridges…', () => PD('stencil', 'Stencil bridges', [
        { key: 'w', label: 'Bridge width', type: 'in', default: 3, step: 0.01, help: 'Joins the middles of O, A, R, B… to the stencil' },
        { key: 'dir', label: 'Bridges run', type: 'select', default: 'vertical', options: [['vertical', 'Up and down'], ['horizontal', 'Left and right']] },
      ], (v) => fx((d) => FX.stencil(d, ids, { widthMm: Math.max(0.5, v.w), direction: v.dir }))), '', !S(1)],
      ['Knockout (block with the design cut out)…', () => PD('knockout', 'Knockout', [
        { key: 'm', label: 'Margin around the design', type: 'in', default: 12.7 }, { key: 'r', label: 'Corner radius', type: 'in', default: 0 },
      ], (v) => fx((d) => FX.knockoutBlock(d, ids, { marginMm: Math.max(0, v.m), radiusMm: Math.max(0, v.r) }))), '', !S(1)],
      null, ...pick('Effects', 'Rectangle finisher', 'Shape finisher', 'Trim marks'),
    ],
    Images: [
      ['Import a picture…', () => doImport(false)], null,
      ['Vectorize (trace the picture to shapes)…', () => traceDlg(false), '', !pic],
      ['Contour cut around the picture…', () => traceDlg(true), '', !pic], null,
      ['Clean up logo (take the background off)…', () => setDialog({ kind: 'pictools', mode: 'clean' }), '', !pic],
      ['Fix low resolution (enlarge)…', () => setDialog({ kind: 'pictools', mode: 'enlarge' }), '', !pic],
      ['Find the brand colours…', () => setDialog({ kind: 'pictools', mode: 'colors' }), '', !pic],
    ],
    Text: [['Type new text', () => setTool('text'), 'T'], ['✨ Sign layout from wording…', () => setDialog({ kind: 'signlayout' })], ['Name list / variable data…', () => setDialog({ kind: 'names' }), '', !textObjs.length], ...base.Text],
    Curves: [
      ...base.Effects.filter((x) => x && x[0].startsWith('Combine › ')).map((x) => [x[0].slice(10), ...x.slice(1)]), null,
      ...pick('Effects', 'Outline…', 'Create cut contour…'), null,
      ...pick('Arrange', 'Compound', 'Break apart'), ['Convert to curves', () => toOutlinesIds(ids), 'Ctrl+Q', !textObjs.length], ...pick('Effects', 'Reduce nodes'),
      ['Edit nodes', () => setTool('node'), 'N'], ['Draw with the pen', () => setTool('pen'), 'P'],
    ],
    Colors: [
      ['Fill color…', () => PD('fillc', 'Fill color', [{ key: 'color', label: 'Color', type: 'color', default: selObjs[0]?.fill?.color || '#000000' }], (v) => setFillColor(v.color))],
      ['Outline color…', () => PD('strokec', 'Outline', [{ key: 'color', label: 'Color', type: 'color', default: selObjs[0]?.stroke?.color || '#000000' }, { key: 'width', label: 'Thickness', type: 'in', default: selObjs[0]?.stroke?.width || 0.5, step: 0.01 }],
        (v) => apply((d) => D.update(d, ids, (o) => (o.type === 'image' ? {} : { stroke: { color: v.color, width: Math.max(0, v.width) } })))), '', !S(1)],
      ['No fill', () => setFillColor(null)], ['No outline', () => setStrokeColor(null)], null,
      ['Make a cut line (CutContour)', makeCut, '', !S(1)], ...pick('Edit', 'Select same color', 'Select all cut lines'), null,
      ['Add the fill color to the palette', () => { const c = selObjs[0]?.fill?.color; if (c) setSwatches((s) => (s.includes(c) ? s : [...s, c])); }, '', !selObjs[0]?.fill?.color],
      ['Fill & outline panel', () => setTab('fill')],
    ],
    Tools: [
      sendCut, wizard, null, ...pick('Effects', 'Create cut contour…', 'Rectangle contour cut', 'Page contour cut'), null,
      [doc.marks ? 'Change registration marks…' : 'Place registration marks…', marksDlg], ['Remove registration marks', removeMarks, '', !doc.marks], null,
      ['Print & cut alignment test…', () => setDialog({ kind: 'align' })], ['Preflight…', () => setDialog({ kind: 'preflight', purpose: doc.objects.some((o) => o.cut) ? 'printcut' : 'print' })], null,
      ...pick('Text', 'QR code', 'Barcode'), null, ['Nudge distance…', nudgeDlg], ...pick('View', 'Grid spacing'), ...pick('File', 'Job info'),
    ],
    Window: [
      ['New design', newDoc, 'Ctrl+N'], ['Close this design', () => closeTab(tabId)], null,
      ...tabs.map((t) => { const d = t.id === tabId ? doc : parked.current.get(t.id)?.doc; return [check(t.id === tabId, d?.name || 'Untitled'), () => switchTab(t.id)]; }),
    ],
    Help: [
      ['Keyboard shortcuts…', () => setDialog({ kind: 'keys' })], null,
      ['Make a support file for Claude', async () => { try { const f = await api.support.make({ screen: 'Design & Cut', doc: { name: doc.name, objects: doc.objects.length, page: doc.page, pages: PG.pageCount(doc) } }); flash(`Support file saved: ${f} — attach it in the chat with Claude`); } catch (e) { flash(e.message); } }],
    ],
  };
  function caseAll(mode) {
    Promise.all(textObjs.map((o) => retext(o, { text: changeCase(o.text, mode) })))
      .then((made) => apply((d) => ({ ...d, objects: d.objects.map((o) => made.find((m) => m.id === o.id) || o) })))
      .catch((e) => flash(e.message));
  }
  function toOutlinesDoc(d, list) { return { ...d, objects: d.objects.map((o) => (list.includes(o.id) && o.type === 'text' ? toOutlines(o) : o)) }; }
  function addCentered(o) {
    const d = docRef.current;
    o.x = (d.page.w - o.w) / 2; o.y = (d.page.h - o.h) / 2;
    apply((x) => ({ ...x, objects: [...x.objects, o] }));
    setSel([o.id]);
  }
  function startEditText(o) {
    setTextEdit({ id: o.id, x: o.x, y: o.y, text: o.text });
  }
  function nestSel() {
    const d = docRef.current;
    const units = [];
    const seen = new Set();
    for (const o of selObjs) {
      if (seen.has(o.id)) continue;
      const u = o.groupId ? selObjs.filter((x) => x.groupId === o.groupId) : [o];
      u.forEach((x) => seen.add(x.id));
      const b = D.selBounds(u);
      units.push({ id: units.length, ids: u.map((x) => x.id), w: b.w, h: b.h, b });
    }
    const gap = 6.35, margin = 6.35;
    const placed = nest(units.map((u) => ({ id: u.id, w: u.h, h: u.w })), d.page.w - 2 * margin, { gap, allowRotate: true });
    let out = d;
    for (const p of placed) {
      const u = units[p.id];
      if (p.rotated) out = D.rotateSel(out, u.ids, 90, { x: u.b.cx, y: u.b.cy });
      const nb = D.selBounds(out.objects.filter((o) => u.ids.includes(o.id)));
      out = D.move(out, u.ids, margin + p.y - nb.minX, margin + p.x - nb.minY);
    }
    apply(() => out);
    const all = D.selBounds(out.objects.filter((o) => sel.includes(o.id)));
    if (all && all.maxY > d.page.h) flash(`Nested — it needs ${(all.maxY / MM).toFixed(1)}″ of height; the page is ${(d.page.h / MM).toFixed(1)}″`);
  }
  function contourCutDlg() { setTab('contour'); if (!selObjs.length) flash('Select the art to go around'); }
  function quickContourDlg() {
    PD('contour', 'Contour cut', [
      { key: 'offset', label: 'Distance from the art', type: 'in', default: 1.5875, help: 'Bleed/border around stickers; 0 cuts on the edge' },
      { key: 'corners', label: 'Corners', type: 'select', options: [['round', 'Round'], ['miter', 'Sharp'], ['square', 'Square']], default: 'round' },
      { key: 'outer', label: 'Outer edge only (no cuts inside letters)', type: 'bool', default: true },
    ], (v) => fx((d) => FX.contourCut(d, ids, { offsetMm: v.offset, corners: v.corners, outerOnly: v.outer })));
  }
  function traceDlg(asCut) {
    const o = selObjs[0];
    PD(asCut ? 'tracecut' : 'trace', asCut ? 'Contour cut around the picture' : 'Trace picture to shapes', [
      { key: 'mode', label: 'Find the shape by', type: 'select', options: [['alpha', 'Transparent background'], ['notbg', 'Not the background color'], ['dark', 'Dark areas']], default: 'notbg' },
      { key: 'threshold', label: 'Threshold', type: 'num', default: 128, help: '0–255' },
      ...(asCut ? [{ key: 'offset', label: 'Distance from the art', type: 'in', default: 1.5875 }, { key: 'frame', label: 'Just cut the picture\'s rectangle', type: 'bool', default: false }] : []),
    ], async (v) => {
      if (asCut && v.frame) { fx((d) => FX.contourCut(d, [o.id], { offsetMm: v.offset, corners: 'miter' })); return; }
      const made = await traceImage(o, { mode: v.mode, threshold: v.threshold, offsetMm: v.offset, asCut });
      apply((d) => {
        const i = d.objects.findIndex((x) => x.id === o.id);
        const objs = d.objects.slice();
        objs.splice(i + 1, 0, made);
        return { ...d, objects: objs };
      });
      setSel([made.id]);
    });
  }

  // ---- keyboard ----
  const handlers = useRef({});
  handlers.current = { openPrint: (w) => openPrint(w), undo, redo, copy, paste, del, dup, save, open, newDoc, doImport, apply, fx, ids, selObjs, textObjs, setDialog, menus, nudge: (opts.nudgeIn || 0.1) * MM };
  useEffect(() => {
    if (!active) return undefined;
    const h = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (document.querySelector('.modal-back')) return;
      const H = handlers.current;
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const run = (fn) => { e.preventDefault(); fn(); };
      if (ctrl) {
        if (k === 'z' && !e.shiftKey) return run(H.undo);
        if (k === 'y' || (k === 'z' && e.shiftKey)) return run(H.redo);
        if (k === 'c') return run(H.copy);
        if (k === 'v') return run(H.paste);
        if (k === 'x') return run(() => { H.copy(); H.del(); });
        if (k === 'd') return run(H.dup);
        if (k === 's') return run(H.save);
        if (k === 'o') return run(H.open);
        if (k === 'n') return run(H.newDoc);
        if (k === 'i') return run(() => H.doImport(false));
        if (k === 'p') return run(() => H.openPrint('art'));
        if (k === 'l' && !e.altKey) return run(() => H.setDialog({ kind: 'cut' }));
        if (k === 'a') return run(() => setSel(docRef.current.objects.filter((o) => !o.locked && !o.hidden).map((o) => o.id)));
        if (k === 'g') return run(() => H.apply((d) => (e.shiftKey ? D.ungroup(d, H.ids) : D.group(d, H.ids))));
        if (k === 'k') return run(() => H.fx((d) => (e.shiftKey ? FX.breakApart(d, H.ids) : FX.compound(d, H.ids))));
        if (k === 'w' && e.shiftKey) return run(() => setOpts((o) => ({ ...o, wire: !o.wire })));
        if (k === 'w') return run(() => H.fx((d) => FX.combine(d, H.ids, 'weld')));
        if (k === 'q') return run(() => toOutlinesIds(H.ids));
        if (k === 'm') return run(() => H.apply((d) => D.mirror(d, H.ids, 'h')));
        if (k === 'e') return run(() => H.apply((d) => D.align(D.align(d, H.ids, 'hcenter', true), H.ids, 'vcenter', true)));
        if (k === '0') return run(() => canvas.current?.fit());
        if (k === '1') return run(() => canvas.current?.actual());
        if (k === '2') return run(() => canvas.current?.fitSelection());
        if (k === '=' || k === '+') return run(() => canvas.current?.zoomBy(1.4));
        if (k === '-') return run(() => canvas.current?.zoomBy(1 / 1.4));
        if (e.key === ']') return run(() => H.apply((d) => D.reorder(d, H.ids, e.shiftKey ? 'front' : 'forward')));
        if (e.key === '[') return run(() => H.apply((d) => D.reorder(d, H.ids, e.shiftKey ? 'back' : 'backward')));
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (tool === 'node' && canvas.current?.hasNode()) return run(() => canvas.current.deleteNode());
        return run(H.del);
      }
      if (e.key === 'Escape') {
        if (canvas.current?.hasPen()) return run(() => canvas.current.cancelPen());
        return run(() => { setSel([]); setTool('select'); setWelcome(false); });
      }
      if (e.key === 'Enter') {
        if (canvas.current?.hasPen()) return run(() => canvas.current.finishPen(false));
        if (H.textObjs.length === 1) return run(() => startEditText(H.textObjs[0]));
      }
      if (e.key.startsWith('Arrow') && H.ids.length) {
        const step = e.shiftKey ? H.nudge * 10 : H.nudge;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        return run(() => H.apply((d) => D.move(d, H.ids, dx, dy), 'nudge'));
      }
      if (KEY_TOOLS[k] && !e.altKey) return run(() => setTool(KEY_TOOLS[k]));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [active, tool]);

  // close menus on outside click
  useEffect(() => {
    if (!menu) return undefined;
    const h = (e) => { if (!e.target.closest('.dz-menubar')) setMenu(null); };
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, [menu]);

  // ---- RIP and Print: the art's box (like Flexi) or the whole page, previewed in the Print window ----
  const openPrint = async (what) => {
    const d = docRef.current;
    const vis = d.objects.filter((o) => !o.hidden);
    if (!vis.length) { flash('Nothing to print yet'); return; }
    const whole = what === 'page';
    preflightNote('print');
    let scene = toScene(d);
    if (!whole) {
      const b = D.selBounds(vis.filter((o) => !o.cut).length ? vis.filter((o) => !o.cut) : vis);
      scene = cropScene(scene, b);
    }
    setBusy('Getting the job ready…');
    try {
      const preview = await api.design.pdfBytes(scene, 'omit');
      setDialog({ kind: 'printwin', scene, preview, whole });
    } catch (e) { flash(e.message); } finally { setBusy(''); }
  };
  // ---- output helpers ----
  const cutLines = doc.objects.filter((o) => o.cut && !o.hidden).flatMap(D.placedPaths);

  const setBox = (box, keepRatio) => apply((d) => D.setSelBox(d, sel, box, keepRatio));
  const sb = D.selBounds(selObjs);
  const textOverlay = textEdit && (() => {
    const left = view.vx + textEdit.x * view.z, top = view.vy + textEdit.y * view.z;
    return (
      <textarea className="dz-textedit" autoFocus ref={(el) => { if (el && document.activeElement !== el) setTimeout(() => el.focus(), 0); }} style={{ left, top }} value={textEdit.text} placeholder="Type, then click away (Ctrl+Enter)"
        onChange={(e) => setTextEdit({ ...textEdit, text: e.target.value })} onBlur={commitTextEdit}
        onKeyDown={(e) => { if (e.key === 'Escape') { setTextEdit(null); } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.target.blur(); e.stopPropagation(); }} />
    );
  })();

  return (
    <div className="dz" onDragOver={(e) => e.preventDefault()}>
      {/* menu bar */}
      <div className="dz-menubar chrome">
        {Object.entries(menus).map(([name, items]) => (
          <div key={name} className="dz-menu">
            <button className={`dz-menu-btn ${menu === name ? 'on' : ''}`} onClick={() => setMenu(menu === name ? null : name)} onPointerEnter={() => menu && setMenu(name)}>{name}</button>
            {menu === name && (
              <div className="dz-menu-list menu">
                {items.map((it, i) => (it ? (
                  <button key={i} disabled={!!it[3]} title={it[4] || ''} onClick={() => { setMenu(null); it[1](); }}>
                    <span>{it[0]}</span><small>{it[2] || ''}</small>
                  </button>
                ) : <hr key={i} />))}
              </div>
            )}
          </div>
        ))}
        <div className="dz-title">InkSign Design</div>
      </div>

      {/* main toolbar */}
      <div className="dz-main chrome">
        <TB ic="new" tip="New design (Ctrl+N)" act={newDoc} />
        <TB ic="open" tip="Open a saved design (Ctrl+O)" act={open} />
        <TB ic="save" tip="Save (Ctrl+S)" act={save} />
        <i className="dz-sep" />
        <TB ic="import" tip="Import PDF, AI, EPS, SVG, DXF or pictures (Ctrl+I)" act={() => doImport(false)} label="Import" />
        <TB ic="export" tip="Export a PDF" act={() => exportAs('pdf')} />
        <i className="dz-sep" />
        <TB ic="scissors" tip="Cut to the clipboard (Ctrl+X)" dis={!S(1)} act={() => { copy(); del(); }} />
        <TB ic="copy" tip="Copy (Ctrl+C)" dis={!S(1)} act={copy} />
        <TB ic="paste" tip="Paste (Ctrl+V)" dis={!clip.current} act={paste} />
        <TB ic="dup" tip="Duplicate (Ctrl+D)" dis={!S(1)} act={dup} />
        <TB ic="trash" tip="Delete (Del)" dis={!S(1)} act={del} />
        <i className="dz-sep" />
        <TB ic="undo" tip="Undo (Ctrl+Z)" dis={!hist.current.canUndo} act={undo} />
        <TB ic="redo" tip="Redo (Ctrl+Y)" dis={!hist.current.canRedo} act={redo} />
        <i className="dz-sep" />
        <TB ic="group" tip="Group (Ctrl+G)" dis={!S(2)} act={() => apply((d) => D.group(d, sel))} />
        <TB ic="ungroup" tip="Ungroup (Ctrl+Shift+G)" dis={!selObjs.some((o) => o.groupId)} act={() => apply((d) => D.ungroup(d, sel))} />
        <TB ic="front" tip="Bring to front" dis={!S(1)} act={() => apply((d) => D.reorder(d, sel, 'front'))} />
        <TB ic="back" tip="Send to back" dis={!S(1)} act={() => apply((d) => D.reorder(d, sel, 'back'))} />
        <i className="dz-sep" />
        <TB ic="weld" tip="Weld (Ctrl+W)" dis={!S(1)} act={() => fx((d) => FX.combine(d, sel, 'weld'))} />
        <TB ic="contour" tip="Contour cut around the selection" dis={!S(1)} act={contourCutDlg} />
        <i className="dz-sep" />
        <TB ic="zoomIn" tip="Zoom in (Ctrl+=)" act={() => canvas.current?.zoomBy(1.4)} />
        <TB ic="zoomOut" tip="Zoom out (Ctrl+-)" act={() => canvas.current?.zoomBy(1 / 1.4)} />
        <TB ic="fit" tip="Fit the page (Ctrl+0)" act={() => canvas.current?.fit()} />
        <TB ic="fitSel" tip="Zoom to the selection (Ctrl+2)" dis={!S(1)} act={() => canvas.current?.fitSelection()} />
        <div className="dz-actions">
          <TB ic="print" tip="RIP and Print (Ctrl+P)" act={() => openPrint('art')} label="Print" />
          <TB ic="cutter" tip="Send to be Cut (Ctrl+L)" act={() => setDialog({ kind: 'cut' })} label="Cut" />
          <TB ic="printcut" tip="Contour Cutting Wizard: print with registration marks, then contour cut" act={() => setDialog({ kind: 'printcut' })} label="Print & Cut" cls="primary" />
        </div>
      </div>

      {/* property bar */}
      <div className="dz-propbar chrome">
        {sb ? (
          <>
            <span className="dz-pb-label">{selObjs.length === 1 ? (selObjs[0].name || selObjs[0].type) : `${selObjs.length} selected`}</span>
            <PB label="X" mm={sb.minX} unit={unit} onCommit={(v) => setBox({ x: v })} />
            <PB label="Y" mm={sb.minY} unit={unit} onCommit={(v) => setBox({ y: v })} />
            <PB label="W" mm={sb.w} unit={unit} onCommit={(v) => setBox({ w: Math.max(0.1, v) }, opts.lockRatio !== false)} />
            <PB label="H" mm={sb.h} unit={unit} onCommit={(v) => setBox({ h: Math.max(0.1, v) }, opts.lockRatio !== false)} />
            <TB ic="link" tip="Keep proportions" on={opts.lockRatio !== false} act={() => setOpts((o) => ({ ...o, lockRatio: o.lockRatio === false }))} />
            <i className="dz-sep" />
            <TB ic="rotL" tip="Rotate 90° left" act={() => apply((d) => D.rotateSel(d, sel, -90, { x: sb.cx, y: sb.cy }))} />
            <TB ic="rotR" tip="Rotate 90° right" act={() => apply((d) => D.rotateSel(d, sel, 90, { x: sb.cx, y: sb.cy }))} />
            <TB ic="flipH" tip="Mirror horizontal (Ctrl+M)" act={() => apply((d) => D.mirror(d, sel, 'h'))} />
            <TB ic="flipV" tip="Mirror vertical" act={() => apply((d) => D.mirror(d, sel, 'v'))} />
            <i className="dz-sep" />
            {[['left', 'alignL'], ['hcenter', 'alignC'], ['right', 'alignR'], ['top', 'alignT'], ['vcenter', 'alignM'], ['bottom', 'alignB']].map(([a, ic]) => (
              <TB key={a} ic={ic} tip={`Align ${a === 'hcenter' ? 'centers' : a === 'vcenter' ? 'middles' : a}${selObjs.length === 1 ? ' (to the page)' : ''}`} act={() => apply((d) => D.align(d, sel, a))} />
            ))}
          </>
        ) : (
          <>
            <span className="dz-pb-label">Page</span>
            <select className="dz-pb-select" value="" title="Page size" onChange={(e) => { const q = PAGE_PRESETS[Number(e.target.value)]; if (q) { apply((d) => ({ ...d, page: { ...d.page, w: q[1] * MM, h: q[2] * MM } })); setTimeout(() => canvas.current?.fit(), 30); } }}>
              <option value="">{len(doc.page.w)} × {len(doc.page.h)}</option>
              {PAGE_PRESETS.map((q, i) => <option key={q[0]} value={i}>{q[0]}</option>)}
            </select>
            <PB label="W" mm={doc.page.w} unit={unit} onCommit={(v) => apply((d) => ({ ...d, page: { ...d.page, w: Math.max(5, v) } }))} />
            <PB label="H" mm={doc.page.h} unit={unit} onCommit={(v) => apply((d) => ({ ...d, page: { ...d.page, h: Math.max(5, v) } }))} />
            <TB ic="swap" tip="Switch the page between wide and tall" act={swapPage} />
            <button className="dz-tb" title="Page setup: size and material color" onClick={pageSetup}>Settings</button>
          </>
        )}
        {tool === 'shape' && (
          <label className="dz-pb-shape">Shape
            <select value={shapeKind} onChange={(e) => setShapeKind(e.target.value)}>{SHAPES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </label>
        )}
        <div className="dz-pb-end">
          <label className="dz-pb-shape">Units
            <select value={unit} onChange={(e) => setOpts((o) => ({ ...o, units: e.target.value }))}><option value="in">inches</option><option value="mm">mm</option><option value="cm">cm</option></select>
          </label>
          <PB label="Nudge" mm={(opts.nudgeIn || 0.1) * MM} unit={unit} onCommit={(v) => { if (v > 0) setOpts((o) => ({ ...o, nudgeIn: v / MM })); }} />
        </div>
      </div>

      {/* toolbox: two columns, like VinylMaster's */}
      <div className="dz-tools chrome">
        {TOOLS.map(([id, ic, tip]) => (
          <button key={id} className={`dz-tool ${tool === id ? 'on' : ''}`} title={tip} onClick={() => setTool(id)}><Icon name={ic} size={19} /></button>
        ))}
        <button className="dz-tool" title="Bring in a picture or artwork (Ctrl+I)" onClick={() => doImport(false)}><Icon name="image" size={19} /></button>
        <div className="dz-tool-sep" />
        <button className="dz-tool" title="Contour cut around the selection" disabled={!S(1)} onClick={contourCutDlg}><Icon name="contour" size={19} /></button>
        <button className="dz-tool" title="Make the selection a cut line (CutContour)" disabled={!S(1)} onClick={makeCut}><Icon name="scissors" size={19} /></button>
        <button className="dz-tool" title="Objects list" onClick={() => setTab('objects')}><Icon name="layers" size={19} /></button>
        <button className="dz-tool" title="Send to be Cut (Ctrl+L)" onClick={() => setDialog({ kind: 'cut' })}><Icon name="cutter" size={19} /></button>
        <div className="dz-tool-fill">
          <span title="Fill for new shapes" style={{ background: opts.newFill?.type === 'none' ? 'transparent' : opts.newFill?.color || '#000' }} />
          <span title="Outline for new shapes" className="dz-tool-stroke" style={{ borderColor: opts.newStroke?.color || '#666' }} />
        </div>
      </div>

      {/* design tabs */}
      <div className="dz-doctabs chrome">
        {tabs.map((t) => {
          const cur = t.id === tabId;
          const d = cur ? doc : parked.current.get(t.id)?.doc;
          const isDirty = cur ? dirty : parked.current.get(t.id)?.dirty;
          const path = cur ? filePath : parked.current.get(t.id)?.filePath;
          return (
            <div key={t.id} className={`dz-doctab ${cur ? 'on' : ''}`} title={path || 'Not saved yet'} onClick={() => switchTab(t.id)}>
              <span>{d?.name || 'Untitled'}{isDirty ? ' •' : ''}</span>
              <button title="Close this design" onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}>✕</button>
            </div>
          );
        })}
        <button className="dz-doctab-add" title="New design (Ctrl+N)" onClick={newDoc}>+</button>
      </div>

      {/* canvas */}
      <div className="dz-stage">
        <Canvas ref={canvas} units={unit} doc={doc} sel={sel} setSel={setSel} tool={tool} setTool={setTool} view={view} setView={setView}
          proof={proof} ghost={tab === 'contour' ? ghost : null} opts={opts} shapeKind={shapeKind} live={live} begin={begin} commit={commit} onCursor={setCursor} wire={opts.wire} active={active}
          onTextAt={async (p) => { if (textEdit) { await commitTextEdit(); return; } setTextEdit({ x: p.x, y: p.y, text: '' }); }} onEditText={startEditText} onPick={pickFrom} />
        {textOverlay}
        {busy && <div className="dz-busy">{busy}</div>}
        {recovery && (
          <div className="dz-recover">
            <b>InkSign closed with {recovery.tabs.length} unsaved design{recovery.tabs.length > 1 ? 's' : ''}</b>
            <span className="muted small">{recovery.tabs.map((t) => t.doc.name).join(', ')} · last kept {new Date(recovery.at).toLocaleString()}</span>
            <div className="row"><button className="btn btn-primary" onClick={restore}>Restore</button><button className="btn" onClick={discardRecovery}>Discard</button></div>
          </div>
        )}
        {welcome && !doc.objects.length && !busy && (
          <div className="dz-empty">
            <button className="dz-empty-x" title="Close — start with a blank page" onClick={() => setWelcome(false)}>✕</button>
            <b>New design</b>
            <div className="dz-newsize">
              {[['24 × 12', 24, 12], ['24 × 18 yard sign', 24, 18], ['36 × 24', 36, 24], ['48 × 24 banner', 48, 24], ['72 × 36 banner', 72, 36], ['96 × 48 sheet', 96, 48], ['8.5 × 11', 8.5, 11], ['12 × 18', 12, 18]].map(([l, w, h]) => (
                <button key={l} className={`btn small ${newSize.w === w && newSize.h === h ? 'primary' : ''}`} onClick={() => setNewSize({ w, h })}>{l}</button>
              ))}
            </div>
            <div className="row">
              <label className="dz-pb">W<input type="number" step={0.125} value={newSize.w} onChange={(e) => setNewSize((s) => ({ ...s, w: parseFloat(e.target.value) || 0 }))} /><em>in</em></label>
              <label className="dz-pb">H<input type="number" step={0.125} value={newSize.h} onChange={(e) => setNewSize((s) => ({ ...s, h: parseFloat(e.target.value) || 0 }))} /><em>in</em></label>
              <button className="btn btn-primary" disabled={!(newSize.w > 0.2 && newSize.h > 0.2)} onClick={() => {
                live({ ...docRef.current, page: { ...docRef.current.page, w: newSize.w * MM, h: newSize.h * MM } });
                setWelcome(false); setTimeout(() => canvas.current?.fit(), 30);
              }}>Start</button>
            </div>
            <button className="btn" onClick={() => setDialog({ kind: 'templates' })}>Start from a template…</button>
            <span className="muted small">or bring in artwork</span>
            <div className="row"><button className="btn" onClick={() => { setWelcome(false); doImport(false); }}>Import artwork…</button><button className="btn" onClick={() => { setWelcome(false); doImport(true); }}>Open a PDF / AI / EPS…</button><button className="btn" onClick={() => { setWelcome(false); open(); }}>Open a saved design…</button></div>
            <small className="muted">PDF, AI, EPS, SVG, DXF, PNG and JPG. Text in PDFs comes in as shapes; CutContour lines come in as cut lines.</small>
          </div>
        )}
      </div>

      {/* right panels */}
      <div className="dz-right chrome">
        <div className="seg dz-tabs">
          <button className={tab === 'props' ? 'on' : ''} onClick={() => setTab('props')}>Properties</button>
          <button className={tab === 'fill' ? 'on' : ''} onClick={() => setTab('fill')}>Fill</button>
          <button className={tab === 'objects' ? 'on' : ''} onClick={() => setTab('objects')}>Objects</button>
          <button className={tab === 'contour' ? 'on' : ''} onClick={() => setTab('contour')}>Contour</button>
        </div>
        <div className="dz-right-body">
          {tab === 'props' && (selObjs.length
            ? <ObjectProps objs={selObjs} apply={apply} setBox={setBox} fonts={fonts} onText={(o, p) => { if (p.font) setOpts((x) => ({ ...x, lastFont: { file: p.font, name: p.fontName } })); if (p.sizeMm) setOpts((x) => ({ ...x, lastSize: p.sizeMm })); onText(o, p); }}
              onOutline={toOutlinesIds} onTraceCut={() => traceDlg(true)} onEditPdf={editPdfAsShapes} />
            : <PageProps doc={doc} setPage={(patch) => apply((d) => ({ ...d, ...patch }), 'page')} stats={stats} />)}
          {tab === 'fill' && <FillStroke objs={selObjs.filter((o) => !o.cut)} apply={apply} swatches={swatches} addSwatch={(c) => setSwatches((s) => (s.includes(c) ? s : [...s, c]))} />}
          {tab === 'contour' && (
            <ContourPanel count={selObjs.length} hasImage={selObjs.some((o) => o.type === 'image')} unit={unit} units={UNITS} page={doc.page} marks={doc.marks || null}
              sig={selObjs.map((o) => [o.id, o.x, o.y, o.w, o.h, o.rot, o.flipX, o.flipY, o.text || '', o.paths ? o.paths.length : 0].join(',')).join(';')}
              compute={contourCompute} onPreview={setGhost} onApply={contourApply} onMarks={marksDlg} onRemoveMarks={removeMarks} />
          )}
          {tab === 'objects' && <ObjectList doc={doc} sel={sel} setSel={setSel} apply={apply} />}
        </div>
      </div>

      {/* color palette down the right edge: left-click fills, right-click outlines */}
      <div className="dz-palette chrome" onContextMenu={(e) => e.preventDefault()}>
        <button className="dz-sw dz-sw-none" title="No fill (right-click: no outline)" onClick={() => setFillColor(null)} onContextMenu={(e) => { e.preventDefault(); setStrokeColor(null); }}>⌀</button>
        <button className="dz-sw dz-sw-cut" title="CutContour — make this a cut line" onClick={makeCut}>✂</button>
        <select className="dz-pal-pick" value={palette} title="Color library: sign colors or a vinyl line" onChange={(e) => { setPalette(e.target.value); saveJson('inksign.dz.palette', e.target.value); }}>
          <option value="sign">Sign</option>
          {Object.keys(VINYL_LIBRARIES).map((k) => <option key={k} value={k}>{k.replace('Oracal ', 'O ')}</option>)}
        </select>
        {palette !== 'sign' && VINYL_LIBRARIES[palette]
          ? VINYL_LIBRARIES[palette].map((v) => (
            <button key={v.name} className="dz-sw" style={{ background: v.hex }} title={`${v.name} (screen color is close, not exact) — left: fill · right: outline`} onClick={() => setFillColor(v.hex, v.name)} onContextMenu={(e) => { e.preventDefault(); setStrokeColor(v.hex); }} />
          ))
          : [...SIGN_SWATCHES, ...MORE_SWATCHES, ...swatches.filter((c) => ![...SIGN_SWATCHES, ...MORE_SWATCHES].some(([x]) => x === c)).map((c) => [c, c])].map(([c, n]) => (
            <button key={c} className="dz-sw" style={{ background: c }} title={`${n} (left: fill · right: outline)`} onClick={() => setFillColor(c)} onContextMenu={(e) => { e.preventDefault(); setStrokeColor(c); }} />
          ))}
      </div>

      {/* view switches */}
      <div className="dz-bottom chrome">
        <div className="dz-pages" title="Pages in this design">
          <button className="dz-tb" disabled={PG.pageIndex(doc) === 0} onClick={() => goPage(PG.pageIndex(doc) - 1)}>◀</button>
          <span>Page {PG.pageIndex(doc) + 1} of {PG.pageCount(doc)}</span>
          <button className="dz-tb" disabled={PG.pageIndex(doc) >= PG.pageCount(doc) - 1} onClick={() => goPage(PG.pageIndex(doc) + 1)}>▶</button>
          <button className="dz-tb" title="Add a page after this one" onClick={() => newPage(false)}>+</button>
          {PG.pageCount(doc) > 1 && <button className="dz-tb" title="Delete this page" onClick={dropPage}>✕</button>}
        </div>
        <span className="dz-bottom-label">View</span>
        <TB ic="page" label="Page" tip="Show or hide the page" on={opts.showPage !== false} act={() => setOpts((o) => ({ ...o, showPage: o.showPage === false }))} />
        <TB ic="grid" label="Grid" tip="Show or hide the grid" on={!!opts.showGrid} act={() => setOpts((o) => ({ ...o, showGrid: !o.showGrid }))} />
        <TB ic="snap" label="Snap" tip="Snap to guides, the page and other objects" on={!!(opts.snapGuides && opts.snapObjects)} act={() => setOpts((o) => { const on = !(o.snapGuides && o.snapObjects); return { ...o, snapGuides: on, snapObjects: on }; })} />
        <TB ic="snap" label="Snap to grid" tip="Snap to the grid" on={!!opts.snapGrid} act={() => setOpts((o) => ({ ...o, snapGrid: !o.snapGrid }))} />
        <TB ic="wire" label="Wireframe" tip="Outlines only (Ctrl+Shift+W)" on={!!opts.wire} act={() => setOpts((o) => ({ ...o, wire: !o.wire }))} />
        <label className={`dz-proof ${proofDev ? 'on' : ''}`} title={proofNote || 'Show the colors as this printer will print them, with its profile from the Color page'}>
          <Icon name="eyedropper" size={15} />
          <select value={proofDev} onChange={(e) => setProofDev(e.target.value)}>
            <option value="">Soft proof off</option>
            {devices.filter((d) => d.kind === 'printer').map((d) => <option key={d.id} value={d.id}>Proof as {d.name}</option>)}
          </select>
        </label>
        {proofNote && <span className="muted small dz-proof-note">{proofNote}</span>}
        <button className="dz-tb" title="Grid spacing" onClick={() => PD('grid', 'Grid', [{ key: 'g', label: 'Grid spacing', type: 'in', default: (opts.gridIn || 0.25) * MM }], (v) => setOpts((o) => ({ ...o, gridIn: Math.max(0.01, v.g / MM) })))}>Settings</button>
        <div className="dz-zoom">
          <TB ic="zoomOut" tip="Zoom out" act={() => canvas.current?.zoomBy(1 / 1.4)} />
          <button className="dz-tb dz-zoom-pct" title="Actual size (Ctrl+1)" onClick={() => canvas.current?.actual()}>{Math.round(((view.z * MM) / 96) * 100)}%</button>
          <TB ic="zoomIn" tip="Zoom in" act={() => canvas.current?.zoomBy(1.4)} />
          <TB ic="fit" tip="Fit the page (Ctrl+0)" act={() => canvas.current?.fit()} />
        </div>
      </div>

      <div className="dz-status chrome">
        <span><em>Cursor</em>{cursor ? `${len(cursor.x)}, ${len(cursor.y)}` : '—'}</span>
        {sb && <span><em>Selection</em>{len(sb.w)} × {len(sb.h)}</span>}
        <span><em>Page</em>{len(doc.page.w)} × {len(doc.page.h)}</span>
        <span><em>Objects</em>{doc.objects.length}</span>
        <span><em>Tool</em>{TOOLS.find((t) => t[0] === tool)?.[2].split(' — ')[0].replace(/ \(.\)$/, '')}</span>
        {(approval || doc.approved) && (
          <span className={`dz-approval ${doc.approved ? (changedSinceApproval ? 'changed' : 'ok') : approval?.status}`}
            title={approval?.notes || ''}>
            {doc.approved
              ? (changedSinceApproval ? '⚠ Changed since it was approved' : `✓ Approved${doc.approved.by ? ` by ${doc.approved.by}` : ''}${doc.approved.locked ? ' · locked' : ''}`)
              : approval.status === 'approved' ? '✓ Approved in InkFlow' : approval.status === 'revisions_requested' ? '✎ Changes asked for' : '… Proof waiting for the customer'}
          </span>
        )}
        {doc.order && (
          <span className="dz-timer">
            <em>Order {doc.order.label}</em>
            {orderTimer
              ? <>⏱ {orderTimer.task} · {Math.floor((Date.now() - orderTimer.start) / 60000)} min <button className="dz-tb" onClick={stopTimer}>Stop</button></>
              : <button className="dz-tb" title="Time the labor on this order — it's added to the order's costs in InkFlow when you stop" onClick={() => startTimer()}>⏱ Start timer</button>}
            <label title="Start a Design / layout timer by itself when an order's artwork opens here"><input type="checkbox" checked={autoTimer} onChange={(e) => { setAutoTimer(e.target.checked); saveJson('inksign.dz.autoTimer', e.target.checked); }} /> auto</label>
          </span>
        )}
        {msg && <span className="dz-msg">{msg}</span>}
      </div>

      {dialog?.kind === 'param' && <ParamDialog {...dialog} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'printwin' && (
        <PrintWindow devices={devices} jobs={jobs} source={dialog.scene ? { scene: dialog.scene } : { pdfBase64: dialog.pdf }} previewPdfBase64={dialog.preview} jobSize={dialog.scene ? { w: dialog.scene.w, h: dialog.scene.h } : { w: dialog.w, h: dialog.h }}
          name={dialog.scene ? doc.name : `${doc.name} (all ${PG.pageCount(doc)} pages)`} inkflow={orderLink(doc)} colorize={colorize} makeProof={makeProof} hasCutLines={!!dialog.scene && dialog.scene.items.some((i) => i.cut)} onClose={() => setDialog(null)} onSent={(t) => { flash(t); onJobsSent && onJobsSent(); }} />
      )}
      {dialog?.kind === 'cut' && <CutWindow inkflow={orderLink(doc)} jobs={jobs} makeProof={makeProof} devices={devices} groupsFor={(what, onlySel) => cutGroups(docRef.current, what, onlySel ? sel : null)} hasCutLines={cutLines.length > 0} hasSelection={sel.length > 0} defaultName={doc.name} onClose={() => setDialog(null)} onSent={(m) => { flash(m); onJobsSent && onJobsSent(); }} />}
      {dialog?.kind === 'printcut' && (
        <PrintCutDialog devices={devices} doc={doc} inkflow={orderLink(doc)} colorize={colorize} sceneFor={(marks) => toScene(docRef.current, { marks })} cutPaths={cutLines} defaultName={doc.name}
          onClose={() => setDialog(null)} onSent={(t) => flash(t)}
          onAddCut={() => { const all = doc.objects.filter((o) => !o.cut && !o.hidden).map((o) => o.id); if (all.length) fx((d) => FX.contourCut(d, all, { offsetMm: 1.5875 })); }} />
      )}
      {dialog?.kind === 'proof' && (
        <Modal title="Send a proof to the customer" onClose={() => setDialog(null)} foot={<><button className="btn" onClick={saveProof}>Save proof PDF…</button><button className="btn" onClick={() => setDialog(null)}>Close</button></>}>
          <p className="muted">The art goes on a letter-size PDF with its finished size, colors, the date and a PROOF watermark, and is attached to the order in InkFlow, ready to send for approval from there.{doc.order ? ` This design is linked to order ${doc.order.label}.` : ' Pick the order next.'}</p>
          <ProofButton order={doc.order || null} makeProof={makeProof} label={doc.order ? `Attach the proof to order ${doc.order.label}` : 'Pick the order and attach the proof'} />
        </Modal>
      )}
      {dialog?.kind === 'gang' && <GangDialog tabs={allTabs()} onClose={() => setDialog(null)} onMake={(o) => { try { makeGang(o); setDialog(null); } catch (e) { flash(e.message); } }} />}
      {dialog?.kind === 'library' && <LibraryDialog onOpen={openFromLibrary} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'fonts' && (
        <Modal title={`Fonts missing in ${dialog.file}`} onClose={() => setDialog(dialog.pages ? { kind: 'pdfpages', ...dialog.pages } : null)} foot={<button className="btn btn-primary" onClick={() => setDialog(dialog.pages ? { kind: 'pdfpages', ...dialog.pages } : null)}>OK</button>}>
          <p className="muted">These fonts aren't inside the file and aren't installed here, so that text came in using a stand-in font. Check the lettering before it's printed or cut. Install the font and open the file again, ask the customer for the file with text converted to outlines, or retype it with the closest font.</p>
          <table className="table">
            <thead><tr><th>Font in the file</th><th>Closest on this PC</th></tr></thead>
            <tbody>{dialog.list.map((x) => <tr key={x.name}><td><b>{x.name}</b></td><td>{x.suggest || <span className="muted">nothing close</span>}</td></tr>)}</tbody>
          </table>
        </Modal>
      )}
      {dialog?.kind === 'symbols' && (
        <Modal title="Sign symbols & layouts" wide onClose={() => setDialog(null)} foot={<button className="btn" onClick={() => setDialog(null)}>Close</button>}>
          {[...new Set(SYMBOLS.map((s) => s.group))].map((g) => (
            <div key={g} className="tp-group">
              <div className="box-title">{g}</div>
              <div className="sym-grid">
                {SYMBOLS.filter((s) => s.group === g).map((s) => (
                  <button key={s.id} className="sym-card" title={s.name} onClick={() => addSymbol(s)}>
                    <svg viewBox="-4 -4 108 108">{s.parts().map((p, i) => <path key={i} d={p.paths.map((q) => `M${q.map((pt) => `${pt.x} ${pt.y}`).join('L')}Z`).join('')} fill={p.color || s.color || '#111'} fillRule="evenodd" />)}</svg>
                    <span>{s.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="tp-group">
            <div className="box-title">Text layouts</div>
            <div className="tp-grid">
              {LAYOUTS.map((l) => (
                <button key={l.id} className="tp-card" onClick={() => addLayout(l)}>
                  <b>{l.name}</b><span className="muted small">{l.lines.map((x) => x[0]).join(' / ')}</span>
                </button>
              ))}
            </div>
          </div>
          <p className="muted small">The symbols are InkSign's own simple drawings for everyday signs. For signs that must meet a code (ADA, OSHA, MUTCD), check the required symbol, size and wording.</p>
        </Modal>
      )}
      {dialog?.kind === 'templates' && (
        <Modal title="New from a template" wide onClose={() => setDialog(null)} foot={<button className="btn" onClick={() => setDialog(null)}>Cancel</button>}>
          {[...new Set(TEMPLATES.map((t) => t.group))].map((g) => (
            <div key={g} className="tp-group">
              <div className="box-title">{g}</div>
              <div className="tp-grid">
                {TEMPLATES.filter((t) => t.group === g).map((t) => (
                  <button key={t.id} className="tp-card" onClick={() => fromTemplate(t)}>
                    <span className="tp-shape" style={{ aspectRatio: `${t.w} / ${t.h}` }}>{t.hemIn ? <i className="tp-hem" /> : null}{t.marks ? <><i className="tp-m tl" /><i className="tp-m tr" /><i className="tp-m bl" /><i className="tp-m br" /></> : null}</span>
                    <b>{t.name}</b><span className="muted small">{t.w}″ × {t.h}″ · {t.kind}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Modal>
      )}
      {dialog?.kind === 'pictools' && selObjs.length === 1 && selObjs[0].type === 'image' && (
        <PictureTools obj={selObjs[0]} mode={dialog.mode} onClose={() => setDialog(null)}
          onApply={(patch, note) => { const id = selObjs[0].id; apply((d) => D.update(d, [id], patch)); setDialog(null); flash(note); }} />
      )}
      {dialog?.kind === 'signlayout' && (
        <SignLayoutDialog page={doc.page} fonts={fonts} onClose={() => setDialog(null)}
          onUse={(objs) => { apply((d) => ({ ...d, objects: [...d.objects, ...objs] })); setSel(objs.map((o) => o.id)); setDialog(null); flash('Layout added — it\'s ordinary text and shapes: double-click a line to change it'); }} />
      )}
      {dialog?.kind === 'preflight' && (
        <Modal title="Preflight" onClose={() => setDialog(null)} foot={<button className="btn" onClick={() => setDialog(null)}>Close</button>}>
          <div className="seg" style={{ marginBottom: 10 }}>
            {[['print', 'Printing'], ['cut', 'Cutting vinyl'], ['printcut', 'Print & cut']].map(([k, l]) => <button key={k} className={dialog.purpose === k ? 'on' : ''} onClick={() => setDialog({ ...dialog, purpose: k })}>{l}</button>)}
          </div>
          <div className="preflight">{preflightDoc(doc, { purpose: dialog.purpose }).map((r, i) => <div key={i} className={`pf-row pf-${r.level}`}><b>{{ ok: '✓', warn: '!', error: '✕', info: '·' }[r.level]}</b><span>{r.text}</span></div>)}</div>
          {PG.pageCount(doc) > 1 && <p className="muted small">Checks the page on screen (page {PG.pageIndex(doc) + 1} of {PG.pageCount(doc)}).</p>}
        </Modal>
      )}
      {dialog?.kind === 'names' && (
        <NameListDialog objs={selObjs.length ? selObjs : textObjs} pages={true}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            if (r.mode === 'pages') {
              apply((d) => {
                let out = d;
                const keepIds = new Set(r.sourceIds);
                r.sets.forEach((objs, i) => { out = i === 0 ? { ...out, objects: [...out.objects.filter((o) => !keepIds.has(o.id)), ...objs] } : PG.addPage(out, { objects: [...d.objects.filter((o) => !keepIds.has(o.id)).map((o) => ({ ...JSON.parse(JSON.stringify(o)), id: D.newId() })), ...objs], name: r.names[i] }); });
                return PG.goToPage(out, PG.pageIndex(d));
              });
              flash(`${r.sets.length} pages made — one per name. Use File › RIP and Print all pages`);
            } else {
              apply((d) => ({ ...d, objects: [...d.objects.filter((o) => !r.sourceIds.includes(o.id)), ...r.sets.flat()] }));
              flash(`${r.sets.length} copies laid out`);
            }
            setSel([]);
          }} />
      )}
      {dialog?.kind === 'align' && <AlignTest devices={devices} onDevicesChanged={onDevicesChanged} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'keys' && (
        <Modal title="Keyboard shortcuts" onClose={() => setDialog(null)} foot={<span />}>
          <div className="dz-keys">{SHORTCUTS.map(([k, t]) => <React.Fragment key={k}><kbd>{k}</kbd><span>{t}</span></React.Fragment>)}</div>
        </Modal>
      )}
      {dialog?.kind === 'jobinfo' && <JobInfo doc={doc} stats={stats} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'serial' && <SerialDialog obj={textObjs[0]} onClose={() => setDialog(null)} onDone={(objs, first) => { apply((d) => ({ ...d, objects: [...d.objects.map((o) => (o.id === first.id ? first : o)), ...objs] })); setSel([first.id, ...objs.map((o) => o.id)]); }} />}
      {dialog?.kind === 'pdfpages' && (
        <Modal title="Import another page" onClose={() => setDialog(null)} foot={<span />}>
          <p className="muted">{dialog.file.name} has {dialog.pages} pages. Page 1 is on the design. Bring in another page:</p>
          <div className="row dz-wrap">
            {Array.from({ length: Math.min(dialog.pages, 60) }, (_, i) => i + 1).filter((n) => n > 1).map((n) => (
              <button key={n} className="btn small" onClick={async () => { try { const r = await importPdfFile(dialog.file, n); addImported(r.objs, `${dialog.file.name} p${n}`); } catch (e) { flash(e.message); } }}>Page {n}</button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

function TB({ ic, tip, act, dis, on, label, cls = '' }) {
  return <button className={`dz-tb ${on ? 'on' : ''} ${cls}`} title={tip} disabled={!!dis} onClick={act}><Icon name={ic} />{label ? <span>{label}</span> : null}</button>;
}

function PB({ label, mm, onCommit, unit = 'in' }) {
  const u = UNITS[unit];
  const fmt = (v) => String(+(v / u.k).toFixed(u.dp));
  const [t, setT] = useState(fmt(mm));
  useEffect(() => setT(fmt(mm)), [mm, unit]);
  return (
    <label className="dz-pb">{label}
      <input type="number" step={u.step} value={t} onChange={(e) => setT(e.target.value)}
        onBlur={() => { const v = parseFloat(t); if (Number.isFinite(v) && fmt(mm) !== t) onCommit(v * u.k); else setT(fmt(mm)); }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { setT(fmt(mm)); e.target.blur(); } }} />
      <em>{unit}</em>
    </label>
  );
}

// A short fingerprint of what the design looks like (not pictures' pixels): to tell whether it changed
// after the customer approved it.
function designSig(d) {
  const PGx = (x) => (x.sheets && x.sheets.length ? x.sheets.flatMap((s, i) => (i === (x.sheet || 0) ? x.objects : s.objects)) : x.objects);
  const txt = PGx(d).map((o) => [o.type, Math.round(o.x * 10), Math.round(o.y * 10), Math.round(o.w * 10), Math.round(o.h * 10), Math.round(o.rot || 0), o.fill?.color || '', o.stroke?.color || '', o.text || '', o.cut ? 1 : 0, o.src ? o.src.length : 0, o.paths ? o.paths.length : 0].join(',')).join(';') + `|${Math.round(d.page.w)}x${Math.round(d.page.h)}`;
  let h = 2166136261;
  for (let i = 0; i < txt.length; i++) { h ^= txt.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// Shared design library (File › Open from the shared library): every design saved to the Nextcloud folder,
// newest first, with a picture, searchable by name or order number.
function LibraryDialog({ onOpen, onClose }) {
  const [st, setSt] = useState(null);
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const load = async () => { const s = await api.library.state(); setSt(s); setList(s.folder ? await api.library.list() : []); };
  useEffect(() => { load(); }, []);
  const shown = (list || []).filter((x) => !q || `${x.name} ${x.order || ''} ${x.folder || ''}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title="Shared design library" wide onClose={onClose} foot={<div className="row"><button className="btn" onClick={async () => { if (await api.library.pickFolder()) load(); }}>{st?.folder ? 'Change folder…' : 'Pick the folder…'}</button><button className="btn" onClick={onClose}>Close</button></div>}>
      {!st ? null : !st.folder ? (
        <p className="muted">Pick a folder inside Nextcloud (for example Nextcloud › InkSign › Designs). Every shop PC that points at the same synced folder sees the same designs. Then use File › Save to the shared library.</p>
      ) : (
        <>
          <div className="row" style={{ marginBottom: 8 }}><input type="text" placeholder="Search by name or order number" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} /><span className="muted small">{st.folder}</span></div>
          {list === null && <p className="muted">Reading the folder…</p>}
          {list && !shown.length && <p className="muted">{list.length ? 'Nothing matches.' : 'No designs saved here yet.'}</p>}
          <div className="lib-grid">
            {shown.slice(0, 300).map((x) => (
              <button key={x.file} className="lib-card panel" onClick={() => onOpen(x.file)} title={x.file}>
                <span className="lib-pic">{x.thumb ? <img alt="" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(x.thumb)}`} /> : null}</span>
                <b>{x.name}</b>
                <span className="muted small">{[x.order && `Order ${x.order}`, x.w && x.h && `${(x.w / MM).toFixed(1)}″ × ${(x.h / MM).toFixed(1)}″`, new Date(x.mtime).toLocaleDateString(), x.savedBy].filter(Boolean).join(' · ')}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

// Gang up open designs (File › Gang up…): pick the tabs and how many of each, and the sheet / roll width
function GangDialog({ tabs, onClose, onMake }) {
  const [picks, setPicks] = useState(() => Object.fromEntries(tabs.map((t) => [t.id, { on: t.doc.objects.length > 0, copies: 1 }])));
  const [widthIn, setWidthIn] = useState(() => Number(loadJson('inksign.dz.gangWidth', 53)) || 53);
  const [gapIn, setGapIn] = useState(0.25);
  const set = (id, patch) => setPicks((p) => ({ ...p, [id]: { ...p[id], ...patch } }));
  const chosen = tabs.filter((t) => picks[t.id]?.on);
  return (
    <Modal title="Gang up designs on one sheet" onClose={onClose} foot={<div className="row"><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" disabled={chosen.length < 1} onClick={() => { saveJson('inksign.dz.gangWidth', widthIn); onMake({ picks: chosen.map((t) => ({ id: t.id, copies: Math.max(1, Math.round(picks[t.id].copies) || 1) })), widthMm: widthIn * MM, gapMm: gapIn * MM }); }}>Make the gang sheet</button></div>}>
      <p className="muted small">The open designs you tick are nested on one new sheet — print it on the HP or cut it in one go. Each design keeps its order: when the sheet is done, every order is marked and pays its share of the material, by area.</p>
      <div className="gang-list">
        {tabs.map((t) => (
          <label key={t.id} className="gang-row">
            <input type="checkbox" checked={!!picks[t.id]?.on} disabled={!t.doc.objects.length} onChange={(e) => set(t.id, { on: e.target.checked })} />
            <span className="gang-name">{t.doc.name}{t.doc.order ? <em> · order {t.doc.order.label}</em> : null}{!t.doc.objects.length ? <em> · empty</em> : null}</span>
            <input type="number" min={1} value={picks[t.id]?.copies || 1} onChange={(e) => set(t.id, { copies: parseInt(e.target.value, 10) || 1 })} title="How many" /> <span className="muted small">copies</span>
          </label>
        ))}
      </div>
      <div className="dz-form">
        <label className="dz-field"><span>Sheet / roll width</span><div className="input-unit"><input type="number" step={1} value={widthIn} onChange={(e) => setWidthIn(Number(e.target.value) || 24)} /><em>in</em></div><small className="muted">53 for the HP 54″ roll, 23 for the Graphtec, 66 for the Titan</small></label>
        <label className="dz-field"><span>Space between</span><div className="input-unit"><input type="number" step={0.0625} value={gapIn} onChange={(e) => setGapIn(Number(e.target.value) || 0)} /><em>in</em></div></label>
      </div>
    </Modal>
  );
}

// Name list / variable data (Text › Name list): one copy of the selected art per name or row. Text with
// {Column} fields gets each row's values; a lone text object is replaced by the first column.
function NameListDialog({ objs, onClose, onDone }) {
  const texts = objs.filter((o) => o.type === 'text');
  const fields = [...new Set(texts.flatMap((o) => fieldsIn(o.text)))];
  const [raw, setRaw] = useState('');
  const [mode, setMode] = useState('grid');
  const [cols, setCols] = useState(1);
  const [gap, setGap] = useState(6.35);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const list = parseList(raw);
  const b = D.selBounds(objs);
  const go = async () => {
    setErr('');
    if (!list.rows.length) { setErr('Paste the names first'); return; }
    if (!texts.length) { setErr('Select the text to fill in (and any art that goes with it)'); return; }
    if (list.rows.length > 500) { setErr('That is more than 500 rows — split the list'); return; }
    setBusy(true);
    try {
      const sets = [];
      for (let i = 0; i < list.rows.length; i++) {
        const row = list.rows[i];
        const c = Math.max(1, Math.round(cols));
        const dx = mode === 'grid' ? (i % c) * (b.w + gap) : 0;
        const dy = mode === 'grid' ? Math.floor(i / c) * (b.h + gap) : 0;
        const gid = objs.length > 1 ? D.newId() : null;
        const made = [];
        for (const o of objs) {
          let n = o.type === 'text' ? await retext(o, { text: fillText(o.text, row, list.headers) }) : JSON.parse(JSON.stringify(o));
          n = { ...n, id: D.newId(), groupId: gid, x: o.x + dx, y: o.y + dy };
          made.push(n);
        }
        sets.push(made);
      }
      onDone({ mode, sets, sourceIds: objs.map((o) => o.id), names: list.rows.map((r) => r[0] || '') });
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Name list / variable data" onClose={onClose} foot={<><span className="error">{err}</span><div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>{busy ? 'Making…' : `Make ${list.rows.length || ''}`}</button></div></>}>
      <p className="muted small">{fields.length ? `The selected text uses ${fields.map((f) => `{${f}}`).join(', ')}. Paste a spreadsheet or CSV with those column names in the first row.` : 'Paste one name per line — each replaces the selected text. Or put {Name}, {Number}… in the text and paste a spreadsheet / CSV with those column names in the first row.'}</p>
      <textarea className="dz-names" rows={8} value={raw} placeholder={fields.length ? `${fields.join(',')}\n…` : 'SMITH\nJONES\nGARCIA'} onChange={(e) => setRaw(e.target.value)} />
      <p className="muted small">{list.rows.length} row{list.rows.length === 1 ? '' : 's'}{list.headers.length > 1 ? ` · columns: ${list.headers.join(', ')}` : ''}{list.rows[0] ? ` · first: ${texts[0] ? fillText(texts[0].text, list.rows[0], list.headers) : ''}` : ''}</p>
      <div className="seg" style={{ margin: '6px 0' }}>
        <button className={mode === 'grid' ? 'on' : ''} onClick={() => setMode('grid')}>Lay them out on this page (cut vinyl)</button>
        <button className={mode === 'pages' ? 'on' : ''} onClick={() => setMode('pages')}>One page per name (print)</button>
      </div>
      {mode === 'grid' && (
        <div className="dz-form">
          <label className="dz-field"><span>Per row</span><input type="number" min={1} value={cols} onChange={(e) => setCols(parseInt(e.target.value, 10) || 1)} /></label>
          <label className="dz-field"><span>Space between</span><div className="input-unit"><input type="number" step={0.0625} value={+(gap / MM).toFixed(3)} onChange={(e) => setGap((parseFloat(e.target.value) || 0) * MM)} /><em>in</em></div></label>
        </div>
      )}
    </Modal>
  );
}

// Auto serialize: copies of a text object with counting numbers (Flexi: Arrange > Auto Serialize)
function SerialDialog({ obj, onClose, onDone }) {
  const [v, setV] = useState({ template: obj.text.includes('#') ? obj.text : `${obj.text} ###`, start: 1, step: 1, count: 10, cols: 5, gapX: 6.35, gapY: 6.35 });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, x) => setV((o) => ({ ...o, [k]: x }));
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      const n = Math.max(1, Math.min(2000, Math.round(v.count)));
      const cols = Math.max(1, Math.round(v.cols));
      const first = await retext(obj, { text: serialText(v.template, v, 0) });
      const made = [];
      for (let i = 1; i < n; i++) {
        const t = await retext(obj, { text: serialText(v.template, v, i) });
        made.push({ ...t, id: D.newId(), groupId: null, x: obj.x + (i % cols) * (first.w + v.gapX), y: obj.y + Math.floor(i / cols) * (first.h + v.gapY) });
      }
      onDone(made, first);
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const N = (k, label, unit, step = 1) => (
    <label className="dz-field"><span>{label}</span><div className="input-unit"><input type="number" step={step} value={k.startsWith('gap') ? +(v[k] / MM).toFixed(3) : v[k]} onChange={(e) => set(k, k.startsWith('gap') ? (parseFloat(e.target.value) || 0) * MM : parseFloat(e.target.value) || 0)} />{unit && <em>{unit}</em>}</div></label>
  );
  return (
    <Modal title="Auto serialize" onClose={onClose} foot={<><span className="error">{err}</span><div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>{busy ? 'Making…' : 'Make copies'}</button></div></>}>
      <p className="muted">Each # is a digit of the number (### = 001, 002 …). Copies are laid out in rows.</p>
      <div className="dz-form">
        <label className="dz-field"><span>Text</span><input type="text" value={v.template} onChange={(e) => set('template', e.target.value)} /></label>
        {N('start', 'Start at')}{N('step', 'Count by')}{N('count', 'How many', 'copies')}{N('cols', 'Per row')}{N('gapX', 'Space across', 'in', 0.0625)}{N('gapY', 'Space down', 'in', 0.0625)}
      </div>
      <p className="muted small">First: {serialText(v.template, v, 0)} · last: {serialText(v.template, v, Math.max(0, Math.round(v.count) - 1))}</p>
    </Modal>
  );
}
