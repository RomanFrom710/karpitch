import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  buildTempoMap,
  tickToSeconds,
  secondsToTick,
  parseMidiFile,
  guessVocalTrack,
} from './midi-parser';

/**
 * Builds a minimal valid Format 0 MIDI file in memory.
 */
function buildSyntheticMidi({ division = 480, includeProgramChange = false, channel = 0, note = 60 } = {}) {
  const events = [];

  if (includeProgramChange) {
    events.push(0x00, 0xc0 | channel, 24);
  }
  // Note On at tick 0
  events.push(0x00, 0x90 | channel, note, 100);
  // Note Off at delta 480 (VLQ: 0x83, 0x60)
  events.push(0x83, 0x60, 0x80 | channel, note, 0);
  // End of Track
  events.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // header length 6
    0x00, 0x00,             // format 0
    0x00, 0x01,             // 1 track
    (division >> 8) & 0xff,
    division & 0xff,
  ];

  const len = events.length;
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (len >> 24) & 0xff,
    (len >> 16) & 0xff,
    (len >> 8) & 0xff,
    len & 0xff,
  ];

  return new Uint8Array([...header, ...trackHeader, ...events]);
}

describe('tempo map and tick/second conversion', () => {
  it('handles multiple tempo changes accurately', () => {
    const division = 480;
    const tempoMap = buildTempoMap(
      [
        { tick: 0, microsecondsPerBeat: 500_000 }, // 120 BPM => 0.5s/beat
        { tick: 960, microsecondsPerBeat: 250_000 }, // 240 BPM => 0.25s/beat after 2 beats (1.0s)
      ],
      division
    );

    expect(tickToSeconds(0, tempoMap, division)).toBeCloseTo(0, 6);
    expect(tickToSeconds(480, tempoMap, division)).toBeCloseTo(0.5, 6);
    expect(tickToSeconds(960, tempoMap, division)).toBeCloseTo(1.0, 6);
    expect(tickToSeconds(1440, tempoMap, division)).toBeCloseTo(1.25, 6);

    expect(secondsToTick(1.0, tempoMap, division)).toBe(960);
    expect(secondsToTick(1.25, tempoMap, division)).toBe(1440);
  });
});

describe('parseMidiFile', () => {
  it('defaults to program 0 when a track has no Program Change', () => {
    const midi = buildSyntheticMidi({ includeProgramChange: false, channel: 0, note: 64 });
    const song = parseMidiFile(midi);

    expect(song.requiredPrograms).toEqual([0]);
    expect(song.tracks).toHaveLength(1);
    expect(song.tracks[0].isPercussion).toBe(false);
    expect(song.tracks[0].noteCount).toBe(1);
    expect(song.tracks[0].notes[0].noteNumber).toBe(64);
  });

  it('detects percussion tracks on MIDI channel 10 (0-based 9) without requesting melodic programs', () => {
    const midi = buildSyntheticMidi({ includeProgramChange: true, channel: 9, note: 36 });
    const song = parseMidiFile(midi);

    expect(song.tracks[0].isPercussion).toBe(true);
    expect(song.requiredPrograms).toEqual([]);
    expect(guessVocalTrack(song.tracks)).toBeNull();
  });

  it('parses Романс.kar tracks, tempo changes, percussion, and melody track', () => {
    const karPath = path.resolve(process.cwd(), 'Романс.kar');
    const buffer = fs.readFileSync(karPath);
    const song = parseMidiFile(buffer);

    expect(song.division).toBe(384);
    expect(song.tracks).toHaveLength(16);

    const vocal = guessVocalTrack(song.tracks);
    expect(vocal).not.toBeNull();
    expect(vocal.index).toBe(2);
    expect(vocal.name).toBe('Мелодия');
    expect(vocal.noteCount).toBe(160);
    expect(vocal.minNote).toBe(57);
    expect(vocal.maxNote).toBe(70);

    const percussionTrack = song.tracks[9]; // 1-based track 10
    expect(percussionTrack.isPercussion).toBe(true);

    expect(song.tempoMap.length).toBeGreaterThan(1);
    expect(song.durationSec).toBeGreaterThan(60);
  });

  it('extracts Windows-1251 lyrics and KAR metadata from Романс.kar without @ headers in lines', () => {
    const karPath = path.resolve(process.cwd(), 'Романс.kar');
    const buffer = fs.readFileSync(karPath);
    const song = parseMidiFile(buffer);

    expect(song.lyrics.hasLyrics).toBe(true);
    expect(song.lyrics.metadata.language).toBe('RUS');
    expect(song.lyrics.metadata.titles.some((t) => t.includes('Сплин: "Романс"'))).toBe(true);

    const firstLineText = song.lyrics.lines[0].tokens.map((t) => t.text).join('');
    expect(firstLineText).toContain('И лампа не го');
    for (const line of song.lyrics.lines) {
      const fullLine = line.tokens.map((t) => t.text).join('');
      expect(fullLine.startsWith('@')).toBe(false);
      expect(fullLine).not.toContain('\uFFFD');
    }
  });

  it('returns hasLyrics: false for a plain MIDI file without text events', () => {
    const midi = buildSyntheticMidi();
    const song = parseMidiFile(midi);

    expect(song.lyrics.hasLyrics).toBe(false);
    expect(song.lyrics.lines).toEqual([]);
  });
});
