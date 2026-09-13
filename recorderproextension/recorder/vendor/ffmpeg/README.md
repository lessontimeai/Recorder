# RecorderPro FFmpeg LGPL module

This is a custom, single-thread WebAssembly build of **FFmpeg 5.1.10**, licensed
under **LGPL-2.1-or-later**. It replaces the GPL `@ffmpeg/core` distribution.
It copies H.264 video, decodes AAC/Opus audio, encodes AAC, and reads/writes MP4.
It has no video encoders, external codec libraries, or network protocols.
Native H.264 recording support in Chrome is required for new video recordings.

## Corresponding source included with every copy

All FFmpeg source and modifications used to build this module are in `source/`:

- `ffmpeg-5.1.10.tar.xz`: unmodified FFmpeg release source, including its original
  copyright and license notices. Downloaded from
  https://ffmpeg.org/releases/ffmpeg-5.1.10.tar.xz
- `wasm.patch`: the complete changes to four FFmpeg command-line source files,
  rebased onto 5.1.10. Each changed file receives a dated modification notice.
  These changes remain LGPL-2.1-or-later.
- `bind/`: the unminified MIT-licensed JavaScript interface from ffmpeg.wasm
  commit `f876f907c7e9b9bf51d4ed0b913a855a63ae63fc`:
  https://github.com/ffmpegwasm/ffmpeg.wasm/tree/f876f907c7e9b9bf51d4ed0b913a855a63ae63fc/src/bind/ffmpeg
- `build.sh`: the complete configure, compilation and linking recipe.
- `config/`: the configuration generated for the distributed binary.

`build-info.json` records source/binary hashes, versions and enabled features.
Hashes document the supplied files; the application does not enforce them on
replacement modules.

The complete upstream source archive includes optional GPL source files, but
those components are disabled and are not linked into this LGPL binary.
`COPYING.GPLv2` is included because LGPL 2.1 refers to that license; its presence
does not change this build's license to GPL.

## Rebuild

Prerequisites: Linux, Bash, GNU Make, Python 3, Node.js, patch, tar, xz, and the
standard **Emscripten SDK 3.1.40** toolchain. No third-party codec library is needed.
The compiler is available from https://github.com/emscripten-core/emsdk and its
installation instructions are at https://emscripten.org/docs/getting_started/downloads.html.

From an emsdk checkout:

```sh
./emsdk install 3.1.40
./emsdk activate 3.1.40
source ./emsdk_env.sh
```

Then, from the extracted extension folder:

```sh
bash recorder/vendor/ffmpeg/source/build.sh /tmp/recorder-ffmpeg-rebuilt
```

The script extracts fresh source into a temporary build directory, applies the
patch, builds the libraries, and links the exported WebAssembly interface.
It leaves the build directory available for inspection and further modifications.
The expected toolchain release is
`sdk-releases-c3122846bb040798aab975f61008c37eb19476de-64bit` (Emscripten 3.1.40).

## Modify or replace the library

You may modify this extension for your own use and reverse engineer it to debug
modifications to its LGPL components. No extension term restricts those rights.
FFmpeg and modifications to FFmpeg are provided under LGPL-2.1-or-later without
an additional license charge, with the warranty disclaimer in that license.

The library is loaded from separate files at runtime. To run a modified version:

1. Make a local copy of the extension files (or extract its distributed ZIP).
2. Modify the FFmpeg source/patch and rebuild, or supply an interface-compatible
   replacement for `ffmpeg-core.js` and `ffmpeg-core.wasm`.
3. Copy both replacement files into `recorder/vendor/ffmpeg/` in that local copy.
4. Open `chrome://extensions`, enable Developer mode, and use **Load unpacked**
   to load your local copy. If already loaded unpacked, click **Reload** instead.

The interface used by the application is visible in the unminified
`recorder/mp4-worker.js` and `source/bind/` files. The loader must export
`createFFmpegCore`; the module provides `FS`, `exec`, `ffprobe`, `ret`, `reset`,
`setLogger`, and `setProgress` with the same calling conventions. Compatible
modified versions are accepted without signatures, hashes, or activation checks
on the library files. The application's H.264/AAC output validation still applies.
Chrome Web Store signatures protect the installed store copy, so use an unpacked
copy to run your replacement; changing the original store package is unnecessary.

## Distribution

Distribute this entire directory, including `source/`, all `COPYING.*` files,
`build-info.json`, and this README alongside the module. Keep the visible
**Open-source software** notice linked from the recorder. The extension package
already accompanies the binary with its corresponding source; no future written
source offer or external source-hosting service is needed for this distribution.

If you change or rebuild the module, provide the corresponding updated source,
dated modification notices, build recipe and configuration. Preserve recipients'
rights to modify/replace the library and debug their modifications. Do not add
EULA or distribution terms that override those rights. Keep the LGPL component
separate from proprietary application code.

FFmpeg copyright notices are retained in the source archive. Additional runtime
and binding notices are in `COPYING.ffmpeg-wasm`, `COPYING.Emscripten`,
`COPYING.musl`, and `COPYING.compiler-rt`.

These materials address distribution of the included open-source components.
They do not grant third-party codec patent rights or promise Chrome Web Store approval.
