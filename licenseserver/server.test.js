const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createServer } = require('./server');

const LINK = 'plink_test123';
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

function stripe(sessions, calls = []) {
  return async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization });
    const id = decodeURIComponent(url.split('/').pop());
    if (sessions[id] === 500) return { ok: false, status: 500 };
    if (!sessions[id]) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => sessions[id] };
  };
}

async function request(sessions, query, calls) {
  const server = createServer({ secretKey: 'sk_test_x', paymentLinkId: LINK, privateKey: pem, fetch: stripe(sessions, calls) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${query}`);
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
  } finally {
    server.close();
  }
}

// Same check the extension runs in the browser.
async function verify(key) {
  const [tag, body, sig] = key.split('.');
  const jwk = publicKey.export({ format: 'jwk' });
  const k = await crypto.webcrypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, Buffer.from(sig, 'base64url'), new TextEncoder().encode(`${tag}.${body}`));
}

const paid = { status: 'complete', payment_status: 'paid', payment_link: LINK };
const ID = 'cs_live_a1B2c3D4e5F6g7H8';

test('paid checkout gets a key the extension can verify, with no personal data', async () => {
  const calls = [];
  const { status, body, cache } = await request({ [ID]: { ...paid, customer_details: { email: 'a@b.c' } } }, `/license?session_id=${ID}`, calls);
  assert.equal(status, 200);
  assert.equal(cache, 'no-store');
  assert.match(body.key, /^RP1\.[\w-]+\.[\w-]+$/);
  assert.equal(await verify(body.key), true);
  const payload = JSON.parse(Buffer.from(body.key.split('.')[1], 'base64url').toString());
  assert.deepEqual(Object.keys(payload), ['p', 'id']);
  assert.equal(payload.p, 'recorderpro');
  assert.ok(!body.key.includes(ID) && !JSON.stringify(payload).includes('@'));
  assert.equal(calls[0].url, `https://api.stripe.com/v1/checkout/sessions/${ID}`);
  assert.equal(calls[0].auth, 'Bearer sk_test_x');
});

test('a tampered key fails verification', async () => {
  const { body } = await request({ [ID]: paid }, `/license?session_id=${ID}`);
  const [tag, , sig] = body.key.split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'recorderpro', id: 'someone-else' })).toString('base64url');
  assert.equal(await verify(`${tag}.${forged}.${sig}`), false);
});

test('unpaid, incomplete, other-link and unknown sessions get no key', async () => {
  const sessions = {
    cs_live_unpaid00001: { ...paid, payment_status: 'unpaid' },
    cs_live_open0000001: { ...paid, status: 'open' },
    cs_live_otherlink01: { ...paid, payment_link: 'plink_other' }
  };
  for (const id of [...Object.keys(sessions), 'cs_live_missing0001']) {
    const { status, body } = await request(sessions, `/license?session_id=${id}`);
    assert.equal(status, 402, id);
    assert.equal(body.key, undefined);
  }
});

test('malformed requests are rejected without calling Stripe', async () => {
  const calls = [];
  for (const q of ['/license', '/license?session_id=pi_123', '/license?session_id=cs_live_../../x', '/other']) {
    const { status } = await request({}, q, calls);
    assert.ok(status === 400 || status === 404, q);
  }
  assert.equal(calls.length, 0);
});

test('Stripe outage returns 502, not a key', async () => {
  const { status, body } = await request({ [ID]: 500 }, `/license?session_id=${ID}`);
  assert.equal(status, 502);
  assert.equal(body.key, undefined);
});
