// Epson SureColor printing through Epson's own Windows driver (SC-T2170, SC-F570 …).
//
// InkSign lays the job out and renders each page to RGB pictures with Ghostscript, in bands so a long
// print never has to fit in memory. A small .NET script then hands the bands to the Epson printer queue
// as one page the exact size of the job. Epson's driver does the rest — colour, dot screening and the
// head — using the paper type and quality set in its Printing Preferences.
//
// The same script can send the job to a file instead of the printer (Windows "print to file"): that
// saves exactly what Epson's driver would send the printer, without printing anything. Those files are
// what InkSign's own Epson driver (no Windows driver needed) gets matched against later.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, PDFName, PDFNumber } = require('pdf-lib');

const PT = 72;
const BAND_PIXELS = 24 * 1000 * 1000; // pixels per rendered band (≈ 72 MB as RGB)
const IS_WIN = process.platform === 'win32';

const pageUnit = (page) => {
  const uu = page.node.get(PDFName.of('UserUnit'));
  return uu instanceof PDFNumber ? uu.asNumber() : 1;
};

/** Size of each page as it is shown (after its /Rotate), in inches. */
async function pageSizes(pdf) {
  const src = await PDFDocument.load(pdf, { ignoreEncryption: true });
  return src.getPages().map((p) => {
    const uu = pageUnit(p);
    const box = p.getCropBox();
    const rot = ((p.getRotation().angle % 360) + 360) % 360;
    const w = (box.width * uu) / PT, h = (box.height * uu) / PT;
    return rot === 90 || rot === 270 ? { wIn: h, hIn: w, rot } : { wIn: w, hIn: h, rot };
  });
}

// One page cut down to a box (in its own units), keeping its rotation so it renders as shown
async function slicePdf(src, pageIndex, box, rotate) {
  const doc = await PDFDocument.create();
  const [p] = await doc.copyPages(src, [pageIndex]);
  doc.addPage(p);
  const [x0, y0, x1, y1] = box;
  p.setMediaBox(x0, y0, x1 - x0, y1 - y0);
  p.setCropBox(x0, y0, x1 - x0, y1 - y0);
  for (const k of ['TrimBox', 'BleedBox', 'ArtBox']) p.node.delete(PDFName.of(k));
  p.setRotation({ type: 'degrees', angle: rotate });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

/**
 * The part of a page's own box that shows as the strip a..b inches down from the top of the page as
 * it is displayed. rot is the page's /Rotate (0, 90, 180, 270 — clockwise when shown).
 */
function bandBox(box, rot, aIn, bIn, uu) {
  const a = (aIn * PT) / uu, b = (bIn * PT) / uu;
  if (rot === 0) return [box.x, box.y + box.height - b, box.x + box.width, box.y + box.height - a];
  if (rot === 180) return [box.x, box.y + a, box.x + box.width, box.y + b];
  if (rot === 90) return [box.x + a, box.y, box.x + b, box.y + box.height];
  return [box.x + box.width - b, box.y, box.x + box.width - a, box.y + box.height]; // 270
}

/**
 * Render a PDF to PNG bands. Returns { pages: [{ wIn, hIn, bands: [{ file, yIn, hIn }] }], dir }.
 * Files go in a temp folder the caller removes (cleanup()).
 */
async function renderBands(pdf, { dpi = 360, onProgress, signal } = {}) {
  const gs = require('./ghostscript');
  const src = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inksign-epson-'));
  const pages = [];
  const all = src.getPages();
  for (let pi = 0; pi < all.length; pi++) {
    const p = all[pi];
    const uu = pageUnit(p);
    const box = p.getCropBox();
    const rot = ((p.getRotation().angle % 360) + 360) % 360;
    const turned = rot === 90 || rot === 270;
    const wIn = ((turned ? box.height : box.width) * uu) / PT;
    const hIn = ((turned ? box.width : box.height) * uu) / PT;
    const colsPx = Math.max(1, Math.round(wIn * dpi));
    const rowsPx = Math.max(1, Math.round(hIn * dpi));
    // whole rows of pixels per band, so bands meet exactly
    const bandRows = Math.max(64, Math.floor(BAND_PIXELS / colsPx));
    const bands = [];
    for (let r0 = 0; r0 < rowsPx; r0 += bandRows) {
      if (signal?.aborted) throw new Error('Stopped');
      const n = Math.min(bandRows, rowsPx - r0);
      const aIn = r0 / dpi, bIn = (r0 + n) / dpi;
      const band = await slicePdf(src, pi, bandBox(box, rot, aIn, bIn, uu), rot);
      const g = await gs.run(['-sDEVICE=png16m', `-r${dpi}`, '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', '-o', '/out/b.png', '/in/b.pdf'],
        { files: { '/in/b.pdf': band }, outputs: ['/out/b.png'] });
      const png = g.out && g.out['/out/b.png'];
      if (!png) throw new Error(`Ghostscript could not render page ${pi + 1} (${(g.log || []).filter((l) => /error/i.test(l)).slice(0, 2).join(' · ') || `code ${g.code}`})`);
      const file = path.join(dir, `p${pi + 1}-b${bands.length + 1}.png`);
      fs.writeFileSync(file, png);
      bands.push({ file, yIn: aIn, hIn: bIn - aIn });
      if (onProgress) onProgress((pi + (r0 + n) / rowsPx) / all.length, `Page ${pi + 1}: ${Math.round(((r0 + n) / rowsPx) * 100)}%`);
    }
    pages.push({ wIn, hIn, bands });
  }
  return { pages, dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }, () => {}) };
}

