// app.js - Pure Web Audio API studio quality voice enhancer & amplifier
let inputFile = null; // Blob or File
let recordedBlob = null;
let processedBlob = null;

// UI elements
const recordBtn = document.getElementById('recordBtn');
const fileInput = document.getElementById('fileInput');
const processBtn = document.getElementById('processBtn');
const downloadBtn = document.getElementById('downloadBtn');
const preview = document.getElementById('preview');
const denoiseToggle = document.getElementById('denoiseToggle');
const normalizeToggle = document.getElementById('normalizeToggle');
const gainSlider = document.getElementById('gainSlider');
const formatSelect = document.getElementById('formatSelect');

// Recording via MediaRecorder
let mediaRecorder = null;
recordBtn.addEventListener('click', async () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    recordBtn.textContent = 'Record from Mic';
    return;
  }
  try {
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
  } catch (err) {
    alert('Failed to access microphone: ' + err.message);
  }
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

// Smooth Noise Gate implementation (runs directly on decoded Float32Array channel data)
function applyNoiseGate(audioBuffer, thresholdDb = -45, attackTime = 0.01, releaseTime = 0.1) {
  const sampleRate = audioBuffer.sampleRate;
  const threshold = Math.pow(10, thresholdDb / 20);
  const attackCoef = Math.exp(-1.0 / (sampleRate * attackTime));
  const releaseCoef = Math.exp(-1.0 / (sampleRate * releaseTime));

  for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
    const data = audioBuffer.getChannelData(channel);
    let envelope = 0;

    for (let i = 0; i < data.length; i++) {
      const input = Math.abs(data[i]);
      if (input > envelope) {
        envelope = attackCoef * envelope + (1 - attackCoef) * input;
      } else {
        envelope = releaseCoef * envelope + (1 - releaseCoef) * input;
      }

      if (envelope < threshold) {
        const targetGain = 0.02; // reduce noise by 98%
        const gain = targetGain + (1 - targetGain) * (envelope / threshold);
        data[i] *= gain;
      }
    }
  }
}

// Peak Normalization (scales the signal up so the highest peak sits at -0.18dB / 98% scale)
function normalizeBuffer(audioBuffer) {
  let maxVal = 0;
  for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
    const data = audioBuffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      const val = Math.abs(data[i]);
      if (val > maxVal) {
        maxVal = val;
      }
    }
  }

  if (maxVal > 0 && maxVal < 0.98) {
    const ratio = 0.98 / maxVal;
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
      const data = audioBuffer.getChannelData(channel);
      for (let i = 0; i < data.length; i++) {
        data[i] *= ratio;
      }
    }
  }
}

// Convert AudioBuffer to 16-bit Stereo/Mono WAV
function bufferToWav(buffer) {
  const numOfChan = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1; // 1 = raw PCM
  const bitDepth = 16;
  
  const resultLength = buffer.length * numOfChan * 2 + 44;
  const bufferArr = new ArrayBuffer(resultLength);
  const view = new DataView(bufferArr);
  
  let pos = 0;

  // write WAV headers
  writeString('RIFF');
  view.setUint32(pos, resultLength - 8, true); pos += 4;
  writeString('WAVE');
  
  writeString('fmt ');
  view.setUint32(pos, 16, true); pos += 4;
  view.setUint16(pos, format, true); pos += 2;
  view.setUint16(pos, numOfChan, true); pos += 2;
  view.setUint32(pos, sampleRate, true); pos += 4;
  view.setUint32(pos, sampleRate * numOfChan * (bitDepth / 8), true); pos += 4;
  view.setUint16(pos, numOfChan * (bitDepth / 8), true); pos += 2;
  view.setUint16(pos, bitDepth, true); pos += 2;
  
  writeString('data');
  view.setUint32(pos, resultLength - pos - 4, true); pos += 4;

  // write interleaved audio data
  const channels = [];
  for (let i = 0; i < numOfChan; i++) {
    channels.push(buffer.getChannelData(i));
  }

  let offset = 0;
  while (pos < resultLength) {
    for (let i = 0; i < numOfChan; i++) {
      let sample = channels[i][offset];
      sample = Math.max(-1, Math.min(1, sample)); // clamp
      sample = sample < 0 ? sample * 0x8000 : sample * 0x7FFF; // 16-bit scale
      view.setInt16(pos, sample, true);
      pos += 2;
    }
    offset++;
  }

  return new Blob([bufferArr], { type: 'audio/wav' });

  function writeString(str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(pos + i, str.charCodeAt(i));
    }
    pos += str.length;
  }
}

