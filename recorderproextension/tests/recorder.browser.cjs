// Run with: PLAYWRIGHT_MODULE=/path/to/playwright CHROME_PATH=/path/to/chrome node --test tests/recorder.browser.cjs
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

let context, profile, extensionUrl;
const { generateKeyPairSync, sign } = require('node:crypto');
const testLicense = generateKeyPairSync('ec', { namedCurve: 'P-256' });

function licenseFor(payload, key = testLicense.privateKey) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = sign('sha256', Buffer.from(`RP1.${body}`), { key, dsaEncoding: 'ieee-p1363' });
    return `RP1.${body}.${signature.toString('base64url')}`;
}

// Pages verify keys against the test public key; the real private key never enters tests.
async function useTestLicenseKey(page) {
    const { kty, crv, x, y } = testLicense.publicKey.export({ format: 'jwk' });
    await page.evaluate(jwk => { licensePublicKey = jwk; }, { kty, crv, x, y });
}

// A complete key activates on paste, without pressing Activate.
async function activate(page, key) {
    await page.locator('#pro-options summary').click();
    await page.locator('#restore-btn').click();
    await page.locator('#license-input').fill(key);
}
const root = process.env.EXTENSION_ROOT ? path.resolve(process.env.EXTENSION_ROOT) : path.resolve(__dirname, '..');

before(async () => {
    profile = await mkdtemp(path.join(tmpdir(), 'recorderpro-test-'));
    context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.CHROME_PATH,
        headless: process.env.HEADED !== '1',
        // Exercise normal background scheduling, without Playwright's exemptions.
        ignoreDefaultArgs: ['--disable-extensions', '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
        args: ['--enable-unsafe-extension-debugging',
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox']
    });
    // Installing opens the live install page; keep it from loading the Google tag.
    await context.route(/lessontime\.ai\/recorderpro\/installed/, route => route.abort());
    const browserSession = await context.browser().newBrowserCDPSession();
    await browserSession.send('Extensions.loadUnpacked', { path: root });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    extensionUrl = worker.url().replace(/\/background\.js$/, '');
});

after(async () => {
    if (context) await context.close();
    if (profile) await rm(profile, { recursive: true, force: true });
});

async function openRecorder(options = {}) {
    const page = await context.newPage();
    if (process.env.DEBUG_BROWSER) {
        page.on('console', message => console.log(message.type(), message.text()));
        page.on('pageerror', error => console.log(error.message));
    }
    await page.addInitScript((options) => {
        if (!sessionStorage.getItem('testAccessInitialized')) {
            // Old welcome dismissal must not unlock recording in the new flow.
            localStorage.setItem('hasSeenWelcome', 'true');
            localStorage.removeItem('snoozedRecordingsRemaining');
            localStorage.removeItem('payLaterUses');
            localStorage.removeItem('paymentButtonClicked');
            localStorage.removeItem('licenseKey');
            if (options.access === 'locked') localStorage.setItem('snoozedRecordingsRemaining', '0');
            else if (options.access !== 'trial') localStorage.setItem('paymentButtonClicked', 'true');
            sessionStorage.setItem('testAccessInitialized', 'true');
        }
        window.testMedia = { calls: [], tracks: [], options };
        const realUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
            const kind = constraints.video ? 'camera' : 'microphone';
            testMedia.calls.push({ kind, constraints });
            if (options.deny === kind) throw new DOMException('Permission denied', 'NotAllowedError');
            if (options.defer === kind) {
                await new Promise(resolve => { testMedia.releasePermission = resolve; });
            }
            const stream = await realUserMedia(constraints);
            testMedia.tracks.push(...stream.getTracks());
            return stream;
        };
        navigator.mediaDevices.getDisplayMedia = async (constraints) => {
            testMedia.calls.push({ kind: 'screen', constraints });
            if (options.deny === 'screen') throw new DOMException('Picker cancelled', 'NotAllowedError');
            const canvas = new OffscreenCanvas(options.width || 3840, options.height || 2160);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#123456';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            // A captured DOM canvas makes Chrome keep the page visible. Feed native
            // frames directly so the background-tab test can actually hide the page.
            const track = new MediaStreamTrackGenerator({ kind: 'video' });
            const writer = track.writable.getWriter();
            let writing = false;
            const paint = async () => {
                if (writing || track.readyState === 'ended') return;
                writing = true;
                const frame = new VideoFrame(canvas, { timestamp: performance.now() * 1000 });
                try {
                    await writer.write(frame);
                } catch (error) {
                    if (track.readyState !== 'ended') throw error;
                } finally {
                    frame.close();
                    writing = false;
                }
            };
            await paint();
            const stream = new MediaStream([track]);
            testMedia.screenTimer = setInterval(paint, 33);
            testMedia.screenTrack = stream.getVideoTracks()[0];
            testMedia.tracks.push(...stream.getTracks());
            return stream;
        };
        if (options.webmOnly) {
            const supported = MediaRecorder.isTypeSupported.bind(MediaRecorder);
            MediaRecorder.isTypeSupported = type => !type.includes('mp4') && supported(type);
        }
        if (options.failMp4Start) {
            const realStart = MediaRecorder.prototype.start;
            MediaRecorder.prototype.start = function (...args) {
                if (this.mimeType.includes('mp4')) throw new DOMException('Encoder unavailable', 'NotSupportedError');
                return realStart.apply(this, args);
            };
        }
    }, options);
    await page.goto(`${extensionUrl}/recorder/index.html`);
    await page.waitForFunction(() => typeof db !== 'undefined' && db && request.readyState === 'done' && !request.transaction);
    await page.evaluate(async () => {
        await deleteAllRecordings();
        await loadRecordings();
    });
    return page;
}

