const test = require('node:test');
const assert = require('node:assert');

const ai = require('../electron/ai');
const reply = (content) => ({ ok: true, status: 200, json: async () => ({ model: 'm', content }) });
const io = (fn, seen = []) => ({ key: 'sk-ant-x', fetchFn: async (_u, o) => { const b = JSON.parse(o.body); seen.push(b); return fn(b); } });

test('AI extras: doctor, media advisor, email to job, sign layouts, chat', async () => {
  const seen = [];
  const doc = await ai.doctor({ problem: 'banding in blues', machine: 'HP Latex 335', images: ['data:image/jpeg;base64,AAAA'] }, io(() => reply([{ type: 'tool_use', name: 'diagnosis', input: { summary: 'Likely a clogged head', causes: [{ cause: 'Printhead nozzles out', likelihood: 'likely', steps: ['Run a printhead check plot'] }] } }]), seen));
  assert.strictEqual(doc.causes[0].likelihood, 'likely');
  assert.ok(seen[0].messages[0].content.some((b) => b.type === 'image'), 'the photo is sent');
  await assert.rejects(ai.doctor({}, io(() => reply([]))), /Describe/);

  const adv = await ai.advise({ job: 'van door wrap', stock: ['3M IJ180 54" roll'] }, io(() => reply([{ type: 'tool_use', name: 'media_advice', input: { summary: 'Cast vinyl', picks: [{ what: '3M IJ180', inStock: true, why: 'conforms over rivets' }] } }])));
  assert.strictEqual(adv.picks[0].inStock, true);

  const job = await ai.emailToJob('Hi, two 2x4 banners for Saturday please', {}, io(() => reply([{ type: 'tool_use', name: 'job_from_email', input: { title: 'Banners', dueDate: 'Saturday', items: [{ description: 'Banner', qty: 2, widthIn: 48, heightIn: 24 }], questions: ['Artwork?'], reply: 'Thanks!' } }])));
  assert.strictEqual(job.items[0].qty, 2);
  assert.strictEqual(job.dueDate, '', 'only real dates are kept');

  const layouts = await ai.signLayout({ wording: 'OPEN', wIn: 24, hIn: 18 }, io(() => reply([{ type: 'tool_use', name: 'sign_layouts', input: { layouts: [{ name: 'Bold', background: 'red', lines: [{ text: 'OPEN', cx: 1.4, cy: 0.5, height: 0.3, weight: 'heavy', color: '#fff' }, { text: '  ', cx: 0.5, cy: 0.5, height: 0.1, weight: 'bold', color: '#000' }] }] } }])));
  assert.strictEqual(layouts[0].background, '#ffffff', 'bad colours fall back');
  assert.strictEqual(layouts[0].lines.length, 1, 'blank lines dropped');
  assert.strictEqual(layouts[0].lines[0].cx, 1, 'kept on the page');

  const seen2 = [];
  const c = await ai.chat([{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }, { role: 'user', text: 'what is late?' }], { orders: [{ number: 'A1' }] }, io(() => reply([{ type: 'text', text: 'Order A1 is late.' }]), seen2));
  assert.strictEqual(c.text, 'Order A1 is late.');
  assert.match(seen2[0].system, /"number":"A1"/, 'shop facts go in the system prompt');
  assert.strictEqual(seen2[0].messages.length, 3);
  await assert.rejects(ai.chat([{ role: 'assistant', text: 'x' }], null, io(() => reply([]))), /Type a question/);

  const pm = await ai.proofMessage({ customer: 'Joe', item: 'Yard signs' }, io(() => reply([{ type: 'text', text: 'Hi Joe, here is your proof.' }])));
  assert.match(pm.text, /Joe/);
});
