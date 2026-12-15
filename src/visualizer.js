import { PitchDetector } from 'pitchy';
import {
  MIN_VOCAL_HZ,
  MAX_VOCAL_HZ,
  DEFAULT_CLARITY_THRESHOLD,
  MIN_MIC_RMS,
  computeRms,
  frequencyToMidi,
  midiToPitchClass,
  midiToNoteName,
  getPitchAccuracy,
  clampTranspose,
  transposeNote,
} from './pitch-utils';

const STATUS_COLORS = {
  hit: '#22c55e',
  close: '#f59e0b',
  miss: '#ef4444',
  free: '#38bdf8',
};

const PAST_WINDOW_SEC = 1.5;
const FUTURE_WINDOW_SEC = 4.5;
const TOTAL_WINDOW_SEC = PAST_WINDOW_SEC + FUTURE_WINDOW_SEC;
const HISTORY_RETENTION_SEC = 2.2;
const GUTTER_WIDTH_PX = 48;

/**
 * Renders a scrolling logarithmic piano roll of target vocal notes alongside
 * real-time microphone pitch detection and intonation accuracy feedback.
 */
export class PianoRollVisualizer {
  constructor(canvas, { getTimeSec, isPlaying, onPitchUpdate, onFrame } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.getTimeSec = getTimeSec || (() => 0);
    this.isPlaying = isPlaying || (() => false);
    this.onPitchUpdate = onPitchUpdate || null;
    this.onFrame = onFrame || null;

    this.rawVocalNotes = [];
    this.rawMinNote = null;
    this.rawMaxNote = null;
    this.transposeSemitones = 0;

    this.vocalNotes = [];
    this.minMidi = 48; // C3
    this.maxMidi = 72; // C5

    this.analyserNode = null;
    this.sampleRate = 44100;
    this.detector = null;
    this.pitchBuffer = null;

    this.pitchHistory = [];
    this.evaluatedFrames = 0;
    this.hitFrames = 0;
    this.lastUiDispatchMs = 0;
    this.animationFrameId = null;
    this._wasPlaying = false;

    this.width = 0;
    this.height = 0;
    this.dpr = 1;

    this._resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this._updateCanvasSize());
      this._resizeObserver.observe(this.canvas);
    }
    this._updateCanvasSize();
  }

  _updateCanvasSize() {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(300, Math.round(rect.width || this.canvas.width || 800));
    const height = Math.max(200, Math.round(rect.height || this.canvas.height || 340));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (this.width !== width || this.height !== height || this.dpr !== dpr) {
      this.width = width;
      this.height = height;
      this.dpr = dpr;
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
    }
  }

  setAnalyser(analyserNode, sampleRate) {
    this.analyserNode = analyserNode;
    this.sampleRate = sampleRate || 44100;

    if (analyserNode) {
      this.detector = PitchDetector.forFloat32Array(analyserNode.fftSize);
      this.detector.clarityThreshold = 0.85;
      this.pitchBuffer = new Float32Array(analyserNode.fftSize);
    } else {
      this.detector = null;
      this.pitchBuffer = null;
    }
  }

  _applyVocalNotesAndRange() {
    if (this.rawVocalNotes.length === 0) {
      this.vocalNotes = [];
      this.minMidi = 48;
      this.maxMidi = 72;
      return;
    }

    const offset = this.transposeSemitones;
    this.vocalNotes = this.rawVocalNotes.map((note) => ({
      ...note,
      noteNumber: transposeNote(note.noteNumber, offset),
    }));

    let minNote = this.rawMinNote !== null ? transposeNote(this.rawMinNote, offset) : Infinity;
    let maxNote = this.rawMaxNote !== null ? transposeNote(this.rawMaxNote, offset) : -Infinity;

    if (!Number.isFinite(minNote) || !Number.isFinite(maxNote)) {
      minNote = Infinity;
      maxNote = -Infinity;
      for (const note of this.vocalNotes) {
        if (note.noteNumber < minNote) minNote = note.noteNumber;
        if (note.noteNumber > maxNote) maxNote = note.noteNumber;
      }
    }

    let min = minNote - 4;
    let max = maxNote + 4;
    const minSpan = 16;
    if (max - min < minSpan) {
      const pad = Math.ceil((minSpan - (max - min)) / 2);
      min -= pad;
      max += pad;
    }
    this.minMidi = Math.max(24, min);
    this.maxMidi = Math.min(108, max);
  }

  setVocalNotes(notes, minNote = null, maxNote = null) {
    this.rawVocalNotes = Array.isArray(notes) ? notes : [];
    this.rawMinNote = minNote;
    this.rawMaxNote = maxNote;
    this._applyVocalNotesAndRange();
    this.resetHistory();
  }

  /**
   * Updates target melody transposition in semitones and shifts the piano-roll range.
   *
   * @param {number} semitones
   */
  setTranspose(semitones) {
    const next = clampTranspose(semitones);
    if (next === this.transposeSemitones) {
      return;
    }
    this.transposeSemitones = next;
    this._applyVocalNotesAndRange();
  }

  resetHistory() {
    this.pitchHistory = [];
    this.evaluatedFrames = 0;
    this.hitFrames = 0;
    if (this.onPitchUpdate) {
      this.onPitchUpdate({
        hz: null,
        midi: null,
        noteName: '—',
        clarity: 0,
        rms: 0,
        status: null,
        accuracyPercent: null,
      });
    }
  }

  start() {
    if (this.animationFrameId !== null) {
      return;
    }

    const tick = (nowMs) => {
      this._render(nowMs);
      this.animationFrameId = window.requestAnimationFrame(tick);
    };

    this.animationFrameId = window.requestAnimationFrame(tick);
  }

  stop() {
    if (this.animationFrameId !== null) {
      window.cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  dispose() {
    this.stop();
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  _midiToY(midi) {
    const paddingTop = 14;
    const paddingBottom = 14;
    const plotHeight = Math.max(40, this.height - paddingTop - paddingBottom);
    const ratio = (midi - this.minMidi) / Math.max(1, this.maxMidi - this.minMidi);
    // Invert Y axis so higher pitches appear near the top
    return paddingTop + (1 - ratio) * plotHeight;
  }

  _findActiveTargetNote(songTimeSec) {
    for (let i = 0; i < this.vocalNotes.length; i += 1) {
      const note = this.vocalNotes[i];
      if (note.startSec <= songTimeSec && note.endSec >= songTimeSec) {
        return note;
      }
      if (note.startSec > songTimeSec) {
        break;
      }
    }
    return null;
  }

  _sampleMicrophone(timelineSec, activeTarget, nowMs) {
    if (!this.analyserNode || !this.detector || !this.pitchBuffer) {
      return null;
    }

    this.analyserNode.getFloatTimeDomainData(this.pitchBuffer);
    const rms = computeRms(this.pitchBuffer);
    const [hz, clarity] = this.detector.findPitch(this.pitchBuffer, this.sampleRate);

    const isVoiced =
      rms >= MIN_MIC_RMS &&
      clarity >= DEFAULT_CLARITY_THRESHOLD &&
      hz >= MIN_VOCAL_HZ &&
      hz <= MAX_VOCAL_HZ;

    let sample = null;
    if (isVoiced) {
      const midi = frequencyToMidi(hz);
      let status = 'free';

      if (activeTarget) {
        const evalResult = getPitchAccuracy(midi, activeTarget.noteNumber);
        status = evalResult.status;
        if (this.isPlaying()) {
          this.evaluatedFrames += 1;
          if (status === 'hit') {
            this.hitFrames += 1;
          }
        }
      }

      sample = {
        timeSec: timelineSec,
        hz,
        midi,
        noteName: midiToNoteName(midi),
        clarity,
        status,
      };
      this.pitchHistory.push(sample);
    }

    const cutoff = timelineSec - HISTORY_RETENTION_SEC;
    while (this.pitchHistory.length > 0 && this.pitchHistory[0].timeSec < cutoff) {
      this.pitchHistory.shift();
    }

    if (this.onPitchUpdate && nowMs - this.lastUiDispatchMs >= 80) {
      this.lastUiDispatchMs = nowMs;
      const accuracyPercent =
        this.evaluatedFrames > 0 ? Math.round((this.hitFrames / this.evaluatedFrames) * 100) : null;

      this.onPitchUpdate({
        hz: sample ? sample.hz : null,
        midi: sample ? sample.midi : null,
        noteName: sample ? sample.noteName : '—',
        clarity: sample ? sample.clarity : clarity,
        rms,
        status: sample ? sample.status : null,
        accuracyPercent,
      });
    }

    return sample;
  }

  _render(nowMs) {
    this._updateCanvasSize();
    const ctx = this.ctx;
    const width = this.width;
    const height = this.height;

    const playing = this.isPlaying();
    if (playing !== this._wasPlaying) {
      // Switching between song time and wall-clock time changes the timeline epoch
      this._wasPlaying = playing;
      this.pitchHistory = [];
    }
    const songTimeSec = this.getTimeSec();
    const timelineSec = playing ? songTimeSec : nowMs / 1000;
    const activeTarget = playing ? this._findActiveTargetNote(songTimeSec) : null;
    const currentSample = this._sampleMicrophone(timelineSec, activeTarget, nowMs);

    if (this.onFrame) {
      this.onFrame(songTimeSec);
    }

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);

    const plotLeft = GUTTER_WIDTH_PX;
    const plotWidth = Math.max(100, width - plotLeft);
    const playheadX = plotLeft + plotWidth * (PAST_WINDOW_SEC / TOTAL_WINDOW_SEC);
    const pxPerSec = plotWidth / TOTAL_WINDOW_SEC;

    // Horizontal semitone grid and left note labels
    this._drawGrid(ctx, width, height, plotLeft);

    // Target melody notes clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotLeft, 0, plotWidth, height);
    ctx.clip();

    if (this.vocalNotes.length > 0) {
      this._drawTargetNotes(ctx, songTimeSec, playheadX, pxPerSec, plotLeft);
    }

    // Playhead line
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, height);
    ctx.stroke();

    // Live vocal pitch trail & marker
    this._drawPitchTrail(ctx, timelineSec, playheadX, pxPerSec, currentSample);

    ctx.restore();

    // Left gutter divider
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotLeft, 0);
    ctx.lineTo(plotLeft, height);
    ctx.stroke();

    ctx.restore();
  }

  _drawGrid(ctx, width, height, plotLeft) {
    const startNote = Math.floor(this.minMidi);
    const endNote = Math.ceil(this.maxMidi);
    const semitoneHeight = Math.abs(this._midiToY(startNote + 1) - this._midiToY(startNote));

    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';

    for (let midi = startNote; midi <= endNote; midi += 1) {
      const y = this._midiToY(midi);
      const pc = ((midi % 12) + 12) % 12;
      const isBlackKey = pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;

      if (isBlackKey) {
        ctx.fillStyle = 'rgba(2, 6, 23, 0.32)';
        ctx.fillRect(plotLeft, y - semitoneHeight / 2, width - plotLeft, semitoneHeight);
      }

      ctx.strokeStyle = pc === 0 ? 'rgba(148, 163, 184, 0.26)' : 'rgba(148, 163, 184, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      if (pc === 0 || pc === 5 || pc === 9) {
        ctx.fillStyle = pc === 0 ? '#cbd5e1' : '#64748b';
        ctx.fillText(midiToNoteName(midi), plotLeft - 8, y);
      }
    }
  }

  _drawTargetNotes(ctx, songTimeSec, playheadX, pxPerSec, plotLeft) {
    const windowStart = songTimeSec - PAST_WINDOW_SEC;
    const windowEnd = songTimeSec + FUTURE_WINDOW_SEC;
    const semitoneHeight = Math.abs(this._midiToY(61) - this._midiToY(60));
    const barHeight = Math.max(14, Math.min(22, semitoneHeight * 0.85));

    ctx.font = '600 11px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < this.vocalNotes.length; i += 1) {
      const note = this.vocalNotes[i];
      if (note.endSec < windowStart) {
        continue;
      }
      if (note.startSec > windowEnd) {
        break;
      }

      const x = playheadX + (note.startSec - songTimeSec) * pxPerSec;
      const w = Math.max(4, (note.endSec - note.startSec) * pxPerSec);
      const centerY = this._midiToY(note.noteNumber);
      const y = centerY - barHeight / 2;
      const isActive = note.startSec <= songTimeSec && note.endSec >= songTimeSec;

      ctx.fillStyle = isActive ? '#6366f1' : 'rgba(99, 102, 241, 0.52)';
      ctx.strokeStyle = isActive ? '#c7d2fe' : 'rgba(165, 180, 252, 0.45)';
      ctx.lineWidth = isActive ? 1.5 : 1;

      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, barHeight, 4);
      } else {
        ctx.rect(x, y, w, barHeight);
      }
      ctx.fill();
      ctx.stroke();

      if (w >= 14) {
        const label = midiToPitchClass(note.noteNumber);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 2, y, Math.max(0, w - 4), barHeight);
        ctx.clip();

        ctx.fillStyle = isActive ? '#f8fafc' : '#e2e8f0';
        if (w < 34) {
          ctx.textAlign = 'center';
          ctx.fillText(label, x + w / 2, centerY + 0.5);
        } else {
          ctx.textAlign = 'left';
          const textX = Math.max(x + 6, plotLeft + 6);
          ctx.fillText(label, textX, centerY + 0.5);
        }

        ctx.restore();
      }
    }
  }

  _clampedPitchY(midi) {
    const rawY = this._midiToY(midi);
    const minY = 12;
    const maxY = Math.max(minY, this.height - 12);
    if (rawY < minY) {
      return { y: minY, outOfRange: 'high' };
    }
    if (rawY > maxY) {
      return { y: maxY, outOfRange: 'low' };
    }
    return { y: rawY, outOfRange: null };
  }

  _drawPitchTrail(ctx, timelineSec, playheadX, pxPerSec, currentSample) {
    if (this.pitchHistory.length > 1) {
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (let i = 1; i < this.pitchHistory.length; i += 1) {
        const prev = this.pitchHistory[i - 1];
        const curr = this.pitchHistory[i];

        if (curr.timeSec - prev.timeSec > 0.18 || Math.abs(curr.midi - prev.midi) > 8) {
          continue;
        }

        const x1 = playheadX + (prev.timeSec - timelineSec) * pxPerSec;
        const y1 = this._clampedPitchY(prev.midi).y;
        const x2 = playheadX + (curr.timeSec - timelineSec) * pxPerSec;
        const y2 = this._clampedPitchY(curr.midi).y;

        ctx.strokeStyle = STATUS_COLORS[curr.status] || STATUS_COLORS.free;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }

    if (currentSample) {
      const { y, outOfRange } = this._clampedPitchY(currentSample.midi);
      const color = STATUS_COLORS[currentSample.status] || STATUS_COLORS.free;

      ctx.fillStyle = color;
      ctx.beginPath();
      if (outOfRange === 'high') {
        ctx.moveTo(playheadX, y - 7);
        ctx.lineTo(playheadX - 6, y + 4);
        ctx.lineTo(playheadX + 6, y + 4);
        ctx.closePath();
      } else if (outOfRange === 'low') {
        ctx.moveTo(playheadX, y + 7);
        ctx.lineTo(playheadX - 6, y - 4);
        ctx.lineTo(playheadX + 6, y - 4);
        ctx.closePath();
      } else {
        ctx.arc(playheadX, y, 6, 0, Math.PI * 2);
      }
      ctx.fill();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}
