import { PitchDetector } from 'pitchy';
import { AudioEngine } from './audio-engine';

const canvas = document.getElementById('canvas');
const context = canvas.getContext('2d');
const dropZone = document.getElementById('drop');

const audioEngine = new AudioEngine();
let animationFrameId = null;
let detector = null;
let pitchBuffer = null;

function startPitchLoop() {
  if (animationFrameId !== null) {
    return;
  }

  const renderFrame = () => {
    const analyserNode = audioEngine.getAnalyserNode();
    if (analyserNode && detector && pitchBuffer) {
      analyserNode.getFloatTimeDomainData(pitchBuffer);
      const [pitch, clarity] = detector.findPitch(pitchBuffer, audioEngine.getSampleRate());
      if (pitch < 400 && clarity > 0.95) {
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = 'black';
        context.fillRect(200, Math.round(pitch), 20, 20);
      }
    }
    animationFrameId = window.requestAnimationFrame(renderFrame);
  };

  animationFrameId = window.requestAnimationFrame(renderFrame);
}

async function initMicrophone() {
  const analyserNode = await audioEngine.enableMicrophone();
  detector = PitchDetector.forFloat32Array(analyserNode.fftSize);
  pitchBuffer = new Float32Array(analyserNode.fftSize);
  startPitchLoop();
}

document.getElementById('button').addEventListener('click', () => {
  initMicrophone().catch((err) => {
    console.error('Microphone initialization failed:', err);
  });
});

dropZone.addEventListener('dragenter', (e) => e.preventDefault());
dropZone.addEventListener('dragover', (e) => e.preventDefault());
dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file) {
    return;
  }

  try {
    await initMicrophone().catch(() => {});
    const arrayBuffer = await file.arrayBuffer();
    await audioEngine.loadSong(arrayBuffer);
    await audioEngine.play();
  } catch (err) {
    console.error('Failed to play MIDI file:', err);
  }
});
