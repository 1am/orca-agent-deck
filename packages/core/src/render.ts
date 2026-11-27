import type { DeckState } from './status.ts';
import { naturalMode, orcaIconArt, type IconMode } from './agent-icon-art.ts';
import { ORCA_ICONS } from './agent-icons.generated.ts';
import { claudeCharacter } from './claude-character.ts';
import { quotaName, quotaPick, type QuotaLevel, type QuotaView } from './quota.ts';

/** Everything the key renderer needs; produced by DeckController. */
export interface KeyModel {
  state: DeckState;
  /** Last known state shown with a link-broken badge. */
  stale?: boolean;
  label: string;
  line2: string;
  /** claude | codex | pi | other agent name. */
  agent?: string | null;
  /** Short host name for remote panes (top-right badge). */
  host?: string | null;
  /** Formatted key number (see formatKeyNumber), prefixed to the label as `5: title`. */
  keyNumber?: string | null;
  /** The pane Orca has selected right now: colours inverted, with a frame and a bold label. */
  focused?: boolean;
}

/** Positions of the working arc per turn. */
export const SPIN_STEPS = 8;

/** Spinning keys up to which the spinner advances on every 250 ms repaint tick (4 fps). */
const FULL_RATE_KEYS = 2;

/**
 * Does the spinner advance on this repaint tick (250 ms apart)? Elgato asks plugins to keep to
 * about 10 image updates per second (https://docs.elgato.com/guidelines/streamdeck/plugins/images-and-layouts),
 * which reads as a total, not per key. Up to 2 spinning keys turn at 4 fps (8 updates per second,
 * inside the guideline). With more, every other tick advances (2 fps): that is above the guideline
 * from 6 keys on (a full 32-key deck sends 64 per second) but no more than the quarter turn every
 * 500 ms the spinner made before, which hardware and Stream Deck Mobile have carried.
 */
export function spinnerAdvances(tick: number, workingCount: number): boolean {
  return workingCount <= FULL_RATE_KEYS || tick % 2 === 0;
}

export interface RenderOptions {
  /** Output size in px; the drawing is always 144 units wide so it stays crisp at 72 and 144. */
  size?: 72 | 144;
  highContrast?: boolean;
  /**
   * Spinner rotation in eighth turns (taken modulo `SPIN_STEPS`), advanced by the caller for
   * 'working' keys at the pace `spinnerAdvances` allows.
   */
  spin?: number;
}

/**
 * A-neo ground: diagonal two-stop gradient per state, darker top-left (behind the white marks),
 * lighter bottom-right, hue shifting like Elgato's Utility Icons (N1). Grey-purple for the states
 * that carry no colour meaning. `HIGH_CONTRAST` keeps flat, stronger colours.
 */
export const PALETTE: Record<DeckState, { from: string; to: string }> = {
  unmapped: { from: '#2a2a36', to: '#5c5c6e' },
  offline: { from: '#33303f', to: '#6a6878' },
  unreachable: { from: '#3a2f55', to: '#786e94' },
  idle: { from: '#2f3a66', to: '#6a86aa' },
  working: { from: '#3b30f5', to: '#12a8f0' },
  needs_input: { from: '#a84a04', to: '#e89c10' },
  awaiting_reply: { from: '#b0300c', to: '#f2762a' },
  completed: { from: '#0b6e5c', to: '#2bb85a' },
  error: { from: '#8a0c55', to: '#e3363c' },
  cancelled: { from: '#4a3866', to: '#85769c' },
};

const FOCUS_BG = '#f4f4f4';
/** Ink on the focused (light) key. */
const FOCUS_INK = '#16181d';

const HIGH_CONTRAST: Partial<Record<DeckState, { bg: string; fg: string }>> = {
  idle: { bg: '#000000', fg: '#ffffff' },
  working: { bg: '#0000cc', fg: '#ffffff' },
  needs_input: { bg: '#ffd400', fg: '#000000' },
  awaiting_reply: { bg: '#ff8c00', fg: '#000000' },
  completed: { bg: '#006400', fg: '#ffffff' },
  error: { bg: '#cc0000', fg: '#ffffff' },
};

/**
 * Smallest text on a 144 px key (the page-1 rule: nothing under 22 px): `MIN_AUX_PX`. Main text is
 * `MIN_MAIN_PX` (names, values, dates); a pane name may shrink to `MIN_PANE_PX` to fit.
 */
export const MIN_AUX_PX = 22;
export const MIN_PANE_PX = 24;
export const MIN_MAIN_PX = 28;

