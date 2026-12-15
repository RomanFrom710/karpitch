import { describe, it, expect } from 'vitest';
import {
  frequencyToMidi,
  midiToFrequency,
  midiToPitchClass,
  midiToNoteName,
  getPitchAccuracy,
  computeRms,
} from './pitch-utils';

describe('pitch-utils', () => {
  it('converts between frequency in Hz and MIDI note numbers', () => {
    expect(frequencyToMidi(440)).toBeCloseTo(69, 6);
    expect(frequencyToMidi(261.6256)).toBeCloseTo(60, 4);
    expect(frequencyToMidi(0)).toBeNull();
    expect(frequencyToMidi(-100)).toBeNull();

    expect(midiToFrequency(69)).toBeCloseTo(440, 6);
    expect(midiToFrequency(60)).toBeCloseTo(261.6256, 4);
  });

  it('formats MIDI note numbers to pitch classes and full note names', () => {
    expect(midiToPitchClass(60)).toBe('C');
    expect(midiToPitchClass(61)).toBe('C#');
    expect(midiToPitchClass(69)).toBe('A');
    expect(midiToPitchClass(71)).toBe('B');
    expect(midiToPitchClass(NaN)).toBe('—');

    expect(midiToNoteName(69)).toBe('A4');
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(61)).toBe('C#4');
    expect(midiToNoteName(57)).toBe('A3');
  });

  it('evaluates pitch accuracy thresholds cleanly', () => {
    expect(getPitchAccuracy(60.2, 60).status).toBe('hit');
    expect(getPitchAccuracy(59.45, 60).status).toBe('hit');
    expect(getPitchAccuracy(61.0, 60).status).toBe('close');
    expect(getPitchAccuracy(58.5, 60).status).toBe('close');
    expect(getPitchAccuracy(62.1, 60).status).toBe('miss');
  });

  it('computes RMS amplitude for silent and non-silent buffers', () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
    expect(computeRms(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 6);
  });
});
