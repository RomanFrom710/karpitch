import instrumentNames from './instruments';
import { AudioEngine } from './audio-engine';
import { LyricsView } from './lyrics-view';
import { PianoRollVisualizer } from './visualizer';

const dropZone = document.getElementById('drop');
const fileInput = document.getElementById('file-input');
const songTitleEl = document.getElementById('song-title');
const loadStatusEl = document.getElementById('load-status');
const progressTrack = document.getElementById('progress-track');
const progressFill = document.getElementById('progress-fill');

const errorBanner = document.getElementById('error-banner');
const errorMessageEl = document.getElementById('error-message');
const errorDismissBtn = document.getElementById('error-dismiss');

const micBadge = document.getElementById('mic-badge');
const pitchBadge = document.getElementById('pitch-badge');
const accuracyBadge = document.getElementById('accuracy-badge');

const playPauseBtn = document.getElementById('play-pause-btn');
const stopBtn = document.getElementById('stop-btn');
const micBtn = document.getElementById('mic-btn');
const seekBar = document.getElementById('seek-bar');
const timeDisplay = document.getElementById('time-display');
const vocalTrackSelect = document.getElementById('vocal-track');
const muteVocalCheckbox = document.getElementById('mute-vocal');

const canvas = document.getElementById('canvas');
const lyricsContainer = document.getElementById('lyrics');

let currentSong = null;
let isLoadingSong = false;
let isSeeking = false;
let lastFormattedTime = '';

