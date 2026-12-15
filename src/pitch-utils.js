export const MIN_VOCAL_HZ = 65; // ~C2
export const MAX_VOCAL_HZ = 1100; // ~C#6
export const DEFAULT_CLARITY_THRESHOLD = 0.8;
export const MIN_MIC_RMS = 0.006;
export const MIN_TRANSPOSE_SEMITONES = -24;
export const MAX_TRANSPOSE_SEMITONES = 24;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const INTERVAL_NAMES = [
  'Unison',
  'Minor 2nd',
  'Major 2nd',
  'Minor 3rd',
  'Major 3rd',
  'Perfect 4th',
  'Tritone',
  'Perfect 5th',
  'Minor 6th',
  'Major 6th',
  'Minor 7th',
  'Major 7th',
];

/**
 * Clamps a transposition offset in semitones to the supported range [-24, +24].
 *
 * @param {number} semitones
 * @returns {number}
 */
export function clampTranspose(semitones) {
  if (!Number.isFinite(semitones)) {
    return 0;
  }
  const rounded = Math.round(semitones);
  return Math.max(MIN_TRANSPOSE_SEMITONES, Math.min(MAX_TRANSPOSE_SEMITONES, rounded));
}

/**
 * Shifts a MIDI note number by `semitones` and clamps it to valid MIDI range [0, 127].
 *
 * @param {number} noteNumber
 * @param {number} semitones
 * @returns {number}
 */
export function transposeNote(noteNumber, semitones) {
  return Math.max(0, Math.min(127, noteNumber + clampTranspose(semitones)));
}

/**
 * Formats a transposition offset concisely (e.g. "0 st", "+12 st (+1 oct)", "-3 st").
 *
 * @param {number} semitones
 * @returns {string}
 */
export function formatTranspose(semitones) {
  const value = clampTranspose(semitones);
  if (value === 0) {
    return '0 st';
  }
  const sign = value > 0 ? '+' : '';
  if (value % 12 === 0) {
    const octaves = value / 12;
    return `${sign}${value} st (${sign}${octaves} oct)`;
  }
  return `${sign}${value} st`;
}

/**
 * Returns a descriptive musical interval label for a transposition dropdown option.
 *
 * @param {number} semitones
 * @returns {string}
 */
export function getIntervalLabel(semitones) {
  const value = clampTranspose(semitones);
  if (value === 0) {
    return '0 (Original)';
  }

  const sign = value > 0 ? '+' : '-';
  const abs = Math.abs(value);
  if (abs % 12 === 0) {
    const oct = abs / 12;
    return `${sign}${abs} (${sign}${oct} ${oct === 1 ? 'Octave' : 'Octaves'})`;
  }

  const octaves = Math.floor(abs / 12);
  const interval = INTERVAL_NAMES[abs % 12];
  const prefix = octaves > 0 ? `${octaves} Oct + ` : '';
  return `${sign}${abs} (${sign}${prefix}${interval})`;
}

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
