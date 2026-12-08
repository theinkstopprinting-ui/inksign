import React, { useEffect, useRef, useState } from 'react';

// Settings → Appearance: InkFlow's style picker (Light, Dark, Midnight, Match the device + accent colour).
// The picker itself comes from public/theme/theme-picker.js (InkFlow's kit), loaded in index.html before
// the app so the saved look is on before the first paint. The choice is kept on this computer.
export default function AppearanceCard() {
  const ref = useRef(null);
  const [look, setLook] = useState(() => window.InkTheme?.get() || null);
  useEffect(() => {
    const T = window.InkTheme;
    if (!T || !ref.current) return undefined;
    const unmount = T.mount(ref.current);
    const off = T.onChange((l) => setLook({ theme: l.theme, accent: l.accent }));
    return () => { off(); unmount(); };
  }, []);
  const names = { light: 'Light', dark: 'Dark', midnight: 'Midnight', system: 'Match the device' };
  return (
    <section className="card appearance-card">
      <h2 className="card-title">Appearance</h2>
      <p className="muted small">
        The same looks as InkFlow. Midnight is the default. The choice is saved on this computer, so each PC in the shop can have its own.
        Print previews and the design canvas stay on a neutral grey in every look so colors are judged right.
      </p>
      {window.InkTheme
        ? <div ref={ref} />
        : <p className="error">The style picker didn't load (theme/theme-picker.js is missing from this install).</p>}
      {look && <p className="muted small">Now: <b>{names[look.theme] || look.theme}</b>{look.accent ? <> with accent <span className="mono">{look.accent}</span></> : ' with the Ink Stop cyan accent'}.</p>}
    </section>
  );
}
