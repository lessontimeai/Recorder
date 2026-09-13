importScripts('vendor/ffmpeg/ffmpeg-core.js');

self.onmessage = async ({ data: { blob } }) => {
    try {
        const coreURL = new URL('vendor/ffmpeg/ffmpeg-core.js', self.location.href).href;
        const ffmpeg = await createFFmpegCore({
            mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({
                wasmURL: coreURL.replace(/\.js$/, '.wasm')
            }))}`
        });
        let diagnostics = '';
        ffmpeg.setLogger(({ message }) => { diagnostics = `${diagnostics}\n${message}`.slice(-3000); });
        // Mount the Blob without copying the entire input into WebAssembly memory.
        ffmpeg.FS.mkdir('/input');
        ffmpeg.FS.mount(ffmpeg.FS.filesystems.WORKERFS, {
            blobs: [{ name: 'recording', data: blob }]
        }, '/input');

        const probe = (file) => {
            if (ffmpeg.FS.analyzePath('/probe.json').exists) ffmpeg.FS.unlink('/probe.json');
            ffmpeg.ffprobe('-v', 'error', '-show_error', '-show_streams', '-show_format',
                '-of', 'json', '-o', '/probe.json', file);
            ffmpeg.reset();
            // The upstream bindings leave ret at -1 after successful ffprobe calls.
            // Validate fresh JSON output, including ffprobe's error object instead.
            const metadata = JSON.parse(ffmpeg.FS.readFile('/probe.json', { encoding: 'utf8' }));
            if (metadata.error || !metadata.streams?.length || !metadata.format) {
                throw new Error(`Could not inspect recording: ${diagnostics}`);
            }
            return metadata;
        };
        const input = probe('/input/recording');
        const video = input.streams.find(stream => stream.codec_type === 'video');
        const audio = input.streams.find(stream => stream.codec_type === 'audio');
        if (!video || !audio) throw new Error('The recording is missing video or microphone audio');

        if (video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p') {
            throw new Error('MP4 export requires H.264 video in YUV 4:2:0 format. Download the original to recover this recording.');
        }
        ffmpeg.setProgress(({ progress }) => self.postMessage({ progress }));
        ffmpeg.exec('-v', 'error', '-i', '/input/recording',
            '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy',
            '-c:a', audio.codec_name === 'aac' ? 'copy' : 'aac', '-b:a', '192k',
            '-tag:v', 'avc1', '-movflags', '+faststart', '/output.mp4');
        const result = ffmpeg.ret;
        ffmpeg.reset();
        if (result !== 0) throw new Error(`MP4 conversion failed: ${diagnostics}`);

        const output = probe('/output.mp4');
        if (!output.streams.some(stream => stream.codec_name === 'h264' && stream.pix_fmt === 'yuv420p')
            || !output.streams.some(stream => stream.codec_name === 'aac')
            || !(Number(output.format.duration) > 0)) {
            throw new Error('The converted MP4 did not pass validation');
        }
        const bytes = ffmpeg.FS.readFile('/output.mp4');
        self.postMessage({ buffer: bytes.buffer }, [bytes.buffer]);
    } catch (error) {
        self.postMessage({ error: error.message || 'MP4 conversion failed' });
    }
};
