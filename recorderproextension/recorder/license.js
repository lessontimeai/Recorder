// Shared by the recorder page and the background service worker.
let licensePublicKey = { kty: 'EC', crv: 'P-256', x: 'crbUY2TKDNv21z8IIIi-4qMEUdGUVK6-WC55jLni3uU', y: 'dGqB4GUSbC3q0oqxNecT2hD1rSzdEM50dSPR791W5nE' };

function fromBase64Url(text) {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, c => c.charCodeAt(0));
}

async function isValidLicense(key) {
    const [tag, body, signature, extra] = key.split('.');
    if (tag !== 'RP1' || !body || !signature || extra !== undefined) return false;
    try {
        if (JSON.parse(new TextDecoder().decode(fromBase64Url(body))).p !== 'recorderpro') return false;
        const publicKey = await crypto.subtle.importKey('jwk', licensePublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey,
            fromBase64Url(signature), new TextEncoder().encode(`${tag}.${body}`));
    } catch {
        return false;
    }
}