function formatTime(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const minutes = String(Math.floor(safe / 60)).padStart(2, '0');
  const seconds = String(safe % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function showError(message) {
  errorMessageEl.textContent = message;
  errorBanner.hidden = false;
}

function clearError() {
  errorBanner.hidden = true;
  errorMessageEl.textContent = '';
}

function updateTransportUi() {
  const ready = Boolean(currentSong) && !isLoadingSong;
  playPauseBtn.disabled = !ready;
  stopBtn.disabled = !ready;
  seekBar.disabled = !ready;
  vocalTrackSelect.disabled = !ready;
  muteVocalCheckbox.disabled = !ready;
  playPauseBtn.textContent = audioEngine.isPlaying() ? 'Pause' : 'Play';
}

function updateTimeUi(currentSec) {
  const durationSec = currentSong ? currentSong.durationSec : 0;
  if (!isSeeking) {
    seekBar.max = durationSec > 0 ? String(durationSec) : '100';
    seekBar.value = String(Math.min(currentSec, durationSec));
  }
  const formatted = `${formatTime(currentSec)} / ${formatTime(durationSec)}`;
  if (formatted !== lastFormattedTime) {
    lastFormattedTime = formatted;
    timeDisplay.textContent = formatted;
  }
}

function formatInstrumentLabel(programNumber) {
  const raw = instrumentNames[programNumber] || instrumentNames[0];
  return raw.replace(/_/g, ' ');
}

function populateVocalTrackSelect(song, defaultVocalTrack) {
  vocalTrackSelect.innerHTML = '';

  const noneOption = document.createElement('option');
  noneOption.value = '';
  noneOption.textContent = 'None (Free sing)';
  vocalTrackSelect.appendChild(noneOption);

  const playableTracks = song.tracks.filter((track) => track.noteCount > 0 && !track.isPercussion);
  for (const track of playableTracks) {
    const option = document.createElement('option');
    option.value = String(track.index);

    const firstProgram = track.programs.length > 0 ? track.programs[0].program : 0;
    const instrumentLabel = formatInstrumentLabel(firstProgram);
    const trackLabel = track.name ? track.name : instrumentLabel;
    option.textContent = `Track ${track.index}: ${trackLabel} (${track.noteCount} notes)`;
    vocalTrackSelect.appendChild(option);
  }

  vocalTrackSelect.value = defaultVocalTrack ? String(defaultVocalTrack.index) : '';
}

function applySelectedVocalTrack() {
  if (!currentSong) {
    visualizer.setVocalNotes([]);
    return;
  }

  const selectedValue = vocalTrackSelect.value;
  if (!selectedValue) {
    audioEngine.setVocalTrack(null);
    visualizer.setVocalNotes([]);
    return;
  }

  const trackIndex = Number(selectedValue);
  const track = currentSong.tracks.find((item) => item.index === trackIndex);
  audioEngine.setVocalTrack(track ? track.index : null);

  if (track) {
    visualizer.setVocalNotes(track.notes, track.minNote, track.maxNote);
  } else {
    visualizer.setVocalNotes([]);
  }
}

const lyricsView = new LyricsView(lyricsContainer);

const audioEngine = new AudioEngine({
  onEnded: () => {
    updateTransportUi();
    updateTimeUi(currentSong ? currentSong.durationSec : 0);
  },
});

const visualizer = new PianoRollVisualizer(canvas, {
  getTimeSec: () => audioEngine.getCurrentTimeSec(),
  isPlaying: () => audioEngine.isPlaying(),
  onFrame: (timeSec) => {
    lyricsView.update(timeSec);
    if (currentSong) {
      updateTimeUi(timeSec);
    }
  },
  onPitchUpdate: ({ hz, noteName, accuracyPercent }) => {
    pitchBadge.textContent = hz ? `Pitch: ${noteName} (${Math.round(hz)} Hz)` : 'Pitch: —';
    accuracyBadge.textContent =
      accuracyPercent !== null ? `Accuracy: ${accuracyPercent}%` : 'Accuracy: —';
  },
});
visualizer.start();

async function toggleMicrophone() {
  clearError();
  if (audioEngine.isMicrophoneEnabled()) {
    audioEngine.disableMicrophone();
    visualizer.setAnalyser(null, 44100);
    visualizer.resetHistory();
    micBtn.textContent = 'Enable Mic';
    micBadge.textContent = 'Mic: Off';
    micBadge.classList.add('badge-muted');
    micBadge.classList.remove('badge-active');
    return;
  }

  try {
    const analyserNode = await audioEngine.enableMicrophone();
    visualizer.setAnalyser(analyserNode, audioEngine.getSampleRate());
    micBtn.textContent = 'Mute Mic';
    micBadge.textContent = 'Mic: Listening';
    micBadge.classList.remove('badge-muted');
    micBadge.classList.add('badge-active');
  } catch (err) {
    showError(err?.message || 'Microphone access was denied or is unavailable.');
  }
}

async function handleFileSelection(file) {
  if (!file) {
    return;
  }

  clearError();
  isLoadingSong = true;
  currentSong = null;
  updateTransportUi();

  songTitleEl.textContent = file.name;
  loadStatusEl.textContent = 'Parsing MIDI file...';
  progressTrack.hidden = false;
  progressFill.style.width = '0%';

  try {
    const arrayBuffer = await file.arrayBuffer();
    const { song, vocalTrack } = await audioEngine.loadSong(arrayBuffer, {
      onLoadProgress: (loaded, total) => {
        if (total === 0) {
          progressFill.style.width = '100%';
          loadStatusEl.textContent = 'Ready';
          return;
        }
        const pct = Math.round((loaded / total) * 100);
        progressFill.style.width = `${pct}%`;
        loadStatusEl.textContent = `Loading instruments... ${loaded}/${total}`;
      },
    });

    currentSong = song;
    const titleFromMeta = song.lyrics.metadata.titles[0];
    songTitleEl.textContent = titleFromMeta || file.name;
    loadStatusEl.textContent = `Ready — ${song.tracks.length} tracks, ${formatTime(song.durationSec)}`;

    lyricsView.setLyrics(song.lyrics);
    populateVocalTrackSelect(song, vocalTrack);
    applySelectedVocalTrack();
    updateTimeUi(0);
  } catch (err) {
    currentSong = null;
    lyricsView.renderPlaceholder('Drop a .kar or .mid file to view lyrics');
    visualizer.setVocalNotes([]);
    songTitleEl.textContent = 'No file loaded';
    loadStatusEl.textContent = 'Drop a .kar or .mid file here, or choose one from your device';
    showError(err?.message || 'Failed to load MIDI/KAR file.');
  } finally {
    isLoadingSong = false;
    progressTrack.hidden = true;
    updateTransportUi();
  }
}

errorDismissBtn.addEventListener('click', clearError);
micBtn.addEventListener('click', toggleMicrophone);

playPauseBtn.addEventListener('click', async () => {
  if (!currentSong) {
    return;
  }
  clearError();
  try {
    if (audioEngine.isPlaying()) {
      audioEngine.pause();
    } else {
      await audioEngine.play();
    }
    updateTransportUi();
  } catch (err) {
    showError(err?.message || 'Playback failed.');
  }
});

stopBtn.addEventListener('click', () => {
  audioEngine.stop();
  visualizer.resetHistory();
  lyricsView.update(0);
  updateTimeUi(0);
  updateTransportUi();
});

vocalTrackSelect.addEventListener('change', () => {
  applySelectedVocalTrack();
});

muteVocalCheckbox.addEventListener('change', () => {
  audioEngine.setVocalMuted(muteVocalCheckbox.checked);
});

seekBar.addEventListener('input', () => {
  isSeeking = true;
  const targetSec = Number(seekBar.value);
  updateTimeUi(targetSec);
});

seekBar.addEventListener('change', () => {
  const targetSec = Number(seekBar.value);
  isSeeking = false;
  audioEngine.seekToSeconds(targetSec);
  visualizer.resetHistory();
  lyricsView.update(audioEngine.getCurrentTimeSec());
  updateTimeUi(audioEngine.getCurrentTimeSec());
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  handleFileSelection(file);
  fileInput.value = '';
});

dropZone.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-active');
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-active');
});

dropZone.addEventListener('dragleave', (e) => {
  if (!dropZone.contains(e.relatedTarget)) {
    dropZone.classList.remove('drag-active');
  }
});

dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-active');
  const file = e.dataTransfer?.files?.[0];
  handleFileSelection(file);
});

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') {
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') {
    return;
  }
  if (!currentSong || isLoadingSong) {
    return;
  }
  e.preventDefault();
  playPauseBtn.click();
});

updateTransportUi();
updateTimeUi(0);
