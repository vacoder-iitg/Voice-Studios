// app.js - Pure Web Audio API studio quality voice enhancer, amplifier & spectral noise canceler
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
const denoiseSlider = document.getElementById('denoiseSlider');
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

// Cooley-Tukey Radix-2 FFT Implementation
class FFT {
  constructor(n) {
    this.n = n;
    this.m = Math.log2(n);
    this.reverseTable = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let j = 0; j < this.m; j++) {
        r = (r << 1) | ((i >> j) & 1);
      }
      this.reverseTable[i] = r;
    }
    this.cosTable = new Float32Array(n / 2);
    this.sinTable = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      const angle = (2 * Math.PI * i) / n;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
  }

  forward(real, imag) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const r = this.reverseTable[i];
      if (i < r) {
        let temp = real[i];
        real[i] = real[r];
        real[r] = temp;
        temp = imag[i];
        imag[i] = imag[r];
        imag[r] = temp;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const halfSize = size >> 1;
      const tabStep = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < halfSize; j++) {
          const k = i + j;
          const l = k + halfSize;
          const tIdx = j * tabStep;
          const wr = this.cosTable[tIdx];
          const wi = -this.sinTable[tIdx];
          const tr = real[l] * wr - imag[l] * wi;
          const ti = real[l] * wi + imag[l] * wr;
          real[l] = real[k] - tr;
          imag[l] = imag[k] - ti;
          real[k] += tr;
          imag[k] += ti;
        }
      }
    }
  }

  inverse(real, imag) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      imag[i] = -imag[i];
    }
    this.forward(real, imag);
    for (let i = 0; i < n; i++) {
      real[i] /= n;
      imag[i] = -imag[i] / n;
    }
  }
}

// Spectral Subtraction Noise Cancellation Algorithm
function applySpectralDenoise(audioBuffer, denoiseLevel = 0.65) {
  const N = 1024;
  const H = 256;
  const fft = new FFT(N);
  
  // Hanning window
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
  }
  
  const alpha = denoiseLevel * 4.0; // subtraction factor multiplier
  const beta = 0.03; // spectral floor factor
  
  for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
    const input = audioBuffer.getChannelData(channel);
    
    // Estimate noise magnitude from first 10 frames (~230ms of silence)
    const noiseFrames = 10;
    const noiseMagnitude = new Float32Array(N / 2 + 1);
    
    for (let f = 0; f < noiseFrames; f++) {
      const start = f * H;
      if (start + N > input.length) break;
      const real = new Float32Array(N);
      const imag = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        real[i] = input[start + i] * win[i];
      }
      fft.forward(real, imag);
      for (let k = 0; k <= N / 2; k++) {
        const mag = Math.sqrt(real[k] * real[k] + imag[k] * imag[k]);
        noiseMagnitude[k] += mag / noiseFrames;
      }
    }
    
    // Overlap-add processing block
    const totalSamples = input.length;
    const padInput = new Float32Array(totalSamples + N);
    padInput.set(input);
    const padOutput = new Float32Array(totalSamples + N);
    
    for (let offset = 0; offset + N <= padInput.length; offset += H) {
      const real = new Float32Array(N);
      const imag = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        real[i] = padInput[offset + i] * win[i];
      }
      
      fft.forward(real, imag);
      
      // Perform spectral subtraction
      for (let k = 0; k <= N / 2; k++) {
        const mag = Math.sqrt(real[k] * real[k] + imag[k] * imag[k]);
        const phase = Math.atan2(imag[k], real[k]);
        
        let newMag = mag - alpha * noiseMagnitude[k];
        newMag = Math.max(newMag, beta * mag); // Apply spectral floor
        
        const r = newMag * Math.cos(phase);
        const img = newMag * Math.sin(phase);
        
        real[k] = r;
        imag[k] = img;
        
        if (k > 0 && k < N / 2) {
          real[N - k] = r;
          imag[N - k] = -img; // complex conjugate symmetry
        }
      }
      
      fft.inverse(real, imag);
      
      // Overlap-add into output
      for (let i = 0; i < N; i++) {
        padOutput[offset + i] += real[i] * win[i];
      }
    }
    
    // Scale output by window overlap factor (75% overlap Hanning sums to 1.5)
    for (let i = 0; i < input.length; i++) {
      input[i] = padOutput[i] / 1.5;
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

    // 1. Apply high-fidelity spectral denoise if enabled
    if (denoiseToggle.checked) {
      const level = parseFloat(denoiseSlider.value) / 100;
      applySpectralDenoise(audioBuffer, level);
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
