#!/usr/bin/env node
// Finds a customer's paid RecorderPro checkout and gets a new license key for it.
// Usage: ./recover-license.mjs customer@example.com
//        ./recover-license.mjs cs_live_...
// The Stripe key comes from STRIPE_SECRET_KEY, or else from licenseserver/recorderprokey.
import { readFileSync } from 'node:fs';

const PAYMENT_LINK = process.env.STRIPE_PAYMENT_LINK || 'plink_1QblbhEwBNmXzJjlRMVJFEpS';
const LICENSE_URL = 'https://lessontime.ai/api/license';

function stripeKey() {
    if (process.env.STRIPE_SECRET_KEY) return process.env.STRIPE_SECRET_KEY.trim();
    try {
        const file = readFileSync(new URL('./licenseserver/recorderprokey', import.meta.url), 'utf8');
        const match = file.match(/(rk|sk)_(live|test)_[A-Za-z0-9]+/);
        if (match) return match[0];
    } catch {}
    console.error('No Stripe key. Set STRIPE_SECRET_KEY or put the key in licenseserver/recorderprokey.');
    process.exit(1);
}

async function stripe(path) {
    const response = await fetch(`https://api.stripe.com/v1/${path}`, {
        headers: { Authorization: `Bearer ${stripeKey()}` }
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`Stripe: ${body.error?.message || response.status}`);
    return body;
}

async function licenseFor(sessionId) {
    const response = await fetch(`${LICENSE_URL}?session_id=${encodeURIComponent(sessionId)}`);
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.key) throw new Error(`license server: ${body.error || response.status}`);
    return body.key;
}

function describe(session) {
    const date = new Date(session.created * 1000).toISOString().slice(0, 16).replace('T', ' ');
    const amount = session.amount_total == null ? '' : `${(session.amount_total / 100).toFixed(2)} ${session.currency?.toUpperCase()}`;
    const link = session.payment_link === PAYMENT_LINK ? 'RecorderPro link' : `other link: ${session.payment_link || 'none'}`;
    return `${session.id}\n  ${date}  ${session.customer_details?.email || ''}  ${amount}  ${session.status}/${session.payment_status}  ${link}`;
}

const eligible = session => session.status === 'complete' && session.payment_status === 'paid' && session.payment_link === PAYMENT_LINK;

const query = process.argv[2]?.trim();
if (!query) {
    console.error('Usage: ./recover-license.mjs <customer email | cs_live_... session id>');
    process.exit(1);
}

try {
    const sessions = query.startsWith('cs_')
        ? [await stripe(`checkout/sessions/${encodeURIComponent(query)}`)]
        : (await stripe(`checkout/sessions?limit=100&customer_details[email]=${encodeURIComponent(query)}`)).data;

    if (sessions.length === 0) {
        console.log(`No checkout sessions found for ${query}. Check the spelling, or search Payments in the Stripe Dashboard.`);
        process.exit(1);
    }

    let found = 0;
    for (const session of sessions) {
        console.log(describe(session));
        if (eligible(session)) {
            console.log(`  KEY: ${await licenseFor(session.id)}`);
            found++;
        } else if (session.payment_status === 'paid') {
            console.log('  Paid, but not through the RecorderPro payment link; the license server will refuse it.');
        }
        console.log('');
    }
    if (!found) {
        console.log('No completed, paid RecorderPro purchase found.');
        process.exit(1);
    }
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