// The .NET side: one Windows print job, each InkSign page a page of its own exact size, bands drawn
// one under the other at their real size in inches. No print dialog. PrintToFile sends the driver's
// output to a file instead of the printer.
const PRINT_PS1 = String.raw`param([string]$Manifest)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$m = Get-Content -Raw -LiteralPath $Manifest | ConvertFrom-Json
$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $m.printer
if (-not $doc.PrinterSettings.IsValid) { throw "Windows has no printer called '$($m.printer)'" }
$doc.DocumentName = $m.docName
$doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
if ($m.toFile) { $doc.PrinterSettings.PrintToFile = $true; $doc.PrinterSettings.PrintFileName = $m.toFile }
function SizeFor($p) { New-Object System.Drawing.Printing.PaperSize('InkSign', [int][math]::Ceiling($p.wIn * 100), [int][math]::Ceiling($p.hIn * 100)) }
$doc.DefaultPageSettings.PaperSize = SizeFor $m.pages[0]
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
$doc.DefaultPageSettings.Landscape = $false
$doc.OriginAtMargins = $false
$script:i = 0
$doc.add_QueryPageSettings({ param($s, $e)
  $e.PageSettings.PaperSize = SizeFor $m.pages[$script:i]
  $e.PageSettings.Landscape = $false
})
$doc.add_PrintPage({ param($s, $e)
  $p = $m.pages[$script:i]
  $g = $e.Graphics
  $g.PageUnit = [System.Drawing.GraphicsUnit]::Inch
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
  # the drawing origin is the printable corner; move back to the paper's corner
  $ox = - $e.PageSettings.HardMarginX / 100.0
  $oy = - $e.PageSettings.HardMarginY / 100.0
  foreach ($b in $p.bands) {
    $img = [System.Drawing.Image]::FromFile($b.file)
    try { $g.DrawImage($img, [single]($ox), [single]($oy + $b.yIn), [single]$p.wIn, [single]$b.hIn) } finally { $img.Dispose() }
  }
  Write-Output ("page " + ($script:i + 1))
  $script:i++
  $e.HasMorePages = ($script:i -lt $m.pages.Count)
})
$doc.Print()
Write-Output 'done'
`;

/**
 * Print a PDF through an Epson Windows printer queue.
 * opts: { queue, dpi, jobName, toFile (path: save the driver's output instead of printing), onProgress, signal }
 */
async function printPdf(pdf, opts = {}) {
  if (!opts.queue) throw new Error('Choose the Epson\'s Windows printer in this device\'s settings');
  if (!IS_WIN && !opts.dryRun) throw new Error('Printing through Epson\'s driver works on the Windows PCs only');
  const dpi = Number(opts.dpi) || 360;
  const r = await renderBands(pdf, { dpi, signal: opts.signal, onProgress: (f, t) => opts.onProgress && opts.onProgress(f * 0.7, `Preparing… ${t}`) });
  try {
    const manifest = {
      printer: opts.queue, docName: String(opts.jobName || 'InkSign').slice(0, 120),
      toFile: opts.toFile || '',
      pages: r.pages.map((p) => ({ wIn: round(p.wIn), hIn: round(p.hIn), bands: p.bands.map((b) => ({ file: b.file, yIn: round(b.yIn), hIn: round(b.hIn) })) })),
    };
    const mf = path.join(r.dir, 'job.json');
    fs.writeFileSync(mf, JSON.stringify(manifest));
    if (opts.dryRun) return { manifest, pages: r.pages.length };
    const T = require('../transports');
    if (opts.onProgress) opts.onProgress(0.75, opts.toFile ? 'Epson\'s driver is writing the file…' : 'Handing the job to Epson\'s driver…');
    const script = T.ensureScript('epson-print.ps1', PRINT_PS1);
    await T.powershell(script, { Manifest: mf }, 60 * 60 * 1000);
    const area = r.pages.reduce((s, p) => s + p.wIn * p.hIn, 0);
    return { pages: r.pages.length, areaSqIn: area, file: opts.toFile || null, bytes: opts.toFile && fs.existsSync(opts.toFile) ? fs.statSync(opts.toFile).size : null };
  } finally {
    if (!opts.keepFiles) r.cleanup();
  }
}
const round = (v) => Math.round(v * 10000) / 10000;

/**
 * The Windows queue's port → the printer's network address, when Windows knows it.
 * Works for Standard TCP/IP ports (and EpsonNet ports named after the IP); WSD ports have no address.
 */
async function queueAddress(queue) {
  if (!IS_WIN || !queue) return null;
  const T = require('../transports');
  const q = String(queue).replace(/'/g, "''");
  const out = await T.powershellCommand(`$p = Get-Printer -Name '${q}' -ErrorAction Stop; $pp = Get-PrinterPort -Name $p.PortName -ErrorAction SilentlyContinue; [pscustomobject]@{ port = $p.PortName; host = $pp.PrinterHostAddress; desc = $pp.Description } | ConvertTo-Json -Compress`, 20000);
  let j = {};
  try { j = JSON.parse(String(out).trim() || '{}'); } catch { /* not found */ }
  const ip = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;
  const host = (j.host && String(j.host).trim()) || (ip.exec(j.port || '') || [])[1] || null;
  return { port: j.port || '', host, wsd: /^WSD/i.test(j.port || '') };
}

module.exports = { printPdf, renderBands, pageSizes, bandBox, queueAddress, PRINT_PS1 };
