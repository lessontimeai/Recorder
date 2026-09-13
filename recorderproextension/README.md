# RecorderPro 1.10

Load this folder as an unpacked extension in Chrome, or reload the existing extension after updating its files.

- **Screen Recording:** the existing screen capture with microphone audio, up to 4K at 30 fps.
- **Sound Recording:** the existing microphone-only capture.
- **Screen + Webcam Recording:** screen and microphone capture with a square webcam image in the bottom-right corner of the saved video, plus a small live preview on the recorder page. Camera access is requested only for this mode.
- **Recording with Face Mesh:** opens the original web recorder in a separate tab.

Press the active recording button again to stop. Stopping screen sharing also ends and saves the recording. Recordings stay in local browser storage and can be played, downloaded or deleted as before.

The webcam overlay uses built-in Chrome APIs and a local worker. It needs no FaceMesh libraries, remote scripts, extra extension permissions or build step.

## Browser checks

With Playwright and its Chromium browser available:

```sh
node --test tests/recorder.browser.cjs
```

Set `PLAYWRIGHT_MODULE` and `CHROME_PATH` if they are installed outside the usual locations. Set `HEADED=1` to show the test browser.

The tests load the unpacked extension in a temporary profile, use simulated media sources, and check 4K output, webcam placement, recorded audio, background recording, playback, download, permission failures and device cleanup. Real hardware and Chrome's screen picker still need a manual recording check.
