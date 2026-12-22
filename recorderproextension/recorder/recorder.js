// Recording state variables
let recording = false;
let preparing = false;
let saving = false;
let mediaRecorder;
let recordedChunks = [];
let timerElement = document.getElementById('timer');
let timerInterval;
const recordingButtons = [
    { mode: 'screen', id: 'record-btn' },
    { mode: 'webcam', id: 'webcamrecord-btn' },
    { mode: 'camera', id: 'cameraonly-btn' },
    { mode: 'audio', id: 'soundrecord-btn' }
];
const modeLabels = { screen: 'Screen', webcam: 'Screen + webcam', camera: 'Webcam', audio: 'Sound' };
const startingHints = {
    screen: 'Allow your microphone, then choose what to share.',
    webcam: 'Choose what to share, then allow your camera and microphone.',
    camera: 'Allow your camera and microphone to begin.',
    audio: 'Allow your microphone to begin.'
};
const requiredAccess = {
    screen: 'screen and microphone',
    webcam: 'screen, camera and microphone',
    camera: 'camera and microphone',
    audio: 'microphone'
};
const recordChoices = document.getElementById('record-choices');
const livePanel = document.getElementById('live-panel');
const stopButton = document.getElementById('stop-btn');
const liveHint = document.getElementById('live-hint');
let wasBusy = false;
const webcamPreview = document.getElementById('webcam-preview');
const recordingError = document.getElementById('recording-error');
const recordingStatus = document.getElementById('recording-status');

// Stream references
let screenStream = null;
let micStream = null;
let combinedStream = null;
let webcamStream = null;
let overlayWorker = null;
let overlayTrack = null;
let recordMode = 'screen'; // 'screen', 'webcam' (screen + webcam), 'camera' (webcam only), or 'audio'

// Initialize IndexedDB
let db;
const request = indexedDB.open('ScreenRecorderDB', 4);

request.onerror = (event) => {
    console.error('IndexedDB error:', event.target.errorCode);
};

// Everyone starts with three free recordings; a signed license key removes the limit.
// Browsers unlocked by the old payment click keep that flag.
const paymentClickKey = 'paymentButtonClicked';
const licenseKeyKey = 'licenseKey';
// Named by the earlier "pay later" option, so its users keep the recordings they had left.
const freeRemainingKey = 'snoozedRecordingsRemaining';
const freeRecordings = 3;
const firstModal = document.getElementById('firstmodal');
const accessNote = document.getElementById('access-note');

function isPro() {
    return localStorage.getItem(paymentClickKey) === 'true';
}

function freeRecordingsRemaining() {
    const stored = localStorage.getItem(freeRemainingKey);
    if (stored === null) return freeRecordings;
    const remaining = Number(stored);
    return Number.isInteger(remaining) && remaining >= 0 && remaining <= freeRecordings ? remaining : 0;
}

function hasRecordingAccess() {
    return isPro() || freeRecordingsRemaining() > 0;
}

function updatePaymentPrompt() {
    const remaining = freeRecordingsRemaining();
    if (hasRecordingAccess()) accessNote.hidden = true;
    firstModal.hidden = isPro() || recording || preparing || saving;
    // Buying stays a quiet option until the free recordings are used.
    firstModal.classList.toggle('pro-modal--trial', remaining > 0);
    document.getElementById('pro-title').textContent = remaining === freeRecordings
        ? `Your first ${freeRecordings} recordings are free`
        : remaining > 0 ? `${remaining} free recording${remaining === 1 ? '' : 's'} left`
        : 'You’ve used your free recordings';
    document.getElementById('pro-offer').textContent = remaining === freeRecordings
        ? 'Try every recording mode, with no account and no watermark. After that, Pro is $5 once for unlimited recordings.'
        : remaining > 0 ? 'Like it? Pro is $5 once for unlimited recordings. No subscription.'
        : 'Keep recording with Pro: $5 once for unlimited recordings, no subscription. Your saved recordings are still yours to play and download.';
}

function requireRecordingAccess() {
    if (hasRecordingAccess()) return true;
    updatePaymentPrompt();
    accessNote.textContent = 'To record again, get Pro. Already paid? Choose “I already paid” under Other choices.';
    accessNote.hidden = false;
    document.getElementById('spay').focus();
    return false;
}

