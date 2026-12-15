const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { plan, checkFile } = require('../electron/lib/autoImpose');

const SHEETS = [
  { id: 'letter', name: 'Letter 80# cover', w: 8.5, h: 11, costPerSheet: 0.08 },
  { id: '12x18', name: '12x18 100# gloss cover', w: 12, h: 18, costPerSheet: 0.22 },
  { id: '13x19', name: '13x19 14pt', w: 19, h: 13, costPerSheet: 0.30 },
];

test('auto-impose: business cards — ranks every paper, explains the pick', () => {
  const r = plan({ trimW: 3.5, trimH: 2, bleed: 0.125, qty: 500, sides: 2 }, SHEETS, { color: 0.06 });
  assert.ok(r.best.perSheet >= 21, `12x18 fits 21+ cards with gutters (got ${r.best.perSheet})`);
  for (const o of r.options) {
    assert.strictEqual(o.sheets, Math.ceil(500 / o.perSheet));
    assert.ok(o.why.includes(`${o.perSheet} up`));
  }
  // ranked by cost: the best is the cheapest of the gutter layouts
  const costs = r.options.map((o) => o.cost);
  assert.deepStrictEqual(costs, [...costs].sort((a, b) => a - b));
  // gutters by default: no butted layouts unless asked
  assert.ok(r.options.every((o) => o.gutter === 'gutter'));
});

test('auto-impose: butting is offered only when it saves sheets, and noted', () => {
  const g = plan({ trimW: 3.5, trimH: 2, bleed: 0.125, qty: 1000, sides: 2, butt: 'never' }, [SHEETS[1]], {});
  const b = plan({ trimW: 3.5, trimH: 2, bleed: 0.125, qty: 1000, sides: 2, butt: 'auto' }, [SHEETS[1]], {});
  const butt = b.options.find((o) => o.gutter === 'butt');
  if (butt) {
    assert.ok(butt.perSheet > g.best.perSheet);
    assert.ok(butt.cuts < g.best.cuts, 'shared cuts');
  }
  assert.ok(b.options.length <= 2);
});

