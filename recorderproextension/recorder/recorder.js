// Recording state variables
let recording = false;
let preparing = false;
let saving = false;
let mediaRecorder;
let recordedChunks = [];
let timerElement = document.getElementById('timer');
let downloadBtn = document.getElementById('download-btn');
let timerInterval;
const recordingButtons = [
    { mode: 'screen', id: 'record-btn', label: 'Screen Recording' },
    { mode: 'audio', id: 'soundrecord-btn', label: 'Sound Recording' },
    { mode: 'webcam', id: 'webcamrecord-btn', label: 'Screen + Webcam Recording' }
];
const webcamPreview = document.getElementById('webcam-preview');
const recordingError = document.getElementById('recording-error');

// Stream references
let screenStream = null;
let micStream = null;
let combinedStream = null;
let webcamStream = null;
let overlayWorker = null;
let overlayTrack = null;
let recordMode = 'screen'; // 'screen', 'audio', or 'webcam'

// Initialize IndexedDB
let db;
const request = indexedDB.open('ScreenRecorderDB', 4);

request.onerror = (event) => {
    console.error('IndexedDB error:', event.target.errorCode);
};

// Check if user has seen welcome modal
let hasSeenWelcome = localStorage.getItem('hasSeenWelcome');
const firstModal = document.getElementById('firstmodal');

if (hasSeenWelcome!='true') {
    firstModal.style.display = 'block';
    

    document.querySelector('#spay').addEventListener('click', () => {
        firstModal.style.display = 'none';
        localStorage.setItem('hasSeenWelcome', 'true');
    });

} else {
    firstModal.style.display = 'none';
}

function checkNumberofTrials(){
    let trialcount = localStorage.getItem('trialcount');
    if(trialcount==null){
        localStorage.setItem('trialcount', '1');
    }else{
        localStorage.setItem('trialcount', parseInt(trialcount)+1);
    }
    return trialcount;
}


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
    window.open('https://lessontime.ai/recorderpro', '_blank', 'noopener,noreferrer');
});

recordingButtons.forEach(({ mode, id }) => {
    document.getElementById(id).addEventListener('click', () => startRecording(mode));
});

function updateRecordingButtons() {
    recordingButtons.forEach(({ mode, id, label }) => {
        const button = document.getElementById(id);
        const active = mode === recordMode;
        button.disabled = preparing || saving || (recording && !active);
        button.classList.toggle('recording', recording && active);
        button.textContent = active && preparing ? 'Starting…'
            : active && saving ? 'Saving…'
            : active && recording ? 'Stop Recording' : label;
    });
}

// Wire up listeners that depend on the DOM being ready.
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('playerclose')?.addEventListener('click', closeVideoPlayer);

    document.getElementById('delete-all-btn')?.addEventListener('click', async () => {
        if (confirm('Are you sure you want to delete ALL recordings? This action cannot be undone!')) {
            await deleteAllRecordings();
        }
    });
});

// Recording functions

// Choose a video container/codec that is both recordable and reliably
// playable in the browser, preferring real MP4, then native WebM codecs.
function pickVideoFormat() {
    const candidates = [
        { mimeType: 'video/mp4;codecs=avc1', fileExtension: 'mp4' },
        { mimeType: 'video/mp4', fileExtension: 'mp4' },
        { mimeType: 'video/webm;codecs=vp9', fileExtension: 'webm' },
        { mimeType: 'video/webm;codecs=vp8', fileExtension: 'webm' },
        { mimeType: 'video/webm', fileExtension: 'webm' },
    ];
    return candidates.find(c => MediaRecorder.isTypeSupported(c.mimeType))
        ?? { mimeType: 'video/webm', fileExtension: 'webm' };
}

