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

// ---------------------------------------------------------------------------------------------
// More helpers. Each one gets the shop's own facts (machines, media, jobs) so answers fit this shop.

const SHOP = 'You work inside InkSign, the sign and print software at The Ink Stop, a small sign and print shop. Machines: HP Latex 335 and 115 (wide-format, roll media), Epson SureColor SC-T2170 / SC-F570, Graphtec and Mutoh vinyl cutters, a Xerox 7845 press for cards and flyers. Answer in plain, practical words a shop owner understands; short paragraphs or a few bullets, no fluff. Never invent facts about this shop beyond what you are given; if something is unknown say so.';

function imageBlocks(images) {
  const out = [];
  for (const url of (images || []).slice(0, 3)) {
    const m = /^data:(image\/(png|jpeg|webp));base64,(.+)$/.exec(url || '');
    if (m) out.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[3] } });
  }
  return out;
}
const facts = (x) => (x ? `\n\nFacts from InkSign:\n${JSON.stringify(x).slice(0, 12000)}` : '');

/** Ask InkSign anything — a short conversation. messages = [{role:'user'|'assistant', text}] */
async function chat(messages, context, io) {
  const msgs = (messages || []).slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: [{ type: 'text', text: String(m.text || '').slice(0, 6000) }] }));
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new Error('Type a question first');
  const last = msgs[msgs.length - 1];
  last.content = [...imageBlocks(messages[messages.length - 1].images), ...last.content];
  const key = io?.key ?? getKey();
  if (!key) throw new Error('Add your Anthropic API key in Settings › AI assistant first');
  const fetchFn = io?.fetchFn || globalThis.fetch;
  let lastErr = null;
  for (const model of MODELS) {
    const res = await fetchFn(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 1500, system: `${SHOP}\nYou are the built-in helper. You can explain how to do things in InkSign (Design & Cut, Press, Job queue, Today, Orders, Rolls & stock, Devices, Color, Settings) and answer printing, sign-making, vinyl, media and colour questions.${facts(context)}`, messages: msgs }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return { text: textOf(body), model: body.model };
    const msg = body?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error('Anthropic didn\'t accept the API key — check it in Settings › AI assistant');
    if (res.status === 404 || /model/i.test(msg)) { lastErr = new Error(msg); continue; }
    throw new Error(`The AI helper didn't answer: ${msg}`);
  }
  throw lastErr || new Error('No AI model was available');
}

const DOCTOR_TOOL = {
  name: 'diagnosis',
  description: 'Likely causes of a print or cut problem, and what to try, most likely first.',
  input_schema: {
    type: 'object',
    properties: {
      causes: { type: 'array', items: { type: 'object', properties: { cause: { type: 'string' }, likelihood: { type: 'string', enum: ['likely', 'possible', 'unlikely'] }, steps: { type: 'array', items: { type: 'string' } } }, required: ['cause', 'likelihood', 'steps'] } },
      stopNow: { type: 'string', description: 'If continuing could damage the machine or waste a lot of media, say what to stop doing. Else empty.' },
      summary: { type: 'string' },
    },
    required: ['causes', 'summary'],
  },
};
/** Print problem doctor: a description (and optionally photos) → likely causes and fixes */
async function doctor({ problem, machine, media, recent, images } = {}, io) {
  if (!String(problem || '').trim() && !(images || []).length) throw new Error('Describe what\'s wrong (or add a photo)');
  const reply = await ask({
    system: `${SHOP}\nYou are a print technician. Diagnose print quality and cutting problems (banding, colour shifts, smearing, head strikes, skew, cutter not cutting through, tearing, registration misses…). Give concrete steps in the order to try them, using the machine's own maintenance functions where they exist (e.g. HP Latex: printhead check / clean / alignment, media advance calibration, colour calibration; cutters: blade depth, force, offset, test cut). Call diagnosis.`,
    content: [...imageBlocks(images), { type: 'text', text: `Machine: ${machine || 'not given'}\nMedia: ${media || 'not given'}\nRecent jobs and settings: ${JSON.stringify(recent || []).slice(0, 4000)}\n\nProblem: ${String(problem || '(see photo)').slice(0, 3000)}` }],
    tools: [DOCTOR_TOOL], maxTokens: 1400,
  }, io);
  const r = toolInput(reply, 'diagnosis') || jsonIn(textOf(reply));
  if (!r) return { causes: [], summary: textOf(reply), stopNow: '' };
  return { causes: (r.causes || []).slice(0, 6), summary: r.summary || '', stopNow: r.stopNow || '' };
}