test('auto-impose: no costs → least paper; too big → a clear message', () => {
  const r = plan({ trimW: 8.5, trimH: 11, bleed: 0, qty: 100, sides: 1 }, SHEETS.map((s) => ({ ...s, costPerSheet: 0 })), {});
  // a letter page can't print edge to edge on letter paper (the Xerox needs a margin), so it goes 2-up on 12x18
  assert.ok(!r.options.some((o) => o.sheetId === 'letter'));
  assert.strictEqual(r.best.sheetId, '12x18');
  const areas = r.options.map((o) => o.paperSqIn);
  assert.deepStrictEqual(areas, [...areas].sort((a, b) => a - b), 'least paper first');
  assert.throws(() => plan({ trimW: 20, trimH: 30, bleed: 0, qty: 1 }, SHEETS, {}), /doesn't fit on any paper/);
  assert.throws(() => plan({ trimW: 0, trimH: 2 }, SHEETS, {}), /size/);
});

test('auto-impose: the file check spots missing bleed and wrong sizes', () => {
  const lv = (c) => c.map((x) => x.level).join(',');
  assert.strictEqual(lv(checkFile({ pageW: 3.75, pageH: 2.25, pages: 2 }, { trimW: 3.5, trimH: 2, bleed: 0.125 })), 'ok,ok');
  const noBleed = checkFile({ pageW: 3.5, pageH: 2, pages: 1 }, { trimW: 3.5, trimH: 2, bleed: 0.125 });
  assert.strictEqual(noBleed[0].level, 'warn');
  assert.match(noBleed[0].text, /no bleed/);
  assert.strictEqual(checkFile({ pageW: 2.25, pageH: 3.75, pages: 2 }, { trimW: 3.5, trimH: 2, bleed: 0.125 })[0].level, 'ok', 'portrait file of a landscape card');
  assert.strictEqual(checkFile({ pageW: 8.5, pageH: 11, pages: 3 }, { trimW: 3.5, trimH: 2, bleed: 0.125 }).map((c) => c.level).join(','), 'bad,warn');
});

test('AI helper: key kept encrypted on this PC; specs and art check go through the API', async () => {
  const ai = require('../electron/ai');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-'));
  const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)), decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString() };
  ai.init({ dir, safeStorage: fakeSafe });
  assert.deepStrictEqual(ai.state(), { hasKey: false, hint: '' });
  assert.throws(() => ai.setKey('hello'), /Anthropic API key/);
  ai.setKey('sk-ant-test-1234');
  assert.ok(!fs.readFileSync(path.join(dir, 'ai-key.bin')).includes('sk-ant'), 'not stored as plain text');
  assert.deepStrictEqual(ai.state(), { hasKey: true, hint: '…1234' });

  const calls = [];
  const reply = (content, status = 200) => ({ ok: status === 200, status, json: async () => (status === 200 ? { model: 'm', content } : { error: { message: content } }) });
  const fetchFn = async (url, o) => {
    const body = JSON.parse(o.body);
    calls.push({ url, key: o.headers['x-api-key'], body });
    if (body.model === 'claude-sonnet-5-5') return reply('model not found', 404); // falls back to the next model
    if (body.tools?.[0]?.name === 'job_specs') return reply([{ type: 'tool_use', name: 'job_specs', input: { qty: 500, sides: 2, paperIds: ['p14', 'nope'], notes: 'rounded corners' } }]);
    return reply([{ type: 'tool_use', name: 'artwork_check', input: { summary: 'Ready', issues: [{ level: 'warn', text: 'Phone number close to the edge' }] } }]);
  };
  const spec = await ai.parseSpecs('500 cards 14pt both sides rounded', { catalog: [{ id: 'p14', name: '14pt gloss' }] }, { fetchFn });
  assert.deepStrictEqual(spec.paperIds, ['p14'], 'only real catalog papers');
  assert.strictEqual(spec.qty, 500);
  assert.strictEqual(calls[0].key, 'sk-ant-test-1234');
  assert.strictEqual(calls[1].body.model, 'claude-sonnet-4-5');
  const art = await ai.checkArt(['data:image/jpeg;base64,AAAA'], { bleed: 0.125 }, { fetchFn });
  assert.strictEqual(art.issues[0].level, 'warn');
  const sent = calls[calls.length - 1].body.messages[0].content;
  assert.ok(sent.some((b) => b.type === 'image' && b.source.media_type === 'image/jpeg'));
  // a bad key says so plainly
  await assert.rejects(ai.parseSpecs('x', {}, { fetchFn: async () => reply('invalid x-api-key', 401) }), /didn't accept the API key/);
  ai.setKey('');
  assert.strictEqual(ai.state().hasKey, false);
});

test('auto-impose: the planner\'s count matches the real imposition on every sheet', async () => {
  const { PDFDocument, rgb } = require('pdf-lib');
  const { impose } = require('../electron/lib/impose');
  const d = await PDFDocument.create();
  d.addPage([3.75 * 72, 2.25 * 72]).drawRectangle({ x: 0, y: 0, width: 100, height: 50, color: rgb(1, 0, 0) });
  const pdf = Buffer.from(await d.save());
  for (const [w, h] of [[12, 18], [13, 19], [8.5, 11], [11, 17]]) {
    for (const gap of ['', 0]) {
      const r = await impose({ pdf }, { mode: 'repeat', sheetW: w, sheetH: h, bleedIn: 0.125, gapIn: gap, cropMarks: true, allowRotate: true });
      const p = plan({ trimW: 3.5, trimH: 2, bleed: 0.125, qty: 100, sides: 1, butt: gap === 0 ? 'only' : 'never' }, [{ id: 's', name: 's', w, h }], {});
      assert.strictEqual(p.best.perSheet, r.info.perSheet, `${w}x${h} gap ${JSON.stringify(gap)}`);
    }
  }
});
