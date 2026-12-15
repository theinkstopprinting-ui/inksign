import React, { useEffect, useState } from 'react';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// "Send proof to InkFlow": attaches the job's print PDF (or a mockup PNG) to an order's files,
// ready to send for approval from InkFlow. Uses the linked order, or lets you pick one.
export default function ProofButton({ order, makeProof, label = 'Send proof to InkFlow', disabled }) {
  const [picking, setPicking] = useState(false);
  const [orders, setOrders] = useState(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [ask, setAsk] = useState(false); // also email it to the customer for approval
  const [note, setNote] = useState('');
  const [choose, setChoose] = useState(null); // { orderId, label } waiting for "send" / "send for approval"
  const [aiKey, setAiKey] = useState(false);
  const [writing, setWriting] = useState(false);
  useEffect(() => { if (choose && ask) api.ai.state().then((st) => setAiKey(!!st.hasKey)).catch(() => {}); }, [choose, ask]);
  // proof message writer: a short friendly note for the customer, from what we know about the order
  const writeNote = async () => {
    setWriting(true);
    try {
      let o = null;
      try { o = (await api.inkflow.orders(choose.orderId))?.find?.((x) => x.id === choose.orderId) || null; } catch { /* just the label */ }
      const items = (o?.items || []).map((it) => `${it.qty || 1} × ${it.name}${it.widthIn ? ` ${it.widthIn}×${it.heightIn}"` : ''}${it.material ? ` on ${it.material}` : ''}`).join('; ');
      const r = await api.ai.proofMessage({ customer: o?.customer || choose.customer || '', item: o?.nickname || choose.item || choose.label, details: items, extra: note.trim() });
      setNote(r.text);
    } catch (e) { setMsg(clean(e.message)); }
    setWriting(false);
  };

  const send = async (orderId, labelText) => {
    setBusy(true); setMsg('');
    try {
      const proof = await makeProof();
      const r = await api.proof.send(orderId, { ...proof, sendForApproval: ask, message: note.trim() });
      if (r.approval) setMsg(r.approval.emailed ? `Emailed the print proof to the customer for ${labelText} — you'll see when they OK it (Orders and Today).` : `Made the approval link for ${labelText}, but the email didn't go: ${r.approval.error}. Send it from InkFlow.`);
      else setMsg(`Attached "${r.name}" to ${labelText}. Send it for approval from InkFlow.`);
      setPicking(false); setChoose(null);
    } catch (e) { setMsg(clean(e.message)); }
    setBusy(false);
  };
  const open = async () => {
    if (order) { setChoose({ orderId: order.orderId, label: order.label || 'the order' }); return; }
    setPicking(true); setMsg('');
    try { setOrders(await api.inkflow.orders()); } catch (e) { setMsg(clean(e.message)); setOrders([]); }
  };
  const shown = (orders || []).filter((o) => !q || `${o.number} ${o.customer} ${o.nickname || ''}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <button className="btn wide" disabled={disabled || busy} onClick={open}>{busy ? 'Sending proof…' : label}</button>
      {msg && <div className="studio-msg">{msg}</div>}
      {choose && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setChoose(null)}>
          <div className="modal dialog" style={{ width: 'min(520px, 92vw)' }}>
            <div className="modal-head"><h2>Proof for {choose.label}</h2><button className="btn ghost" onClick={() => setChoose(null)}>✕</button></div>
            <p className="muted small">The proof is added to the order's files in InkFlow.</p>
            <label className="check" style={{ margin: '10px 0' }}><input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} /> Email it to the customer to approve now</label>
            {ask && (<>
              <p className="muted small">They get InkFlow's proof email with a link to see it and OK it (or ask for changes). The order stays in production; Orders and Today show when they answer.</p>
              <label className="field"><span className="muted small row" style={{ justifyContent: 'space-between' }}>Note to the customer (optional){aiKey && <button type="button" className="btn small ai-btn" disabled={writing} onClick={writeNote} title={note.trim() ? 'Uses what you typed as points to mention' : ''}>{writing ? 'Writing…' : '✨ Write it for me'}</button>}</span>
                <textarea rows={3} className="ai-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Colours on screen are close — the vinyl is the gloss red you picked." /></label>
            </>)}
            {msg && <div className="studio-msg">{msg}</div>}
            <div className="modal-foot">
              <button className="btn" onClick={() => setChoose(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={busy} onClick={() => send(choose.orderId, choose.label)}>{busy ? 'Sending…' : ask ? 'Send to the customer' : 'Add to the order'}</button>
            </div>
          </div>
        </div>
      )}
      {picking && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setPicking(false)}>
          <div className="modal dialog">
            <div className="modal-head"><h2>Attach the proof to which order?</h2><button className="btn ghost" onClick={() => setPicking(false)}>✕</button></div>
            <input className="btn" style={{ width: '100%', margin: '10px 0' }} placeholder="Search orders…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            {orders === null && <div className="muted">Loading orders…</div>}
            <div className="pick-list">
              {shown.map((o) => (
                <button key={o.id} className="piece" disabled={busy} onClick={() => setChoose({ orderId: o.id, label: o.number, customer: o.customer, item: o.nickname })}>
                  <span><b>{o.number}</b> — {o.customer}{o.nickname ? ` · ${o.nickname}` : ''}</span>
                  <span className="muted small">{o.dueDate ? `due ${new Date(o.dueDate).toLocaleDateString()}` : ''}</span>
                </button>
              ))}
              {orders && !shown.length && <div className="muted small">No orders in production{q ? ' match' : ''}.</div>}
            </div>
            {msg && <div className="studio-msg">{msg}</div>}
          </div>
        </div>
      )}
    </>
  );
}
