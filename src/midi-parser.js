import windows1251 from 'windows-1251';

const DEFAULT_MICROSECONDS_PER_BEAT = 500000; // 120 BPM
const MELODY_NAME_PATTERN = /melod|vocal|voice|lead|sing|мелод|вокал|голос/i;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Decodes raw MIDI text bytes as UTF-8, falling back to Windows-1251
 * which is commonly used in Cyrillic .kar files.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeTextBytes(bytes) {
  if (!bytes || bytes.length === 0) {
    return '';
  }

  try {
    return utf8Decoder.decode(bytes);
  } catch {
    let latin1 = '';
    for (let i = 0; i < bytes.length; i += 1) {
      latin1 += String.fromCharCode(bytes[i]);
    }
    return windows1251.decode(latin1);
  }
}

/**
 * Reads a MIDI Variable-Length Quantity (VLQ) starting at `offset`.
 *
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {{ value: number, nextOffset: number }}
 */
function readVlq(bytes, offset) {
  let value = 0;
  let pos = offset;

  while (pos < bytes.length) {
    const byte = bytes[pos];
    pos += 1;
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: pos };
    }
  }

  throw new Error('Unexpected end of MIDI data while reading variable-length quantity.');
}

/**
 * Builds a sorted tempo map with cumulative timestamps in seconds.
 *
 * @param {Array<{ tick: number, microsecondsPerBeat: number }>} tempoEvents
 * @param {number} division - Ticks per quarter note.
 * @returns {Array<{ tick: number, timeSec: number, microsecondsPerBeat: number }>}
 */
export function buildTempoMap(tempoEvents, division) {
  const sorted = [...tempoEvents].sort((a, b) => a.tick - b.tick);
  const map = [{ tick: 0, timeSec: 0, microsecondsPerBeat: DEFAULT_MICROSECONDS_PER_BEAT }];

  for (const event of sorted) {
    if (!event.microsecondsPerBeat || event.microsecondsPerBeat <= 0) {
      continue;
    }

    const last = map[map.length - 1];
    if (event.tick === last.tick) {
      last.microsecondsPerBeat = event.microsecondsPerBeat;
    } else {
      const deltaTicks = event.tick - last.tick;
      const deltaSec = (deltaTicks / division) * (last.microsecondsPerBeat / 1_000_000);
      map.push({
        tick: event.tick,
        timeSec: last.timeSec + deltaSec,
        microsecondsPerBeat: event.microsecondsPerBeat,
      });
    }
  }

  return map;
}

/**
 * Converts a MIDI tick position to seconds using the tempo map.
 *
 * @param {number} tick
 * @param {Array<{ tick: number, timeSec: number, microsecondsPerBeat: number }>} tempoMap
 * @param {number} division
 * @returns {number}
 */
export function tickToSeconds(tick, tempoMap, division) {
  if (tick <= 0 || division <= 0) {
    return 0;
  }

  let segment = tempoMap[0];
  for (let i = 1; i < tempoMap.length; i += 1) {
    if (tempoMap[i].tick > tick) {
      break;
    }
    segment = tempoMap[i];
  }

  const deltaTicks = tick - segment.tick;
  return segment.timeSec + (deltaTicks / division) * (segment.microsecondsPerBeat / 1_000_000);
}

/**
 * Converts a timestamp in seconds to a MIDI tick position using the tempo map.
 *
 * @param {number} seconds
 * @param {Array<{ tick: number, timeSec: number, microsecondsPerBeat: number }>} tempoMap
 * @param {number} division
 * @returns {number}
 */
export function secondsToTick(seconds, tempoMap, division) {
  if (seconds <= 0 || division <= 0) {
    return 0;
  }

  let segment = tempoMap[0];
  for (let i = 1; i < tempoMap.length; i += 1) {
    if (tempoMap[i].timeSec > seconds) {
      break;
    }
    segment = tempoMap[i];
  }

  const deltaSec = seconds - segment.timeSec;
  const ticksPerSecond = (division * 1_000_000) / segment.microsecondsPerBeat;
  return Math.round(segment.tick + deltaSec * ticksPerSecond);
}

/**
 * Selects the most likely vocal melody track from parsed tracks.
 *
 * @param {Array<object>} tracks
 * @returns {object|null}
 */
export function guessVocalTrack(tracks) {
  const candidates = tracks.filter((track) => !track.isPercussion && track.noteCount > 0);
  if (candidates.length === 0) {
    return null;
  }

  const namedMatch = candidates.find((track) => MELODY_NAME_PATTERN.test(track.name));
  if (namedMatch) {
    return namedMatch;
  }

  const channelOneMatch = candidates.find((track) => track.channels.includes(1));
  if (channelOneMatch) {
    return channelOneMatch;
  }

  return candidates.reduce((best, current) => {
    const bestSingable = best.minNote >= 36 && best.maxNote <= 96;
    const currentSingable = current.minNote >= 36 && current.maxNote <= 96;
    if (currentSingable && !bestSingable) {
      return current;
    }
    if (currentSingable === bestSingable && current.noteCount > best.noteCount) {
      return current;
    }
    return best;
  });
}