function useFreeRecording() {
    if (!isPro()) localStorage.setItem(freeRemainingKey, String(Math.max(0, freeRecordingsRemaining() - 1)));
}

const licenseForm = document.getElementById('license-form');
const licenseInput = document.getElementById('license-input');

document.getElementById('restore-btn').addEventListener('click', () => {
    licenseForm.hidden = false;
    licenseInput.focus();
});

const licenseDetails = document.getElementById('license-details');
const licenseShown = document.getElementById('license-shown');
const licenseCopy = document.getElementById('license-copy');

function showLicense() {
    const key = localStorage.getItem(licenseKeyKey);
    licenseDetails.hidden = !key;
    licenseShown.value = key || '';
}

async function activateLicense(key) {
    if (!await isValidLicense(key)) return false;
    localStorage.setItem(licenseKeyKey, key);
    localStorage.setItem(paymentClickKey, 'true');
    licenseForm.hidden = true;
    updatePaymentPrompt();
    showLicense();
    recordingStatus.textContent = 'Pro is activated. Thank you for your purchase!';
    return true;
}

licenseForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (await activateLicense(licenseInput.value.trim())) {
        document.getElementById('record-btn').focus();
        return;
    }
    accessNote.textContent = 'That license key isn’t valid. Copy it again from your thank-you page, or email info@lessontime.ai with your receipt.';
    accessNote.hidden = false;
    licenseInput.focus();
});

// A complete pasted key activates without pressing Activate.
licenseInput.addEventListener('input', () => {
    if (/^RP1\.[\w-]+\.[\w-]+$/.test(licenseInput.value.trim())) licenseForm.requestSubmit();
});

// The background worker opens the recorder with #license=<key> after the thanks page hands it over.
async function activateFromAddress() {
    const key = new URLSearchParams(location.hash.slice(1)).get('license');
    if (!key) return;
    history.replaceState(null, '', location.pathname);
    await activateLicense(key.trim());
}

licenseCopy.addEventListener('click', async () => {
    licenseShown.select();
    try {
        await navigator.clipboard.writeText(licenseShown.value);
        licenseCopy.textContent = 'Copied';
    } catch {
        document.execCommand('copy');
    }
});

window.addEventListener('hashchange', activateFromAddress);
window.addEventListener('storage', showLicense);
showLicense();
activateFromAddress();

window.addEventListener('storage', updatePaymentPrompt);
updatePaymentPrompt();

request.onupgradeneeded = (event) => {
    db = event.target.result;
    if (!db.objectStoreNames.contains('recordings')) {
        const objectStore = db.createObjectStore('recordings', { keyPath: 'id', autoIncrement: true });
        objectStore.createIndex('timestamp', 'timestamp', { unique: false });
    }
    if (!db.objectStoreNames.contains('thumbnails')) {
        const thumbnailStore = db.createObjectStore('thumbnails', { keyPath: 'id', autoIncrement: true });
        thumbnailStore.createIndex('recordingId', 'recordingId', { unique: false });
    }
};

request.onsuccess = (event) => {
    db = event.target.result;
    loadRecordings();
};

// Timer functions
function startTimer() {
    // Anchor to the wall clock instead of counting ticks. setInterval drifts
    // and is throttled when the tab is backgrounded, so counting ticks makes
    // the displayed time fall behind the actual recording length. Computing
    // elapsed time from a start timestamp stays accurate regardless.
    const startedAt = Date.now();
    const render = () => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000);
        const time = [
            Math.floor(seconds / 3600),
            Math.floor(seconds / 60) % 60,
            seconds % 60
        ].map(value => String(value).padStart(2, '0')).join(':');
        timerElement.textContent = `Recording: ${time}`;
    };
    render();
    timerInterval = setInterval(render, 250);
}

function stopTimer() {
    clearInterval(timerInterval);
    timerElement.textContent = '';
}

// Button click handlers
document.getElementById('facemesh-btn').addEventListener('click', () => {
    if (preparing || saving || recording || !requireRecordingAccess()) return;
    window.open('https://lessontime.ai/recorderpro', '_blank', 'noopener,noreferrer');
});

recordingButtons.forEach(({ mode, id }) => {
    document.getElementById(id).addEventListener('click', () => startRecording(mode));
});

stopButton.addEventListener('click', stopRecording);