// Every recording choice is a visible button.
async function choose(page, id) {
    await page.locator(id).click();
}

const freeLeft = page => page.evaluate(() => localStorage.getItem('snoozedRecordingsRemaining'));

async function start(page, id) {
    await choose(page, id);
    await page.waitForFunction(() => !preparing && recording && mediaRecorder?.state === 'recording');
    assert.equal(await page.locator('#stop-btn').textContent(), 'Stop Recording');
    assert.equal(await page.locator('#record-choices').isVisible(), false);
}

async function stop(page) {
    await page.locator('#stop-btn').click();
    await page.waitForFunction(() => !recording && !saving && !preparing);
    await page.waitForFunction(() => document.querySelectorAll('.recording-item').length === 1);
    assert.equal(await page.locator('#recording-error').textContent(), '');
    await assertReleased(page);
}

async function assertReleased(page) {
    const states = await page.evaluate(() => testMedia.tracks.map(track => track.readyState));
    assert.ok(states.every(state => state === 'ended'), JSON.stringify(states));
    assert.equal(await page.locator('#webcam-preview').isVisible(), false);
    assert.equal(await page.locator('.actionbutton:disabled').count(), 0);
}

async function savedRecording(page) {
    const record = await page.evaluate(async () => {
        const records = await new Promise((resolve, reject) => {
            const request = db.transaction('recordings').objectStore('recordings').getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const record = records[0];
        window.testSavedBlob = record.blob;
        return { id: record.id, type: record.type, extension: record.fileExtension, size: record.blob.size, mime: record.blob.type,
            pendingMp4: record.pendingMp4, optimizedMp4: record.optimizedMp4 };
    });
    if (record.type !== 'audio' && !record.pendingMp4 && record.extension === 'mp4') {
        assert.match(record.mime, /^video\/mp4/);
        const bytes = Buffer.from(await page.evaluate(async () => [...new Uint8Array(await testSavedBlob.arrayBuffer())]));
        const filename = path.join(profile, 'inspect.mp4');
        await writeFile(filename, bytes);
        const { stdout } = await promisify(execFile)(process.env.FFPROBE_PATH || 'ffprobe',
            ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', filename]);
        const metadata = JSON.parse(stdout);
        const video = metadata.streams.find(stream => stream.codec_type === 'video');
        const audio = metadata.streams.find(stream => stream.codec_type === 'audio');
        assert.equal(video.codec_name, 'h264');
        assert.equal(video.codec_tag_string, 'avc1');
        assert.equal(video.pix_fmt, 'yuv420p');
        assert.ok(['aac', 'opus'].includes(audio.codec_name));
        assert.ok(Number(metadata.format.duration) > 0);
        if (record.optimizedMp4) {
            assert.equal(record.mime, 'video/mp4');
            assert.equal(audio.codec_name, 'aac');
            // A finalized MP4 has its index before media data and no movie fragments.
            const boxes = [];
            for (let offset = 0; offset < bytes.length;) {
                let size = bytes.readUInt32BE(offset);
                boxes.push(bytes.toString('ascii', offset + 4, offset + 8));
                if (size === 1) size = Number(bytes.readBigUInt64BE(offset + 8));
                if (size === 0) break;
                assert.ok(size >= 8);
                offset += size;
            }
            assert.ok(boxes.includes('ftyp') && boxes.includes('moov') && boxes.includes('mdat'));
            assert.ok(boxes.indexOf('moov') < boxes.indexOf('mdat'));
            assert.ok(!boxes.includes('moof'));
        }
    }
    return record;
}

async function inspectVideo(page) {
    await page.locator('.recording-actions a').filter({ hasText: /^Play$/ }).click();
    await page.waitForFunction(() => document.getElementById('videoplayer').readyState >= 2);
    return page.evaluate(() => {
        const video = document.getElementById('videoplayer');
        video.pause();
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0);
        const pixel = (x, y) => [...ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3);
        const edge = Math.min(canvas.width, canvas.height);
        return { width: video.videoWidth, height: video.videoHeight,
            screen: pixel(50, 50), corner: pixel(canvas.width - 2, canvas.height - 2),
            webcam: pixel(canvas.width - edge * 0.145, canvas.height - edge * 0.145),
            expandedWebcam: pixel(canvas.width - edge * 0.245, canvas.height - edge * 0.145),
            leftOfWebcam: pixel(canvas.width - edge * 0.29, canvas.height - edge * 0.145),
            aboveWebcam: pixel(canvas.width - edge * 0.145, canvas.height - edge * 0.29) };
    });
}

function isScreenColor(pixel) {
    // Allow the color conversion in the browser's hardware/software video encoders.
    return pixel.every((channel, i) => Math.abs(channel - [18, 52, 86][i]) < 24);
}

async function inspectAudio(page) {
    return page.evaluate(async () => {
        const audio = new AudioContext();
        try {
            const buffer = await audio.decodeAudioData(await testSavedBlob.arrayBuffer());
            return { duration: buffer.duration, channels: buffer.numberOfChannels };
        } finally {
            await audio.close();
        }
    });
}

test('recording requires a license key once the free ones are used; the payment click alone does not unlock', async () => {
    const page = await openRecorder({ access: 'locked' });
    await page.evaluate(() => { window.open = () => { throw new Error('External recorder must stay locked'); }; });
    for (const id of ['record-btn', 'soundrecord-btn', 'webcamrecord-btn', 'cameraonly-btn', 'facemesh-btn']) {
        await choose(page, `#${id}`);
        assert.equal(await page.locator('#access-note').isVisible(), true);
        assert.equal(await page.locator('#firstmodal').isVisible(), true);
        assert.equal(await page.locator(':focus').getAttribute('id'), 'spay');
        assert.deepEqual(await page.evaluate(() => testMedia.calls), []);
        assert.equal(await page.evaluate(() => recording), false);
    }
    assert.equal(await freeLeft(page), '0');
    await page.reload();
    assert.equal(await page.locator('#firstmodal').isVisible(), true);
    // Prevent checkout navigation while exercising the real payment click handler.
    await page.locator('#spay').evaluate(el => el.addEventListener('click', event => event.preventDefault()));
    await page.locator('#spay').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('paymentButtonClicked')), null);
    assert.equal(await page.locator('#firstmodal').isVisible(), true);
    await useTestLicenseKey(page);
    const key = licenseFor({ p: 'recorderpro', id: 'abc' });
    await activate(page, key);
    await page.waitForFunction(() => localStorage.getItem('paymentButtonClicked') === 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('licenseKey')), key);
    await page.reload();
    assert.equal(await page.locator('#firstmodal').isVisible(), false);
    await start(page, '#soundrecord-btn');
    await delay(1100);
    await stop(page);
    assert.equal(await freeLeft(page), '0');
    await page.close();
});

