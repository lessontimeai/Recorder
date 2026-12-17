#!/bin/sh
# Generates the store screenshots (1280x800 PNG) into publishing/.
#
#   ./screenshots.sh
#   WEBCAM_IMAGE=/path/to/photo.jpg ./screenshots.sh    # real photo as the webcam picture
#
# Screen and camera are replaced with drawn sample content, so nothing from your
# desktop or webcam is captured. Needs Node, Playwright and Chrome. They are found
# automatically; set NODE, PLAYWRIGHT_MODULE, CHROME_PATH or OUTPUT_DIR to override.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

fail() {
    echo "screenshots.sh: $1" >&2
    exit 1
}

# Node: PATH first, then the newest nvm install (including one on a mounted drive).
if [ -z "${NODE:-}" ]; then
    NODE=$(command -v node || true)
fi
if [ -z "$NODE" ]; then
    for candidate in "$HOME"/.nvm/versions/node/*/bin/node \
        /media/"$(id -un)"/*/home/"$(id -un)"/.nvm/versions/node/*/bin/node; do
        if [ -x "$candidate" ]; then NODE=$candidate; fi
    done
fi
[ -n "$NODE" ] || fail "Node.js not found. Install it or set NODE=/path/to/node."

# Playwright: this repository first, then a neighbouring project that has it.
if [ -z "${PLAYWRIGHT_MODULE:-}" ]; then
    for candidate in "$ROOT"/node_modules/playwright "$ROOT"/../*/node_modules/playwright; do
        if [ -f "$candidate/package.json" ]; then
            PLAYWRIGHT_MODULE=$candidate
            break
        fi
    done
fi
[ -n "${PLAYWRIGHT_MODULE:-}" ] ||
    fail "Playwright not found. Run 'npm install --no-save playwright' in $ROOT, or set PLAYWRIGHT_MODULE."

if [ -z "${CHROME_PATH:-}" ]; then
    for name in google-chrome google-chrome-stable chromium chromium-browser; do
        CHROME_PATH=$(command -v "$name" || true)
        if [ -n "$CHROME_PATH" ]; then break; fi
    done
fi
[ -n "${CHROME_PATH:-}" ] || fail "Chrome not found. Set CHROME_PATH=/path/to/chrome."

export PLAYWRIGHT_MODULE CHROME_PATH
export EXTENSION_ROOT="$ROOT/recorderproextension"
export OUTPUT_DIR="${OUTPUT_DIR:-$ROOT/publishing}"

"$NODE" - <<'SCREENSHOTS_JS'
const { mkdtemp, rm, readFile, mkdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const extensionRoot = process.env.EXTENSION_ROOT;
const outputDir = process.env.OUTPUT_DIR;
const size = { width: 1280, height: 800 };

async function webcamImage() {
    const file = process.env.WEBCAM_IMAGE;
    if (!file) return null;
    const type = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
    return `data:${type};base64,${(await readFile(file)).toString('base64')}`;
}

// Runs inside the page: swap the capture APIs for drawn sample content.
function installSampleMedia(photoUrl) {
    function liveStream(width, height, draw) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        let tick = 0;
        draw(ctx, tick);
        const stream = canvas.captureStream(30);
        const timer = setInterval(() => {
            if (stream.getVideoTracks()[0].readyState === 'ended') return clearInterval(timer);
            draw(ctx, ++tick);
        }, 33);
        return stream;
    }

    function box(ctx, color, x, y, width, height, radius = 0) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(x, y, width, height, radius);
        ctx.fill();
    }

    function text(ctx, value, x, y, font, color) {
        ctx.fillStyle = color;
        ctx.font = font;
        ctx.fillText(value, x, y);
    }

    function drawSlide(ctx) {
        box(ctx, '#f4f6fb', 0, 0, 1920, 1080);
        box(ctx, '#1f2a4a', 0, 0, 1920, 120);
        text(ctx, 'Team walkthrough', 80, 76, 'bold 38px Arial', '#fff');
        text(ctx, 'Make your next tutorial clear.', 80, 300, 'bold 78px Arial', '#1f2a4a');
        text(ctx, 'A short plan for sharing what you know.', 80, 370, '36px Arial', '#526078');
        [['1', 'Set the goal', 'Say what viewers will learn.'],
            ['2', 'Show the steps', 'Walk through it on screen.'],
            ['3', 'Wrap it up', 'Recap and share the next step.']].forEach(([n, title, body], i) => {
            const x = 80 + i * 600;
            box(ctx, '#fff', x, 460, 560, 320, 22);
            box(ctx, '#e3ebff', x + 40, 500, 72, 72, 18);
            text(ctx, n, x + 64, 549, 'bold 36px Arial', '#2454cc');
            text(ctx, title, x + 40, 650, 'bold 42px Arial', '#1f2a4a');
            text(ctx, body, x + 40, 710, '28px Arial', '#526078');
        });
    }

    const photo = photoUrl ? Object.assign(new Image(), { src: photoUrl }) : null;

    // An illustrated presenter, used unless WEBCAM_IMAGE is given.
    function drawPresenter(ctx, tick) {
        if (photo?.complete && photo.naturalWidth) {
            const scale = Math.max(1280 / photo.naturalWidth, 720 / photo.naturalHeight);
            const width = photo.naturalWidth * scale;
            const height = photo.naturalHeight * scale;
            ctx.drawImage(photo, (1280 - width) / 2, (720 - height) / 2, width, height);
            box(ctx, tick % 2 ? 'rgba(0,0,0,0.004)' : 'rgba(0,0,0,0)', 0, 0, 1, 1);
            return;
        }
        const circle = (color, x, y, r) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
        };
        box(ctx, '#c9d8e8', 0, 0, 1280, 720);
        box(ctx, '#a9bdd4', 90, 110, 250, 22, 8);
        box(ctx, '#e58f65', 120, 40, 46, 70, 8);
        box(ctx, '#5d8f7b', 180, 56, 40, 54, 8);
        box(ctx, '#3d5a98', 390, 520, 500, 320, 150);
        box(ctx, '#c98e6b', 585, 430, 110, 130, 40);
        circle('#3a2a24', 640, 275, 172);
        circle('#d9a07c', 640, 310, 150);
        box(ctx, '#3a2a24', 500, 150, 280, 90, 45);
        circle('#2b2b33', 585, 300, 13);
        circle('#2b2b33', 695, 300, 13);
        ctx.strokeStyle = '#7c3f32';
        ctx.lineWidth = 9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(640, 350, 55, 0.2 * Math.PI, 0.8 * Math.PI);
        ctx.stroke();
        // A tiny change keeps frames flowing from the canvas.
        box(ctx, tick % 2 ? '#c9d8e8' : '#c9d8e9', 0, 0, 2, 2);
    }

    const realUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
        if (!constraints.video) return realUserMedia(constraints);
        const stream = liveStream(1280, 720, drawPresenter);
        if (constraints.audio) {
            const audio = await realUserMedia({ audio: true });
            stream.addTrack(audio.getAudioTracks()[0]);
        }
        return stream;
    };
    navigator.mediaDevices.getDisplayMedia = async () => liveStream(1920, 1080, (ctx, tick) => {
        drawSlide(ctx);
        box(ctx, tick % 2 ? '#f4f6fb' : '#f4f6fc', 0, 1078, 2, 2);
    });
}