/** NEO-style depth: a black copy 2 px down-right at 28 % behind the white marks (N2). */
function shadowed(inner: string): string {
  return (
    `<g transform="translate(2 2)" opacity=".28">${inner.replace(/#ffffff/g, '#000000')}</g>` +
    inner
  );
}

/** Outline width of a text: 3 for 18..39 px, else 2 (N3). */
function outlineWidth(fs: number): number {
  return fs >= 18 && fs <= 39 ? 3 : 2;
}

/** One line of text with the key's ink; on a dark ground a black outline copy sits under it. */
function text(
  x: number | string,
  y: number | string,
  fs: number,
  str: string,
  o: { anchor?: string; weight?: number; ink?: string; outline?: boolean } = {},
): string {
  const attrs = `x="${x}" y="${y}" font-size="${fs}" font-weight="${o.weight ?? 600}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}`;
  const t = esc(str);
  const outline = o.outline ?? o.ink === undefined;
  return (
    (outline
      ? `<text ${attrs} fill="#000" stroke="#000" stroke-width="${outlineWidth(fs)}" stroke-linejoin="round" opacity=".45">${t}</text>`
      : '') + `<text ${attrs}${o.ink ? ` fill="${o.ink}"` : ''}>${t}</text>`
  );
}

/**
 * State icons on a 40 x 40 grid (A-neo: white with NEO-thick lines, 1.3 x the earlier widths),
 * drawn in `ink` with `cut` for the details cut out of the shape (shape differs per state).
 */
const ICONS: Record<DeckState, string> = {
  unmapped:
    '<circle cx="20" cy="20" r="12" fill="none" stroke="INK" stroke-width="4" stroke-linecap="round" stroke-dasharray="1 7"/>',
  offline:
    '<path d="M8 8 L32 32 M32 8 L8 32" stroke="INK" stroke-width="5.5" stroke-linecap="round" fill="none"/>',
  unreachable:
    '<path d="M8 8 L32 32 M32 8 L8 32" stroke="INK" stroke-width="5.5" stroke-linecap="round" fill="none"/>',
  idle: '<circle cx="20" cy="20" r="9" fill="INK"/>',
  working:
    '<path d="M20 6 A14 14 0 1 1 6 20" stroke="INK" stroke-width="6.6" stroke-linecap="round" fill="none"/>',
  needs_input:
    '<path d="M20 5 L36.5 33.5 Q38 36 35 36 L5 36 Q2 36 3.5 33.5 Z" fill="INK"/><path d="M20 15 V25 M20 30 V31.5" stroke="CUT" stroke-width="4" stroke-linecap="round" fill="none"/>',
  awaiting_reply:
    '<path d="M7 6 H33 Q37 6 37 10 V26 Q37 30 33 30 H21 L12 37 V30 H7 Q3 30 3 26 V10 Q3 6 7 6 Z" fill="INK"/><path d="M16.5 14 Q16.5 10.5 20 10.5 Q23.5 10.5 23.5 14 Q23.5 16.5 20 18.5 V20.5 M20 24 V25.5" stroke="CUT" stroke-width="3" stroke-linecap="round" fill="none"/>',
  completed:
    '<path d="M7 21 L16 30 L33 10" stroke="INK" stroke-width="7.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
  error:
    '<path d="M13 4 H27 L36 13 V27 L27 36 H13 L4 27 V13 Z" fill="INK"/><path d="M14 14 L26 26 M26 14 L14 26" stroke="CUT" stroke-width="4" stroke-linecap="round" fill="none"/>',
  cancelled: '<rect x="9" y="9" width="22" height="22" rx="6" fill="INK"/>',
};

/** The state icon drawn in `ink`, its cut-outs in `cut`. */
function stateIcon(state: DeckState, ink: string, cut: string): string {
  return ICONS[state].replaceAll('INK', ink).replaceAll('CUT', cut);
}

/**
 * Harness pictograms on a 24x24 grid, drawn as strokes in the badge's background colour.
 * Simplified original glyphs (no vendor artwork): spark for Claude Code, prompt for Codex,
 * pi for Pi, "#" for a plain shell, a split window for tmux without a detected agent. Agents
 * without a glyph show their first letter (see `harnessLabel`).
 */
