// A PDF page placed in a layout as-is — the way Flexi and Illustrator place a PDF.
//
// On screen it is a picture (pdf.js draws the page), but it prints from the PDF itself: the layout's
// PDF writer embeds the original page, so text, patterns, see-through effects, dashed lines, spot
// colours and fine detail come out exactly as in the file. "Edit PDF as shapes" turns it into
// editable shapes when that's wanted (src/lib/pdfObjects.js) — that conversion is the lossy one.
import { imageObject } from './doc.js';
import { pdfPreviewKey } from './docExport.js';

const MM_PER_PT = 25.4 / 72;
const MAX_PREVIEW_PX = 2600; // long side of the on-screen picture

/**
 * pdfjs: the pdf.js module · bytes: Uint8Array of the PDF · base64: the same PDF as base64 (kept in
 * the object for printing) · opts.page (1-based), opts.name, opts.document (for the canvas; browser)
 * Returns { object, pages, page: { w, h } (mm, as shown, after the page's /Rotate) }
 */
export async function placePdfPage(pdfjs, bytes, base64, { page = 1, name = 'PDF', document: doc = globalThis.document, maxPx = MAX_PREVIEW_PX } = {}) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
  const pdf = await task.promise;
  try {
    const n = Math.min(Math.max(1, page), pdf.numPages);
    const pg = await pdf.getPage(n);
    const v = pg.getViewport({ scale: 1 }); // the crop box, turned by /Rotate
    const scale = Math.min(maxPx / Math.max(v.width, v.height), 300 / 72);
    const vp = pg.getViewport({ scale });
    const c = doc.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
    const src = c.toDataURL('image/png');
    const w = v.width * MM_PER_PT, h = v.height * MM_PER_PT;
    const object = imageObject({ src, natW: w, natH: h, name: pdf.numPages > 1 ? `${name} (page ${n})` : name });
    object.pdf = { base64, page: n, key: pdfPreviewKey(src) };
    return { object, pages: pdf.numPages, page: { w, h } };
  } finally {
    task.destroy();
  }
}