// Dropdowns behave like menus: they close after a choice, Escape, or leaving them.
document.querySelectorAll('.dropdown').forEach(dropdown => {
    dropdown.querySelector('.dropdown-menu').addEventListener('click', (event) => {
        if (event.target.closest('button, a')) dropdown.open = false;
    });
    document.addEventListener('click', (event) => {
        if (!dropdown.contains(event.target)) dropdown.open = false;
    });
    dropdown.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !dropdown.open) return;
        dropdown.open = false;
        dropdown.querySelector('summary').focus();
    });
    dropdown.addEventListener('focusout', (event) => {
        if (event.relatedTarget && !dropdown.contains(event.relatedTarget)) dropdown.open = false;
    });
});

// While busy, the choices give way to a single panel with the timer and Stop button.
function updateRecordingButtons() {
    const busy = recording || preparing || saving;
    const focused = document.activeElement;
    const focusInPanels = recordChoices.contains(focused) || livePanel.contains(focused);

    recordingButtons.forEach(({ id }) => { document.getElementById(id).disabled = busy; });
    document.getElementById('facemesh-btn').disabled = busy;
    recordChoices.hidden = busy;
    livePanel.hidden = !busy;
    stopButton.disabled = preparing || saving;
    stopButton.textContent = preparing ? 'Starting…' : saving ? 'Saving…' : 'Stop Recording';
    liveHint.textContent = preparing ? startingHints[recordMode]
        : saving ? 'Saving to this device…'
        : recording ? 'Keep this tab open. Your recording is saved when you stop.' : '';
    updatePaymentPrompt();

    // Keep keyboard users in place when the control they were using is swapped out.
    if (busy && !stopButton.disabled && (focusInPanels || focused === document.body)) {
        stopButton.focus({ preventScroll: true });
    } else if (!busy && wasBusy && (focusInPanels || focused === document.body)) {
        const { id } = recordingButtons.find(button => button.mode === recordMode);
        document.getElementById(id).focus({ preventScroll: true });
    }
    wasBusy = busy;
}

// Wire up listeners that depend on the DOM being ready.
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('playerclose')?.addEventListener('click', closeVideoPlayer);

    document.getElementById('delete-all-btn')?.addEventListener('click', async () => {
        if (saving) return;
        if (confirm('Are you sure you want to delete ALL recordings? This action cannot be undone!')) {
            await deleteAllRecordings();
        }
    });
});

// Recording functions

// Prefer native MP4, with the original WebM fallback when MP4 is unavailable.
function supportedRecordingTypes(mode) {
    return (mode === 'audio' ? ['audio/webm'] : [
        'video/mp4;codecs="avc1,mp4a.40.2"',
        'video/mp4;codecs="avc1,opus"',
        'video/mp4;codecs=avc1',
        'video/mp4',
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm'
    ]).filter(type => MediaRecorder.isTypeSupported(type));
}

function recordingEncoderError(mode, cause) {
    const error = new Error(mode === 'audio'
        ? 'Chrome could not start the audio encoder.'
        : 'Chrome could not start the video encoder. Try updating Chrome or choosing a smaller capture area.');
    error.encoderUnavailable = true;
    error.cause = cause;
    return error;
}

function startMediaRecorder(stream, mode, videoBitsPerSecond, handlers) {
    let lastError;
    for (const mimeType of supportedRecordingTypes(mode)) {
        let recorder;
        try {
            const options = { mimeType };
            if (videoBitsPerSecond) options.videoBitsPerSecond = videoBitsPerSecond;
            recorder = new MediaRecorder(stream, options);
            Object.assign(recorder, handlers);
            recorder.start(1000);
            return recorder;
        } catch (error) {
            lastError = error;
            if (recorder) {
                recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
                if (recorder.state !== 'inactive') recorder.stop();
            }
        }
    }
    throw recordingEncoderError(mode, lastError);
}

// Size the bitrate to the actual capture resolution. A flat 2 Mbps starves a 4K
// stream and causes flicker; ~0.12 bits/pixel/frame keeps the encoder fed.
function videoBitrate(track) {
    const { width = 1920, height = 1080, frameRate = 30 } = track.getSettings();
    return Math.min(Math.round(width * height * frameRate * 0.12), 40000000);
}