const PICTOGRAM: Record<string, string> = {
  claude: '<path d="M12 5v14M5 12h14M7.1 7.1l9.8 9.8M16.9 7.1l-9.8 9.8"/>',
  codex: '<path d="M7 8.5l4.5 3.5L7 15.5M13 16h4.5"/>',
  pi: '<path d="M6.5 8.5h11M10 8.5l-.8 8.5M14.5 8.5v6.8q0 1.7 2 1.7"/>',
  shell: '<path d="M10 6.5l-1.2 11M15.2 6.5L14 17.5M6.5 10h11M6 14h11"/>',
  tmux: '<path d="M5 6.5h14v11H5zM12 6.5v11M12 12h7"/>',
  opencode: '<path d="M9.5 8L5.5 12l4 4M14.5 8l4 4-4 4"/>',
  droid: '<path d="M6.5 9.5h11v8h-11zM12 9.5v-3.5M9.5 13v1M14.5 13v1"/>',
  devin: '<path d="M12 5.5l5.5 3.2v6.6L12 18.5l-5.5-3.2V8.7zM12 12h.01"/>',
  gemini: '<path d="M12 5q1 5.5 7 7-6 1.5-7 7-1-5.5-7-7 6-1.5 7-7z"/>',
  copilot:
    '<path d="M4.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M12.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M11.5 12h1"/>',
  cursor: '<path d="M7.5 5.5l10 7-4.5 1-2 4.5z"/>',
  amp: '<path d="M13 5l-5 8h4l-1 6 5-8h-4z"/>',
};

/**
 * Per agent, how its badge is drawn when Orca has an icon for it (checked by eye in the render gallery at 72 and 144
 * px): `own` keeps our pictogram, `mask` tints Orca's icon with the key's colour, `chip` shows it as it is on the badge
 * disc. An agent not listed gets the natural mode (`naturalMode`).
 */
export const ICON_OVERRIDES: Readonly<Record<string, 'own' | IconMode>> = {
  // Round or filled logos on a transparent background: tinted they would be a plain disc.
  goose: 'chip',
  openclaude: 'chip',
  openclaw: 'chip',
  'qwen-code': 'chip',
};

/** Agent types Orca reports that have no pictogram, so a first letter is ambiguous between them. */
const LETTER_AGENTS = ['kimi', 'cline', 'qwen', 'goose', 'crush', 'aider'];

/** Letters for the badge of an agent without a pictogram (`kind` lower-case): two when another such agent starts alike. */
export function harnessLabel(kind: string): string {
  const first = kind.slice(0, 1).toUpperCase();
  const clash = LETTER_AGENTS.some(
    (a) => a !== kind && a.startsWith(kind.slice(0, 1).toLowerCase()),
  );
  return clash && kind.length > 1 ? first + kind.slice(1, 2).toLowerCase() : first;
}

/**
 * Liberation Sans has Arial's metrics, so a Linux host that has it (or Windows with Arial) lays
 * text out as `textWidth` expects; DejaVu Sans (often fontconfig's pick) is about 10% wider.
 */
const FONT_STACK = 'Helvetica, Arial, Liberation Sans, DejaVu Sans, sans-serif';

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

const ellipsis = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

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
  return isWide(c) ? 1 : 0.54;
}

/**
 * Characters drawn one em wide in a sans font: CJK ideographs, kana, full-width forms and the
 * CJK punctuation and symbols that Japanese pane names use (`・`, `｜`, `→`). Measured narrow
 * before, such a line was laid out as fitting and ran off the key's right edge.
 */
