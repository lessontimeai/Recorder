// A fresh worker per export releases the converter's WebAssembly memory afterward.
function convertToMp4(blob, onProgress = () => {}) {
    return new Promise((resolve, reject) => {
        const worker = new Worker('mp4-worker.js');
        const finish = (error, result) => {
            worker.terminate();
            if (error) reject(error);
            else resolve(result);
        };
        worker.onerror = (event) => finish(new Error(event.message || 'MP4 conversion failed'));
        worker.onmessageerror = () => finish(new Error('Could not read MP4 conversion result'));
        worker.onmessage = ({ data }) => {
            if (data.error) finish(new Error(data.error));
            else if (data.buffer) finish(null, new Blob([data.buffer], { type: 'video/mp4' }));
            else if (data.progress !== undefined) onProgress(data.progress);
        };
        worker.postMessage({ blob });
    });
}
