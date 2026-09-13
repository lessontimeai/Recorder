// Compose on incoming camera frames so a static screen and a background recorder
// tab still get a moving webcam, without animation callbacks or timer throttling.
self.onmessage = async ({ data: { screenFrames, cameraFrames, output } }) => {
    const screenReader = screenFrames.getReader();
    const cameraReader = cameraFrames.getReader();
    const writer = output.getWriter();
    const canvas = new OffscreenCanvas(1, 1);
    const ctx = canvas.getContext('2d', { alpha: false });
    let screenFrame = null;

    async function readScreen() {
        while (true) {
            const { value, done } = await screenReader.read();
            if (done) break;
            if (screenFrame) screenFrame.close();
            screenFrame = value;
        }
    }

    async function compose() {
        while (true) {
            const { value: cameraFrame, done } = await cameraReader.read();
            if (done) break;
            let frame;
            try {
                if (!screenFrame) continue;
                // Retain the source resolution (up to 4K), including portrait screens.
                if (canvas.width !== screenFrame.displayWidth || canvas.height !== screenFrame.displayHeight) {
                    canvas.width = screenFrame.displayWidth;
                    canvas.height = screenFrame.displayHeight;
                }
                ctx.drawImage(screenFrame, 0, 0, canvas.width, canvas.height);

                const edge = Math.min(canvas.width, canvas.height);
                const size = Math.max(1, Math.round(edge * 0.25));
                const margin = Math.round(edge * 0.02);
                const x = canvas.width - size - margin;
                const y = canvas.height - size - margin;
                // Center-crop the webcam to a square without stretching the image.
                const crop = Math.min(cameraFrame.displayWidth, cameraFrame.displayHeight);
                ctx.drawImage(cameraFrame,
                    (cameraFrame.displayWidth - crop) / 2, (cameraFrame.displayHeight - crop) / 2,
                    crop, crop, x, y, size, size);

                frame = new VideoFrame(canvas, { timestamp: cameraFrame.timestamp });
                await writer.write(frame);
            } finally {
                cameraFrame.close();
                if (frame) frame.close();
            }
        }
    }

    try {
        await Promise.race([readScreen(), compose()]);
        self.postMessage({ ended: true });
    } catch (error) {
        self.postMessage({ error: error.message });
    } finally {
        await Promise.allSettled([screenReader.cancel(), cameraReader.cancel(), writer.close()]);
        if (screenFrame) screenFrame.close();
    }
};
