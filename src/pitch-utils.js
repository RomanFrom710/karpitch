export const MIN_VOCAL_HZ = 65; // ~C2
export const MAX_VOCAL_HZ = 1100; // ~C#6
export const DEFAULT_CLARITY_THRESHOLD = 0.8;
export const MIN_MIC_RMS = 0.006;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * Computes the root-mean-square (RMS) amplitude of an audio sample buffer.
 *
 * @param {ArrayLike<number>} buffer
 * @returns {number}
 */
export function computeRms(buffer) {
  if (!buffer || buffer.length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = buffer[i];
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / buffer.length);
}

/**
 * Converts a frequency in Hz to a continuous MIDI note number (A4 = 440 Hz = 69).
 *
 * @param {number} hz
 * @returns {number|null}
 */
export function frequencyToMidi(hz) {
  if (!Number.isFinite(hz) || hz <= 0) {
    return null;
  }
  return 69 + 12 * Math.log2(hz / 440);
}

/**
 * Converts a MIDI note number to frequency in Hz.
 *
 * @param {number} midi
 * @returns {number}
 */
export function midiToFrequency(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Formats a MIDI note number as a pitch class name without octave (e.g. "A", "C#").
 *
 * @param {number} midi
 * @returns {string}
 */
export function midiToPitchClass(midi) {
  if (!Number.isFinite(midi)) {
    return '—';
  }
  const rounded = Math.round(midi);
  return NOTE_NAMES[((rounded % 12) + 12) % 12];
}

/**
 * Formats a MIDI note number as a standard pitch name (e.g. "A4", "C#3").
 *
 * @param {number} midi
 * @returns {string}
 */
export function midiToNoteName(midi) {
  if (!Number.isFinite(midi)) {
    return '—';
  }
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  return `${midiToPitchClass(rounded)}${octave}`;
}

/**
 * Evaluates pitch accuracy against a target MIDI note.
 *
 * @param {number} detectedMidi
 * @param {number} targetMidi
 * @returns {{ diffSemitones: number, status: 'hit' | 'close' | 'miss' }}
 */
export function getPitchAccuracy(detectedMidi, targetMidi) {
  const diffSemitones = detectedMidi - targetMidi;
  const absDiff = Math.abs(diffSemitones);

  let status = 'miss';
  if (absDiff <= 0.6) {
    status = 'hit';
  } else if (absDiff <= 1.5) {
    status = 'close';
  }

  return { diffSemitones, status };
}
