// The AI helper (Claude, Anthropic's API) — optional. Used for:
//   • reading typed job specs ("500 cards, 14pt gloss, both sides") into settings
//   • looking over a piece of artwork (bleed, text near the edge, size) before it's imposed
// The shop's API key is kept on this PC only, encrypted with Windows' own protection (Electron
// safeStorage), in its own file — never in the shared settings, never sent anywhere but Anthropic.
const fs = require('fs');
const path = require('path');

const API = 'https://api.anthropic.com/v1/messages';
const MODELS = ['claude-sonnet-5-5', 'claude-sonnet-4-5', 'claude-3-5-sonnet-latest'];
let dir = null;
let safe = null; // electron.safeStorage (absent in tests)

function init(ctx) { dir = ctx.dir; safe = ctx.safeStorage || null; }
const keyFile = () => path.join(dir, 'ai-key.bin');

function setKey(key) {
  key = String(key || '').trim();
  if (!key) { fs.rmSync(keyFile(), { force: true }); return { hasKey: false }; }
  if (!/^sk-ant-/.test(key)) throw new Error('That doesn\'t look like an Anthropic API key (they start with sk-ant-)');
  const data = safe && safe.isEncryptionAvailable() ? Buffer.concat([Buffer.from('E1'), safe.encryptString(key)]) : Buffer.from(`P1${key}`);
  fs.writeFileSync(keyFile(), data);
  return { hasKey: true };
}
function getKey() {
  try {
    const b = fs.readFileSync(keyFile());
    const tag = b.subarray(0, 2).toString();
    if (tag === 'E1') return safe.decryptString(b.subarray(2));
    if (tag === 'P1') return b.subarray(2).toString();
  } catch { /* no key */ }
  return null;
}
function state() { const k = getKey(); return { hasKey: !!k, hint: k ? `…${k.slice(-4)}` : '' }; }

/** One request to Claude. Tries the newest model first, falls back if this account can't use it. */
async function ask({ system, content, tools, maxTokens = 1200 }, { fetchFn = globalThis.fetch, key = getKey() } = {}) {
  if (!key) throw new Error('Add your Anthropic API key in Settings › AI assistant first');
  let lastErr = null;
  for (const model of MODELS) {
    const res = await fetchFn(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, tools, messages: [{ role: 'user', content }] }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return body;
    const msg = body?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error('Anthropic didn\'t accept the API key — check it in Settings › AI assistant');
    if (res.status === 404 || /model/i.test(msg)) { lastErr = new Error(msg); continue; } // try the next model
    throw new Error(`The AI helper didn't answer: ${msg}`);
  }
  throw lastErr || new Error('No AI model was available');
}