export function isWide(c: string): boolean {
  const p = c.codePointAt(0) ?? 0;
  return (
    (p >= 0x3000 && p <= 0x303f) || // CJK punctuation (、。「」)
    (p >= 0x3040 && p <= 0x30ff) || // kana
    (p >= 0x3200 && p <= 0x33ff) || // enclosed CJK, compatibility
    (p >= 0x4e00 && p <= 0x9fff) || // CJK ideographs
    (p >= 0xff00 && p <= 0xff60) || // full-width forms (Ａ！)：)
    (p >= 0xffe0 && p <= 0xffe6) || // full-width signs (｜→)
    (p >= 0x2000 && p <= 0x206f && p !== 0x2026) // general punctuation (—)
  );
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
function truncate(line: string, size: number, width: number, always = false): string {
  let l = [...line.trimEnd()];
  if (!always && textWidth(l.join(''), size) <= width) return l.join('');
  while (l.length > 0 && textWidth(`${l.join('')}…`, size) > width) l = l.slice(0, -1);
  return `${l.join('').trimEnd()}…`;
}

/** Name box: below the top line, 10% bottom margin; everything must stay inside. */
const BOX = { top: 56, bottom: 130, width: 110 };
/** Line height factor: the lines are this far apart. */
const LINE = 1.15;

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

/**
 * What a key says, as attributes of the root element: the replay suite reads the semantic state back from the image
 * through `decodeKey` instead of a second renderer. For an info key: state = tone, label = caption, line2 = value.
 */
const markers = (
  state: string,
  label: string,
  line2: string,
  agent?: string,
  number?: string | null,
) =>
  `data-state="${state}" data-label="${esc(label)}" data-line2="${esc(line2)}"` +
  (agent !== undefined ? ` data-agent="${esc(agent)}"` : '') +
  (number ? ` data-number="${esc(number)}"` : '') +
  ' ';

export interface DecodedKey {
  state: string;
  label: string;
  line2: string;
  agent?: string;
  number?: string;
}

/** Reads the markers back from a key image (an SVG string or a `data:image/svg+xml` URL); null when there are none. */
export function decodeKey(image: string): DecodedKey | null {
  const svg = image.startsWith('data:')
    ? decodeURIComponent(image.slice(image.indexOf(',') + 1))
    : image;
  const tag = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
  const attr = (name: string): string | undefined => {
    const v = new RegExp(`\\sdata-${name}="([^"]*)"`).exec(tag)?.[1];
    return v === undefined
      ? undefined
      : v
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&');
  };
  const state = attr('state');
  if (state === undefined) return null;
  const out: DecodedKey = { state, label: attr('label') ?? '', line2: attr('line2') ?? '' };
  const agent = attr('agent');
  const number = attr('number');
  if (agent !== undefined) out.agent = agent;
  if (number !== undefined) out.number = number;
  return out;
}

/**
 * The name a pane key shows: the key-number prefix (`5: `) and the role prefix before the first
 * bar (`Orchestrator｜`, `worker3｜`) are dropped; the key number is drawn as a map and the role
 * as a mark. Everything after the bar is the name; without a bar the whole label is.
 */
export function paneTitle(label: string): string {
  const raw = label.trim().replace(/^\s*\d+(·\d+)?\s*:\s*/, '');
  const bar = [...raw].findIndex((c) => c === '｜' || c === '|');
  const known = bar > 0 && /^(orchestrator|worker\d*)$/i.test(raw.slice(0, bar).trim());
  const name = known ? raw.slice(bar + 1).trim() : raw;
  // Trailing machine ids (run_0fcec170, 0fcec170) are not names.
  return name
    .split(/\s+/)
    .filter((t) => !/^(run_)?[0-9a-f]{8,}$/i.test(t))
    .join(' ');
}

/**
 * Pane name for the A-neo key: `MIN_MAIN_PX`, at most two lines in a 126 wide box; what does not
 * fit is cut with an ellipsis. The size never goes below the minimum, long names lose their tail.
 */
export function layoutPaneName(label: string): { lines: string[]; size: number } {
  const width = PANE_NAME_WIDTH;
  const title = ellipsis(paneTitle(label), 160);
  // 28 px when it fits in two lines, else as large as fits down to 24 px.
  for (let size = MIN_MAIN_PX; size >= MIN_PANE_PX; size--) {
    const lines = wrap(title, size, width);
    if (lines.length <= 2) return { lines, size };
  }
  // Nothing smaller: two lines at the minimum, the second ends in an ellipsis (the rest is cut).
  const size = MIN_PANE_PX;
  const lines = wrap(title, size, width);
  // The second line, with the rest of the name after it, is cut where it still ends in an ellipsis.
  const second = lines[1] ?? '';
  const rest = lines.slice(2).join(' ');
  const joined = second + (rest && !/[-_./\s]$/.test(second) ? ' ' : '') + rest;
  return { lines: [lines[0] ?? '', truncate(joined, size, width, true)], size };
}

/** Caption of an info key: `MIN_AUX_PX`, at most two lines, centred. */
export function layoutInfoCaption(caption: string): { lines: string[]; size: number } {
  const width = 124;
  const text = ellipsis(caption.trim(), 64);
  // 26 px when it fits on one line (page-1 sheet), else 24 px, else two lines at 22 px.
  for (const size of [26, 24]) if (textWidth(text, size) <= width) return { lines: [text], size };
  const size = MIN_AUX_PX;
  const lines = wrap(text, size, width);
  // The last word (the version after「slow updates」) broken over lines or cut: break before it
  // instead, when the words before it fit the key on one line. The first line may then come
  // nearer the edge than the usual 8 px (「slow updates」at 22 px leaves 3 px), never off the key;
  // the last word keeps the usual margin and ends in an ellipsis only when it is too long.
  const at = text.lastIndexOf(' ');
  if (at > 0 && lines.at(-1) !== (text.split(' ').pop() ?? text)) {
    const head = text.slice(0, at);
    if (textWidth(head, size) <= WIDE_CAPTION_WIDTH)
      return { lines: [head, truncate(text.slice(at + 1), size, width)], size };
  }
  if (lines.length <= 2) return { lines, size };
  const cut = lines.slice(0, 2);
  cut[1] = truncate(`${cut[1] ?? ''} ${lines.slice(2).join(' ')}`, size, width);
  return { lines: cut, size };
}

/** Margins of the 144-unit key. */
/** How far every text and mark stays from the key's edge (the frame Stream Deck draws). */
export const EDGE_PX = 8;
/**
 * A caption line that only reads whole at its full length (「slow updates」, 22 px) may come this
 * near the key's edge instead: textWidth is a little narrower than the drawn ink, which leaves 3 px
 * on the key on each side.
 */
export const WIDE_CAPTION_WIDTH = 144 - 2 * EDGE_PX + 12;
const MX = 12;
const MY = 12;
/** Room for a pane name: from `MX` to `EDGE_PX` short of the right edge, less the text's outline (1.5). */
export const PANE_NAME_WIDTH = 144 - EDGE_PX - MX - 2;
const RIGHT = 144 - MX;

/**
 * Deck map for the key number: cells of 6 with a gap of 2, row-major, `n` filled; page dots
 * under the grid for `P·K`. Sized from (0,0), translated by the caller.
 */
function deckMap(ink: string, keyNumber: string, unfilled: number): string {
  const s = keyNumber.trim();
  const pm = /^(\d+)\s*[·|]\s*(\d+)$/.exec(s);
  const page = pm ? Number(pm[1]) : null;
  const n = pm ? Number(pm[2]) : Number(s);
  if (!Number.isFinite(n) || n < 1) return '';
  const rows = Math.max(2, Math.ceil(n / 4));
  const cell = 6;
  const gap = 2;
  let out = '';
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < 4; c++) {
      const i = r * 4 + c + 1;
      out += `<rect x="${c * (cell + gap)}" y="${r * (cell + gap)}" width="${cell}" height="${cell}" rx="2" fill="${ink}" fill-opacity="${i === n ? 1 : unfilled}"/>`;
    }
  if (page !== null) {
    const dy = rows * (cell + gap) + 1;
    const w = 4 * cell + 3 * gap;
    const dots = Math.min(3, Math.max(1, page));
    const start = (w - (dots * 5 - 2)) / 2;
    for (let i = 0; i < dots; i++)
      out += `<circle cx="${(start + i * 5 + 1.5).toFixed(1)}" cy="${dy + 1.5}" r="1.5" fill="${ink}" fill-opacity="${i === dots - 1 ? 1 : unfilled}"/>`;
  }
  return out;
}

