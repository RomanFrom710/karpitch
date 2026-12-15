/**
 * Renders synchronized karaoke lyrics with syllable-level highlighting
 * (previous line, active line, and upcoming preview line).
 */
export class LyricsView {
  constructor(container) {
    this.container = container;
    this.lyrics = null;
    this.lastStateKey = null;
    this.renderPlaceholder('Drop a .kar or .mid file to view lyrics');
  }

  setLyrics(lyrics) {
    this.lyrics = lyrics;
    this.lastStateKey = null;

    if (!lyrics || !lyrics.hasLyrics) {
      this.renderPlaceholder('No lyrics found in this file');
      return;
    }

    this.update(0);
  }

  renderPlaceholder(message) {
    this.container.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'lyrics-empty';
    p.textContent = message;
    this.container.appendChild(p);
    this.lastStateKey = `placeholder:${message}`;
  }

  _findActivePosition(currentTimeSec) {
    const lines = this.lyrics.lines;
    if (lines.length === 0) {
      return { lineIndex: -1, tokenIndex: -1 };
    }

    // Before the first sung line starts, show line 0 as upcoming preview
    if (currentTimeSec < lines[0].startSec) {
      return { lineIndex: 0, tokenIndex: -1 };
    }

    let activeLineIndex = lines.length - 1;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const nextLine = lines[i + 1];
      const boundaryEnd = nextLine ? nextLine.startSec : line.endSec + 2;
      if (currentTimeSec >= line.startSec && currentTimeSec < boundaryEnd) {
        activeLineIndex = i;
        break;
      }
    }

    const activeLine = lines[activeLineIndex];
    let activeTokenIndex = -1;
    for (let j = 0; j < activeLine.tokens.length; j += 1) {
      const token = activeLine.tokens[j];
      if (currentTimeSec >= token.startSec) {
        activeTokenIndex = j;
      } else {
        break;
      }
    }

    return { lineIndex: activeLineIndex, tokenIndex: activeTokenIndex };
  }

  /**
   * Updates the rendered lyrics for the given playback timestamp.
   * Performs no DOM updates if the active line and syllable have not changed.
   *
   * @param {number} currentTimeSec
   */
  update(currentTimeSec) {
    if (!this.lyrics || !this.lyrics.hasLyrics) {
      return;
    }

    const { lineIndex, tokenIndex } = this._findActivePosition(currentTimeSec);
    const stateKey = `${lineIndex}:${tokenIndex}`;
    if (stateKey === this.lastStateKey) {
      return;
    }
    this.lastStateKey = stateKey;

    const lines = this.lyrics.lines;
    const prevLine = lineIndex > 0 ? lines[lineIndex - 1] : null;
    const currentLine = lines[lineIndex];
    const nextLine = lineIndex + 1 < lines.length ? lines[lineIndex + 1] : null;

    this.container.innerHTML = '';

    const prevEl = document.createElement('div');
    prevEl.className = 'lyrics-line lyrics-line-prev';
    prevEl.textContent = prevLine ? prevLine.tokens.map((t) => t.text).join('') : '';

    const currentEl = document.createElement('div');
    currentEl.className = 'lyrics-line lyrics-line-current';
    currentLine.tokens.forEach((token, idx) => {
      const span = document.createElement('span');
      if (idx < tokenIndex) {
        span.className = 'lyric-token lyric-token-sung';
      } else if (idx === tokenIndex) {
        span.className = 'lyric-token lyric-token-active';
      } else {
        span.className = 'lyric-token lyric-token-upcoming';
      }
      span.textContent = token.text;
      currentEl.appendChild(span);
    });

    const nextEl = document.createElement('div');
    nextEl.className = 'lyrics-line lyrics-line-next';
    nextEl.textContent = nextLine ? nextLine.tokens.map((t) => t.text).join('') : '';

    this.container.appendChild(prevEl);
    this.container.appendChild(currentEl);
    this.container.appendChild(nextEl);
  }
}
