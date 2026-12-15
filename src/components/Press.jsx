import React, { useEffect, useMemo, useRef, useState } from 'react';
import { imageToCmyk, printerProfile } from '../lib/color.js';
import Preflight from './Preflight.jsx';
import ProofButton from './ProofButton.jsx';
import Icon from './shell/Icon.jsx';
import { parseCsv } from '../lib/csv.js';
import { renderPages, b64ToBytes } from '../lib/pdfRender.js';
import { enhanceImage } from '../lib/enhance.js';
import { DEFAULT_PRODUCTS, listPrice, parsePrices, pricesText, xeroxQuote } from '../lib/pressProducts.js';
import QuoteDialog from './QuoteDialog.jsx';
import AutoImpose from './AutoImpose.jsx';

const api = window.inksign;
const SHEETS = { Letter: [8.5, 11], Legal: [8.5, 14], Tabloid: [11, 17], '12 x 18': [12, 18], '13 x 19': [13, 19] };
const MODES = [
  { id: 'repeat', name: 'Step & repeat', help: 'Business cards, postcards, labels — one design (plus a back) filled across the sheet.' },
  { id: 'nup', name: 'N-up (pages in order)', help: 'Each page of the file placed in order, as many per sheet as fit.' },
  { id: 'booklet', name: 'Booklet (saddle stitch)', help: 'Pages reordered two-up so the folded stack reads in order. Pages padded to a multiple of 4. Creep pushes the inner pages out so thick booklets trim evenly.' },
  { id: 'cutstack', name: 'Cut & stack', help: 'Numbered or named pieces placed so that after one guillotine cut each stack is already in order (1, 2, 3… down each pile). Use with Variable data.' },
];