/** Host chip at the top right: rounded, translucent, the host name (7 characters at most) in `MIN_AUX_PX`. */
function hostChip(host: string, ink: string, chip: string, chipOpacity: number): string {
  // Seven characters at most; the chip may reach over the state icon, never over the name (y 56 down).
  const t = ellipsis(host, 7);
  const w = Math.max(30, textWidth(t, MIN_AUX_PX) + 14);
  return (
    `<g transform="translate(${(RIGHT - w).toFixed(1)} ${MY})">` +
    `<rect width="${w.toFixed(1)}" height="26" rx="13" fill="${chip}" fill-opacity="${chipOpacity}"/>` +
    text(w - 7, MY + 4, MIN_AUX_PX, t, { anchor: 'end', ink, outline: false, weight: 600 }) +
    `</g>`
  );
}

/** A key, A-neo: gradient ground, white marks with an offset shadow and thick lines, outlined text. */
export function renderKey(m: KeyModel, o: RenderOptions = {}): string {
  const size = o.size ?? 144;
  const hc = o.highContrast ? HIGH_CONTRAST[m.state] : undefined;
  const pal = PALETTE[m.state];
  const gid = `ga-${m.state}`;
  const focused = !!m.focused;
  // Light key when focused: dark ink, no outline, state colour in the frame.
  const ink = focused ? FOCUS_INK : '#ffffff';
  const cut = focused ? FOCUS_BG : pal.from;
  const fg = focused ? FOCUS_INK : (hc?.fg ?? '#ffffff');
  const { lines, size: fs } = layoutPaneName(m.label);
  const nameTop = 58;
  const pitch = fs * 1.2;
  const first = nameTop + fs * 0.72;
  const name = lines
    .map((l, i) =>
      text(MX, (first + i * pitch).toFixed(1), fs, l, {
        weight: focused ? 700 : 600,
        ink: fg,
        outline: !focused,
      }),
    )
    .join('');
  // A pane with no detected agent but a live mapping is a plain shell.
  // Orca's agent type, lower-cased once here for the pictogram and letter lookups.
  const kind = (m.agent ? m.agent : m.state === 'unmapped' ? '' : 'shell').toLowerCase();
  // Lookup: an own pictogram where the override table says so, else Orca's icon, else our pictogram, else a letter.
  const override = ICON_OVERRIDES[kind];
  const orca = kind && override !== 'own' ? ORCA_ICONS[kind] : undefined;
  const glyph = orca
    ? ''
    : kind
      ? (PICTOGRAM[kind] ??
        `<text x="12" y="${12 + MIN_AUX_PX * 0.36}" font-size="${MIN_AUX_PX}" font-weight="600" text-anchor="middle" fill="${cut}" stroke="none">${esc(harnessLabel(kind))}</text>`)
      : '';
  const mode: IconMode | null = orca
    ? override === 'mask' || override === 'chip'
      ? override
      : naturalMode(orca)
    : null;
  const badge = orca
    ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="12" fill="${ink}" fill-opacity=".9"/><g transform="translate(${MX} ${MY})">${orcaIconArt(orca, mode!, cut)}</g>`
    : glyph
      ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="${MIN_AUX_PX * 0.62}" fill="${ink}" fill-opacity=".9"/><g transform="translate(${MX} ${MY})" fill="none" stroke="${cut}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`
      : '';
  // State icon: 34 px, spinning when working, dotted when unmapped; NEO depth on the white lines.
  const art = stateIcon(m.state, ink, cut);
  const icon =
    m.state === 'working'
      ? `<g transform="rotate(${(((o.spin ?? 0) % SPIN_STEPS) * 360) / SPIN_STEPS} 20 20)">${art}</g>`
      : art;
  const iconG = `<g transform="translate(${MX} ${MY}) scale(.85)" opacity="${m.state === 'unmapped' ? 0.7 : 1}">${icon}</g>`;
  // Top line: agent badge, then the state icon; the key map and host chip on the right.
  const unfilled = focused ? 0.3 : 0.35;
  let topRight = '';
  let bottomRight = '';
  if (m.keyNumber) {
    const map = deckMap(ink, m.keyNumber, unfilled);
    if (m.host) {
      topRight = hostChip(m.host, ink, focused ? FOCUS_INK : '#ffffff', focused ? 0.12 : 0.22);
      bottomRight = `<g transform="translate(${(RIGHT - 30 * 0.8).toFixed(1)} 118) scale(.8)">${map}</g>`;
    } else topRight = `<g transform="translate(102 ${MY})">${map}</g>`;
  } else if (m.host) {
    topRight = hostChip(m.host, ink, focused ? FOCUS_INK : '#ffffff', focused ? 0.12 : 0.22);
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(m.state, m.label, m.line2, kind, m.keyNumber) +
    `style="--bg:${hc?.bg ?? pal.from}" font-family="${FONT_STACK}" font-weight="600" color="${hc?.fg ?? '#ffffff'}" fill="${hc?.fg ?? '#ffffff'}">` +
    `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${pal.from}"/><stop offset="1" stop-color="${pal.to}"/></linearGradient></defs>` +
    // Flat colour under the gradient (the high-contrast theme shows it alone) keeps a plain ground readable.
    (hc
      ? `<rect width="144" height="144" fill="${hc.bg}"/>`
      : focused
        ? `<rect width="144" height="144" fill="${FOCUS_BG}"/>`
        : `<rect width="144" height="144" fill="${pal.from}"/><rect width="144" height="144" fill="url(#${gid})"/>`) +
    badge +
    (focused ? iconG : shadowed(iconG)) +
    topRight +
    name +
    bottomRight +
    (m.focused
      ? `<rect data-focus="1" x="4" y="4" width="136" height="136" rx="10" fill="none" stroke="${pal.from}" stroke-width="10"/>`
      : '') +
    `</svg>`
  );
}