const ADVICE_TOOL = {
  name: 'media_advice',
  description: 'What to make the job on, from the shop\'s own stock first.',
  input_schema: {
    type: 'object',
    properties: {
      picks: { type: 'array', items: { type: 'object', properties: { what: { type: 'string', description: 'Media / vinyl / laminate, using the shop\'s stock name when it has it' }, inStock: { type: 'boolean' }, machine: { type: 'string' }, why: { type: 'string' }, settings: { type: 'string', description: 'Print mode, laminate, cure, cut settings — short' } }, required: ['what', 'why'] } },
      avoid: { type: 'string', description: 'What not to use for this, and why. Empty if nothing.' },
      lifespan: { type: 'string', description: 'Roughly how long it should last outdoors/indoors as described' },
      summary: { type: 'string' },
    },
    required: ['picks', 'summary'],
  },
};
/** Ink & media advisor: the job described → which media, laminate and machine, from stock first */
async function advise({ job, stock, machines } = {}, io) {
  if (!String(job || '').trim()) throw new Error('Describe the job first');
  const reply = await ask({
    system: `${SHOP}\nYou are the shop's materials expert. Recommend media, vinyl, laminate and machine for the job, preferring what the shop has in stock (given). Consider indoor/outdoor, how long it must last, surface (flat, curved, rivets, glass, wall paint, textured), removability, viewing distance and budget. Call media_advice.`,
    content: [{ type: 'text', text: `Shop stock: ${JSON.stringify(stock || []).slice(0, 8000)}\nMachines: ${JSON.stringify(machines || []).slice(0, 2000)}\n\nJob: ${String(job).slice(0, 2000)}` }],
    tools: [ADVICE_TOOL], maxTokens: 1200,
  }, io);
  const r = toolInput(reply, 'media_advice') || jsonIn(textOf(reply));
  if (!r) return { picks: [], summary: textOf(reply) };
  return { picks: (r.picks || []).slice(0, 4), avoid: r.avoid || '', lifespan: r.lifespan || '', summary: r.summary || '' };
}

/** Proof message writer: a short friendly note to go with a proof */
async function proofMessage({ customer, item, details, tone, extra } = {}, io) {
  const reply = await ask({
    system: `${SHOP}\nWrite the short note that goes with a proof emailed to a customer to approve. 3–5 sentences, friendly and clear: what they are looking at, what to check (spelling, phone numbers, colours, size), that nothing is printed until they approve, and how to ask for changes (reply or use the approval page). Tone: ${tone || 'friendly and professional'}. No subject line, no signature block, no placeholders like [Name] — leave out anything you don't know.`,
    content: [{ type: 'text', text: `Customer: ${customer || '(unknown)'}\nItem: ${item || '(unknown)'}\nDetails: ${details || ''}\nAlso mention: ${extra || '(nothing)'}` }],
    maxTokens: 400,
  }, io);
  return { text: textOf(reply) };
}

/** Daily shop summary from what InkSign knows */
async function daySummary(data, io) {
  const reply = await ask({
    system: `${SHOP}\nWrite today's shop summary for the owner from the facts. Start with one line on how the day looks. Then short sections only where there is something to say: "Due soon or late", "Waiting on customers" (proofs not approved), "Machines" (held/failed jobs, paused printers, low rolls), "Done today". End with "Suggested order" — the 3–5 things to do next, in order. Use customer and job names from the facts. Keep it under 250 words.`,
    content: [{ type: 'text', text: JSON.stringify(data || {}).slice(0, 20000) }],
    maxTokens: 900,
  }, io);
  return { text: textOf(reply) };
}

const EMAIL_TOOL = {
  name: 'job_from_email',
  description: 'The order details read from a customer\'s email.',
  input_schema: {
    type: 'object',
    properties: {
      customer: { type: 'object', properties: { name: { type: 'string' }, company: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } } },
      title: { type: 'string', description: 'Short job name, e.g. "Storefront window lettering"' },
      dueDate: { type: 'string', description: 'YYYY-MM-DD if a date or deadline was given, else empty' },
      items: { type: 'array', items: { type: 'object', properties: { description: { type: 'string' }, qty: { type: 'integer' }, widthIn: { type: 'number' }, heightIn: { type: 'number' }, material: { type: 'string' }, sides: { type: 'integer' }, notes: { type: 'string' } }, required: ['description', 'qty'] } },
      questions: { type: 'array', items: { type: 'string' }, description: 'What the shop still needs to ask the customer before quoting (size, quantity, artwork, install…)' },
      reply: { type: 'string', description: 'A short friendly reply to the customer that confirms what was understood and asks the questions. No signature.' },
    },
    required: ['items', 'questions', 'reply'],
  },
};
/** Email to job: a pasted customer email → order lines, missing questions, and a reply */
async function emailToJob(text, { products } = {}, io) {
  if (String(text || '').trim().length < 10) throw new Error('Paste the customer\'s email first');
  const reply = await ask({
    system: `${SHOP}\nRead a customer's email and turn it into order lines for the shop. Sizes in inches. Use the shop's product names where they fit. Don't invent quantities or sizes that weren't given — list them as questions instead. Call job_from_email.`,
    content: [{ type: 'text', text: `Shop products: ${JSON.stringify(products || []).slice(0, 4000)}\n\nEmail:\n${String(text).slice(0, 8000)}` }],
    tools: [EMAIL_TOOL], maxTokens: 1400,
  }, io);
  const r = toolInput(reply, 'job_from_email') || jsonIn(textOf(reply));
  if (!r) throw new Error('The AI helper couldn\'t read that email — try pasting just the message');
  return { customer: r.customer || {}, title: r.title || '', dueDate: /^\d{4}-\d{2}-\d{2}$/.test(r.dueDate || '') ? r.dueDate : '', items: (r.items || []).slice(0, 20), questions: (r.questions || []).slice(0, 8), reply: r.reply || '' };
}

