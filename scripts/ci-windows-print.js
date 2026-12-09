// Runs on the Windows build machine (GitHub Actions): checks the "print through a Windows driver" path
// the Epson uses, for real — Ghostscript bands → the .NET print script → a Windows printer queue,
// sent to a file (Windows "print to file") so nothing needs a real printer. Uses Microsoft's built-in
// Print to PDF / XPS writer, which every Windows has.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const T = require('../electron/transports');
const E = require('../electron/lib/epsonPrint');

(async () => {
  const printers = await T.listPrinters();
  console.log('Windows printers:', printers.map((p) => `${p.name} [${p.port}]`).join(' | ') || 'none');
  const q = printers.find((p) => /Microsoft Print to PDF/i.test(p.name)) || printers.find((p) => /XPS Document Writer/i.test(p.name));
  if (!q) throw new Error('No Microsoft Print to PDF / XPS writer on this machine to test with');

  const doc = await PDFDocument.create();
  const p = doc.addPage([10 * 72, 6 * 72]);
  p.drawRectangle({ x: 36, y: 36, width: 648, height: 360, color: rgb(0.1, 0.5, 0.9) });
  p.drawText('InkSign Windows print check', { x: 72, y: 200, size: 28 });
  const pdf = Buffer.from(await doc.save());

  const out = path.join(os.tmpdir(), `inksign-print-check-${Date.now()}${/PDF/i.test(q.name) ? '.pdf' : '.xps'}`);
  const t0 = Date.now();
  const r = await E.printPdf(pdf, { queue: q.name, dpi: 150, jobName: 'InkSign CI print check', toFile: out });
  const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
  console.log(`Printed through "${q.name}" to ${out}: ${size} bytes in ${((Date.now() - t0) / 1000).toFixed(1)} s`, r);
  if (size < 1000) throw new Error('The print-to-file output is missing or empty');

  const addr = await E.queueAddress(q.name);
  console.log('Port lookup:', addr);
  if (!addr || addr.port == null) throw new Error('Could not read the printer\'s port from Windows');

  try { require('../electron/lib/ghostscript').shutdown(); } catch { /* not started */ }
  console.log('Windows print path OK');
  process.exit(0);
})().catch((e) => { console.error('Windows print check FAILED:', e.message); process.exit(1); });
