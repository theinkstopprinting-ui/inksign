const test = require('node:test');
const assert = require('node:assert');
const inkflow = require('../electron/inkflow');

test('proof for approval: InkFlow gets the proof, the picture and the request to email it', async () => {
  const seen = [];
  const real = global.fetch;
  global.fetch = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ id: 'f1', name: 'proof.pdf', approval: { id: 'a1', status: 'PENDING', emailed: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const cfg = { url: 'https://inkflow.example.com', secret: 'a-long-shared-secret-for-tests' };
    const r = await inkflow.sendProof(cfg, 'ord1', { name: 'proof.pdf', note: 'From InkSign', bytes: Buffer.from('%PDF-1.7 x'), preview: Buffer.from([0x89, 0x50, 0x4e, 0x47]), sendForApproval: true, message: 'Gloss red vinyl' });
    assert.strictEqual(r.approval.emailed, true);
    const { url, init } = seen[0];
    assert.match(url, /\/api\/inksign\/service\/orders\/ord1\/proof$/);
    assert.match(init.headers.Authorization, /^Bearer /);
    const fd = init.body;
    assert.ok(fd.get('file') && fd.get('preview'), 'proof and picture both sent');
    assert.deepStrictEqual(JSON.parse(fd.get('data')), { name: 'proof.pdf', note: 'From InkSign', sendForApproval: true, message: 'Gloss red vinyl' });
    // without approval: just the file, as before
    await inkflow.sendProof(cfg, 'ord1', { name: 'p.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
    assert.strictEqual(seen[1].init.body.get('preview'), null);
    assert.strictEqual(JSON.parse(seen[1].init.body.get('data')).sendForApproval, false);
  } finally { global.fetch = real; }
});
