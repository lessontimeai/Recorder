importScripts('../recorder/vendor/ffmpeg/ffmpeg-core.js');

self.onmessage = async ({ data: args }) => {
    try {
        const coreURL = new URL('../recorder/vendor/ffmpeg/ffmpeg-core.js', self.location.href).href;
        const ffmpeg = await createFFmpegCore({
            mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL: coreURL.replace(/\.js$/, '.wasm') }))}`
        });
        const lines = [];
        ffmpeg.setLogger(({ message }) => lines.push(message));
        ffmpeg.exec(...args);
        self.postMessage({ lines, result: ffmpeg.ret });
    } catch (error) {
        self.postMessage({ error: error.message });
    }
};