const toolInput = (reply, name) => (reply.content || []).find((b) => b.type === 'tool_use' && b.name === name)?.input || null;
const textOf = (reply) => (reply.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
function jsonIn(text) { const m = /\{[\s\S]*\}/.exec(text || ''); try { return m ? JSON.parse(m[0]) : null; } catch { return null; } }

const SPEC_TOOL = {
  name: 'job_specs',
  description: 'The print job settings read from the customer\'s request.',
  input_schema: {
    type: 'object',
    properties: {
      qty: { type: 'integer', description: 'How many finished pieces' },
      trimW: { type: 'number', description: 'Finished width in inches (e.g. 3.5 for a business card)' },
      trimH: { type: 'number', description: 'Finished height in inches' },
      sides: { type: 'integer', enum: [1, 2] },
      color: { type: 'string', enum: ['color', 'gray'] },
      paperIds: { type: 'array', items: { type: 'string' }, description: 'Ids from the paper catalog that match the stock asked for, best match first. Empty if no stock was named.' },
      butt: { type: 'string', enum: ['auto', 'never'], description: 'never = keep a gutter between pieces (always, unless they asked to save paper)' },
      notes: { type: 'string', description: 'Anything asked for that these settings can\'t do (rounded corners, scoring, UV, numbering…), in one short line' },
    },
    required: ['qty', 'sides'],
  },
};

/** Typed specs → settings, matched to the shop's paper catalog */
async function parseSpecs(text, { catalog = [], products = [] } = {}, io) {
  const papers = catalog.map((c) => `${c.id}: ${c.name}${c.size ? ` (${c.size})` : ''}${c.weight ? `, ${c.weight}` : ''}${c.type ? `, ${c.type}` : ''}`).join('\n') || '(no catalog)';
  const prods = products.map((p) => `${p.name}: ${p.w} × ${p.h}"`).join('; ');
  const reply = await ask({
    system: 'You set up print jobs for a small print shop\'s Xerox 7845. Read the request and call job_specs. Use the shop\'s paper catalog ids for the stock; if they name a weight/finish (e.g. "14pt gloss", "100# cover", "cardstock"), pick the closest catalog papers. Sizes in inches. Business cards are 3.5 × 2 unless stated. Don\'t invent things that weren\'t asked.',
    content: [{ type: 'text', text: `Paper catalog:\n${papers}\n\nShop products: ${prods}\n\nRequest: ${String(text).slice(0, 2000)}` }],
    tools: [SPEC_TOOL],
    maxTokens: 600,
  }, io);
  const spec = toolInput(reply, 'job_specs') || jsonIn(textOf(reply));
  if (!spec) throw new Error('The AI helper couldn\'t read those specs — try saying it another way');
  spec.paperIds = (spec.paperIds || []).filter((id) => catalog.some((c) => c.id === id));
  return spec;
}

const ART_TOOL = {
  name: 'artwork_check',
  description: 'Problems a printer would catch before printing this piece.',
  input_schema: {
    type: 'object',
    properties: {
      issues: { type: 'array', items: { type: 'object', properties: { level: { type: 'string', enum: ['ok', 'warn', 'bad'] }, text: { type: 'string' } }, required: ['level', 'text'] } },
      summary: { type: 'string', description: 'One sentence: is it ready to print?' },
    },
    required: ['issues', 'summary'],
  },
};

/**
 * Look over the artwork. images = [dataUrl png/jpeg] (front, back), facts = measured sizes and what
 * the file check already found (so the AI doesn't repeat or contradict the measurements).
 */
async function checkArt(images, facts, io) {
  const content = [];
  images.slice(0, 2).forEach((url, i) => {
    const m = /^data:(image\/(png|jpeg));base64,(.+)$/.exec(url || '');
    if (m) content.push({ type: 'text', text: i === 0 ? 'Front:' : 'Back:' }, { type: 'image', source: { type: 'base64', media_type: m[1], data: m[3] } });
  });
  if (!content.length) throw new Error('No picture of the artwork to check');
  const prompt = facts.kind === 'print'
    // a wide-format / Design & Cut job, drawn by the RIP exactly as it will print
    ? `This is exactly what will print (drawn by the RIP), ${facts.sizeText || ''} on ${facts.media || 'the media'} (${facts.printer || 'wide-format printer'}). Measured: ${JSON.stringify(facts)}\nCheck: spelling mistakes (especially names, phone numbers, emails, web addresses), text or logos cut off or very close to the edge, blurry or pixelated pictures for this size, white boxes or halos behind logos, anything that looks missing, upside down or mirrored when it shouldn't be, colours that look clearly wrong. Only report what you can see. Call artwork_check.`
    : `Measured: ${JSON.stringify(facts)}\nThe picture shows the whole page including bleed. The dashed trim line is ${facts.bleed || 0}" in from each edge; the safe area is a further 0.125" inside it. Check: text or logos inside the safe area, background reaching the page edge when there is bleed, typos in obvious places (phone, email, web address), low-resolution or blurry images, front/back orientation. Only report what you can see. Call artwork_check.`;
  content.push({ type: 'text', text: prompt });
  const reply = await ask({
    system: 'You are a careful prepress checker at a print shop. Be brief and practical; plain words a shop owner understands. Never claim a problem you cannot see.',
    content, tools: [ART_TOOL], maxTokens: 900,
  }, io);
  const r = toolInput(reply, 'artwork_check') || jsonIn(textOf(reply));
  if (!r) throw new Error('The AI helper didn\'t send a check back');
  return { issues: (r.issues || []).slice(0, 10), summary: r.summary || '' };
}

async function test(io) {
  const r = await ask({ system: 'Reply with the single word OK.', content: [{ type: 'text', text: 'Say OK.' }], maxTokens: 5 }, io);
  return { ok: true, model: r.model };
}

module.exports = { init, setKey, state, ask, parseSpecs, checkArt, test, MODELS };