test('new users get three free recordings in any mode, then the offer blocks recording', async () => {
    const page = await openRecorder({ access: 'trial' });
    assert.equal(await freeLeft(page), null);
    assert.equal(await page.locator('#pro-title').textContent(), 'Your first 3 recordings are free');
    const titles = ['You’ve used your free recordings', '1 free recording left', '2 free recordings left'];
    for (let remaining = 2; remaining >= 0; remaining--) {
        await start(page, '#soundrecord-btn');
        assert.equal(await page.locator('#firstmodal').isVisible(), false);
        await delay(1100);
        await stop(page);
        assert.equal(await freeLeft(page), String(remaining));
        assert.equal(await page.locator('#pro-title').textContent(), titles[remaining]);
        assert.equal(await page.locator('#firstmodal').isVisible(), true);
        assert.equal(await page.locator('#access-note').isVisible(), false);
        if (remaining) await page.evaluate(async () => { await deleteAllRecordings(); await loadRecordings(); });
        await page.reload();
        await page.waitForFunction(() => typeof db !== 'undefined' && db);
        assert.equal(await freeLeft(page), String(remaining));
    }
    await choose(page, '#soundrecord-btn');
    assert.deepEqual(await page.evaluate(() => testMedia.calls), []);
    assert.equal(await page.locator('#access-note').isVisible(), true);
    // Recordings made for free stay usable.
    for (const action of ['Play', 'Download']) {
        assert.equal(await page.locator('.recording-actions a').filter({ hasText: action }).first().isVisible(), true);
    }
    await page.close();
});

test('a recording that fails to save does not use up a free one', async () => {
    const page = await openRecorder({ access: 'trial' });
    await page.evaluate(() => { saveRecording = async () => { throw new Error('Simulated save failure'); }; });
    await start(page, '#soundrecord-btn');
    await delay(1100);
    await page.locator('#stop-btn').click();
    await page.locator('#recording-error', { hasText: 'could not be saved' }).waitFor();
    assert.equal(await freeLeft(page), null);
    await page.close();
});

test('earlier pay-later users keep what they had left', async () => {
    const page = await openRecorder({ access: 'trial' });
    for (const [stored, title] of [['2', '2 free recordings left'], ['0', 'You’ve used your free recordings']]) {
        await page.evaluate(stored => {
            localStorage.setItem('payLaterUses', '1');
            localStorage.setItem('snoozedRecordingsRemaining', stored);
        }, stored);
        await page.reload();
        assert.equal(await page.locator('#pro-title').textContent(), title);
    }
    await page.close();
});