/** A key that shows one big value (Status / Attention): colour of `tone`, value in the middle, caption below. */
export interface InfoModel {
  tone: DeckState;
  value: string;
  caption: string;
}

export function renderInfoKey(m: InfoModel, o: RenderOptions = {}): string {
  const size = o.size ?? 144;
  const hc = o.highContrast ? HIGH_CONTRAST[m.tone] : undefined;
  const pal = PALETTE[m.tone];
  const gid = `ga-${m.tone}`;
  const fg = hc?.fg ?? '#ffffff';
  const cut = hc?.bg ?? pal.from;
  const { lines, size: cs } = layoutInfoCaption(m.caption);
  // One line sits at the bottom (y 132); two lines are stacked above it (pitch 1.15, both inside the key).
  const captionTop = lines.length === 1 ? 132 : 132 - cs * 1.15;
  const caption = lines
    .map((l, i) =>
      text(72, (captionTop + i * cs * 1.15).toFixed(1), cs, l, {
        anchor: 'middle',
        ink: fg,
        outline: !hc,
      }),
    )
    .join('');
  const vs = m.value.length > 3 ? 40 : 56;
  // Value above the caption block; the two never touch (page-1 sheet).
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(m.tone, m.caption, m.value) +
    `font-family="${FONT_STACK}" font-weight="600" fill="${fg}">` +
    `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${pal.from}"/><stop offset="1" stop-color="${pal.to}"/></linearGradient></defs>` +
    (hc
      ? `<rect width="144" height="144" fill="${hc.bg}"/>`
      : `<rect width="144" height="144" fill="${pal.from}"/><rect width="144" height="144" fill="url(#${gid})"/>`) +
    (hc
      ? `<g transform="translate(${MX} ${MY}) scale(.72)" opacity=".9">${stateIcon(m.tone, fg, cut)}</g>`
      : shadowed(
          `<g transform="translate(${MX} ${MY}) scale(.72)" opacity=".9">${stateIcon(m.tone, '#ffffff', cut)}</g>`,
        )) +
    text(72, (captionTop - cs * 0.78 - 8).toFixed(1), vs, m.value, {
      anchor: 'middle',
      ink: fg,
      outline: !hc,
    }) +
    caption +
    `</svg>`
  );
}