async function main() {
    const { version } = JSON.parse(await readFile(path.join(extensionRoot, 'manifest.json'), 'utf8'));
    const photoUrl = await webcamImage();
    await mkdir(outputDir, { recursive: true });
    const profile = await mkdtemp(path.join(tmpdir(), 'recorderpro-shots-'));
    let context;
    try {
        context = await chromium.launchPersistentContext(profile, {
            executablePath: process.env.CHROME_PATH,
            headless: process.env.HEADED !== '1',
            viewport: size,
            locale: 'en-US',
            ignoreDefaultArgs: ['--disable-extensions'],
            args: ['--enable-unsafe-extension-debugging',
                '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
        });
        // Installing opens the live install page; keep it from loading the Google tag.
        await context.route(/lessontime\.ai\/recorderpro\/installed/, route => route.abort());
        const session = await context.browser().newBrowserCDPSession();
        await session.send('Extensions.loadUnpacked', { path: extensionRoot });
        const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        const url = worker.url().replace(/background\.js$/, 'recorder/index.html');

        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(installSampleMedia, photoUrl);
        await page.goto(url);

        // Reload once so the database is fully created before it is used.
        await delay(800);
        await page.evaluate(() => localStorage.setItem('paymentButtonClicked', 'true'));
        await page.reload();
        await page.waitForFunction(() => db && request.readyState === 'done');
        await delay(500);

        const shot = async (name) => {
            await page.mouse.move(0, 0);
            await delay(300);
            const file = path.join(outputDir, `RecorderPro-${version}-${name}.png`);
            await page.screenshot({ path: file });
            console.log(file);
        };
        const record = async (buttonId, seconds, name) => {
            await page.locator(buttonId).click();
            await page.waitForFunction(() => !preparing && recording);
            await delay(seconds * 1000);
            if (name) {
                await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
                await shot(name);
            }
            await page.locator('#stop-btn').click();
            await page.waitForFunction(() => !recording && !saving);
            const error = await page.locator('#recording-error').textContent();
            if (error) throw new Error(error);
            await delay(800);
        };
        const tidy = () => page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });

        await record('#record-btn', 3);
        await record('#webcamrecord-btn', 6, '02-screen-webcam-recording');
        await record('#cameraonly-btn', 5, '03-webcam-only-recording');
        await tidy();
        await shot('01-overview');

        await record('#soundrecord-btn', 3, '04-sound-only-recording');
        await tidy();

        // Newest first: webcam only, then screen + webcam.
        await page.locator('.recording-actions a').filter({ hasText: /^Play$/ }).nth(1).click();
        await page.waitForFunction(() => document.getElementById('videoplayer').readyState >= 2);
        await page.evaluate(async () => {
            const video = document.getElementById('videoplayer');
            video.pause();
            const seeked = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
            video.currentTime = 2;
            await seeked;
        });
        await shot('05-recording-playback');
        await page.locator('#playerclose').click();

        await page.evaluate(() => localStorage.removeItem('paymentButtonClicked'));
        await page.reload();
        await page.locator('#pro-options summary').click();
        await tidy();
        await shot('06-get-pro');

        if (errors.length) throw new Error(errors.join('\n'));
    } finally {
        if (context) await context.close();
        await rm(profile, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
SCREENSHOTS_JS