const LAYOUT_TOOL = {
  name: 'sign_layouts',
  description: 'Layouts for the sign. Positions and sizes are fractions of the page (0..1), measured from the top-left.',
  input_schema: {
    type: 'object',
    properties: {
      layouts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Two or three words, e.g. "Bold centered"' },
            background: { type: 'string', description: 'Page colour as #rrggbb' },
            shapes: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string', enum: ['rect', 'border', 'band', 'ellipse'] }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' }, color: { type: 'string' }, radius: { type: 'number', description: 'Corner radius as a fraction of the page height' } }, required: ['kind', 'x', 'y', 'w', 'h', 'color'] } },
            lines: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, cx: { type: 'number', description: 'Centre x (0..1)' }, cy: { type: 'number', description: 'Centre y (0..1)' }, height: { type: 'number', description: 'Letter height as a fraction of the page height' }, maxWidth: { type: 'number', description: 'Most width it may take, fraction of the page width' }, weight: { type: 'string', enum: ['heavy', 'bold', 'regular'] }, color: { type: 'string' } }, required: ['text', 'cx', 'cy', 'height', 'weight', 'color'] } },
          },
          required: ['name', 'background', 'lines'],
        },
      },
    },
    required: ['layouts'],
  },
};
/** Sign layout from wording: the words + the sign size → three layouts to choose from */
async function signLayout({ wording, wIn, hIn, use, colors, forCut } = {}, io) {
  if (!String(wording || '').trim()) throw new Error('Type the wording for the sign first');
  const reply = await ask({
    system: `${SHOP}\nYou are a sign designer. Lay out the customer's wording on a ${wIn}" wide × ${hIn}" tall sign, readable from a distance: the most important words biggest, a clear hierarchy, generous margins (keep everything at least 6% in from the edges), contact details smallest. Keep the wording exactly as given (you may split it into lines and fix obvious capitalisation; never change spelling of names, numbers or addresses). ${forCut ? 'This will be cut from vinyl: one or two solid colours, no small text under 1 inch, no thin shapes; background is the material colour.' : 'This will be printed: strong contrast, at most three colours.'} Give three different layouts. Call sign_layouts.`,
    content: [{ type: 'text', text: `Wording:\n${String(wording).slice(0, 1500)}\n\nUse: ${use || 'not given'}\nColours wanted: ${colors || 'your choice'}` }],
    tools: [LAYOUT_TOOL], maxTokens: 2500,
  }, io);
  const r = toolInput(reply, 'sign_layouts') || jsonIn(textOf(reply));
  if (!r || !Array.isArray(r.layouts) || !r.layouts.length) throw new Error('The AI helper didn\'t send layouts back — try again');
  const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
  return r.layouts.slice(0, 3).map((l) => ({
    name: l.name || 'Layout', background: hex(l.background, '#ffffff'),
    shapes: (l.shapes || []).slice(0, 8).map((s) => ({ kind: s.kind, x: clamp(s.x, 0, 1), y: clamp(s.y, 0, 1), w: clamp(s.w, 0, 1), h: clamp(s.h, 0, 1), color: hex(s.color, '#000000'), radius: clamp(s.radius, 0, 0.5) })),
    lines: (l.lines || []).slice(0, 12).filter((x) => String(x.text || '').trim()).map((x) => ({ text: String(x.text), cx: clamp(x.cx, 0, 1), cy: clamp(x.cy, 0, 1), height: clamp(x.height, 0.01, 0.6), maxWidth: clamp(x.maxWidth || 0.88, 0.05, 1), weight: x.weight || 'bold', color: hex(x.color, '#000000') })),
  }));
}

/** Brand colours: the measured colours of a logo → names, roles and matching vinyl */
async function brandColors({ image, swatches, vinyl } = {}, io) {
  const reply = await ask({
    system: `${SHOP}\nYou are given a customer's logo and the colours measured from it. For each measured colour give: a plain name, its role (main brand colour, accent, text, background), and the closest vinyl from the list given. Also say if the logo looks like it has a common brand colour standard you recognise (e.g. a Pantone it was likely designed in) — only if you are fairly sure; otherwise say you can't tell. Reply as short bullets.`,
    content: [...imageBlocks([image]), { type: 'text', text: `Measured colours (hex, share of the logo): ${JSON.stringify(swatches || [])}\nVinyl in the library: ${JSON.stringify(vinyl || []).slice(0, 4000)}` }],
    maxTokens: 700,
  }, io);
  return { text: textOf(reply) };
}

module.exports.chat = chat;
module.exports.doctor = doctor;
module.exports.advise = advise;
module.exports.proofMessage = proofMessage;
module.exports.daySummary = daySummary;
module.exports.emailToJob = emailToJob;
module.exports.signLayout = signLayout;
module.exports.brandColors = brandColors;