/**
 * Ground of a quota key by level: the `from` colour of the matching state (the level is told by
 * the ground), with a light end darkened just enough that white reads on it at 4.5:1 or better
 * (the number and the name are white on every level); unknown = unmapped.
 */
export const QUOTA_GROUND: Record<QuotaLevel, { from: string; to: string }> = {
  normal: { from: PALETTE.working.from, to: '#0d7cb2' },
  warning: { from: PALETTE.needs_input.from, to: '#9e6a0b' },
  critical: { from: PALETTE.error.from, to: '#da343a' },
  unknown: PALETTE.unmapped,
};

/** Relative luminance of a `#rrggbb` colour (WCAG). */
export function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

/** Light-to-dark luminance ratio of two `#rrggbb` colours (WCAG), at least 1. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Clock glyph on a 16 grid, drawn in `ink`, scaled to `size`. */
function clockGlyph(ink: string, size: number): string {
  return `<g transform="scale(${(size / 16).toFixed(4)})" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.5 A6.5 6.5 0 1 1 7.99 1.5"/><path d="M8 4 V8 L11 10"/></g>`;
}

/** Circular-arrow reset glyph on a 16 grid, drawn in `ink`, scaled to `size`. */
function resetGlyph(ink: string, size: number): string {
  return `<g transform="scale(${(size / 16).toFixed(4)})" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8 A5.5 5.5 0 1 1 8 2.5"/><path d="M8 0.5 L11 2.5 L8 4.5" fill="${ink}" stroke="none"/></g>`;
}

const pct = (v: number | null) => (v === null ? '—' : `${v}%`);

/** Width of the quota character on the key (16 x 12 grid: 44 x 33 px). */
export const QUOTA_CHARACTER_PX = 44;

/**
 * The account name beside the character in a box `width` wide: `MIN_MAIN_PX` when it fits, else
 * smaller down to `MIN_AUX_PX`, else cut with an ellipsis at `MIN_AUX_PX`.
 */
export function fitQuotaName(name: string, width: number): { text: string; size: number } {
  for (let size = MIN_MAIN_PX; size > MIN_AUX_PX; size--)
    if (textWidth(name, size) <= width) return { text: name, size };
  return { text: truncate(name, MIN_AUX_PX, width), size: MIN_AUX_PX };
}

/**
 * "Claude の残り" key, one account: the Claude character (its face follows the quota), the account's
 * name, a ring when it is the account in use, the remaining share of session / weekly / Fable with
 * bars, and the next reset (or the age of the values, or when Orca retries) as the footer.
 * Every text on the key is white; the level is told by the ground alone.
 */