async function startRecording(mode = 'screen') {
    if (preparing || saving) return;
    if (recording) {
        stopRecording();
        return;
    }

    let trialcount = checkNumberofTrials();
    if(trialcount>3 && hasSeenWelcome==null){
        alert('You have reached the maximum number of trials. Please upgrade to Pro to continue recording.');
        return;
    }
    recordMode = mode;
    recording = true;
    preparing = true;
    updateRecordingButtons();
    recordingError.textContent = '';
    downloadBtn.style.display = 'none';
    recordedChunks = [];
    mediaRecorder = null;

    try {
        // Keep the existing microphone-first flow for screen and audio modes.
        // Webcam mode opens the screen picker directly from the button click.
        if (mode !== 'webcam') {
            micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }

        let videoBitsPerSecond;
        if (mode !== 'audio') {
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

            // Size the bitrate to the actual capture resolution. A flat 2 Mbps
            // starves a 4K stream and causes flicker; ~0.12 bits/pixel/frame
            // keeps the encoder fed across resolutions.
            const { width = 1920, height = 1080, frameRate = 30 } = videoTrack.getSettings();
            videoBitsPerSecond = Math.min(Math.round(width * height * frameRate * 0.12), 40000000);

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
                webcamPreview.srcObject = webcamStream;
                webcamPreview.hidden = false;
                webcamPreview.play().catch(() => {});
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

        // Pick the best codec the browser can both RECORD and PLAY BACK.
        // Note: Chrome can record "video/webm;codecs=h264" but cannot decode
        // it, which produces files with audio but a black picture — so it is
        // deliberately excluded here.
        const { mimeType, fileExtension } = mode !== 'audio'
            ? pickVideoFormat()
            : { mimeType: 'audio/webm', fileExtension: 'webm' };

        const options = { mimeType };
        if (videoBitsPerSecond) {
            options.videoBitsPerSecond = videoBitsPerSecond;
        }

        mediaRecorder = new MediaRecorder(combinedStream, options);

        mediaRecorder.ondataavailable = (event) => {
            if (event.data.size > 0) {
                recordedChunks.push(event.data);
            }
        };

        mediaRecorder.onstop = async () => {
            recording = false;
            saving = true;
            stopTimer();
            stopMediaTracks();
            updateRecordingButtons();
            try {
                const blob = new Blob(recordedChunks, { type: mimeType });
                // A missing thumbnail must not discard an otherwise valid recording.
                const thumbnail = mode !== 'audio' ? await generateThumbnail(blob).catch(() => null) : null;
                if (blob.size > 0) await saveRecording(blob, thumbnail, mode, fileExtension);
                recordedChunks = [];
            } catch (error) {
                console.error('Error processing recording:', error);
                recordingError.textContent = 'The recording could not be saved. Please try again.';
            } finally {
                saving = false;
                updateRecordingButtons();
            }
        };

        mediaRecorder.onerror = (event) => {
            console.error('Recording error:', event.error);
            stopRecording();
            recordingError.textContent = 'Recording stopped because of an error. Any captured footage will be saved.';
        };
        mediaRecorder.start(1000);
        startTimer();
    } catch (err) {
        console.error('Error accessing media devices:', err);
        stopRecording();
        recordingError.textContent = mode === 'webcam'
            ? 'Could not start webcam recording. Allow screen, camera and microphone access, and try again.'
            : 'Could not start recording. Allow the requested access and try again.';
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

// Thumbnail generation
async function generateThumbnail(blob) {
    return new Promise((resolve, reject) => {
        const video = document.createElement('video');
        video.autoplay = true;
        video.muted = true;
        const url = URL.createObjectURL(blob);
        video.src = url;

        video.addEventListener('loadeddata', () => {
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 180;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            
            canvas.toBlob((thumbnailBlob) => {
                URL.revokeObjectURL(url);
                video.remove();
                resolve(thumbnailBlob);
            }, 'image/jpeg', 0.8);
        });

        video.addEventListener('error', () => {
            URL.revokeObjectURL(url);
            video.remove();
            reject(new Error('Error generating thumbnail'));
        });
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
function saveRecording(blob, thumbnail, type, fileExtension) {
    const transaction = db.transaction(['recordings', 'thumbnails'], 'readwrite');
    const recordingsStore = transaction.objectStore('recordings');
    const thumbnailsStore = transaction.objectStore('thumbnails');

    const recordingId = Date.now();
    const recording = {
        id: recordingId,
        blob: blob,
        timestamp: recordingId,
        type: type,
        fileExtension: fileExtension || 'webm' // Default to webm if not provided
    };

    recordingsStore.put(recording).onsuccess = () => {
        if (thumbnail) {
            thumbnailsStore.put({
                id: recordingId,
                recordingId: recordingId,
                thumbnail: thumbnail
            });
        }
        loadRecordings();
    };
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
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
    listItem.appendChild(thumbnailImg);

    const infoDiv = document.createElement('div');
    infoDiv.className = 'recording-info';
    infoDiv.innerHTML = `<p>Recorded on: ${new Date(recording.timestamp).toLocaleString()} (${recording.type} - ${recording.fileExtension?.toUpperCase() || 'WEBM'})</p>`;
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
    downloadLink.textContent = 'Download';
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
        if (confirm('Are you sure you want to delete this recording?')) {
            await deleteRecording(recordingId);
        }
    };

    actionsDiv.append(playLink, downloadLink, deleteLink);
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
