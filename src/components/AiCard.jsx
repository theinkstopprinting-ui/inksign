// Settings › AI assistant: the shop's Anthropic API key (kept encrypted on this PC only).
import React, { useEffect, useState } from 'react';

const api = window.inksign;
const clean = (m) => String(m || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export default function AiCard() {
  const [st, setSt] = useState(null);
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.ai.state().then(setSt).catch(() => setSt({ hasKey: false }));
  useEffect(() => { load(); }, []);
  const go = async (fn) => { setBusy(true); setMsg(''); try { setMsg(await fn()); } catch (e) { setMsg(clean(e.message)); } setBusy(false); load(); };
  return (
    <div className="card ai-card">
      <h2 className="card-title">✨ AI assistant</h2>
      <p className="muted small">Optional. With your Anthropic API key, InkSign can read jobs typed in plain words, look over artwork before it prints, and more. The key stays on this PC (encrypted by Windows) and is only ever sent to Anthropic. Everything else in InkSign works without it.</p>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <span className={`badge pill ${st?.hasKey ? 'pill-ok' : 'pill-wait'}`}>{st?.hasKey ? `Key saved ${st.hint}` : 'No key yet'}</span>
      </div>
      <div className="field">
        <label>Anthropic API key</label>
        <div className="row">
          <input type="password" placeholder={st?.hasKey ? 'Paste a new key to replace it' : 'sk-ant-…'} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
          <button className="btn btn-primary" disabled={busy || !key.trim()} onClick={() => go(async () => { await api.ai.setKey(key); setKey(''); return 'Saved.'; })}>Save key</button>
        </div>
        <div className="help">Make one at console.anthropic.com › API keys.</div>
      </div>
      <div className="row">
        <button className="btn" disabled={busy || !st?.hasKey} onClick={() => go(async () => { const r = await api.ai.test(); return `Working — answered by ${r.model}.`; })}>{busy ? 'Checking…' : 'Test the key'}</button>
        {st?.hasKey && <button className="btn ghost" disabled={busy} onClick={() => go(async () => { await api.ai.setKey(''); return 'Key removed from this PC.'; })}>Remove key</button>}
      </div>
      {msg && <div className="help">{msg}</div>}
    </div>
  );
}
