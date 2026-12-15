import { AudioEngine } from './audio-engine';
import { LyricsView } from './lyrics-view';
import { PianoRollVisualizer } from './visualizer';

const canvas = document.getElementById('canvas');
const dropZone = document.getElementById('drop');
const lyricsContainer = document.getElementById('lyrics');

const audioEngine = new AudioEngine();
const lyricsView = new LyricsView(lyricsContainer);

const visualizer = new PianoRollVisualizer(canvas, {
  getTimeSec: () => audioEngine.getCurrentTimeSec(),
  isPlaying: () => audioEngine.isPlaying(),
  onFrame: (timeSec) => {
    lyricsView.update(timeSec);
  },
});
visualizer.start();

async function initMicrophone() {
  const analyserNode = await audioEngine.enableMicrophone();
  visualizer.setAnalyser(analyserNode, audioEngine.getSampleRate());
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
    const { song, vocalTrack } = await audioEngine.loadSong(arrayBuffer);
    lyricsView.setLyrics(song.lyrics);
    if (vocalTrack) {
      visualizer.setVocalNotes(vocalTrack.notes, vocalTrack.minNote, vocalTrack.maxNote);
    } else {
      visualizer.setVocalNotes([]);
    }
    await audioEngine.play();
  } catch (err) {
    console.error('Failed to play MIDI file:', err);
  }
});