async function processAudio() {
  if (!inputFile) {
    alert('Please record audio or select a file first.');
    return;
  }

  processBtn.disabled = true;
  processBtn.textContent = 'Processing...';

  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const arrayBuffer = await inputFile.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

    // 1. Apply noise gate if enabled
    if (denoiseToggle.checked) {
      applyNoiseGate(audioBuffer, -45, 0.01, 0.1);
    }

    // 2. Auto Loudness Normalization to scale quiet voice
    if (normalizeToggle.checked) {
      normalizeBuffer(audioBuffer);
    }

    // Set up OfflineAudioContext for filtering, gain, and limiting
    const offlineCtx = new OfflineAudioContext(
      audioBuffer.numberOfChannels,
      audioBuffer.length,
      audioBuffer.sampleRate
    );

    const source = offlineCtx.createBufferSource();
    source.buffer = audioBuffer;

    // Filter 1: Highpass Filter at 80Hz (cuts low-end rumble & plosives)
    const highpass = offlineCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 80;

    // Filter 2: Peaking EQ at 150Hz (+2.0dB for warmth)
    const warmthEq = offlineCtx.createBiquadFilter();
    warmthEq.type = 'peaking';
    warmthEq.frequency.value = 150;
    warmthEq.Q.value = 1.0;
    warmthEq.gain.value = 2.0;

    // Filter 3: Peaking EQ at 3000Hz (+2.5dB for clarity/presence)
    const clarityEq = offlineCtx.createBiquadFilter();
    clarityEq.type = 'peaking';
    clarityEq.frequency.value = 3000;
    clarityEq.Q.value = 1.0;
    clarityEq.gain.value = 2.5;

    // Filter 4: High Shelf EQ at 8000Hz (+3.0dB for air/brilliance)
    const airEq = offlineCtx.createBiquadFilter();
    airEq.type = 'highshelf';
    airEq.frequency.value = 8000;
    airEq.gain.value = 3.0;

    // 3. Dynamic Compressor (smooths dynamic peaks)
    const compressor = offlineCtx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 15;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.1;

    // 4. Studio Amplifier stage
    const gainNode = offlineCtx.createGain();
    const boostDb = parseFloat(gainSlider.value);
    gainNode.gain.value = Math.pow(10, boostDb / 20); // convert dB to linear gain

    // 5. Industry-grade Brickwall Limiter to avoid distortion at high gain levels
    const limiter = offlineCtx.createDynamicsCompressor();
    limiter.threshold.value = -0.5; // keep absolute peaks at -0.5dB to prevent digital clipping
    limiter.knee.value = 0; // hard limiting knee
    limiter.ratio.value = 20; // 20:1 ratio acts as a brickwall
    limiter.attack.value = 0.001; // fast 1ms attack
    limiter.release.value = 0.05; // 50ms release

    // Connect node chain
    source.connect(highpass);
    highpass.connect(warmthEq);
    warmthEq.connect(clarityEq);
    clarityEq.connect(airEq);
    airEq.connect(compressor);
    compressor.connect(gainNode);
    gainNode.connect(limiter);
    limiter.connect(offlineCtx.destination);

    // Run processing
    source.start(0);
    const renderedBuffer = await offlineCtx.startRendering();

    // Export to WAV format (gold standard lossless)
    processedBlob = bufferToWav(renderedBuffer);

    // Update player preview
    preview.src = URL.createObjectURL(processedBlob);
    downloadBtn.disabled = false;
    processBtn.textContent = 'Process & Master';
    processBtn.disabled = false;
  } catch (err) {
    alert('Error processing audio: ' + err.message);
    processBtn.textContent = 'Process & Master';
    processBtn.disabled = false;
  }
}

processBtn.addEventListener('click', processAudio);

downloadBtn.addEventListener('click', () => {
  if (processedBlob) {
    const url = URL.createObjectURL(processedBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'studio_enhanced.wav';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
});