test('the other choices stay available without pay later, and I already paid needs a valid key', async () => {
    const page = await openRecorder({ access: 'trial' });
    await page.locator('#pro-options summary').click();
    assert.deepEqual(await page.locator('#pro-options .menu-item').evaluateAll(items => items.map(i => i.firstElementChild?.textContent || i.textContent)),
        ['I already paid', 'Use free version', 'More apps ↗']);
    await page.locator('#restore-btn').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('paymentButtonClicked')), null);
    assert.equal(await page.locator('#license-input').isVisible(), true);
    await useTestLicenseKey(page);
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const good = licenseFor({ p: 'recorderpro', id: 'abc' });
    const [tag, , signature] = good.split('.');
    const forged = `${tag}.${Buffer.from(JSON.stringify({ p: 'recorderpro', id: 'xyz' })).toString('base64url')}.${signature}`;
    for (const bad of ['RecorderPro1', licenseFor({ p: 'recorderpro', id: 'abc' }, other), licenseFor({ p: 'other', id: 'abc' }), forged, `${good}.x`]) {
        await page.locator('#license-input').fill(bad);
        await page.locator('#license-form button').click();
        await page.locator('#access-note', { hasText: 'isn’t valid' }).waitFor();
        assert.equal(await page.evaluate(() => localStorage.getItem('paymentButtonClicked')), null, bad);
    }
    await page.locator('#license-input').fill(`  ${good}\n`);
    await page.waitForFunction(() => localStorage.getItem('paymentButtonClicked') === 'true');
    assert.equal(await page.locator('#firstmodal').isVisible(), false);
    await page.close();
});

test('a key handed over in the address activates once, and the key stays viewable and copyable', async () => {
    const page = await openRecorder({ access: 'locked' });
    await useTestLicenseKey(page);
    assert.equal(await page.locator('#license-details').isVisible(), false);
    const forged = licenseFor({ p: 'recorderpro', id: 'abc' }, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey);
    await page.evaluate(k => { location.hash = `license=${encodeURIComponent(k)}`; }, forged);
    await page.waitForFunction(() => location.hash === '');
    assert.equal(await page.evaluate(() => localStorage.getItem('paymentButtonClicked')), null);
    const key = licenseFor({ p: 'recorderpro', id: 'abc' });
    await page.evaluate(k => { location.hash = `license=${encodeURIComponent(k)}`; }, key);
    await page.waitForFunction(() => localStorage.getItem('paymentButtonClicked') === 'true');
    assert.equal(await page.evaluate(() => location.hash), '');
    assert.equal(await page.locator('#firstmodal').isVisible(), false);
    assert.match(await page.locator('#recording-status').textContent(), /Pro is activated/);
    await page.reload();
    await page.locator('#license-details summary').click();
    assert.equal(await page.locator('#license-shown').inputValue(), key);
    await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
    await page.locator('#license-copy').click();
    await page.locator('#license-copy', { hasText: 'Copied' }).waitFor();
    assert.equal(await page.evaluate(() => window.copied), key);
    await page.close();
});

