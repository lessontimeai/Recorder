const crypto = require('node:crypto');

const PREFIX = 'RP1';

function licenseId(sessionId) {
  return crypto.createHash('sha256').update(sessionId).digest('base64url').slice(0, 16);
}

function createLicense(sessionId, privateKey) {
  const body = Buffer.from(JSON.stringify({ p: 'recorderpro', id: licenseId(sessionId) })).toString('base64url');
  const signature = crypto.sign('sha256', Buffer.from(`${PREFIX}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${PREFIX}.${body}.${signature.toString('base64url')}`;
}

async function isPaid(sessionId, { secretKey, paymentLinkId, fetch = globalThis.fetch }) {
  const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${secretKey}` }
  });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`Stripe returned ${res.status}`);
  const session = await res.json();
  return session.status === 'complete' && session.payment_status === 'paid' && session.payment_link === paymentLinkId;
}

module.exports = { createLicense, isPaid, licenseId };
