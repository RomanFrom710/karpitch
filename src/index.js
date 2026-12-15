import instrumentNames from './instruments';
import { AudioEngine } from './audio-engine';
import { LyricsView } from './lyrics-view';
import { PianoRollVisualizer } from './visualizer';
import {
  MIN_TRANSPOSE_SEMITONES,
  MAX_TRANSPOSE_SEMITONES,
  clampTranspose,
  formatTranspose,
  getIntervalLabel,
} from './pitch-utils';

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
const micBadgeWrapper = micBadge.parentElement;
const micLevelFill = document.getElementById('mic-level-fill');
const pitchBadge = document.getElementById('pitch-badge');
const accuracyBadge = document.getElementById('accuracy-badge');

const playPauseBtn = document.getElementById('play-pause-btn');
const stopBtn = document.getElementById('stop-btn');
const micBtn = document.getElementById('mic-btn');
const micDeviceSelect = document.getElementById('mic-device');
const seekBar = document.getElementById('seek-bar');
const timeDisplay = document.getElementById('time-display');
const vocalTrackSelect = document.getElementById('vocal-track');
const muteVocalCheckbox = document.getElementById('mute-vocal');
const transposeButtons = Array.from(document.querySelectorAll('[data-transpose-delta]'));
const transposeResetBtn = document.getElementById('transpose-reset');
const transposeSelect = document.getElementById('transpose-select');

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

function updateTransposeUi() {
  const ready = Boolean(currentSong) && !isLoadingSong;
  const current = audioEngine.getTranspose();

  transposeResetBtn.textContent = formatTranspose(current);
  transposeResetBtn.classList.toggle('is-transposed', current !== 0);
  transposeResetBtn.disabled = !ready || current === 0;
  transposeSelect.value = String(current);
  transposeSelect.disabled = !ready;

  for (const btn of transposeButtons) {
    const delta = Number(btn.dataset.transposeDelta);
    const atMinLimit = delta < 0 && current <= MIN_TRANSPOSE_SEMITONES;
    const atMaxLimit = delta > 0 && current >= MAX_TRANSPOSE_SEMITONES;
    btn.disabled = !ready || atMinLimit || atMaxLimit;
  }
}

function updateTransportUi() {
  const ready = Boolean(currentSong) && !isLoadingSong;
  playPauseBtn.disabled = !ready;
  stopBtn.disabled = !ready;
  seekBar.disabled = !ready;
  vocalTrackSelect.disabled = !ready;
  muteVocalCheckbox.disabled = !ready;
  playPauseBtn.textContent = audioEngine.isPlaying() ? 'Pause' : 'Play';
  updateTransposeUi();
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

function populateTransposeSelect() {
  transposeSelect.innerHTML = '';
  for (let semitones = MAX_TRANSPOSE_SEMITONES; semitones >= MIN_TRANSPOSE_SEMITONES; semitones -= 1) {
    const opt = document.createElement('option');
    opt.value = String(semitones);
    opt.textContent = getIntervalLabel(semitones);
    transposeSelect.appendChild(opt);
  }
  transposeSelect.value = '0';
}

function setTransposition(semitones) {
  const clamped = clampTranspose(semitones);
  audioEngine.setTranspose(clamped);
  visualizer.setTranspose(clamped);
  updateTransposeUi();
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
  onMicEnded: () => {
    visualizer.setAnalyser(null, 44100);
    visualizer.resetHistory();
    setMicUiState(false);
    showError('Microphone input was disconnected.');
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
  onPitchUpdate: ({ hz, noteName, rms, accuracyPercent }) => {
    const levelPct = audioEngine.isMicrophoneEnabled()
      ? Math.min(100, Math.round(Math.sqrt(Math.max(0, rms || 0)) * 220))
      : 0;
    micLevelFill.style.width = `${levelPct}%`;
    pitchBadge.textContent = hz ? `Pitch: ${noteName} (${Math.round(hz)} Hz)` : 'Pitch: —';
    accuracyBadge.textContent =
      accuracyPercent !== null ? `Accuracy: ${accuracyPercent}%` : 'Accuracy: —';
  },
});
visualizer.start();

function setMicUiState(enabled) {
  micBtn.textContent = enabled ? 'Mute Mic' : 'Enable Mic';
  micBadge.textContent = enabled ? 'Mic: Listening' : 'Mic: Off';
  micBadge.classList.toggle('badge-muted', !enabled);
  micBadgeWrapper.classList.toggle('badge-active', enabled);
  if (!enabled) {
    micLevelFill.style.width = '0%';
  }
}

async function refreshMicDevices() {
  try {
    const devices = await audioEngine.getAudioInputDevices();
    micDeviceSelect.innerHTML = '';

    if (devices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Default microphone';
      micDeviceSelect.appendChild(opt);
      micDeviceSelect.disabled = true;
      return;
    }

    devices.forEach((device, idx) => {
      const opt = document.createElement('option');
      opt.value = device.deviceId;
      opt.textContent = device.label || `Microphone ${idx + 1}`;
      micDeviceSelect.appendChild(opt);
    });

    if (audioEngine.selectedMicDeviceId) {
      micDeviceSelect.value = audioEngine.selectedMicDeviceId;
    }
    micDeviceSelect.disabled = false;
  } catch {
    // Ignore device enumeration failures on restricted browsers
  }
}

async function activateMicrophone(deviceId = null) {
  const analyserNode = await audioEngine.enableMicrophone(deviceId);
  visualizer.setAnalyser(analyserNode, audioEngine.getSampleRate());
  setMicUiState(true);
  await refreshMicDevices();
}

async function toggleMicrophone() {
  clearError();
  if (audioEngine.isMicrophoneEnabled()) {
    audioEngine.disableMicrophone();
    visualizer.setAnalyser(null, 44100);
    visualizer.resetHistory();
    setMicUiState(false);
    return;
  }

  try {
    const chosenDevice = micDeviceSelect.value || null;
    await activateMicrophone(chosenDevice);
  } catch (err) {
    setMicUiState(false);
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
    setTransposition(0);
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

micDeviceSelect.addEventListener('change', async () => {
  if (!audioEngine.isMicrophoneEnabled()) {
    return;
  }
  clearError();
  try {
    await activateMicrophone(micDeviceSelect.value || null);
  } catch (err) {
    setMicUiState(false);
    showError(err?.message || 'Failed to switch microphone input.');
  }
});

if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', refreshMicDevices);
}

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

for (const btn of transposeButtons) {
  btn.addEventListener('click', () => {
    const delta = Number(btn.dataset.transposeDelta);
    setTransposition(audioEngine.getTranspose() + delta);
  });
}

transposeResetBtn.addEventListener('click', () => {
  setTransposition(0);
});

transposeSelect.addEventListener('change', () => {
  setTransposition(Number(transposeSelect.value));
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

populateTransposeSelect();
updateTransportUi();
updateTimeUi(0);
refreshMicDevices();