test('only lessontime.ai can hand over a key, and only a valid key opens the recorder', async () => {
    const worker = context.serviceWorkers().find(w => w.url().startsWith(extensionUrl));
    const { kty, crv, x, y } = testLicense.publicKey.export({ format: 'jwk' });
    await worker.evaluate(jwk => { licensePublicKey = jwk; }, { kty, crv, x, y });
    const id = new URL(extensionUrl).host;
    await context.route(/^https:\/\/(lessontime\.ai|example\.com)\//, route => route.fulfill({ contentType: 'text/html', body: '<p>test</p>' }));
    const other = await context.newPage();
    await other.goto('https://example.com/');
    assert.equal(await other.evaluate(() => typeof chrome !== 'undefined' && !!chrome.runtime?.sendMessage), false);
    await other.close();
    const site = await context.newPage();
    await site.goto('https://lessontime.ai/thanks/');
    const send = message => site.evaluate(([extId, msg]) => new Promise(resolve => {
        chrome.runtime.sendMessage(extId, msg, res => resolve(chrome.runtime.lastError ? 'no-response' : res));
    }), [id, message]);
    const before = context.pages().length;
    assert.deepEqual(await send({ type: 'activate-license', key: 'RP1.bad.key' }), { ok: false });
    assert.equal(await send({ type: 'something-else', key: licenseFor({ p: 'recorderpro', id: 'abc' }) }), 'no-response');
    assert.equal(context.pages().length, before);
    const key = licenseFor({ p: 'recorderpro', id: 'abc' });
    const opened = context.waitForEvent('page');
    assert.deepEqual(await send({ type: 'activate-license', key: ` ${key} ` }), { ok: true });
    const recorder = await opened;
    await recorder.waitForURL(/recorder\/index\.html/);
    assert.ok(recorder.url().startsWith(`${extensionUrl}/recorder/index.html`));
    await context.unroute(/^https:\/\/(lessontime\.ai|example\.com)\//);
    await recorder.close();
    await site.close();
});

test('the built-in key rejects keys signed by anyone else, and legacy unlocks keep working', async () => {
    const page = await openRecorder({ access: 'locked' });
    await activate(page, licenseFor({ p: 'recorderpro', id: 'abc' }));
    await page.locator('#access-note', { hasText: 'isn’t valid' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('paymentButtonClicked')), null);
    await page.evaluate(() => localStorage.setItem('paymentButtonClicked', 'true'));
    await page.reload();
    assert.equal(await page.locator('#firstmodal').isVisible(), false);
    await page.close();
});

test('opening Face Mesh does not use up a free recording', async () => {
    const page = await openRecorder({ access: 'trial' });
    await page.evaluate(() => { window.testLaunches = 0; window.open = () => { testLaunches++; }; });
    for (let i = 0; i < 4; i++) await choose(page, '#facemesh-btn');
    assert.equal(await page.evaluate(() => testLaunches), 4);
    assert.equal(await freeLeft(page), null);
    await page.close();
});

test('4K webcam video includes microphone, a square overlay, playback and download', async () => {
    const page = await openRecorder();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await start(page, '#webcamrecord-btn');
    assert.equal(await page.locator('#webcam-preview').isVisible(), true);
    await page.waitForFunction(() => document.getElementById('webcam-preview').readyState >= 2);
    assert.equal(await page.locator('#record-btn').isDisabled(), true);
    assert.equal(await page.locator('#soundrecord-btn').isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => combinedStream.getTracks().map(t => t.kind).sort()), ['audio', 'video']);
    await delay(2200);
    await stop(page);
    const record = await savedRecording(page);
    assert.equal(record.type, 'webcam');
    assert.ok(record.size > 1000);
    const audio = await inspectAudio(page);
    assert.ok(audio.duration > 1);
    assert.ok(audio.channels >= 1);
    const video = await inspectVideo(page);
    assert.equal(video.width, 3840);
    assert.equal(video.height, 2160);
    for (const pixel of [video.screen, video.corner, video.leftOfWebcam, video.aboveWebcam]) assert.ok(isScreenColor(pixel), JSON.stringify(video));
    assert.ok(!isScreenColor(video.webcam), JSON.stringify(video));
    assert.ok(!isScreenColor(video.expandedWebcam), JSON.stringify(video));
    await page.locator('#playerclose').click();
    const download = page.waitForEvent('download');
    await page.locator('.recording-actions a').filter({ hasText: /^Download$/ }).click();
    assert.ok((await download).suggestedFilename().endsWith(`.${record.extension}`));
    assert.deepEqual(errors, []);
    await page.close();
});

test('webcam output continues producing frames in a hidden recorder tab', async () => {
    const page = await openRecorder({ width: 1920, height: 1080 });
    await start(page, '#webcamrecord-btn');
    await page.evaluate(() => {
        testMedia.outputFrames = 0;
        testMedia.reader = new MediaStreamTrackProcessor({ track: combinedStream.getVideoTracks()[0] }).readable.getReader();
        (async () => {
            while (true) {
                const { value, done } = await testMedia.reader.read();
                if (done) break;
                value.close();
                testMedia.outputFrames++;
            }
        })();
    });
    const other = await context.newPage();
    // Disable focus on Playwright's own session: a second CDP session cannot
    // undo its override, and would leave this background check always visible.
    const implementation = page._connection.toImpl(page);
    const session = (implementation.delegate || implementation._delegate)._mainFrameSession._client;
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await other.goto('about:blank');
    await other.bringToFront();
    await page.waitForFunction(() => document.hidden, null, { polling: 100, timeout: 5000 });
    const before = await page.evaluate(() => testMedia.outputFrames);
    await delay(3000);
    const count = await page.evaluate(() => testMedia.outputFrames) - before;
    assert.ok(count >= 40, `Only ${count} frames arrived in three background seconds`);
    await page.bringToFront();
    await stop(page);
    assert.equal((await savedRecording(page)).extension, 'mp4');
    await other.close();
    await page.close();
});

test('regular screen capture retains 4K constraints, source track, audio and encoding', async () => {
    const page = await openRecorder();
    await start(page, '#record-btn');
    const capture = await page.evaluate(() => ({ calls: testMedia.calls, direct: combinedStream.getVideoTracks()[0] === screenStream.getVideoTracks()[0], hint: screenStream.getVideoTracks()[0].contentHint }));
    assert.deepEqual(capture.calls.map(c => c.kind), ['microphone', 'screen']);
    assert.deepEqual(capture.calls[1].constraints, { video: { width: { ideal: 3840, max: 3840 }, height: { ideal: 2160, max: 2160 }, frameRate: { ideal: 30, max: 30 } }, audio: false });
    assert.equal(capture.direct, true);
    assert.equal(capture.hint, 'detail');
    await delay(1200);
    await stop(page);
    assert.equal((await savedRecording(page)).type, 'screen');
    const video = await inspectVideo(page);
    assert.equal(video.width, 3840);
    assert.equal(video.height, 2160);
    assert.ok(isScreenColor(video.webcam));
    await page.close();
});

test('webcam-only recording never captures the screen and saves video with audio', async () => {
    const page = await openRecorder({ access: 'trial' });
    await start(page, '#cameraonly-btn');
    assert.deepEqual(await page.evaluate(() => testMedia.calls.map(c => c.kind)), ['camera']);
    assert.ok(await page.evaluate(() => testMedia.calls[0].constraints.audio));
    assert.deepEqual(await page.evaluate(() => combinedStream.getTracks().map(t => t.kind).sort()), ['audio', 'video']);
    assert.equal(await page.locator('#webcam-preview.webcam-preview--full').isVisible(), true);
    await delay(2200);
    await stop(page);
    assert.equal(await freeLeft(page), '2');
    const record = await savedRecording(page);
    assert.equal(record.type, 'camera');
    assert.ok(record.size > 1000);
    assert.equal(await page.locator('.recording-title').textContent(), 'Webcam');
    assert.ok((await inspectAudio(page)).duration > 1);
    const video = await inspectVideo(page);
    assert.ok(video.width >= 640 && video.height >= 480, JSON.stringify(video));
    await page.close();
});

for (const options of [{ deny: 'camera' }, { defer: 'camera' }]) {
    test(`webcam-only ${options.deny ? 'denial explains and allows retry' : 'permission wait shows progress'}`, async () => {
        const page = await openRecorder(options);
        await page.locator('#cameraonly-btn').click();
        if (options.defer) {
            assert.equal(await page.locator('#stop-btn').isDisabled(), true);
            assert.match(await page.locator('#live-hint').textContent(), /camera and microphone/);
            await page.evaluate(() => testMedia.releasePermission());
            await page.waitForFunction(() => !preparing && recording);
            await delay(1100);
            await stop(page);
        } else {
            await page.waitForFunction(() => !preparing && !recording);
            assert.match(await page.locator('#recording-error').textContent(), /camera and microphone/);
            assert.equal(await page.locator('#record-choices').isVisible(), true);
            assert.equal(await page.locator('#cameraonly-btn').isEnabled(), true);
            await assertReleased(page);
        }
        await page.close();
    });
}

test('every recording choice is visible and keyboard focus returns after recording', async () => {
    const page = await openRecorder();
    for (const id of ['record-btn', 'webcamrecord-btn', 'cameraonly-btn', 'soundrecord-btn', 'facemesh-btn']) {
        assert.equal(await page.locator(`#${id}`).isVisible(), true, id);
    }
    assert.equal(await page.locator('#more-options').count(), 0);
    assert.equal(await page.locator('#delete-all-btn').isVisible(), false);
    assert.equal(await page.locator('#recordings-empty').isVisible(), true);
    // Keyboard users land on Stop, then return to where they started.
    await page.locator('#soundrecord-btn').press('Enter');
    await page.waitForFunction(() => !preparing && recording);
    assert.equal(await page.locator(':focus').getAttribute('id'), 'stop-btn');
    await delay(1100);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !recording && !saving);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'soundrecord-btn');
    await page.locator('#delete-all-btn').waitFor();
    await page.close();
});