/**
 * Extracts KAR metadata (@T, @L, etc.) and time-synced lyric lines from raw MIDI text events.
 *
 * @param {Array<{ tick: number, track: number, type: number, bytes: Uint8Array }>} rawTextEvents
 * @param {Array<{ tick: number, timeSec: number, microsecondsPerBeat: number }>} tempoMap
 * @param {number} division
 * @returns {{ metadata: { titles: string[], language: string | null, info: string[] }, lines: Array<object>, hasLyrics: boolean }}
 */
export function extractLyrics(rawTextEvents, tempoMap, division) {
  const metadata = {
    titles: [],
    language: null,
    info: [],
  };

  if (!rawTextEvents || rawTextEvents.length === 0) {
    return { metadata, lines: [], hasLyrics: false };
  }

  const decoded = rawTextEvents.map((event) => ({
    tick: event.tick,
    type: event.type,
    text: decodeTextBytes(event.bytes),
  }));

  const hasDedicatedLyricEvents = decoded.some((event) => event.type === 0x05 && event.text.trim().length > 0);
  const rawTokens = [];

  for (const event of decoded) {
    const trimmed = event.text.trim();
    if (event.type === 0x01 && trimmed.startsWith('@')) {
      const tag = trimmed[1];
      const payload = trimmed.slice(2).trim();
      if (tag === 'T' && payload) {
        metadata.titles.push(payload);
      } else if (tag === 'L' && payload) {
        metadata.language = payload;
      } else if (trimmed.length > 2) {
        metadata.info.push(trimmed);
      }
      continue;
    }

    if (hasDedicatedLyricEvents && event.type !== 0x05) {
      continue;
    }

    if (event.text.length === 0) {
      continue;
    }

    rawTokens.push({
      tick: event.tick,
      startSec: tickToSeconds(event.tick, tempoMap, division),
      rawText: event.text,
    });
  }

  const lines = [];
  let currentTokens = [];

  const flushLine = () => {
    if (currentTokens.length > 0) {
      lines.push({
        tokens: currentTokens,
        startSec: currentTokens[0].startSec,
        endSec: currentTokens[currentTokens.length - 1].endSec,
      });
      currentTokens = [];
    }
  };

  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i];
    const nextToken = rawTokens[i + 1];
    const endSec = nextToken ? Math.max(token.startSec + 0.05, nextToken.startSec) : token.startSec + 1.0;

    // Normalize CR/LF and KAR line delimiters (/ for new line, \ for new stanza)
    const normalized = token.rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const startsNewLine = /^[/\\\n]/.test(normalized);

    if (startsNewLine) {
      flushLine();
    }

    const cleaned = normalized.replace(/^[/\\\n]+/, '').replace(/[\r\n]+/g, ' ');
    if (cleaned.length === 0) {
      continue;
    }

    currentTokens.push({
      text: cleaned,
      tick: token.tick,
      startSec: token.startSec,
      endSec,
    });
  }

  flushLine();

  return {
    metadata,
    lines,
    hasLyrics: lines.length > 0,
  };
}

/**
 * Parses a Standard MIDI File (.mid / .kar) buffer into tracks, notes,
 * tempo map, and required General MIDI program numbers.
 *
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {object}
 */