// A large preview when the webcam is the whole recording; a corner square when it is an overlay.
function showWebcamPreview(full) {
    webcamPreview.classList.toggle('webcam-preview--full', full);
    webcamPreview.srcObject = webcamStream;
    webcamPreview.hidden = false;
    webcamPreview.play().catch(() => {});
}

function startErrorMessage(error, mode) {
    if (error.encoderUnavailable) return error.message;
    const needed = requiredAccess[mode];
    if (error.name === 'NotAllowedError') {
        return `Recording didn’t start because access was cancelled or blocked. Allow ${needed} access when Chrome asks, then try again.`;
    }
    if (error.name === 'NotFoundError') {
        return `Recording didn’t start because a device is missing. Check your ${needed}, then try again.`;
    }
    if (error.name === 'NotReadableError') {
        return `Recording didn’t start. Another app may be using your ${needed}. Close it, then try again.`;
    }
    return 'Could not start recording. Check device permissions and recording support, and try again.';
}

async function startRecording(mode = 'screen') {
    if (preparing || saving) return;
    if (recording) {
        stopRecording();
        return;
    }

    if (!requireRecordingAccess()) return;
    recordMode = mode;
    recording = true;
    preparing = true;
    updateRecordingButtons();
    recordingError.textContent = '';
    recordingStatus.textContent = '';
    recordedChunks = [];
    mediaRecorder = null;

    try {
        if (!supportedRecordingTypes(mode).length) throw recordingEncoderError(mode);
        // Keep the existing microphone-first flow for screen and audio modes.
        // Screen + webcam mode opens the screen picker directly from the button click.
        if (mode === 'screen' || mode === 'audio') {
            micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }

        let videoBitsPerSecond;
        if (mode === 'camera') {
            // One request, so Chrome asks for the camera and microphone together.
            webcamStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                    frameRate: { ideal: 30, max: 30 }
                },
                audio: true
            });
            if (!recording) return;
            const cameraTrack = webcamStream.getVideoTracks()[0];
            cameraTrack.addEventListener('ended', stopRecording, { once: true });
            videoBitsPerSecond = videoBitrate(cameraTrack);
            combinedStream = new MediaStream(webcamStream.getTracks());
            showWebcamPreview(true);
        } else if (mode !== 'audio') {
            // 4K recording with optimized settings
            screenStream = await navigator.mediaDevices.getDisplayMedia({
                video: {
                    width: { ideal: 3840, max: 3840 },
                    height: { ideal: 2160, max: 2160 },
                    frameRate: { ideal: 30, max: 30 }
                },
                audio: false
            });

            // Hint the encoder that this is sharp, text-heavy content. Without
            // this, screen captures are treated as "motion" and the encoder
            // smears/flickers fine edges (menu bars, the top of the screen).
            const videoTrack = screenStream.getVideoTracks()[0];
            videoTrack.contentHint = 'detail';
            videoTrack.addEventListener('ended', stopRecording, { once: true });

            videoBitsPerSecond = videoBitrate(videoTrack);

            let outputTrack = videoTrack;
            if (mode === 'webcam') {
                webcamStream = await navigator.mediaDevices.getUserMedia({
                    video: {
                        width: { ideal: 640 },
                        height: { ideal: 480 },
                        frameRate: { ideal: 30, max: 30 }
                    },
                    audio: false
                });
                if (!recording) return;
                webcamStream.getVideoTracks()[0].addEventListener('ended', stopRecording, { once: true });
                micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
                if (!recording) return;
                outputTrack = createWebcamOverlay(videoTrack, webcamStream.getVideoTracks()[0]);
                showWebcamPreview(false);
            }

            combinedStream = new MediaStream([
                outputTrack,
                ...micStream.getTracks()
            ]);
        } else {
            combinedStream = new MediaStream([...micStream.getTracks()]);
        }

        if (!recording || combinedStream.getTracks().some(track => track.readyState === 'ended')) {
            stopRecording();
            return;
        }

        const handlers = {};
        handlers.ondataavailable = (event) => {
            if (event.data.size > 0) {
                recordedChunks.push(event.data);
            }
        };

        handlers.onstop = async (event) => {
            recording = false;
            saving = true;
            stopTimer();
            stopMediaTracks();
            updateRecordingButtons();
            try {
                const actualType = recordedChunks.find(chunk => chunk.type)?.type || event.target.mimeType;
                const blob = new Blob(recordedChunks, { type: actualType });
                recordedChunks = [];
                if (!blob.size) throw new Error('The recorder produced no data');
                const thumbnail = mode !== 'audio' ? await generateThumbnail(blob).catch(() => null) : null;
                await saveRecording(blob, thumbnail, mode, actualType.startsWith('video/mp4') ? 'mp4' : 'webm');
                // Failed or cancelled recordings don't use up a free one.
                useFreeRecording();
            } catch (error) {
                console.error('Error processing recording:', error);
                recordingError.textContent = 'The recording could not be saved. Please try again.';
            } finally {
                saving = false;
                recordingStatus.textContent = '';
                updateRecordingButtons();
            }
        };

        handlers.onerror = (event) => {
            console.error('Recording error:', event.error);
            stopRecording();
            recordingError.textContent = 'Recording stopped because of an error. Any captured footage will be saved.';
        };
        // Recheck after permission prompts in case another tab used the last free recording.
        if (!hasRecordingAccess()) {
            stopRecording();
            return;
        }
        mediaRecorder = startMediaRecorder(combinedStream, mode, videoBitsPerSecond, handlers);
        startTimer();
    } catch (err) {
        console.error('Error starting recording:', err);
        stopRecording();
        recordingError.textContent = startErrorMessage(err, mode);
    } finally {
        preparing = false;
        if (!recording) stopMediaTracks();
        updateRecordingButtons();
    }
}

