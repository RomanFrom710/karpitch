import MidiPlayer from 'midi-player-js';
import Soundfont from 'soundfont-player';

import instrumentNames from './instruments';
import { PROGRAM_CHANGE, NOTE_ON, NOTE_OFF } from './midi-events';
import { parseMidiFile, secondsToTick, tickToSeconds, guessVocalTrack } from './midi-parser';
import { clampTranspose, transposeNote } from './pitch-utils';

/**
 * Generates a short synthesized drum hit on MIDI channel 10 using Web Audio primitives.
 * Avoids requiring GM drum SoundFont files that are absent from standard FluidR3_GM instrument sets.
 *
 * @param {AudioContext} audioContext
 * @param {AudioBuffer} noiseBuffer
 * @param {number} noteNumber
 * @param {number} velocity - Normalized 0..100 value emitted by midi-player-js.
 */
function playPercussion(audioContext, noiseBuffer, noteNumber, velocity) {
  const now = audioContext.currentTime;
  const gainLevel = Math.max(0.05, Math.min(1, (velocity / 100) * 0.7));

  // Bass drum / Kick (GM 35, 36)
  if (noteNumber === 35 || noteNumber === 36) {
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
    gain.gain.setValueAtTime(gainLevel, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(audioContext.destination);
    osc.start(now);
    osc.stop(now + 0.19);
    return;
  }

  // Snare / Clap / Rim (GM 37-40)
  if (noteNumber >= 37 && noteNumber <= 40) {
    const noise = audioContext.createBufferSource();
    noise.buffer = noiseBuffer;
    const filter = audioContext.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(1100, now);
    const noiseGain = audioContext.createGain();
    noiseGain.gain.setValueAtTime(gainLevel * 0.6, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(audioContext.destination);
    noise.start(now);
    noise.stop(now + 0.15);

    const osc = audioContext.createOscillator();
    const bodyGain = audioContext.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(90, now + 0.08);
    bodyGain.gain.setValueAtTime(gainLevel * 0.45, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(bodyGain);
    bodyGain.connect(audioContext.destination);
    osc.start(now);
    osc.stop(now + 0.1);
    return;
  }

  // Hi-hats / Cymbals (GM 42, 44, 46, 49, 51, 52, 55, 57, 59)
  const isOpen = noteNumber === 46 || noteNumber >= 49;
  const duration = isOpen ? 0.25 : 0.06;
  const noise = audioContext.createBufferSource();
  noise.buffer = noiseBuffer;
  const filter = audioContext.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.setValueAtTime(5500, now);
  const gain = audioContext.createGain();
  gain.gain.setValueAtTime(gainLevel * 0.35, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
  noise.connect(filter);
  filter.connect(gain);
  gain.connect(audioContext.destination);
  noise.start(now);
  noise.stop(now + duration + 0.01);
}

/**
 * Manages the shared Web Audio context, microphone input, SoundFont caching,
 * and MIDI playback lifecycle.
 */
export class AudioEngine {
  constructor({ onEnded, onMicEnded } = {}) {
    this.audioContext = null;
    this.noiseBuffer = null;
    this.analyserNode = null;
    this.micStream = null;
    this.micSource = null;
    this.micSilentGain = null;
    this.selectedMicDeviceId = null;

    this.instrumentCache = new Map();
    this.activePrograms = new Map(); // `${track}_${channel}` -> program number
    this.notesOn = new Map();

    this.player = null;
    this.song = null;
    this.vocalTrackIndex = null;
    this.vocalMuted = false;
    this.transposeSemitones = 0;

    this._playing = false;
    this._baseTimeSec = 0;
    this._playStartedMs = 0;
    this._onEnded = onEnded || null;
    this._onMicEnded = onMicEnded || null;
  }

  /**
   * Lazily initializes and resumes the single shared AudioContext.
   *
   * @returns {Promise<AudioContext>}
   */
  async ensureAudioContext() {
    if (!this.audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API is not supported in this browser.');
      }
      this.audioContext = new AudioCtx();
      this.noiseBuffer = this._createNoiseBuffer(this.audioContext);
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    return this.audioContext;
  }

  _createNoiseBuffer(audioContext) {
    const length = Math.floor(audioContext.sampleRate * 0.3);
    const buffer = audioContext.createBuffer(1, length, audioContext.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /**
   * Lists available audio input devices (labels are populated once permission is granted).
   *
   * @returns {Promise<MediaDeviceInfo[]>}
   */
  async getAudioInputDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === 'audioinput');
  }

  /**
   * Enables microphone capture and exposes an AnalyserNode for pitch detection.
   * Connects the analyser through a zero-gain node to destination so Chromium
   * actively pulls audio frames without causing speaker feedback.
   *
   * @param {string | null} deviceId
   * @returns {Promise<AnalyserNode>}
   */
  async enableMicrophone(deviceId = null) {
    const audioContext = await this.ensureAudioContext();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access requires a secure context (open via http://localhost or HTTPS).');
    }

    if (this.analyserNode && this.micStream && (!deviceId || deviceId === this.selectedMicDeviceId)) {
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }
      return this.analyserNode;
    }

    if (this.micStream) {
      this.disableMicrophone();
    }

    const audioConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true,
    };
    if (deviceId) {
      audioConstraints.deviceId = { exact: deviceId };
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    } catch (err) {
      if (err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } else {
        throw err;
      }
    }

    // Re-resume in case the browser suspended AudioContext during the permission prompt
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    this.micStream = stream;
    this.micSource = audioContext.createMediaStreamSource(stream);
    this.analyserNode = audioContext.createAnalyser();
    this.analyserNode.fftSize = 2048;

    this.micSilentGain = audioContext.createGain();
    this.micSilentGain.gain.value = 0;

    this.micSource.connect(this.analyserNode);
    this.analyserNode.connect(this.micSilentGain);
    this.micSilentGain.connect(audioContext.destination);

    const activeTrack = stream.getAudioTracks()[0];
    this.selectedMicDeviceId = activeTrack?.getSettings?.().deviceId || deviceId || null;

    if (activeTrack) {
      activeTrack.onended = () => {
        this.disableMicrophone();
        if (this._onMicEnded) {
          this._onMicEnded();
        }
      };
    }

    return this.analyserNode;
  }

  /**
   * Stops microphone capture and disconnects its audio graph.
   */
  disableMicrophone() {
    if (this.micSilentGain) {
      this.micSilentGain.disconnect();
      this.micSilentGain = null;
    }
    if (this.analyserNode) {
      this.analyserNode.disconnect();
      this.analyserNode = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.micStream = null;
    }
    this.selectedMicDeviceId = null;
  }

  isMicrophoneEnabled() {
    return Boolean(this.analyserNode && this.micStream);
  }

  getAnalyserNode() {
    return this.analyserNode;
  }

  getSampleRate() {
    return this.audioContext ? this.audioContext.sampleRate : 44100;
  }

  async _loadProgram(programNumber) {
    const normalizedProgram = Math.max(0, Math.min(127, programNumber | 0));
    if (this.instrumentCache.has(normalizedProgram)) {
      return this.instrumentCache.get(normalizedProgram);
    }

    const audioContext = await this.ensureAudioContext();
    const instrumentName = instrumentNames[normalizedProgram] || instrumentNames[0];
    const promise = Soundfont.instrument(audioContext, instrumentName, {
      soundfont: 'FluidR3_GM',
    }).catch((error) => {
      this.instrumentCache.delete(normalizedProgram);
      throw new Error(`Failed to load SoundFont instrument "${instrumentName}": ${error.message}`);
    });

    this.instrumentCache.set(normalizedProgram, promise);
    return promise;
  }

  /**
   * Parses a MIDI/KAR buffer, stops previous playback, preloads required SoundFonts,
   * and prepares the player at position 0.
   *
   * @param {ArrayBuffer} arrayBuffer
   * @param {{ onLoadProgress?: (loaded: number, total: number) => void }} options
   * @returns {Promise<{ song: object, vocalTrack: object | null }>}
   */
  async loadSong(arrayBuffer, { onLoadProgress } = {}) {
    await this.ensureAudioContext();
    this.stop();

    const song = parseMidiFile(arrayBuffer);
    const totalPrograms = song.requiredPrograms.length;
    let loadedPrograms = 0;

    if (onLoadProgress) {
      onLoadProgress(0, totalPrograms);
    }

    const loadedEntries = await Promise.all(
      song.requiredPrograms.map(async (programNumber) => {
        const instrument = await this._loadProgram(programNumber);
        loadedPrograms += 1;
        if (onLoadProgress) {
          onLoadProgress(loadedPrograms, totalPrograms);
        }
        return [programNumber, instrument];
      })
    );

    const instrumentsByProgram = new Map(loadedEntries);
    const player = new MidiPlayer.Player();
    player.loadArrayBuffer(arrayBuffer);

    player.on('midiEvent', (event) => {
      this._handleMidiEvent(event, instrumentsByProgram);
    });

    player.on('endOfFile', () => {
      if (!this._playing) {
        return;
      }
      this._playing = false;
      this._baseTimeSec = this.song ? this.song.durationSec : 0;
      this.stopAllNotes();
      if (this._onEnded) {
        this._onEnded();
      }
    });

    this.song = song;
    this.player = player;
    this.activePrograms.clear();
    this.transposeSemitones = 0;
    this._baseTimeSec = 0;
    this._playStartedMs = 0;

    const guessedVocal = guessVocalTrack(song.tracks);
    this.vocalTrackIndex = guessedVocal ? guessedVocal.index : null;

    return { song, vocalTrack: guessedVocal };
  }

  _handleMidiEvent(event, instrumentsByProgram) {
    if (!this.audioContext) {
      return;
    }

    const track = event.track;
    const channel = event.channel || 1;
    const programKey = `${track}_${channel}`;

    if (event.name === PROGRAM_CHANGE) {
      this.activePrograms.set(programKey, event.value ?? 0);
      return;
    }

    if (event.name === NOTE_ON && event.velocity > 0) {
      if (this.vocalMuted && this.vocalTrackIndex !== null && track === this.vocalTrackIndex) {
        return;
      }

      if (channel === 10) {
        playPercussion(this.audioContext, this.noiseBuffer, event.noteNumber, event.velocity);
        return;
      }

      const program = this.activePrograms.get(programKey) ?? 0;
      const instrument = instrumentsByProgram.get(program) || instrumentsByProgram.get(0);
      if (!instrument) {
        return;
      }

      const noteCode = `${track}_${channel}_${event.noteNumber}`;
      const existingNode = this.notesOn.get(noteCode);
      if (existingNode) {
        existingNode.stop();
      }

      const gain = Math.max(0.05, Math.min(1, (event.velocity / 100) * 0.8));
      const playedNote = transposeNote(event.noteNumber, this.transposeSemitones);
      const audioNode = instrument.play(playedNote, this.audioContext.currentTime, { gain });
      if (audioNode) {
        this.notesOn.set(noteCode, audioNode);
      }
      return;
    }

    if (event.name === NOTE_OFF || (event.name === NOTE_ON && event.velocity === 0)) {
      const noteCode = `${track}_${channel}_${event.noteNumber}`;
      const existingNode = this.notesOn.get(noteCode);
      if (existingNode) {
        existingNode.stop();
        this.notesOn.delete(noteCode);
      }
    }
  }

  /**
   * Stops all currently sounding notes immediately.
   */
  stopAllNotes() {
    for (const node of this.notesOn.values()) {
      try {
        node.stop();
      } catch {
        // Ignore already-stopped AudioBufferSourceNodes
      }
    }
    this.notesOn.clear();
  }

  async play() {
    if (!this.player || !this.song) {
      throw new Error('No MIDI file is currently loaded.');
    }

    await this.ensureAudioContext();
    if (this._playing) {
      return;
    }

    if (this._baseTimeSec >= this.song.durationSec) {
      this.seekToSeconds(0);
    }

    this._playing = true;
    this._playStartedMs = performance.now();
    this.player.play();
  }

  pause() {
    if (!this.player || !this._playing) {
      return;
    }
    this._baseTimeSec = this.getCurrentTimeSec();
    this._playing = false;
    this.player.pause();
    this.stopAllNotes();
  }

  stop() {
    this._playing = false;
    this._baseTimeSec = 0;
    this._playStartedMs = 0;
    this.activePrograms.clear();
    if (this.player) {
      this.player.stop();
    }
    this.stopAllNotes();
  }

  seekToSeconds(seconds) {
    if (!this.player || !this.song) {
      return;
    }

    const wasPlaying = this._playing;
    const clampedSec = Math.max(0, Math.min(seconds, this.song.durationSec));
    const targetTick = Math.min(
      secondsToTick(clampedSec, this.song.tempoMap, this.song.division),
      this.song.totalTicks
    );

    this._playing = false;
    this.stopAllNotes();
    this.activePrograms.clear();
    this.player.skipToTick(targetTick);

    this._baseTimeSec = tickToSeconds(targetTick, this.song.tempoMap, this.song.division);
    if (wasPlaying) {
      this._playing = true;
      this._playStartedMs = performance.now();
      this.player.play();
    }
  }

  setVocalTrack(trackIndex) {
    this.vocalTrackIndex = trackIndex;
    if (this.vocalMuted) {
      this.stopAllNotes();
    }
  }

  setVocalMuted(muted) {
    this.vocalMuted = Boolean(muted);
    if (this.vocalMuted) {
      this.stopAllNotes();
    }
  }

  /**
   * Shifts melodic MIDI playback by `semitones` (percussion on channel 10 is kept unchanged).
   *
   * @param {number} semitones
   * @returns {number} Clamped transposition value.
   */
  setTranspose(semitones) {
    const next = clampTranspose(semitones);
    if (next !== this.transposeSemitones) {
      this.transposeSemitones = next;
      this.stopAllNotes();
    }
    return this.transposeSemitones;
  }

  getTranspose() {
    return this.transposeSemitones;
  }

  isPlaying() {
    return this._playing;
  }

  getCurrentTimeSec() {
    if (!this.song) {
      return 0;
    }
    if (!this._playing) {
      return this._baseTimeSec;
    }
    const elapsedSec = (performance.now() - this._playStartedMs) / 1000;
    return Math.min(this.song.durationSec, this._baseTimeSec + elapsedSec);
  }

  dispose() {
    this.stop();
    this.disableMicrophone();
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }
}