export function parseMidiFile(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 14) {
    throw new Error('Invalid MIDI file: file is too small.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerId = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (headerId !== 'MThd') {
    throw new Error('Invalid MIDI file: missing MThd header.');
  }

  const headerLength = view.getUint32(4, false);
  const format = view.getUint16(8, false);
  const trackCount = view.getUint16(10, false);
  const division = view.getUint16(12, false);

  if ((division & 0x8000) !== 0) {
    throw new Error('Unsupported MIDI timing format: SMPTE timecode is not supported.');
  }

  let offset = 8 + headerLength;
  const tempoEvents = [];
  const rawTracks = [];
  const rawTextEvents = [];
  let maxTick = 0;

  for (let t = 0; t < trackCount && offset + 8 <= bytes.length; t += 1) {
    const chunkId = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const chunkLength = view.getUint32(offset + 4, false);
    offset += 8;

    const trackEnd = Math.min(offset + chunkLength, bytes.length);
    if (chunkId !== 'MTrk') {
      offset = trackEnd;
      continue;
    }

    const trackIndex = rawTracks.length + 1; // 1-based to match midi-player-js
    let pos = offset;
    let tick = 0;
    let runningStatus = null;
    let trackName = '';
    const channels = new Set();
    const programs = [];
    const activeNotes = new Map();
    const notes = [];

    while (pos < trackEnd) {
      const vlq = readVlq(bytes, pos);
      tick += vlq.value;
      pos = vlq.nextOffset;
      if (pos >= trackEnd) {
        break;
      }

      const byte = bytes[pos];
      if (byte === 0xff) {
        pos += 1;
        const metaType = bytes[pos];
        pos += 1;
        const lenVlq = readVlq(bytes, pos);
        pos = lenVlq.nextOffset;
        const metaBytes = bytes.subarray(pos, Math.min(pos + lenVlq.value, trackEnd));
        pos += lenVlq.value;

        if (metaType === 0x03 && !trackName) {
          trackName = decodeTextBytes(metaBytes).trim();
        } else if (metaType === 0x01 || metaType === 0x05) {
          rawTextEvents.push({
            tick,
            track: trackIndex,
            type: metaType,
            bytes: new Uint8Array(metaBytes),
          });
        } else if (metaType === 0x51 && metaBytes.length === 3) {
          const microsecondsPerBeat = (metaBytes[0] << 16) | (metaBytes[1] << 8) | metaBytes[2];
          tempoEvents.push({ tick, microsecondsPerBeat });
        }
      } else if (byte === 0xf0 || byte === 0xf7) {
        pos += 1;
        const lenVlq = readVlq(bytes, pos);
        pos = lenVlq.nextOffset + lenVlq.value;
      } else {
        let status;
        if ((byte & 0x80) !== 0) {
          status = byte;
          pos += 1;
          runningStatus = status;
        } else {
          if (runningStatus === null) {
            throw new Error(`Invalid MIDI running status at offset ${pos}.`);
          }
          status = runningStatus;
        }

        const eventType = status & 0xf0;
        const channel = (status & 0x0f) + 1; // 1-based channel (1..16)
        channels.add(channel);

        if (eventType === 0xc0 || eventType === 0xd0) {
          const data1 = bytes[pos];
          pos += 1;
          if (eventType === 0xc0) {
            programs.push({ tick, channel, program: data1 });
          }
        } else {
          const data1 = bytes[pos];
          const data2 = bytes[pos + 1];
          pos += 2;

          if (eventType === 0x90 && data2 > 0) {
            const noteKey = `${channel}_${data1}`;
            const existing = activeNotes.get(noteKey);
            if (existing) {
              existing.endTick = tick;
              notes.push(existing);
            }
            activeNotes.set(noteKey, {
              noteNumber: data1,
              channel,
              velocity: data2,
              startTick: tick,
              endTick: tick,
            });
          } else if (eventType === 0x80 || (eventType === 0x90 && data2 === 0)) {
            const noteKey = `${channel}_${data1}`;
            const openNote = activeNotes.get(noteKey);
            if (openNote) {
              openNote.endTick = Math.max(tick, openNote.startTick + 1);
              notes.push(openNote);
              activeNotes.delete(noteKey);
            }
          }
        }
      }
    }

    for (const danglingNote of activeNotes.values()) {
      danglingNote.endTick = Math.max(tick, danglingNote.startTick + 1);
      notes.push(danglingNote);
    }

    if (tick > maxTick) {
      maxTick = tick;
    }

    rawTracks.push({
      index: trackIndex,
      name: trackName,
      channels: Array.from(channels).sort((a, b) => a - b),
      programs,
      notes,
    });

    offset = trackEnd;
  }

  const tempoMap = buildTempoMap(tempoEvents, division);
  const durationSec = tickToSeconds(maxTick, tempoMap, division);
  const requiredProgramsSet = new Set();

  const tracks = rawTracks.map((track) => {
    const timedNotes = track.notes
      .map((note) => ({
        ...note,
        startSec: tickToSeconds(note.startTick, tempoMap, division),
        endSec: tickToSeconds(note.endTick, tempoMap, division),
      }))
      .sort((a, b) => a.startTick - b.startTick || a.noteNumber - b.noteNumber);

    let minNote = Infinity;
    let maxNote = -Infinity;
    for (const note of timedNotes) {
      if (note.noteNumber < minNote) minNote = note.noteNumber;
      if (note.noteNumber > maxNote) maxNote = note.noteNumber;
    }

    const nonPercussionChannels = track.channels.filter((ch) => ch !== 10);
    const isPercussion = track.channels.length > 0 && nonPercussionChannels.length === 0;

    if (!isPercussion && timedNotes.length > 0) {
      const nonPercussionPrograms = track.programs.filter((p) => p.channel !== 10);
      if (nonPercussionPrograms.length === 0) {
        // General MIDI defaults to program 0 (Acoustic Grand Piano) if no Program Change precedes notes.
        requiredProgramsSet.add(0);
      } else {
        for (const prog of nonPercussionPrograms) {
          requiredProgramsSet.add(prog.program);
        }
        const firstNoteTick = timedNotes[0].startTick;
        if (nonPercussionPrograms[0].tick > firstNoteTick) {
          requiredProgramsSet.add(0);
        }
      }
    }

    return {
      index: track.index,
      name: track.name,
      channels: track.channels,
      isPercussion,
      programs: track.programs,
      noteCount: timedNotes.length,
      minNote: timedNotes.length > 0 ? minNote : null,
      maxNote: timedNotes.length > 0 ? maxNote : null,
      notes: timedNotes,
    };
  });

  const lyrics = extractLyrics(rawTextEvents, tempoMap, division);

  return {
    format,
    division,
    totalTicks: maxTick,
    durationSec,
    tempoMap,
    tracks,
    requiredPrograms: Array.from(requiredProgramsSet).sort((a, b) => a - b),
    lyrics,
  };
}