test('audio-only recording requests only microphone and saves playable audio', async () => {
    const page = await openRecorder();
    await start(page, '#soundrecord-btn');
    assert.deepEqual(await page.evaluate(() => testMedia.calls.map(c => c.kind)), ['microphone']);
    assert.deepEqual(await page.evaluate(() => combinedStream.getTracks().map(t => t.kind)), ['audio']);
    await delay(1200);
    await stop(page);
    const record = await savedRecording(page);
    assert.equal(record.type, 'audio');
    assert.equal(await page.getByText('Improve MP4', { exact: true }).count(), 0);
    assert.ok(record.mime.startsWith('audio/webm'));
    assert.ok(record.size > 1000);
    const decoded = await inspectAudio(page);
    assert.ok(decoded.duration > 0.5);
    assert.ok(decoded.channels >= 1);
    await page.close();
});

for (const deny of ['screen', 'camera', 'microphone']) {
    test(`webcam ${deny} cancellation releases devices and allows retry`, async () => {
        const page = await openRecorder({ deny, access: 'trial' });
        await page.locator('#webcamrecord-btn').click();
        await page.waitForFunction(() => !preparing && !recording);
        assert.ok(await page.locator('#recording-error').textContent());
        await assertReleased(page);
        assert.equal(await page.locator('.recording-item').count(), 0);
        assert.equal(await freeLeft(page), null);
        await page.evaluate(() => { testMedia.options.deny = null; });
        await start(page, '#webcamrecord-btn');
        await delay(1000);
        await stop(page);
        assert.equal(await freeLeft(page), '2');
        await page.close();
    });
}