// Products and their price lists (shared through the Xerox Server, editable by an owner)
function ProductsDialog({ products, onSave, onClose }) {
  const [list, setList] = useState(products.map((p) => ({ ...p, priceText: pricesText(p.prices) })));
  const up = (i, patch) => setList((l) => l.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal dialog xt-modal">
        <div className="modal-head"><h2>Xerox products & prices</h2><button className="btn ghost" onClick={onClose}>✕</button></div>
        <p className="muted small">Pick a product in Press to set its size, bleed, layout and sides. With a price list ("250=45, 500=60") the quote uses it; quantities in between are priced per piece from the tier below.</p>
        <table className="table small">
          <thead><tr><th>Name</th><th>W"</th><th>H"</th><th>Bleed"</th><th>Layout</th><th>Sides</th><th>Prices (qty=$)</th><th /></tr></thead>
          <tbody>{list.map((p, i) => (
            <tr key={p.id}>
              <td><input type="text" value={p.name} onChange={(e) => up(i, { name: e.target.value })} /></td>
              {['w', 'h', 'bleed'].map((k) => <td key={k}><input type="number" step={0.125} style={{ width: 62 }} value={p[k]} onChange={(e) => up(i, { [k]: Number(e.target.value) })} /></td>)}
              <td><select value={p.mode} onChange={(e) => up(i, { mode: e.target.value })}>{MODES.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></td>
              <td><select value={p.sides} onChange={(e) => up(i, { sides: e.target.value })}><option value="one">1</option><option value="two">2</option></select></td>
              <td><input type="text" value={p.priceText} placeholder="250=45, 500=60" onChange={(e) => up(i, { priceText: e.target.value })} /></td>
              <td><button className="btn ghost small" onClick={() => setList((l) => l.filter((_, j) => j !== i))}>✕</button></td>
            </tr>
          ))}</tbody>
        </table>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn small" onClick={() => setList((l) => [...l, { id: `p${Date.now()}`, name: 'New product', w: 4, h: 6, bleed: 0.125, mode: 'repeat', sides: 'two', prices: {}, priceText: '' }])}>+ Add product</button>
          <button className="btn small ghost" onClick={() => setList(DEFAULT_PRODUCTS.map((p) => ({ ...p, priceText: '' })))}>Reset to the standard list</button>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={() => onSave(list.map(({ priceText, ...p }) => ({ ...p, prices: parsePrices(priceText) })))}>Save</button>
        </div>
      </div>
    </div>
  );
}

function NumIn({ label, value, onChange, step = 0.125, placeholder }) {
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  const commit = () => onChange(t === '' ? '' : Number(t));
  return (
    <label className="mini-field"><span>{label}</span>
      <input type="number" step={step} value={t} placeholder={placeholder} onChange={(e) => setT(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </label>
  );
}

export default function Press({ devices, onJobsSent, incoming, onServerSent }) {
  const [order, setOrder] = useState(null);
  const printers = devices.filter((d) => d.driver === 'network-printer');
  const [printerId, setPrinterId] = useState('');
  useEffect(() => { if (!printers.some((p) => p.id === printerId)) setPrinterId(printers[0]?.id || ''); }, [devices]);
  const [appSettings, setAppSettings] = useState(null);
  useEffect(() => {
    const load = () => api.settings.get().then(setAppSettings);
    load();
    window.addEventListener('inksign-settings', load);
    return () => window.removeEventListener('inksign-settings', load);
  }, [devices]);
  const colorProf = printerProfile(appSettings, printerId);
  const printer = printers.find((p) => p.id === printerId);
  const trays = (printer?.config?.trays || 'AUTO').split(',').map((t) => t.trim()).filter(Boolean);
  const paperTypes = (printer?.config?.paperTypes || '').split(',').map((t) => t.trim()).filter(Boolean);

  // InkSign Print Server (this PC or another): paper catalog + the 7845's finisher options
  const [srv, setSrv] = useState(null);
  const [paperId, setPaperId] = useState('');
  const [staple, setStaple] = useState('None');
  const [fold, setFold] = useState('None');
  const [punch, setPunch] = useState('None');
  const [useServer, setUseServer] = useState(true);
  useEffect(() => {
    let live = true;
    const load = () => Promise.all([api.server.state(), api.server.capabilities()])
      .then(([st, caps]) => { if (!live) return; setSrv({ catalog: st.catalog || [], caps, name: st.server?.name }); setPaperId((id) => (st.catalog || []).some((c) => c.id === id) ? id : ((st.catalog || []).find((c) => c.size === '12x18') || st.catalog?.[0])?.id || ''); })
      .catch(() => { if (live) setSrv(null); });
    load();
    window.addEventListener('inksign-settings', load);
    return () => { live = false; window.removeEventListener('inksign-settings', load); };
  }, [devices]);
  const [xc, setXc] = useState(null);
  useEffect(() => {
    const load = () => api.server.x('config').then(setXc).catch(() => setXc(null));
    load();
    window.addEventListener('inksign-settings', load);
    const t = setInterval(load, 120000);
    return () => { window.removeEventListener('inksign-settings', load); clearInterval(t); };
  }, [srv]);
  const products = xc?.products?.length ? xc.products : DEFAULT_PRODUCTS;
  const [productId, setProductId] = useState('');
  const [editProducts, setEditProducts] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const server = useServer && srv && srv.catalog.length ? srv : null;
  const paper = server ? server.catalog.find((c) => c.id === paperId) : null;
  const [src, setSrc] = useState(null);
  const [srcInfo, setSrcInfo] = useState(null);
  const [mode, setMode] = useState('repeat');
  const [creepIn, setCreepIn] = useState(0);
  const [autoBleed, setAutoBleed] = useState('off');
  const [grayK, setGrayK] = useState(false);
  const [richBlack, setRichBlack] = useState('off');
  const [enhance, setEnhance] = useState(false);
  const [workSrc, setWorkSrc] = useState(null); // the source after photo enhance
  const [spotsFound, setSpotsFound] = useState(null);
  const [showCut, setShowCut] = useState(false);
  const [imageDir, setImageDir] = useState(null);
  const [sheetName, setSheetName] = useState('12 x 18');
  const [bleedIn, setBleedIn] = useState(0.125);
  const [gapIn, setGapIn] = useState('');
  const [cropMarks, setCropMarks] = useState(true);
  const [allowRotate, setAllowRotate] = useState(true);
  const [duplex, setDuplex] = useState(true);
  const [imgW, setImgW] = useState(3.5);
  const [imgH, setImgH] = useState(2);
  // Variable data (numbered tickets, name badges…)
  const [vdpOn, setVdpOn] = useState(false);
  const [vdpTemplate, setVdpTemplate] = useState(null); // the background art the data goes on
  const [vdpSource, setVdpSource] = useState('numbers');
  const [vdpNum, setVdpNum] = useState({ start: 1, end: 100, pad: 4 });
  const [vdpCsv, setVdpCsv] = useState('Name,Title\nJane Smith,Owner\nLee Jones,Manager');
  const [vdpFields, setVdpFields] = useState([{ text: 'No. {Number}', xIn: 1.75, yIn: 0.75, sizePt: 18, font: 'Helvetica Bold', align: 'center', color: '#000000' }]);
  const [fontList, setFontList] = useState([]);
  useEffect(() => {
    if (!vdpOn || fontList.length) return;
    api.fonts.list().then((list) => {
      setFontList(list);
      const pick = list.find((x) => /^arial bold$/i.test(x.name)) || list.find((x) => /^(liberation sans|dejavu sans) bold$/i.test(x.name)) || list.find((x) => /^arial$/i.test(x.name));
      if (pick) setVdpFields((fs) => fs.map((f) => (f.fontFile ? f : { ...f, fontFile: pick.file, font: pick.name })));
    });
  }, [vdpOn]);
  const vdpData = useMemo(() => (vdpSource === 'csv' ? parseCsv(vdpCsv) : null), [vdpSource, vdpCsv]);
  const setField = (i, patch) => setVdpFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const makeVdp = async () => {
    setMsg('');
    const tpl = vdpTemplate || src;
    if (!tpl) return setMsg('Open the background art first (or start with a blank piece).');
    try {
      const r = await api.vdp.build(tpl.ext === 'blank' ? null : { ext: tpl.ext, base64: tpl.base64 }, {
        source: vdpSource, numbers: vdpNum, rows: vdpData?.rows, fields: vdpFields,
        widthIn: Number(imgW), heightIn: Number(imgH), bleedIn: Number(bleedIn) || 0, imageDir,
      });
      if (!vdpTemplate) setVdpTemplate(src);
      await loadSource({ name: `${(tpl.name || 'Job')} (variable)`, ext: 'pdf', base64: r.base64 });
      setMode((m) => (m === 'cutstack' ? m : 'nup'));
      const miss = r.missingImages || [];
      setMsg(`Made ${r.pages} pieces — laid out in order. Print as usual.${miss.length ? ` ${miss.length} picture${miss.length > 1 ? 's' : ''} not found in the pictures folder: ${miss.slice(0, 5).join(', ')}${miss.length > 5 ? '…' : ''}` : ''}`);
    } catch (e) { setMsg(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  };
  const [qty, setQty] = useState(500);
  const [copies, setCopies] = useState(1);
  const [tray, setTray] = useState('AUTO');
  const [paperType, setPaperType] = useState('');
  const [color, setColor] = useState('color');
  const [hold, setHold] = useState(false);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState(null);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const seq = useRef(0);

  let [sheetW, sheetH] = SHEETS[sheetName];
  if (paper) {
    const sz = server.caps.sizes.find((x) => x.key === paper.size);
    [sheetW, sheetH] = paper.size === 'Custom' ? [Number(paper.customW) || 12, Number(paper.customH) || 18] : sz ? [sz.w / 72, sz.h / 72] : [sheetW, sheetH];
    [sheetW, sheetH] = [Math.min(sheetW, sheetH), Math.max(sheetW, sheetH)];
  }
  // Booklet spreads are two pages side by side: the sheet is used landscape
  const opts = useMemo(() => ({
    mode, sheetW: mode === 'booklet' ? Math.max(sheetW, sheetH) : sheetW, sheetH: mode === 'booklet' ? Math.min(sheetW, sheetH) : sheetH,
    bleedIn: Number(bleedIn) || 0, gapIn, cropMarks, allowRotate, duplex, creepIn: mode === 'booklet' ? Number(creepIn) || 0 : 0,
  }), [mode, sheetW, sheetH, bleedIn, gapIn, cropMarks, allowRotate, duplex, creepIn]);
  useEffect(() => { if (mode === 'booklet') { setFold((f) => (f === 'None' ? 'BiFoldStaple' : f)); setStaple('None'); setCropMarks(false); } else setFold('None'); }, [mode]);
  // Photo enhance (PNG / JPG): auto levels, vibrance, light sharpen — what prints is what the preview shows
  useEffect(() => {
    let live = true;
    if (!src || src.ext === 'pdf' || !enhance) { setWorkSrc(src); return undefined; }
    enhanceImage(src).then((e) => live && setWorkSrc(e)).catch(() => live && setWorkSrc(src));
    return () => { live = false; };
  }, [src, enhance]);
  // Spot colors in a PDF and whether the shop's spot library has them
  useEffect(() => {
    setSpotsFound(null);
    if (!src || src.ext !== 'pdf' || !srv) return;
    api.server.x('spotsInFile', src.base64).then(setSpotsFound).catch(() => {});
  }, [src, srv]);
  const source = useMemo(() => (workSrc ? { ...workSrc, widthIn: Number(imgW) + 2 * (Number(bleedIn) || 0), heightIn: Number(imgH) + 2 * (Number(bleedIn) || 0) } : null), [workSrc, imgW, imgH, bleedIn]);
  const pickProduct = (id) => {
    setProductId(id);
    const pr = products.find((p) => p.id === id);
    if (!pr) return;
    setImgW(pr.w); setImgH(pr.h); setBleedIn(pr.bleed ?? 0.125); setMode(pr.mode || 'repeat');
    setDuplex(pr.sides === 'two');
    if (pr.qtys?.length) setQty(pr.qtys[0]);
    if (pr.vdp) setVdpOn(true);
    setMsg(pr.note || '');
  };
  const product = products.find((p) => p.id === productId) || null;

  const open = async () => loadSource(await api.press.open());
  useEffect(() => {
    if (!incoming || incoming.target !== 'press') return;
    setOrder(incoming.inkflow ? { ...incoming.inkflow, label: incoming.label } : null);
    const f = incoming.files.find((x) => ['pdf', 'png', 'jpg'].includes(x.ext));
    if (!f) { setMsg('Press takes a PDF, PNG or JPG — this order item has none.'); return; }
    loadSource(f).then(() => setName(incoming.name || f.name));
    if (incoming.item?.qty) setQty(incoming.item.qty);
  }, [incoming]);
  const loadSource = async (f) => {
    setMsg('');
    if (!f) return;
    setSrc(f); setName(f.name);
    if (f.ext === 'pdf') {
      const r = await renderPages(b64ToBytes(f.base64), { maxPages: 2, width: 240 });
      setSrcInfo({ pages: r.pages, thumbs: r.images });
      if (r.pages > 2 && mode === 'repeat') setMode('nup');
    } else setSrcInfo({ pages: 1, thumbs: [`data:image/${f.ext === 'png' ? 'png' : 'jpeg'};base64,${f.base64}`] });
  };

  // Re-impose for the preview whenever settings change
  useEffect(() => {
    if (!source) return;
    const id = ++seq.current;
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.press.impose(source, opts);
        if (id !== seq.current) return;
        const pv = await renderPages(b64ToBytes(r.base64), { maxPages: 2, width: 560 });
        if (id !== seq.current) return;
        setInfo(r.info); setPreview(pv); setMsg('');
      } catch (e) { if (id === seq.current) { setInfo(null); setPreview(null); setMsg(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } }
      finally { if (id === seq.current) setBusy(false); }
    }, 250);
    return () => clearTimeout(t);
  }, [source, opts]);

  const sheetsNeeded = info ? (mode === 'repeat' ? Math.ceil((Number(qty) || 0) / Math.max(1, info.perSheet)) : info.sheets) : 0;
  const printCopies = mode === 'repeat' ? sheetsNeeded : Math.max(1, Number(copies) || 1);
  const duplexMode = (mode === 'booklet') ? 'short' : (mode === 'repeat' && duplex && srcInfo?.pages > 1 ? 'long' : 'none');
  // Xerox quote: paper + clicks + finishing (+ markup, setup, minimum), or the product's price list
  const totalSheets = info ? (mode === 'repeat' ? sheetsNeeded : info.sheets * printCopies) : 0;
  const pieces = mode === 'repeat' ? sheetsNeeded * (info?.perSheet || 0) : printCopies;
  const quote = info ? xeroxQuote({
    sheets: totalSheets, sheetW: opts.sheetW, sheetH: opts.sheetH, sides: duplexMode === 'none' ? 1 : 2, color, paperCostPerSheet: paper?.costPerSheet || 0,
    sets: mode === 'repeat' ? 0 : printCopies, cut: mode === 'repeat' || mode === 'cutstack' || (mode === 'nup' && cropMarks),
    staple: mode !== 'booklet' && staple !== 'None', fold: mode === 'booklet', punch: punch !== 'None',
  }, xc?.clicks || {}) : null;
  const listed = product ? listPrice(product, mode === 'repeat' ? Number(qty) : printCopies) : null;
  const quoteLines = () => {
    const n = Math.max(1, mode === 'repeat' ? Number(qty) || 1 : printCopies);
    const total = listed?.price ?? quote?.price ?? 0;
    // pieces worth cents each (cards, postcards) go as one line for the lot, so cents don't round the total up
    const lot = total / n < 1;
    return [{
    description: `${product?.name || name || 'Xerox print'}${name && product ? ` — ${name}` : ''}${lot ? ` (${n.toLocaleString()})` : ''}`, quantity: lot ? 1 : n,
    unitPriceCents: Math.round((lot ? total : total / n) * 100),
    widthIn: Number(info?.trimIn?.[0]?.toFixed(3)) || null, heightIn: Number(info?.trimIn?.[1]?.toFixed(3)) || null, material: paper?.name || sheetName,
    notes: `${totalSheets} sheets, ${duplexMode === 'none' ? '1-sided' : '2-sided'}, ${color === 'gray' ? 'B&W' : 'color'}${quote ? ` · cost $${quote.cost.toFixed(2)}` : ''}`,
    }];
  };

  // Photos / PNG / JPG go to the Xerox already converted to its CMYK (Color page profile). PDFs go as they are.
  const withColor = async (src) => {
    const fresh = printerProfile(await api.settings.get(), printerId);
    if (!src || src.ext === 'pdf' || !fresh) return src;
    const dataUrl = `data:image/${src.ext === 'png' ? 'png' : 'jpeg'};base64,${src.base64}`;
    return { ...src, cmyk: await imageToCmyk(dataUrl, fresh.profileId, fresh.intent) };
  };
  const serverProps = () => ({
    copies: printCopies, collate: true, media: { catalogId: paperId },
    sides: duplexMode === 'none' ? 'one' : 'two', binding: duplexMode === 'short' ? 'short' : 'long', scale: 'none',
    layout: { mode, bleedIn: Number(bleedIn) || 0, gapIn, cropMarks, allowRotate, repeatBack: duplex, creepIn: mode === 'booklet' ? Number(creepIn) || 0 : 0, autoBleed, autoBleedIn: 0.125 },
    color: { mode: color, grayK, richBlack }, finishing: { staple: mode === 'booklet' ? 'None' : staple, fold: mode === 'booklet' ? fold : 'None', punch },
  });
  const [problems, setProblems] = useState([]);
  // Auto-impose: the sheets to try (the server's paper catalog, or the plain sheet sizes) and applying a layout
  const [autoOpen, setAutoOpen] = useState(false);
  const autoSheets = useMemo(() => {
    if (server) {
      return server.catalog.map((c) => {
        const sz = server.caps.sizes.find((x) => x.key === c.size);
        const [w, h] = c.size === 'Custom' ? [Number(c.customW) || 0, Number(c.customH) || 0] : sz ? [sz.w / 72, sz.h / 72] : [0, 0];
        return { id: c.id, name: c.name, w, h, costPerSheet: Number(c.costPerSheet) || 0, gsm: Number(c.weightGsm) || 0, type: c.type || '' };
      }).filter((x) => x.w > 0 && x.h > 0);
    }
    return Object.entries(SHEETS).map(([k, [w, h]]) => ({ id: k, name: k, w, h, costPerSheet: 0 }));
  }, [server]);
  const useAuto = (o) => {
    setMode('repeat');
    if (server) setPaperId(o.sheetId); else setSheetName(o.sheetId);
    setBleedIn(o.bleed); setGapIn(o.gutter === 'butt' ? 0 : ''); setAllowRotate(true); setCropMarks(true);
    setQty(o.qty); setDuplex(o.sides === 2); setColor(o.color === 'gray' ? 'gray' : 'color');
    if (src && src.ext !== 'pdf') { setImgW(o.trimW); setImgH(o.trimH); }
    setAutoOpen(false);
    setMsg(`Auto-impose: ${o.perSheet} up on ${o.sheetName}, ${o.sheets} sheets for ${o.qty.toLocaleString()}.`);
  };
  useEffect(() => {
    if (!server || !paperId) { setProblems([]); return; }
    const t = setTimeout(() => api.server.check(serverProps()).then(setProblems).catch(() => setProblems([])), 250);
    return () => clearTimeout(t);
  }, [server, paperId, mode, duplexMode, staple, fold, punch, color, printCopies]);
  const send = async () => {
    setMsg('');
    if (server) {
      try {
        const job = await api.press.toServer(await withColor(source), serverProps(), { name: name || 'Press job', hold, inkflow: order });
        setMsg(`Sent to the Xerox Server${hold ? ' (held)' : ''}: ${job.message}`);
        if (onServerSent) onServerSent();
      } catch (e) { setMsg(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
      return;
    }
    try {
      await api.press.send(printerId, await withColor(source), opts, {
        name: name || 'Press job', copies: printCopies, hold, inkflow: order,
        options: { duplex: duplexMode, tray, paperType, color },
      });
      onJobsSent();
    } catch (e) { setMsg(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  };
  const save = async () => {
    const p = await api.press.save(await withColor(source), opts, name || 'Press job');
    if (p) setMsg(`Saved ${p}`);
  };

  return (
    <div className="studio">
      <div className="studio-left chrome">
        <h1>Press</h1>
        <div className="muted small">Xerox imposition — business cards, postcards, booklets.</div>
        <div className="tool-box panel">
          <div className="row" style={{ gap: 6 }}>
            <label className="mini-field" style={{ flex: 1 }}><span>Product</span>
              <select value={productId} onChange={(e) => pickProduct(e.target.value)}>
                <option value="">Custom size</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {xc && <button className="btn ghost small" title="Edit products and price lists" onClick={() => setEditProducts(true)}>Edit…</button>}
          </div>
          <button className="btn btn-primary wide" onClick={open}>Open PDF or image…</button>
          {src && <div className="muted small">{src.name}.{src.ext} · {srcInfo?.pages} page{srcInfo?.pages > 1 ? 's' : ''}</div>}
          <button className="btn wide ai-btn" disabled={!src} onClick={() => setAutoOpen(true)} title={src ? 'Find the best paper and layout for this job' : 'Open a file first'}>✨ Auto-impose…</button>
          {srcInfo && <div className="thumbs">{srcInfo.thumbs.map((t, i) => <img key={i} src={t} alt="" />)}</div>}
          {src && src.ext !== 'pdf' && (<>
            <div className="mini-row">
              <NumIn label="Finished width (in)" value={imgW} onChange={setImgW} />
              <NumIn label="Finished height (in)" value={imgH} onChange={setImgH} />
            </div>
            <label className="check"><input type="checkbox" checked={enhance} onChange={(e) => setEnhance(e.target.checked)} /> Enhance photo — auto levels, color and a light sharpen</label>
          </>)}
          {spotsFound?.length > 0 && (
            <div className="help">Spot colors: {spotsFound.map((sp) => {
              const inLib = (xc?.spots || []).some((l) => l.name.replace(/[\s_-]+/g, ' ').trim().toUpperCase() === sp.name.replace(/[\s_-]+/g, ' ').trim().toUpperCase());
              return <span key={sp.name} className={inLib ? '' : 'warn-text'} style={{ marginRight: 8 }}>{sp.name} {inLib ? '✓ spot library' : '— not in the spot library (prints with the file\'s CMYK)'}</span>;
            })}</div>
          )}
        </div>
        <div className="tool-box panel">
          <div className="box-title">Layout</div>
          {MODES.map((m) => (
            <label key={m.id} className="check"><input type="radio" checked={mode === m.id} onChange={() => setMode(m.id)} /> {m.name}</label>
          ))}
          <div className="help">{MODES.find((m) => m.id === mode).help}</div>
          {mode === 'booklet' && <NumIn label="Creep per sheet (in) — about the paper's thickness, e.g. 0.004" value={creepIn} onChange={setCreepIn} step={0.001} />}
          {server && (
            <label className="mini-field"><span>Auto bleed (art without bleed)</span>
              <select value={autoBleed} onChange={(e) => setAutoBleed(e.target.value)}><option value="off">Off</option><option value="mirror">Mirror the edges (⅛")</option><option value="stretch">Stretch slightly (⅛")</option></select>
            </label>
          )}
          {server && autoBleed !== 'off' && <div className="help">Added on the Xerox Server when the job prints — the preview here shows the art as it is.</div>}
        </div>
        <div className="tool-box panel">
          <label className="check"><input type="checkbox" checked={vdpOn} onChange={(e) => setVdpOn(e.target.checked)} /> <b>Variable data</b> — numbers, names on each piece</label>
          {vdpOn && (<>
            <div className="mini-row">
              <NumIn label="Piece width (in)" value={imgW} onChange={setImgW} />
              <NumIn label="Piece height (in)" value={imgH} onChange={setImgH} />
            </div>
            <div className="help">{vdpTemplate ? `Background: ${vdpTemplate.name}` : src ? `Background: ${src.name}` : 'Open the background art above, or leave it blank.'}{vdpTemplate && <> · <button className="btn ghost small" onClick={() => setVdpTemplate(null)}>use current file</button></>}</div>
            {!src && !vdpTemplate && <button className="btn small" onClick={() => setVdpTemplate({ ext: 'blank', name: 'Blank' })}>Start blank</button>}
            <label className="mini-field"><span>Data</span>
              <select value={vdpSource} onChange={(e) => setVdpSource(e.target.value)}>
                <option value="numbers">Numbers (tickets, stubs)</option><option value="csv">A list (names, badges) — paste or open CSV</option>
              </select>
            </label>
            {vdpSource === 'numbers' ? (
              <div className="mini-row">
                <NumIn label="From" value={vdpNum.start} onChange={(v) => setVdpNum((n) => ({ ...n, start: Math.round(v) }))} step={1} />
                <NumIn label="To" value={vdpNum.end} onChange={(v) => setVdpNum((n) => ({ ...n, end: Math.round(v) }))} step={1} />
                <NumIn label="Digits" value={vdpNum.pad} onChange={(v) => setVdpNum((n) => ({ ...n, pad: Math.max(0, Math.round(v)) }))} step={1} />
              </div>
            ) : (<>
              <textarea rows={4} className="code-input" value={vdpCsv} onChange={(e) => setVdpCsv(e.target.value)} />
              <div className="mini-row">
                <button className="btn small" onClick={async () => { const t = await api.vdp.openCsv(); if (t != null) setVdpCsv(t); }}>Open CSV…</button>
                <span className="muted small">{vdpData ? `${vdpData.rows.length} rows · columns: ${vdpData.columns.join(', ')}` : ''}</span>
              </div>
            </>)}
            <div className="box-title" style={{ marginTop: 6 }}>Text on each piece</div>
            {vdpFields.map((f, i) => (
              <div key={i} className="vdp-field">
                <div className="mini-row">
                  <select value={f.kind || 'text'} onChange={(e) => setField(i, { kind: e.target.value === 'text' ? undefined : e.target.value, ...(e.target.value === 'qr' ? { sizeIn: f.sizeIn || 0.75 } : e.target.value === 'image' ? { wIn: f.wIn || 1, hIn: f.hIn || 1 } : {}) })}>
                    <option value="text">Text</option><option value="qr">QR code</option><option value="image">Picture</option>
                  </select>
                  <input type="text" value={f.text} style={{ flex: 1 }} title={f.kind === 'image' ? 'The column with the picture file name, e.g. {Photo}' : 'Use {Column} for data, e.g. {Name} or {Number}'} onChange={(e) => setField(i, { text: e.target.value })} />
                </div>
                <div className="mini-row">
                  <NumIn label="From left (in)" value={f.xIn} onChange={(v) => setField(i, { xIn: v })} step={0.0625} />
                  <NumIn label="From top (in)" value={f.yIn} onChange={(v) => setField(i, { yIn: v })} step={0.0625} />
                  {f.kind === 'qr' ? <NumIn label="Size (in)" value={f.sizeIn} onChange={(v) => setField(i, { sizeIn: v })} step={0.125} />
                    : f.kind === 'image' ? (<><NumIn label="Box width (in)" value={f.wIn} onChange={(v) => setField(i, { wIn: v })} step={0.125} /><NumIn label="Box height (in)" value={f.hIn} onChange={(v) => setField(i, { hIn: v })} step={0.125} /></>)
                      : <NumIn label="Size (pt)" value={f.sizePt} onChange={(v) => setField(i, { sizePt: v })} step={1} />}
                </div>
                {f.kind === 'image' ? (
                  <div className="mini-row">
                    <button className="btn small" onClick={async () => { const d = await api.vdp.pickImageDir(); if (d) setImageDir(d); }}>Pictures folder…</button>
                    <span className="muted small">{imageDir || 'Choose the folder with the pictures named in the list'}</span>
                    <button className="btn ghost small" onClick={() => setVdpFields((fs) => fs.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ) : (
                <div className="mini-row">
                  <select value={f.fontFile || f.font} onChange={(e) => { const inst = fontList.find((x) => x.file === e.target.value); setField(i, inst ? { fontFile: inst.file, font: inst.name } : { fontFile: undefined, font: e.target.value }); }}>
                    <optgroup label="Installed (embedded)">{fontList.map((x) => <option key={x.file} value={x.file}>{x.name}</option>)}</optgroup>
                    <optgroup label="Printer fonts">{['Helvetica', 'Helvetica Bold', 'Times', 'Times Bold', 'Courier', 'Courier Bold'].map((x) => <option key={x} value={x}>{x}</option>)}</optgroup>
                  </select>
                  <select value={f.align} onChange={(e) => setField(i, { align: e.target.value })}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select>
                  <input type="color" value={f.color} onChange={(e) => setField(i, { color: e.target.value })} />
                  <button className="btn ghost small" onClick={() => setVdpFields((fs) => fs.filter((_, j) => j !== i))}>✕</button>
                </div>
                )}
              </div>
            ))}
            <button className="btn small" onClick={() => setVdpFields((fs) => [...fs, { text: vdpSource === 'csv' ? `{${vdpData?.columns[0] || 'Name'}}` : '{Number}', xIn: Number(imgW) / 2, yIn: 0.5, sizePt: 14, font: 'Helvetica', align: 'center', color: '#000000' }])}>+ Add text</button>
            <button className="btn btn-primary" onClick={makeVdp}>Make the pieces</button>
            <div className="help">Positions are from the top-left of the finished piece. "Center" puts the middle of the text at that spot. QR codes encode the text (e.g. a link with {ID}); pictures fit inside their box. USPS Intelligent Mail barcodes are not made here — use your mailing software's barcoded list and print its barcode font as text.</div>
          </>)}
        </div>
        <div className="tool-box panel">
          <div className="box-title">Sheet & trim</div>
          {server ? (
            <label className="mini-field"><span>Paper (catalog)</span>
              <select value={paperId} onChange={(e) => setPaperId(e.target.value)}>{server.catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </label>
          ) : <select value={sheetName} onChange={(e) => setSheetName(e.target.value)}>{Object.keys(SHEETS).map((s) => <option key={s}>{s}</option>)}</select>}
          <div className="mini-row">
            <NumIn label="Bleed in file (in)" value={bleedIn} onChange={setBleedIn} />
            {mode !== 'booklet' && <NumIn label="Gutter (in)" value={gapIn} onChange={setGapIn} placeholder="auto" />}
          </div>
          <label className="check"><input type="checkbox" checked={cropMarks} onChange={(e) => setCropMarks(e.target.checked)} /> Crop marks</label>
          {mode !== 'booklet' && <label className="check"><input type="checkbox" checked={allowRotate} onChange={(e) => setAllowRotate(e.target.checked)} /> Rotate pieces if more fit</label>}
          {mode === 'repeat' && srcInfo?.pages > 1 && <label className="check"><input type="checkbox" checked={duplex} onChange={(e) => setDuplex(e.target.checked)} /> Page 2 is the back (print duplex)</label>}
          {info && <div className="muted small">Finished size {info.trimIn[0].toFixed(3)} × {info.trimIn[1].toFixed(3)}"</div>}
        </div>
      </div>

      <div className="studio-canvas canvas-area light press-canvas">
        {preview ? (
          <div className="press-pages">
            {preview.images.map((im, i) => (
              <figure key={i}><img src={im} alt="" /><figcaption>{mode === 'booklet' ? `Sheet 1 ${i ? 'back' : 'front'}` : i ? 'Back' : 'Front'}{preview.pages > 2 ? ` · ${preview.pages} sides total` : ''}</figcaption></figure>
            ))}
          </div>
        ) : <div className="canvas-empty dark">{src ? (busy ? 'Laying out…' : '') : 'Open a PDF (with bleed) or an image to lay it out on the sheet.'}</div>}
      </div>

      <div className="studio-right chrome">
        <div className={`tool-box panel ${server ? 'press-server' : ''}`}>
          <div className="box-title">{server ? `Xerox Server${server.name ? ` (${server.name})` : ''}` : 'Printer'}</div>
          {srv && srv.catalog.length > 0 && <label className="check"><input type="checkbox" checked={useServer} onChange={(e) => setUseServer(e.target.checked)} /> Send through the Xerox Server</label>}
          {server ? (<>
            <div className="mini-row">
              <label className="mini-field"><span>Staple</span>
                <select value={mode === 'booklet' ? 'None' : staple} disabled={mode === 'booklet'} onChange={(e) => setStaple(e.target.value)}>{server.caps.staple.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
              </label>
              <label className="mini-field"><span>Hole punch</span>
                <select value={punch} onChange={(e) => setPunch(e.target.value)}>{server.caps.punch.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
              </label>
            </div>
            {mode === 'booklet' && (
              <label className="mini-field"><span>Booklet finisher</span>
                <select value={fold} onChange={(e) => setFold(e.target.value)}>{server.caps.fold.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
              </label>
            )}
          </>) : (<>
          <select value={printerId} onChange={(e) => setPrinterId(e.target.value)}>
            {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div className="mini-row">
            <label className="mini-field"><span>Tray</span>
              <select value={tray} onChange={(e) => setTray(e.target.value)}>{trays.map((t) => <option key={t}>{t}</option>)}</select>
            </label>
            <label className="mini-field"><span>Paper</span>
              <select value={paperType} onChange={(e) => setPaperType(e.target.value)}>
                <option value="">Printer default</option>{paperTypes.map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
          </div>
          </>)}
          <label className="mini-field"><span>Color</span>
            <select value={color} onChange={(e) => setColor(e.target.value)}><option value="color">Color</option><option value="gray">Black & white</option></select>
          </label>
          {server && color !== 'gray' && (<>
            <label className="check"><input type="checkbox" checked={grayK} onChange={(e) => setGrayK(e.target.checked)} /> Gray as black toner only</label>
            <label className="mini-field"><span>Black</span>
              <select value={richBlack} onChange={(e) => setRichBlack(e.target.value)}><option value="off">As in the file</option><option value="pureK">Rich black → pure black (text)</option><option value="rich">100% black → rich black (solids)</option></select>
            </label>
          </>)}
          <label className="mini-field"><span>Job name</span><input type="text" value={name} onChange={(e) => setName(e.target.value)} /></label>
          {order && <div className="order-tag">InkFlow order {order.label} — marked {order.status} there when the job finishes. <button className="btn ghost small" onClick={() => setOrder(null)}>Unlink</button></div>}
        </div>

        <div className="tool-box panel stats">
          {mode === 'repeat'
            ? <NumIn label="Quantity needed (pieces)" value={qty} onChange={setQty} step={50} />
            : <NumIn label="Copies" value={copies} onChange={setCopies} step={1} />}
          {info && (<>
            <div><span>Per sheet</span><b>{mode === 'booklet' ? '4 pages' : info.perSheet}{info.rotated ? ' (rotated)' : ''}</b></div>
            <div><span>Sheets to print</span><b>{mode === 'repeat' ? sheetsNeeded : info.sheets * printCopies}</b></div>
            {mode === 'repeat' && <div><span>Pieces you get</span><b>{sheetsNeeded * info.perSheet}</b></div>}
            <div><span>Sides</span><b>{duplexMode === 'none' ? '1-sided' : `2-sided (${duplexMode} edge)`}</b></div>
            {info.blankPages ? <div><span>Blank pages added</span><b>{info.blankPages}</b></div> : null}
            {info.piles ? <div><span>Stacks after cutting</span><b>{info.piles}</b></div> : null}
          </>)}
        </div>
        {info?.cutGuide?.length > 0 && (
          <div className="tool-box panel">
            <button className="btn ghost small" onClick={() => setShowCut((v) => !v)}>{showCut ? '▾' : '▸'} Cutting guide ({info.cutGuide.length} steps)</button>
            {showCut && <ol className="small jc-cut">{info.cutGuide.map((c) => <li key={c.step}>{c.text}</li>)}</ol>}
          </div>
        )}
        {quote && xc && (
          <div className="tool-box panel stats">
            <div className="box-title">Quote</div>
            {quote.lines.map((l) => <div key={l.label}><span>{l.label}</span><b>${l.amount.toFixed(2)}</b></div>)}
            <div><span>Cost</span><b>${quote.cost.toFixed(2)}</b></div>
            <div><span>Price{xc.clicks.markupPct ? ` (+${xc.clicks.markupPct}%${xc.clicks.setupFee ? ` + $${xc.clicks.setupFee} setup` : ''})` : ''}</span><b>${quote.price.toFixed(2)}</b></div>
            {listed && <div><span>{product.name} price list{listed.exact ? '' : ` (from the ${listed.from} tier)`}</span><b>${listed.price.toFixed(2)}</b></div>}
            {pieces > 0 && <div><span>Per piece</span><b>${((listed?.price ?? quote.price) / pieces).toFixed(3)}</b></div>}
            {!quote.hasRates && <div className="help">Set click costs (Xerox Server → Xerox tools → Click costs) and paper costs (Paper catalog) for real numbers.</div>}
            <button className="btn small" onClick={() => setQuoting(true)}>Make an InkFlow quote…</button>
          </div>
        )}
        <label className="check"><input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} /> Hold in queue until I release it</label>
        {colorProf && src && src.ext !== 'pdf' && <div className="help">Color: converted to CMYK with {colorProf.profile.name}.</div>}
        {src && <Preflight purpose="press" bleedIn={Number(bleedIn) || 0} items={[{ name: src.name, ext: src.ext, base64: src.base64, widthIn: mode === 'repeat' ? Number(imgW) : null, heightIn: mode === 'repeat' ? Number(imgH) : null }]} />}
        {server && problems.length > 0 && <div className="jp-problems">{problems.map((x, i) => <div key={i}>⚠ {x}</div>)}</div>}
        <div className="action-dock">
          <button className="print-btn" disabled={!info || (server ? !paperId : !printerId)} onClick={send}><Icon name="print" /> {server ? (hold ? 'Send to Xerox Server (held)' : 'Print on the Xerox') : hold ? 'Send to queue (held)' : `Print on ${printer?.name || 'printer'}`}</button>
          <div className="dock-more">
            <button className="btn small" disabled={!info} onClick={save}>Save PDF…</button>
            <ProofButton order={order} disabled={!info} makeProof={async () => ({ kind: 'press', name: `${name || 'Press job'} proof.pdf`, note: 'Imposed print sheet from InkSign', payload: { src: await withColor(source), opts } })} />
          </div>
        </div>
        {msg && <div className="studio-msg">{msg}</div>}
        {autoOpen && src && <AutoImpose source={source || src} currentPaper={server ? paperId : sheetName} srcInfo={srcInfo} sheets={autoSheets} rates={xc?.clicks || {}} product={product} startQty={qty} startBleed={bleedIn}
          catalog={server?.catalog || []} products={products} onUse={useAuto} onClose={() => setAutoOpen(false)} />}
        {quoting && <QuoteDialog lines={quoteLines()} defaultName={name || product?.name || ''} makeProof={async () => ({ kind: 'press', name: `${name || 'Press job'} proof.pdf`, note: 'Imposed print sheet from InkSign', payload: { src: await withColor(source), opts } })} onClose={() => setQuoting(false)} />}
        {editProducts && <ProductsDialog products={products} onClose={() => setEditProducts(false)} onSave={async (list) => {
          try { setXc(await api.server.x('save', { products: list })); setEditProducts(false); setMsg('Products saved for every shop PC.'); }
          catch (e) { setMsg(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
        }} />}
        <div className="help">{server ? 'The server sends the Xerox its own driver commands for this paper (size, type, tray), 2-sided, staple, booklet fold and punch. Change anything later in Xerox Server → Properties.' : 'Sent with a plain PJL header. Turn on the Xerox Server (Xerox Server → Setup) for paper catalog, finishing and exact tray control.'}</div>
      </div>
    </div>
  );
}
