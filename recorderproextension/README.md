# RecorderPro 1.11

Load this folder as an unpacked extension in Chrome, or reload the existing extension after updating its files.

- **Screen Recording:** the existing screen capture with microphone audio, up to 4K at 30 fps.
- **Sound Recording:** the existing microphone-only capture.
- **Screen + Webcam Recording:** screen and microphone capture with a square webcam image in the bottom-right corner of the saved video, plus a small live preview on the recorder page. Camera access is requested only for this mode.
- **Recording with Face Mesh:** opens the original web recorder in a separate tab.

Press the active recording button again to stop. Stopping screen sharing also ends and saves the recording. Recordings stay in local browser storage and can be played, downloaded or deleted as before.

Screen and webcam recordings require Chrome's native H.264 encoder and are finalized as seekable MP4 files with H.264 video and AAC audio. Export copies the video without re-encoding and converts audio to AAC if needed. If H.264 recording is unavailable or cannot start, the recorder reports the limitation and releases the devices. It does not silently record another video format. Sound-only recordings remain WebM.

MP4 export uses a custom LGPL-only FFmpeg 5.1.10 WebAssembly worker and works offline. The runtime is about 2.7 MB, plus the corresponding source distributed with the extension. Keep the recorder tab open while it shows “Preparing MP4”. Audio conversion adds saving time; long recordings can exceed browser memory limits. The captured source is stored before conversion; if conversion fails or the tab closes during conversion, use “Finish MP4” to retry or “Download original” to recover the source. Existing recordings are not automatically converted. Pending legacy WebM captures can still be downloaded, but this converter has no video encoder and cannot convert them to H.264.

The webcam overlay uses built-in Chrome APIs and a local worker. There are no remote scripts, extra device permissions or installation build steps. The manifest enables local WebAssembly execution for MP4 export. The recorder's “Open-source software” page links to the included LGPL license, complete FFmpeg source, dated patch, JavaScript bindings, build recipe and replacement instructions. See `recorder/vendor/ffmpeg/README.md`. Keep these materials in every distribution; the package script includes them automatically.

## Browser checks

With Playwright, its Chromium browser, and `ffprobe` available:

```sh
node --test tests/recorder.browser.cjs
```

Set `PLAYWRIGHT_MODULE`, `CHROME_PATH`, and `FFPROBE_PATH` if they are installed outside the usual locations. Set `HEADED=1` to show the test browser, or `DEBUG_BROWSER=1` for browser diagnostics.

The tests load the unpacked extension through Chrome's browser debugging API in a temporary profile and use simulated media sources. They check 4K output, webcam placement, audio, background recording, playback, seeking, download, permission failures, and device cleanup. Export checks independently inspect H.264/AAC codecs, pixel format, duration, and MP4 index placement. Tests also check the binary's LGPL license, enabled encoders/protocols, offline conversion, unavailable H.264 support, corrupt input, and recovery after failed or interrupted conversion. Real hardware and Chrome's screen picker still need a manual recording check.

## Packaging

Run `python3 tools/package_extension.py /tmp/RecorderPro-1.11-lgpl.zip` to create
a Chrome Web Store ZIP with the runtime, corresponding source, licenses and
notices. The script checks the supplied build hashes and required license files,
and excludes tests and development files. Rebuilt/modified modules need their
build metadata updated before packaging. This check does not prevent users from
loading an unpacked extension with a replacement library.
