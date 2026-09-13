// Run with: PLAYWRIGHT_MODULE=/path/to/playwright CHROME_PATH=/path/to/chrome node --test tests/recorder.browser.cjs
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

let context, profile, extensionUrl;
const root = path.resolve(__dirname, '..');

before(async () => {
    profile = await mkdtemp(path.join(tmpdir(), 'recorderpro-test-'));
    context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.CHROME_PATH,
        headless: process.env.HEADED !== '1',
        // Exercise normal background scheduling, without Playwright's exemptions.
        ignoreDefaultArgs: ['--disable-extensions', '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
        args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`,
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox']
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    extensionUrl = worker.url().replace(/\/background\.js$/, '');
});

after(async () => {
    if (context) await context.close();
    if (profile) await rm(profile, { recursive: true, force: true });
});

async function openRecorder(options = {}) {
    const page = await context.newPage();
    await page.addInitScript((options) => {
        localStorage.setItem('hasSeenWelcome', 'true');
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
    }, options);
    await page.goto(`${extensionUrl}/recorder/index.html`);
    await page.waitForFunction(() => typeof db !== 'undefined' && db);
    await page.evaluate(async () => {
        await deleteAllRecordings();
        await loadRecordings();
    });
    return page;
}

async function start(page, id) {
    await page.locator(id).click();
    await page.waitForFunction(() => !preparing && recording && mediaRecorder?.state === 'recording');
    assert.equal(await page.locator(id).textContent(), 'Stop Recording');
}

async function stop(page, id) {
    await page.locator(id).click();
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
    return page.evaluate(async () => {
        const records = await new Promise((resolve, reject) => {
            const request = db.transaction('recordings').objectStore('recordings').getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const record = records[0];
        window.testSavedBlob = record.blob;
        return { type: record.type, extension: record.fileExtension, size: record.blob.size, mime: record.blob.type };
    });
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
    await stop(page, '#webcamrecord-btn');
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
    const page = await openRecorder({ width: 1920, height: 1080, webmOnly: true });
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
    await stop(page, '#webcamrecord-btn');
    assert.equal((await savedRecording(page)).extension, 'webm');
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
    await stop(page, '#record-btn');
    assert.equal((await savedRecording(page)).type, 'screen');
    const video = await inspectVideo(page);
    assert.equal(video.width, 3840);
    assert.equal(video.height, 2160);
    assert.ok(isScreenColor(video.webcam));
    await page.close();
});

test('audio-only recording requests only microphone and saves playable audio', async () => {
    const page = await openRecorder();
    await start(page, '#soundrecord-btn');
    assert.deepEqual(await page.evaluate(() => testMedia.calls.map(c => c.kind)), ['microphone']);
    assert.deepEqual(await page.evaluate(() => combinedStream.getTracks().map(t => t.kind)), ['audio']);
    await delay(1200);
    await stop(page, '#soundrecord-btn');
    const record = await savedRecording(page);
    assert.equal(record.type, 'audio');
    assert.equal(record.mime, 'audio/webm');
    assert.ok(record.size > 1000);
    const decoded = await inspectAudio(page);
    assert.ok(decoded.duration > 0.5);
    assert.ok(decoded.channels >= 1);
    await page.close();
});

for (const deny of ['screen', 'camera', 'microphone']) {
    test(`webcam ${deny} cancellation releases devices and allows retry`, async () => {
        const page = await openRecorder({ deny });
        await page.locator('#webcamrecord-btn').click();
        await page.waitForFunction(() => !preparing && !recording);
        assert.ok(await page.locator('#recording-error').textContent());
        await assertReleased(page);
        assert.equal(await page.locator('.recording-item').count(), 0);
        await page.evaluate(() => { testMedia.options.deny = null; });
        await start(page, '#webcamrecord-btn');
        await delay(1000);
        await stop(page, '#webcamrecord-btn');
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