function stopRecording() {
    recording = false;
    stopTimer();

    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        saving = true;
        mediaRecorder.stop();
    }
    stopMediaTracks();
    updateRecordingButtons();
}

function createWebcamOverlay(screenTrack, cameraTrack) {
    const screenFrames = new MediaStreamTrackProcessor({ track: screenTrack }).readable;
    const cameraFrames = new MediaStreamTrackProcessor({ track: cameraTrack }).readable;
    overlayTrack = new MediaStreamTrackGenerator({ kind: 'video' });
    overlayTrack.contentHint = 'detail';
    const output = overlayTrack.writable;
    overlayWorker = new Worker('webcam-overlay-worker.js');
    const onError = () => {
        stopRecording();
        recordingError.textContent = 'Webcam processing stopped. Please try recording again.';
    };
    overlayWorker.onerror = onError;
    overlayWorker.onmessage = ({ data }) => data.error ? onError() : stopRecording();
    overlayWorker.postMessage({ screenFrames, cameraFrames, output }, [screenFrames, cameraFrames, output]);
    return overlayTrack;
}

function stopMediaTracks() {
    if (overlayWorker) overlayWorker.terminate();
    overlayWorker = null;
    if (overlayTrack) overlayTrack.stop();
    overlayTrack = null;
    webcamPreview.pause();
    webcamPreview.srcObject = null;
    webcamPreview.hidden = true;
    const streams = [screenStream, micStream, webcamStream, combinedStream];
    streams.forEach(stream => {
        if (stream) {
            stream.getTracks().forEach(track => track.stop());
        }
    });
    screenStream = null;
    micStream = null;
    webcamStream = null;
    combinedStream = null;
}

window.addEventListener('pagehide', stopMediaTracks);

async function finishMp4Recording(record) {
    recordingStatus.textContent = 'Preparing MP4… Keep this tab open until saving finishes.';
    try {
        const blob = await convertToMp4(record.blob, progress => {
            if (!Number.isFinite(progress)) return;
            const percent = Math.max(0, Math.min(99, Math.floor(progress * 100)));
            recordingStatus.textContent = `Preparing MP4… ${percent}%. Keep this tab open until saving finishes.`;
        });
        const thumbnail = await generateThumbnail(blob).catch(() => null);
        await saveRecording(blob, thumbnail, record.type, 'mp4', { id: record.id, optimizedMp4: true });
    } catch (error) {
        error.sourceSaved = true;
        throw error;
    }
}

async function retryMp4Recording(record) {
    if (recording || preparing || saving) return;
    saving = true;
    recordingError.textContent = '';
    updateRecordingButtons();
    try {
        await finishMp4Recording(record);
    } catch (error) {
        console.error('Error finishing MP4:', error);
        recordingError.textContent = 'MP4 conversion could not finish. Your original recording is still saved. You can retry or download the original.';
    } finally {
        saving = false;
        recordingStatus.textContent = '';
        updateRecordingButtons();
    }
}

