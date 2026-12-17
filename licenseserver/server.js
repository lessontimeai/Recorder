const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createLicense, isPaid } = require('./license');

const SESSION_ID = /^cs_(live|test)_[A-Za-z0-9]{10,200}$/;

function createServer({ secretKey, paymentLinkId, privateKey, allowedOrigin, fetch }) {
  return http.createServer(async (req, res) => {
    const send = (status, body) => {
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (allowedOrigin) headers['Access-Control-Allow-Origin'] = allowedOrigin;
      res.writeHead(status, headers);
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET' || url.pathname !== '/license') return send(404, { error: 'not_found' });
    const sessionId = url.searchParams.get('session_id') || '';
    if (!SESSION_ID.test(sessionId)) return send(400, { error: 'invalid_session' });
    try {
      if (!await isPaid(sessionId, { secretKey, paymentLinkId, fetch })) return send(402, { error: 'not_paid' });
      send(200, { key: createLicense(sessionId, privateKey) });
    } catch (error) {
      console.error('License check failed:', error.message);
      send(502, { error: 'stripe_unavailable' });
    }
  });
}

if (require.main === module) {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) throw new Error('Set STRIPE_SECRET_KEY');
  const keyFile = process.env.LICENSE_PRIVATE_KEY_FILE || path.join(__dirname, 'private-key.pem');
  const server = createServer({
    secretKey,
    paymentLinkId: process.env.STRIPE_PAYMENT_LINK || 'plink_1QblbhEwBNmXzJjlRMVJFEpS',
    privateKey: fs.readFileSync(keyFile, 'utf8'),
    allowedOrigin: process.env.ALLOWED_ORIGIN
  });
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => console.log(`License server on http://${host}:${port}/license`));
}

module.exports = { createServer };