export function renderQuotaKey(q: QuotaView, o: RenderOptions = {}): string {
  const size = o.size ?? 144;
  const hc = o.highContrast ? HIGH_CONTRAST[QUOTA_STATE[q.level]] : undefined;
  const pal = QUOTA_GROUND[q.level];
  const gid = 'ga-quota';
  const fg = hc?.fg ?? '#ffffff';
  const ink = hc ? fg : '#ffffff';
  // Layout of the page-1 sheet (案 3): character and name on top, the lower of W and F as one big number,
  // the date line at the bottom. Letter and date 28 px; the number 44 px.
  // The character is 44 px wide (33 tall) so the face reads at 1x; the name sits beside it, inside the ring
  // with it, and shrinks from 28 px to 22 px (then is cut) to stay 8 px short of the right edge.
  const chSize = QUOTA_CHARACTER_PX;
  const chY = 3;
  const name = quotaName(q.index, q.name);
  const fs = MIN_MAIN_PX;
  const pick = quotaPick(q.weekly, q.fable);
  const character = `<g transform="translate(${MX} ${chY})">${claudeCharacter(q.expression, { size: chSize, shadow: !hc })}</g>`;
  const nameX = MX + chSize + 6;
  const nameBox = 144 - EDGE_PX - 10 - nameX;
  const fitted = fitQuotaName(name, nameBox);
  const nameY = chY + (chSize * 12) / 16 / 2 + fitted.size * 0.36;
  const ringW = nameX + textWidth(fitted.text, fitted.size) + 10 - (MX - 5);
  const activeRing = q.active
    ? `<rect x="${MX - 5}" y="1" width="${ringW.toFixed(1)}" height="40" rx="20" fill="none" stroke="${ink}" stroke-width="2.5"/>`
    : '';
  const letter = pick.window ? pick.letter : '—';
  const value = pick.window?.remaining ?? null;
  const body =
    text(MX, 68, fs, letter, { ink: fg, outline: !hc }) +
    text(RIGHT, 107, 44, pct(value), { anchor: 'end', ink: fg, outline: !hc });
  // Date line: the reset of the shown window; or, when the values are not fresh, a clock and the time.
  const fY = 133;
  const footerInk = q.footer.kind === 'reset' || q.footer.kind === 'none' ? fg : '#ffd27a';
  const glyph =
    q.footer.kind === 'reset'
      ? resetGlyph(footerInk, 24)
      : q.footer.kind === 'none'
        ? ''
        : clockGlyph(footerInk, 24);
  const footer =
    (glyph ? `<g transform="translate(${MX} ${fY - 22})">${glyph}</g>` : '') +
    text(glyph ? MX + 28 : MX, fY, fs, q.footer.text, { ink: footerInk, outline: !hc });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers('quota', name, pct(value), undefined, String(q.index)) +
    `data-level="${q.level}" data-expression="${q.expression}" data-active="${q.active}" ` +
    `font-family="${FONT_STACK}" font-weight="600" fill="${fg}">` +
    `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${pal.from}"/><stop offset="1" stop-color="${pal.to}"/></linearGradient></defs>` +
    (hc
      ? `<rect width="144" height="144" fill="${hc.bg}"/>`
      : `<rect width="144" height="144" fill="${pal.from}"/><rect width="144" height="144" fill="url(#${gid})"/>`) +
    activeRing +
    character +
    text(nameX, nameY.toFixed(1), fitted.size, fitted.text, { ink: fg, outline: !hc }) +
    body +
    footer +
    `</svg>`
  );
}

/** State whose high-contrast colour a quota level borrows. */
const QUOTA_STATE: Record<QuotaLevel, DeckState> = {
  normal: 'working',
  warning: 'needs_input',
  critical: 'error',
  unknown: 'unmapped',
};

/** Status key content: health mode and the worst problem. */
export function statusInfo(o: {
  mode: 'live' | 'degraded' | 'down';
  version: string | null;
  unsupported: boolean;
  badResponse?: boolean;
  hostsDown: number;
}): InfoModel {
  if (o.mode === 'down') return { tone: 'offline', value: 'OFF', caption: 'Orca not running' };
  if (o.unsupported) return { tone: 'error', value: '!', caption: `Orca ${o.version} too old` };
  if (o.badResponse) return { tone: 'error', value: '!', caption: 'unexpected Orca response' };
  if (o.hostsDown > 0) {
    return {
      tone: 'idle',
      value: String(o.hostsDown),
      caption: o.hostsDown === 1 ? 'host down' : 'hosts down',
    };
  }
  return o.mode === 'live'
    ? { tone: 'completed', value: 'OK', caption: `live ${o.version ?? ''}`.trim() }
    : { tone: 'idle', value: 'OK', caption: `slow updates ${o.version ?? ''}`.trim() };
}

/**
 * Attention key content: number of urgent panes, coloured by the most urgent state, plus "+N" for
 * the ones that are on no key.
 */
export function attentionInfo(urgent: number, top: DeckState | null, offDeck = 0): InfoModel {
  if (urgent === 0 || !top) return { tone: 'unmapped', value: '0', caption: 'all calm' };
  const caption = top === 'error' ? 'errors' : 'need you';
  return {
    tone: top,
    value: String(urgent),
    caption: offDeck > 0 ? `${caption} +${offDeck}` : caption,
  };
}