test('browser Stop sharing stops webcam and saves the recording', async () => {
    const page = await openRecorder({ width: 1080, height: 1920 });
    await start(page, '#webcamrecord-btn');
    await delay(1200);
    await page.evaluate(() => {
        testMedia.screenTrack.stop();
        testMedia.screenTrack.dispatchEvent(new Event('ended'));
    });
    await page.waitForFunction(() => !recording && !saving && document.querySelector('.recording-item'));
    await assertReleased(page);
    assert.equal((await savedRecording(page)).type, 'webcam');
    const video = await inspectVideo(page);
    assert.equal(video.width, 1080);
    assert.equal(video.height, 1920);
    assert.ok(!isScreenColor(video.webcam));
    await page.close();
});

test('stopping sharing during webcam permission setup releases late-arriving tracks', async () => {
    const page = await openRecorder({ defer: 'camera' });
    await page.locator('#webcamrecord-btn').click();
    await page.waitForFunction(() => testMedia.releasePermission);
    await page.evaluate(() => {
        testMedia.screenTrack.stop();
        testMedia.screenTrack.dispatchEvent(new Event('ended'));
        testMedia.releasePermission();
    });
    await page.waitForFunction(() => !preparing && !recording);
    await assertReleased(page);
    assert.equal(await page.locator('.recording-item').count(), 0);
    await page.close();
});

test('native MP4 saves directly and optional conversion produces a seekable H.264/AAC MP4 offline', async () => {
    const page = await openRecorder({ width: 640, height: 480 });
    await context.setOffline(true);
    try {
        await start(page, '#record-btn');
        assert.ok(await page.evaluate(() => mediaRecorder.mimeType.includes('avc1')));
        await delay(1600);
        await stop(page);
        const original = await savedRecording(page);
        assert.equal(original.extension, 'mp4');
        assert.equal(original.pendingMp4, false);
        assert.equal(original.optimizedMp4, false);
        await page.reload();
        await page.getByText('Improve MP4', { exact: true }).click();
        await page.waitForFunction(() => !saving && !document.querySelector('.recording-actions').textContent.includes('Improve MP4'));
        const improved = await savedRecording(page);
        assert.equal(improved.id, original.id);
        assert.equal(improved.optimizedMp4, true);
        const video = await inspectVideo(page);
        assert.equal(video.width, 640);
        assert.equal(video.height, 480);
        assert.ok(isScreenColor(video.screen));
        const seek = await page.evaluate(async () => {
            const video = document.getElementById('videoplayer');
            const target = video.duration * 0.7;
            await new Promise(resolve => {
                video.addEventListener('seeked', resolve, { once: true });
                video.currentTime = target;
            });
            return { duration: video.duration, currentTime: video.currentTime, target };
        });
        assert.ok(Number.isFinite(seek.duration) && seek.duration > 1);
        assert.ok(Math.abs(seek.currentTime - seek.target) < 0.1);
        assert.ok((await inspectAudio(page)).duration > 1);
        // Also exercise finalization of an already compatible H.264/AAC source.
        await page.evaluate(async () => {
            const blob = await convertToMp4(testSavedBlob);
            await deleteAllRecordings();
            await saveRecording(blob, null, 'screen', 'mp4', { optimizedMp4: true });
        });
        await savedRecording(page);
    } finally {
        await context.setOffline(false);
        await page.close();
    }
});

for (const unavailable of ['webmOnly', 'failMp4Start']) {
    test(`H.264 ${unavailable} falls back to native WebM`, async () => {
        const page = await openRecorder({ width: 640, height: 480, [unavailable]: true, access: 'trial' });
        await start(page, '#record-btn');
        await delay(1200);
        await stop(page);
        assert.equal(await freeLeft(page), '2');
        const record = await savedRecording(page);
        assert.equal(record.extension, 'webm');
        assert.match(record.mime, /^video\/webm/);
        assert.equal(await page.getByText('Improve MP4', { exact: true }).count(), 0);
        assert.ok(isScreenColor((await inspectVideo(page)).screen));
        await page.close();
    });
}

for (const failure of ['rejection', 'interrupted']) {
    test(`MP4 conversion ${failure} preserves the source and can retry after reload`, async () => {
        const page = await openRecorder({ width: 640, height: 480 });
        await page.evaluate(failure => {
            convertToMp4 = failure === 'rejection'
                ? async () => { throw new Error('Simulated converter failure'); }
                : () => new Promise(() => {});
        }, failure);
        await start(page, '#record-btn');
        await delay(1200);
        await stop(page);
        // Neither a broken nor a stalled converter can delay the default save.
        const original = await savedRecording(page);
        await page.getByText('Improve MP4', { exact: true }).click();
        if (failure === 'rejection') {
            await page.waitForFunction(() => !saving);
            assert.match(await page.locator('#recording-error').textContent(), /original recording is still saved/);
        }
        const source = await savedRecording(page);
        assert.equal(source.pendingMp4, false);
        assert.equal(source.size, original.size);
        assert.equal(source.extension, 'mp4');
        assert.match(source.mime, /avc1/);
        assert.ok(source.size > 1000);
        await page.reload();
        await page.getByText('Improve MP4', { exact: true }).click();
        await page.waitForFunction(() => !saving && !document.querySelector('.recording-actions').textContent.includes('Improve MP4'));
        const finished = await savedRecording(page);
        assert.equal(finished.id, source.id);
        assert.equal(finished.pendingMp4, false);
        assert.equal(finished.optimizedMp4, true);
        assert.equal(await page.locator('.recording-item').count(), 1);
        assert.equal(await page.locator('#recording-error').textContent(), '');
        await page.close();
    });
}

