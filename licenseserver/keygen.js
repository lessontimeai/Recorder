const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const file = process.argv[2] || path.join(__dirname, 'private-key.pem');
if (fs.existsSync(file)) {
  console.error(`${file} already exists. Keys already sold depend on it; not overwriting.`);
} else {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.error(`Wrote ${file}`);
}
const { kty, crv, x, y } = crypto.createPublicKey(fs.readFileSync(file, 'utf8')).export({ format: 'jwk' });
console.log(JSON.stringify({ kty, crv, x, y }));