// Thumbnail generation
async function generateThumbnail(blob) {
    return new Promise((resolve, reject) => {
        const video = document.createElement('video');
        video.autoplay = true;
        video.muted = true;
        const url = URL.createObjectURL(blob);
        const cleanup = () => {
            clearTimeout(timeout);
            video.pause();
            video.removeAttribute('src');
            video.load();
            URL.revokeObjectURL(url);
            video.remove();
        };
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error('Thumbnail generation timed out'));
        }, 5000);
        video.src = url;

        video.addEventListener('loadeddata', () => {
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 180;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            
            canvas.toBlob((thumbnailBlob) => {
                cleanup();
                resolve(thumbnailBlob);
            }, 'image/jpeg', 0.8);
        }, { once: true });

        video.addEventListener('error', () => {
            cleanup();
            reject(new Error('Error generating thumbnail'));
        }, { once: true });
    });
}

// Format a timestamp (epoch ms) as a sortable, filename-safe string,
// e.g. 2026-06-09 14:05:37 -> "2026-06-09_14-05-37"
function formatTimestamp(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
    return `${date}_${time}`;
}

// Database operations
function saveRecording(blob, thumbnail, type, fileExtension, metadata = {}) {
    const transaction = db.transaction(['recordings', 'thumbnails'], 'readwrite');
    const recordingsStore = transaction.objectStore('recordings');
    const thumbnailsStore = transaction.objectStore('thumbnails');

    const recordingId = metadata.id ?? Date.now();
    const recording = {
        id: recordingId,
        blob: blob,
        timestamp: recordingId,
        type: type,
        fileExtension: fileExtension || 'webm',
        pendingMp4: metadata.pendingMp4 === true,
        optimizedMp4: metadata.optimizedMp4 === true
    };

    recordingsStore.put(recording).onsuccess = () => {
        if (thumbnail) {
            thumbnailsStore.put({
                id: recordingId,
                recordingId: recordingId,
                thumbnail: thumbnail
            });
        }
    };
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => {
            loadRecordings();
            resolve(recordingId);
        };
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

async function loadRecordings() {
    const transaction = db.transaction(['recordings', 'thumbnails'], 'readonly');
    const recordings = [];
    const thumbnails = new Map();

    await Promise.all([
        new Promise((resolve, reject) => {
            transaction.objectStore('recordings').openCursor().onsuccess = (event) => {
                const cursor = event.target.result;
                if (cursor) {
                    recordings.push(cursor.value);
                    cursor.continue();
                } else resolve();
            };
        }),
        new Promise((resolve, reject) => {
            transaction.objectStore('thumbnails').openCursor().onsuccess = (event) => {
                const cursor = event.target.result;
                if (cursor) {
                    thumbnails.set(cursor.value.recordingId, URL.createObjectURL(cursor.value.thumbnail));
                    cursor.continue();
                } else resolve();
            };
        })
    ]);

    const recordingsList = document.getElementById('recordings-list');
    recordingsList.innerHTML = '';
    document.getElementById('recordings-empty').hidden = recordings.length > 0;
    document.getElementById('delete-all-btn').hidden = recordings.length === 0;
    
    recordings.sort((a, b) => b.timestamp - a.timestamp)
        .forEach(recording => {
            const thumbnailUrl = thumbnails.get(recording.id) || 
                'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
            appendRecordingItem(recording.id, recording, thumbnailUrl);
        });
}

function appendRecordingItem(recordingId, recording, thumbnailUrl) {
    const listItem = document.createElement('li');
    listItem.className = 'recording-item';

    const thumbnailImg = document.createElement('img');
    thumbnailImg.src = thumbnailUrl;
    thumbnailImg.alt = '';
    listItem.appendChild(thumbnailImg);

    const infoDiv = document.createElement('div');
    infoDiv.className = 'recording-info';
    const formatLabel = recording.pendingMp4 ? 'MP4 conversion pending' : recording.fileExtension?.toUpperCase() || 'WEBM';
    const title = document.createElement('p');
    title.className = 'recording-title';
    title.textContent = modeLabels[recording.type] || recording.type;
    const details = document.createElement('p');
    details.textContent = `${new Date(recording.timestamp).toLocaleString()} · ${formatLabel}`;
    infoDiv.append(title, details);
    listItem.appendChild(infoDiv);

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'recording-actions';

    const playLink = document.createElement('a');
    playLink.textContent = 'Play';
    playLink.href = '#';
    playLink.onclick = (e) => {
        e.preventDefault();
        openVideoPlayer(recording.blob);
    };

    const downloadLink = document.createElement('a');
    downloadLink.textContent = recording.pendingMp4 ? 'Download original' : 'Download';
    downloadLink.href = '#';
    downloadLink.onclick = (e) => {
        e.preventDefault();
        const url = URL.createObjectURL(recording.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `recording_${formatTimestamp(recording.timestamp)}.${recording.fileExtension}`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const deleteLink = document.createElement('a');
    deleteLink.textContent = 'Delete';
    deleteLink.href = '#';
    deleteLink.className = 'delete-link';
    deleteLink.onclick = async (e) => {
        e.preventDefault();
        if (saving) return;
        if (confirm('Are you sure you want to delete this recording?')) {
            await deleteRecording(recordingId);
        }
    };

    if (recording.pendingMp4) {
        const retryLink = document.createElement('a');
        retryLink.textContent = 'Finish MP4';
        retryLink.href = '#';
        retryLink.onclick = (event) => {
            event.preventDefault();
            retryMp4Recording(recording);
        };
        actionsDiv.append(retryLink, downloadLink, deleteLink);
    } else {
        actionsDiv.append(playLink, downloadLink, deleteLink);
        if (recording.type !== 'audio' && recording.fileExtension === 'mp4' && !recording.optimizedMp4) {
            const convertLink = document.createElement('a');
            convertLink.textContent = 'Improve MP4';
            convertLink.href = '#';
            convertLink.title = 'Convert for better player compatibility and seeking. This may take a while.';
            convertLink.onclick = (event) => {
                event.preventDefault();
                retryMp4Recording(recording);
            };
            actionsDiv.append(convertLink);
        }
    }
    listItem.appendChild(actionsDiv);
    document.getElementById('recordings-list').appendChild(listItem);
}

function deleteRecording(recordingId) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['recordings', 'thumbnails'], 'readwrite');
        
        Promise.all([
            transaction.objectStore('recordings').delete(recordingId),
            new Promise(resolve => {
                const thumbnailCursor = transaction.objectStore('thumbnails')
                    .index('recordingId')
                    .openCursor(IDBKeyRange.only(recordingId));
                
                thumbnailCursor.onsuccess = (event) => {
                    const cursor = event.target.result;
                    if (cursor) {
                        cursor.delete();
                        cursor.continue();
                    } else resolve();
                };
            })
        ]).then(() => {
            loadRecordings();
            resolve();
        }).catch(reject);
    });
}

