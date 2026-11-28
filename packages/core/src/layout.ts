// Text on a 144-unit key: widths from the font's metrics, wrapping and shrinking a label into its box.

/**
 * Liberation Sans has Arial's metrics, so a Linux host that has it (or Windows with Arial) lays
 * text out as `textWidth` expects; DejaVu Sans (often fontconfig's pick) is about 10% wider.
 */
export const FONT_STACK = 'Helvetica, Arial, Liberation Sans, DejaVu Sans, sans-serif';

export const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

export const ellipsis = (s: string, max: number) =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

/** Approximate glyph width in em for a medium-weight sans font (Helvetica/Arial class). */
function glyphWidth(c: string): number {
  if (c === 'm' || c === 'M') return 0.86;
  if (c === 'W') return 0.98;
  if (c === 'w') return 0.74;
  if ('il.,\'":;!|`'.includes(c)) return 0.3;
  if (c === ' ') return 0.28;
  if ('tfrIj()[]{}/\\-'.includes(c)) return 0.36;
  if (c === '…') return 1;
  if (c >= 'A' && c <= 'Z') return 0.68;
  if (c >= '0' && c <= '9') return 0.56;
  return 0.54;
}

export const textWidth = (s: string, size: number): number =>
  [...s].reduce((w, c) => w + glyphWidth(c), 0) * size;

const TOKEN = /[^\s/_.-]+[/_.-]?|\s+/g;

/** Greedy wrap at separators (space, / - _ .) into lines no wider than `width`; long words are hard-broken. */
function wrap(text: string, size: number, width: number): string[] {
  const fits = (s: string) => textWidth(s, size) <= width;
  const lines: string[] = [];
  let cur = '';
  for (const part of text.match(TOKEN) ?? [text]) {
    let w = part.trim() === '' ? ' ' : part;
    if (cur === '' && w === ' ') continue;
    while (!fits(w)) {
      if (cur) {
        lines.push(cur.trimEnd());
        cur = '';
      }
      let n = w.length - 1;
      while (n > 1 && !fits(w.slice(0, n))) n--;
      lines.push(w.slice(0, n));
      w = w.slice(n);
    }
    if (!fits(cur + w)) {
      lines.push(cur.trimEnd());
      cur = w === ' ' ? '' : w;
    } else cur += w;
  }
  if (cur.trim()) lines.push(cur.trimEnd());
  return lines;
}

/** Cuts a line until it plus an ellipsis fits `width`. */
function truncate(line: string, size: number, width: number): string {
  let l = line.trimEnd();
  while (l.length > 0 && textWidth(`${l}…`, size) > width) l = l.slice(0, -1).trimEnd();
  return `${l}…`;
}

/** Name box: below the top line, 10% bottom margin; everything must stay inside. */
export const BOX = { top: 56, bottom: 130, width: 110 };
/** Line height factor and cap height factor: the first line's cap top always sits at BOX.top. */
export const LINE = 1.15;
export const CAP = 0.72;

const longestWord = (t: string, size: number) =>
  Math.max(0, ...(t.match(TOKEN) ?? []).map((w) => textWidth(w.trim(), size)));

/** Label font range: 12 is the smallest readable size, 20 the largest used for short names. */
const MIN_SIZE = 12;
const MAX_SIZE = 20;
/** Longer labels are cut here and end in an ellipsis. */
const MAX_LABEL_CHARS = 128;

/** Picks the largest font size (20..12) whose wrapped label fits the name box. */
export function layoutLabel(label: string): { lines: string[]; size: number } {
  const text = ellipsis(label.trim(), MAX_LABEL_CHARS);
  const fit = (size: number) => ({
    lines: wrap(text, size, BOX.width),
    max: Math.floor((BOX.bottom - BOX.top - size * 0.95) / (size * LINE)) + 1,
  });
  for (let size = MAX_SIZE; size > MIN_SIZE; size--) {
    const { lines, max } = fit(size);
    // Prefer a smaller font over breaking a word in the middle.
    if (lines.length <= max && longestWord(text, size) <= BOX.width) return { lines, size };
  }
  const { lines, max } = fit(MIN_SIZE);
  if (lines.length <= max) return { lines, size: MIN_SIZE };
  const cut = lines.slice(0, max);
  cut[max - 1] = truncate(`${cut[max - 1] ?? ''} ${lines[max] ?? ''}`, MIN_SIZE, BOX.width);
  return { lines: cut, size: MIN_SIZE };
}
