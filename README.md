# Karpitch

**Live demo:** https://romanfrom710.github.io/karpitch/

Browser-based `.kar` and `.mid` karaoke player with real-time microphone pitch detection and a scrolling piano-roll visualizer.

## Features

- **MIDI & KAR Playback**: Parses multi-track `.mid` and `.kar` files, loads General MIDI `FluidR3_GM` instruments via `soundfont-player`, and synthesizes channel 10 percussion with Web Audio.
- **Synchronized Karaoke Lyrics**: Extracts `Text Event` and `Lyric` meta-events with automatic UTF-8 / Windows-1251 decoding and syllable-by-syllable highlighting.
- **Logarithmic Piano-Roll Visualizer**: Displays target vocal track notes alongside your live microphone pitch trail (powered by `pitchy`) with real-time intonation accuracy feedback.
- **Vocal Track Controls**: Auto-detects the melody track, lets you switch the target track or mute the vocal guide instrument, and supports play/pause/stop/seek.
- **Key Transposition**: Transpose melodic playback and target pitch visualization using quick `±1 Oct` buttons, fine interval steps (`±1`, `±2`, `±5` semitones), or an exact interval selector (`-24` to `+24` semitones) while keeping channel 10 percussion unchanged.

## Getting Started

```bash
npm install
npm run dev
```

### Other Scripts

- `npm run build` — build the production bundle into `dist/`
- `npm run preview` — preview the production build locally
- `npm test` — run unit tests with Vitest

## Browser Requirements

- **Microphone access**: Required for live vocal pitch detection (`Enable Mic`). You can test your vocal pitch on the piano roll even before loading a song.
- **Network access**: `soundfont-player` fetches `FluidR3_GM` instrument samples from its default CDN when loading a song for the first time (cached for subsequent songs in the same session).