// Video player controls
let currentPlayerUrl = null;

function openVideoPlayer(blob) {
    const videoPlayer = document.getElementById('videoplayer');
    const playerContainer = document.getElementById('playercontainer');

    // Release the URL from any previously played recording.
    if (currentPlayerUrl) {
        URL.revokeObjectURL(currentPlayerUrl);
    }
    currentPlayerUrl = URL.createObjectURL(blob);

    playerContainer.style.display = 'block';
    videoPlayer.controls = true;
    videoPlayer.src = currentPlayerUrl;
    videoPlayer.load(); // force the element to pick up the new source
    videoPlayer.play().catch(() => { /* user can press play manually */ });
}

function closeVideoPlayer() {
    const videoPlayer = document.getElementById('videoplayer');
    const playerContainer = document.getElementById('playercontainer');

    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.load();
    playerContainer.style.display = 'none';

    if (currentPlayerUrl) {
        URL.revokeObjectURL(currentPlayerUrl);
        currentPlayerUrl = null;
    }
}

function deleteAllRecordings() {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['recordings', 'thumbnails'], 'readwrite');
        
        transaction.objectStore('recordings').clear();
        transaction.objectStore('thumbnails').clear();
        
        transaction.oncomplete = () => {
            loadRecordings();
            resolve();
        };
        
        transaction.onerror = (event) => {
            reject(event.target.error);
        };
    });
}
