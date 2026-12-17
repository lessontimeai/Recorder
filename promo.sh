#!/bin/sh
# Generates the Chrome Web Store promo images into publishing/:
#   small promo tile  440x280   RecorderPro-<version>-promo-small.png
#   marquee promo     1400x560  RecorderPro-<version>-promo-marquee.png
# Both are opaque 24-bit PNGs (no alpha channel), as the store requires.
#
#   ./promo.sh
#
# Needs Node, Playwright and Chrome. They are found automatically; set NODE,
# PLAYWRIGHT_MODULE, CHROME_PATH or OUTPUT_DIR to override.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

fail() {
    echo "promo.sh: $1" >&2
    exit 1
}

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

"$NODE" - <<'PROMO_JS'
const { readFile, mkdir } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const extensionRoot = process.env.EXTENSION_ROOT;
const outputDir = process.env.OUTPUT_DIR;

const css = `
* { box-sizing: border-box; margin: 0; }
body { font-family: Arial, Helvetica, sans-serif; color: #fff; overflow: hidden;
    background: linear-gradient(135deg, #1f2a4a 0%, #2454cc 100%); }
.tile { position: relative; width: 100vw; height: 100vh; display: flex; align-items: center; }
.glow { position: absolute; border-radius: 50%; background: rgba(255,255,255,0.07); }
.copy { position: relative; z-index: 1; }
.brand { display: flex; align-items: center; gap: 0.35em; font-weight: bold; }
.brand img { background: #fff; border-radius: 22%; padding: 0.18em; }
h1 { line-height: 1.08; }
.tag { opacity: 0.88; }
.chips { display: flex; flex-wrap: wrap; gap: 0.5em; }
.chip { background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.28);
    border-radius: 999px; padding: 0.3em 0.85em; font-weight: bold; white-space: nowrap; }
.window { position: relative; z-index: 1; background: #fff; border-radius: 14px; overflow: hidden;
    box-shadow: 0 18px 50px rgba(8, 16, 40, 0.45); color: #1f2a4a; }
.bar { height: 30px; background: #eef1f8; display: flex; align-items: center; gap: 7px; padding: 0 12px; }
.bar i { width: 10px; height: 10px; border-radius: 50%; background: #c6cde0; }
.screen { position: relative; background: #f4f6fb; }
.screen .head { background: #1f2a4a; height: 14%; }
.screen .l { height: 9%; background: #1f2a4a; border-radius: 6px; width: 62%; margin: 7% 0 0 6%; }
.screen .l.s { height: 5%; background: #b9c4de; width: 44%; margin-top: 3%; }
.screen .cards { display: flex; gap: 4%; margin: 7% 6% 0; }
.screen .cards b { flex: 1; height: 0; padding-bottom: 20%; background: #fff; border-radius: 8px;
    box-shadow: 0 1px 6px rgba(25,40,70,0.12); }
.rec { position: absolute; top: 10px; left: 10px; display: flex; align-items: center; gap: 6px;
    background: rgba(20,24,40,0.82); color: #fff; font-weight: bold; border-radius: 999px; padding: 4px 11px; }
.rec::before { content: ''; width: 9px; height: 9px; border-radius: 50%; background: #ff3b3b; }
.cam { position: absolute; border-radius: 50%; border: 3px solid #fff; background: #c9d8e8;
    box-shadow: 0 4px 14px rgba(0,0,0,0.3); overflow: hidden; }
.cam::before { content: ''; position: absolute; left: 31%; top: 22%; width: 38%; height: 38%;
    border-radius: 50%; background: #d9a07c; box-shadow: 0 -4px 0 2px #3a2a24; }
.cam::after { content: ''; position: absolute; left: 14%; top: 66%; width: 72%; height: 70%;
    border-radius: 50%; background: #3d5a98; }
`;

const mock = (cls) => `<div class="window ${cls}"><div class="bar"><i></i><i></i><i></i></div>
    <div class="screen"><div class="head"></div><div class="l"></div><div class="l s"></div>
    <div class="cards"><b></b><b></b><b></b></div><div class="rec">REC 4K</div>
    <div class="cam"></div></div></div>`;

async function main() {
    const { version } = JSON.parse(await readFile(path.join(extensionRoot, 'manifest.json'), 'utf8'));
    const icon = `data:image/svg+xml;base64,${(await readFile(path.join(extensionRoot, 'recorder/recorder.svg'))).toString('base64')}`;

    const small = `
    <style>${css}
      .tile { padding: 0 24px; }
      .copy { width: 215px; }
      .brand { font-size: 13px; margin-bottom: 12px; } .brand img { width: 30px; height: 30px; }
      h1 { font-size: 30px; margin-bottom: 10px; } .tag { font-size: 13px; margin-bottom: 14px; }
      .chip { font-size: 11px; }
      .window { position: absolute; right: -34px; top: 62px; width: 215px; transform: rotate(-4deg); }
      .screen { height: 128px; } .rec { font-size: 10px; top: 7px; left: 7px; padding: 3px 8px; }
      .cam { width: 52px; height: 52px; right: 10px; bottom: 9px; }
      .glow { width: 300px; height: 300px; right: -90px; top: -110px; }
    </style>
    <div class="tile"><div class="glow"></div>
      <div class="copy"><div class="brand"><img src="${icon}" alt=""><span>Screen Recorder Pro</span></div>
        <h1>Record in up to 4K</h1><p class="tag">Screen, webcam and mic. Private.</p>
        <div class="chips"><span class="chip">Webcam overlay</span></div></div>
      ${mock('')}</div>`;

    const marquee = `
    <style>${css}
      .tile { padding: 0 90px; }
      .copy { width: 620px; }
      .brand { font-size: 28px; margin-bottom: 26px; } .brand img { width: 62px; height: 62px; }
      h1 { font-size: 62px; margin-bottom: 22px; white-space: nowrap; } .tag { font-size: 28px; margin-bottom: 30px; }
      .chip { font-size: 20px; }
      .window { position: absolute; right: 40px; top: 100px; width: 560px; transform: rotate(-3deg); }
      .bar { height: 38px; } .bar i { width: 12px; height: 12px; }
      .screen { height: 330px; } .rec { font-size: 15px; top: 16px; left: 16px; padding: 6px 14px; }
      .cam { width: 120px; height: 120px; right: 22px; bottom: 20px; }
      .glow { width: 700px; height: 700px; right: -160px; top: -300px; }
    </style>
    <div class="tile"><div class="glow"></div>
      <div class="copy"><div class="brand"><img src="${icon}" alt=""><span>Screen Recorder Pro</span></div>
        <h1>Record your screen<br>in up to 4K</h1><p class="tag">Add a webcam overlay and microphone audio. Everything stays on your device.</p>
        <div class="chips"><span class="chip">Screen + webcam</span><span class="chip">Webcam only</span><span class="chip">No account</span></div></div>
      ${mock('')}</div>`;

    await mkdir(outputDir, { recursive: true });
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    try {
        for (const [name, html, width, height] of [
            ['promo-small', small, 440, 280], ['promo-marquee', marquee, 1400, 560]]) {
            const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
            await page.setContent(`<!doctype html><meta charset="utf-8">${html}`);
            const file = path.join(outputDir, `RecorderPro-${version}-${name}.png`);
            await page.screenshot({ path: file, omitBackground: false });
            await page.close();
            console.log(file);
        }
    } finally {
        await browser.close();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
PROMO_JS
