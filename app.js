// app.js - Handles recording, file input, and processing with ffmpeg.wasm
// Assumes ffmpeg.min.js is loaded globally as FFmpeg
const { createFFmpeg, fetchFile } = FFmpeg;
const ffmpeg = createFFmpeg({ log: true });

let inputFile = null; // Blob or File
let recordedBlob = null;

// UI elements
const recordBtn = document.getElementById('recordBtn');
const fileInput = document.getElementById('fileInput');
const processBtn = document.getElementById('processBtn');
const downloadBtn = document.getElementById('downloadBtn');
const preview = document.getElementById('preview');
const denoiseToggle = document.getElementById('denoiseToggle');
const formatSelect = document.getElementById('formatSelect');

// Recording via MediaRecorder
let mediaRecorder = null;
recordBtn.addEventListener('click', async () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    // Stop recording
    mediaRecorder.stop();
    recordBtn.textContent = 'Record from Mic';
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  mediaRecorder = new MediaRecorder(stream);
  const chunks = [];
  mediaRecorder.ondataavailable = e => chunks.push(e.data);
  mediaRecorder.onstop = () => {
    recordedBlob = new Blob(chunks, { type: 'audio/webm' });
    inputFile = recordedBlob;
    preview.src = URL.createObjectURL(recordedBlob);
    downloadBtn.disabled = true;
  };
  mediaRecorder.start();
  recordBtn.textContent = 'Stop Recording';
});

// File input handling
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (file) {
    inputFile = file;
    preview.src = URL.createObjectURL(file);
    downloadBtn.disabled = true;
  }
});

async function processAudio() {
  if (!inputFile) {
    alert('Please record audio or select a file first.');
    return;
  }
  if (!ffmpeg.isLoaded()) {
    await ffmpeg.load();
  }
  // Convert input to wav (ffmpeg can accept many formats)
  const data = await fetchFile(inputFile);
  ffmpeg.FS('writeFile', 'input.wav', data);

  const args = ['-i', 'input.wav'];
  // optional denoise
  if (denoiseToggle.checked) {
    args.push('-af', 'afftdn');
  }
  // loudness normalization for studio feel
  args.push('-af', 'loudnorm');
  const outExt = formatSelect.value;
  const outFile = `output.${outExt}`;
  args.push(outFile);

  await ffmpeg.run(...args);
  const outData = ffmpeg.FS('readFile', outFile);
  const mime = outExt === 'wav' ? 'audio/wav' : outExt === 'mp3' ? 'audio/mpeg' : 'audio/aac';
  const blob = new Blob([outData.buffer], { type: mime });
  preview.src = URL.createObjectURL(blob);
  downloadBtn.disabled = false;
  downloadBtn.onclick = () => saveAs(blob, `studio_enhanced.${outExt}`);
}

processBtn.addEventListener('click', processAudio);