test('converter rejects corrupt input instead of labeling it MP4', async () => {
    const page = await openRecorder();
    const result = await page.evaluate(async () => {
        try {
            await convertToMp4(new Blob(['not a video'], { type: 'video/mp4' }));
            return 'accepted';
        } catch {
            return 'rejected';
        }
    });
    assert.equal(result, 'rejected');
    await page.close();
});

test('bundled binary reports LGPL licensing, AAC-only encoding and no network protocols', async () => {
    const page = await openRecorder();
    const inspect = args => page.evaluate(args => new Promise((resolve, reject) => {
        const worker = new Worker('../tests/ffmpeg-inspect-worker.js');
        worker.onmessage = ({ data }) => {
            worker.terminate();
            if (data.error) reject(new Error(data.error));
            else resolve(data.lines.join('\n'));
        };
        worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
        worker.postMessage(args);
    }), args);
    assert.match(await inspect(['-L']), /GNU Lesser General Public\s+License/);
    const version = await inspect(['-version']);
    assert.match(version, /5\.1\.10/);
    assert.match(version, /--disable-gpl/);
    assert.match(version, /--disable-nonfree/);
    assert.doesNotMatch(version, /--enable-gpl|--enable-nonfree|--enable-libx264/);
    const encoders = (await inspect(['-hide_banner', '-encoders'])).split('\n')
        .filter(line => /^\s+[VAS][A-Z.]{5}\s+\w+\s/.test(line)).map(line => line.trim().split(/\s+/)[1]);
    assert.deepEqual(encoders, ['aac']);
    const protocols = await inspect(['-hide_banner', '-protocols']);
    assert.match(protocols, /file/);
    assert.doesNotMatch(protocols, /https?|tcp|udp|tls/);
    await page.close();
});

test('unsupported legacy WebM remains recoverable without a video encoder', async () => {
    const page = await openRecorder({ width: 640, height: 480 });
    const source = await page.evaluate(async () => {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        const screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const stream = new MediaStream([...screen.getTracks(), ...mic.getTracks()]);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs="vp8,opus"' });
        const chunks = [];
        await new Promise(resolve => {
            recorder.ondataavailable = event => chunks.push(event.data);
            recorder.onstop = resolve;
            recorder.start();
            setTimeout(() => recorder.stop(), 1200);
        });
        stream.getTracks().forEach(track => track.stop());
        const blob = new Blob(chunks, { type: recorder.mimeType });
        return { id: await saveRecording(blob, null, 'screen', 'webm', { pendingMp4: true }), size: blob.size };
    });
    await page.getByText('Finish MP4', { exact: true }).click();
    await page.waitForFunction(() => !saving && document.getElementById('recording-error').textContent);
    const retained = await savedRecording(page);
    assert.equal(retained.id, source.id);
    assert.equal(retained.size, source.size);
    assert.equal(retained.extension, 'webm');
    assert.equal(retained.pendingMp4, true);
    await page.getByText('Download original', { exact: true }).waitFor();
    await page.close();
});

test('open-source notice provides the matching source and build files offline', async () => {
    const page = await openRecorder();
    const popup = page.waitForEvent('popup');
    await page.getByText('Open-source software', { exact: true }).click();
    const notice = await popup;
    await notice.waitForLoadState();
    await context.setOffline(true);
    try {
        const checked = await notice.evaluate(async () => {
            const info = await (await fetch('vendor/ffmpeg/build-info.json')).json();
            const files = Object.keys(info.sha256);
            for (const file of files) {
                const response = await fetch(`vendor/ffmpeg/${file}`);
                if (!response.ok) throw new Error(`Missing source/build file: ${file}`);
                const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
                const actual = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
                if (actual !== info.sha256[file]) throw new Error(`Build hash mismatch: ${file}`);
            }
            const links = [...document.querySelectorAll('a')].map(link => link.getAttribute('href'));
            for (const link of links) {
                if (!(await fetch(link)).ok) throw new Error(`Broken notice link: ${link}`);
            }
            return files;
        });
        assert.ok(checked.includes('source/ffmpeg-5.1.10.tar.xz'));
        assert.ok(checked.includes('source/wasm.patch'));
        assert.ok(checked.includes('source/build.sh'));
    } finally {
        await context.setOffline(false);
        await notice.close();
        await page.close();
    }
});
