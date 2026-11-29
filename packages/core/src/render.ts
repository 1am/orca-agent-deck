import type { DeckState } from './status.ts';
import { orcaIconArt, type IconMode } from './agent-icon-art.ts';
import { ORCA_ICONS } from './agent-icons.generated.ts';
import {
  QUOTA_WINDOW_LABEL,
  quotaWindowKeys,
  type QuotaLevel,
  type QuotaProvider,
  type QuotaView,
  type QuotaWindowKey,
} from './quota.ts';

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
 * Key ground in the exported legacy shape. Refine-3 uses the same near-black ground for every
 * state; state is told by `STATE_ACCENT` in the segmented rail, never by the ground.
 */
export const PALETTE: Record<DeckState, { from: string; to: string }> = {
  unmapped: { from: '#0b0d10', to: '#0b0d10' },
  offline: { from: '#0b0d10', to: '#0b0d10' },
  unreachable: { from: '#0b0d10', to: '#0b0d10' },
  idle: { from: '#0b0d10', to: '#0b0d10' },
  working: { from: '#0b0d10', to: '#0b0d10' },
  needs_input: { from: '#0b0d10', to: '#0b0d10' },
  awaiting_reply: { from: '#0b0d10', to: '#0b0d10' },
  completed: { from: '#0b0d10', to: '#0b0d10' },
  error: { from: '#0b0d10', to: '#0b0d10' },
  cancelled: { from: '#0b0d10', to: '#0b0d10' },
};

const KEY_BG = '#0b0d10';
const INK = '#f6f7f4';
const DIM = '#a7adb6';
const TRACK = '#293039';

/**
 * Smallest text on a 144 px key (the page-1 rule: nothing under 22 px): `MIN_AUX_PX`. Main text is
 * `MIN_MAIN_PX` (names, values, dates); a pane name may shrink to `MIN_PANE_PX` to fit.
 */
export const MIN_AUX_PX = 22;
export const MIN_PANE_PX = 26;
export const MIN_MAIN_PX = 26;

/** One flat line of text with the key's ink: refine-3 has no outline, shadow or glow. */
function text(
  x: number | string,
  y: number | string,
  fs: number,
  str: string,
  o: { anchor?: string; weight?: number; ink?: string; outline?: boolean } = {},
): string {
  const attrs = `x="${x}" y="${y}" font-size="${fs}" font-weight="${o.weight ?? 600}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}`;
  return `<text ${attrs} fill="${o.ink ?? INK}">${esc(str)}</text>`;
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
  if (c === '%') return 0.89;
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
  // 28 px when it fits in two lines, else as large as fits down to the 26 px lower bound.
  for (let size = MIN_MAIN_PX + 2; size >= MIN_PANE_PX; size--) {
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
  // The last word (usually the version) broken over lines or cut: break before it instead, when
  // the words before it fit the key on one line. The last word ends in an ellipsis only when it is too long.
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
  const cell = 5;
  const gap = 3;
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

/** Accent colour of each pane state. It appears in the segmented rail only. */
export const STATE_ACCENT: Record<DeckState, string> = {
  unmapped: '#5f6873',
  offline: '#5f6873',
  unreachable: '#5f6873',
  idle: '#858f9d',
  working: '#4da3ff',
  needs_input: '#ffb02e',
  awaiting_reply: '#ff8a3d',
  completed: '#43d68a',
  error: '#ff5267',
  cancelled: '#5f6873',
};

const HC_ACCENT: Partial<Record<DeckState, string>> = {
  idle: '#c8d0da',
  working: '#37b7ff',
  needs_input: '#ffd400',
  awaiting_reply: '#ff8c00',
  completed: '#00d364',
  error: '#ff3344',
};

const accent = (state: DeckState, highContrast = false) =>
  (highContrast ? HC_ACCENT[state] : undefined) ?? STATE_ACCENT[state];

/** Three short segments: the single coloured status mark of refine-3. */
function rail(
  x: number,
  y: number,
  segment: number,
  gap: number,
  height: number,
  color: string,
): string {
  return [0, 1, 2]
    .map(
      (i) =>
        `<rect x="${x + i * (segment + gap)}" y="${y}" width="${segment}" height="${height}" rx="2" fill="${color}"/>`,
    )
    .join('');
}

/** A pane key, refine-3: flat near-black ground, white icon and label, one segmented colour rail. */
export function renderKey(m: KeyModel, o: RenderOptions = {}): string {
  const size = o.size ?? 144;
  const highContrast = o.highContrast === true;
  const focused = !!m.focused;
  const ink = INK;
  const cut = KEY_BG;
  const color = accent(m.state, highContrast);
  const { lines, size: fs } = layoutPaneName(m.label);
  const one = lines.length === 1;
  const pitch = fs * 1.16;
  const first = one ? 101 : 58 + fs * 0.72;
  // A key with no pane says so (a dim 「空き」 where the pane's name would be): a blank key reads as a
  // dead one, and a press on it does nothing but show the alert (0.3.10).
  const empty = m.state === 'unmapped' && lines.length === 0;
  const name = empty
    ? text(MX, 70, 24, '空き', { ink: '#c9ced6', weight: 600 })
    : lines
        .map((l, i) =>
          text(MX, (first + i * pitch).toFixed(1), fs, l, {
            weight: focused ? 700 : 650,
            ink,
          }),
        )
        .join('');
  // A pane with no detected agent but a live mapping is a plain shell.
  const kind = (m.agent ? m.agent : m.state === 'unmapped' ? '' : 'shell').toLowerCase();
  const override = ICON_OVERRIDES[kind];
  const orca = kind && override !== 'own' ? ORCA_ICONS[kind] : undefined;
  const glyph = orca
    ? ''
    : kind
      ? (PICTOGRAM[kind] ??
        `<text x="12" y="${12 + MIN_AUX_PX * 0.36}" font-size="${MIN_AUX_PX}" font-weight="600" text-anchor="middle" fill="${cut}" stroke="none">${esc(harnessLabel(kind))}</text>`)
      : '';
  // Orca's artwork is always reduced to a dark-on-white mark here: the rail is the only coloured element.
  const badge = orca
    ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="12" fill="${INK}" fill-opacity=".94"/><g transform="translate(${MX} ${MY})">${orcaIconArt(orca, 'mask', cut)}</g>`
    : glyph
      ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="${MIN_AUX_PX * 0.62}" fill="${INK}" fill-opacity=".94"/><g transform="translate(${MX} ${MY})" fill="none" stroke="${cut}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`
      : '';
  const art = stateIcon(m.state, ink, cut);
  const icon =
    m.state === 'working'
      ? `<g transform="rotate(${(((o.spin ?? 0) % SPIN_STEPS) * 360) / SPIN_STEPS} 20 20)">${art}</g>`
      : art;
  const iconG = `<g transform="translate(${MX} ${MY}) scale(.85)" opacity="${m.state === 'unmapped' ? 0.7 : 1}">${icon}</g>`;
  let topRight = '';
  let middleRight = '';
  if (m.keyNumber) {
    const map = deckMap(ink, m.keyNumber, 0.35);
    if (m.host) {
      topRight = hostChip(m.host, ink, TRACK, 1);
      middleRight = `<g transform="translate(${(RIGHT - 23 * 0.8).toFixed(1)} 44) scale(.8)">${map}</g>`;
    } else topRight = `<g transform="translate(102 ${MY})">${map}</g>`;
  } else if (m.host) {
    topRight = hostChip(m.host, ink, TRACK, 1);
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(m.state, m.label, m.line2, kind, m.keyNumber) +
    `style="--bg:${KEY_BG}" font-family="${FONT_STACK}" font-weight="600" color="${INK}" fill="${INK}">` +
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    badge +
    iconG +
    topRight +
    middleRight +
    name +
    rail(12, 124, 36, 6, highContrast ? 9 : 7, color) +
    (focused
      ? `<rect data-focus="1" x="4" y="4" width="136" height="136" rx="10" fill="none" stroke="${INK}" stroke-width="3"/>`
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
  const highContrast = o.highContrast === true;
  const color = accent(m.tone, highContrast);
  const { lines, size: cs } = layoutInfoCaption(m.caption);
  const two = lines.length > 1;
  // One-line captions use the sample's roomy grid. Two 22 px lines cannot fit below that rail, so
  // long captions use a compact grid: value and rail move up, the two baselines sit at 112/135.
  const captionTop = two ? 112 : 130;
  const captionPitch = two ? 23 : cs * 1.15;
  const caption = lines
    .map((l, i) =>
      text(72, (captionTop + i * captionPitch).toFixed(1), cs, l, {
        anchor: 'middle',
        ink: DIM,
      }),
    )
    .join('');
  const vs = m.value.length > 3 ? 40 : /\d/.test(m.value) ? 56 : 50;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(m.tone, m.caption, m.value) +
    `font-family="${FONT_STACK}" font-weight="600" fill="${INK}">` +
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    text(72, two ? 70 : 76, vs, m.value, { anchor: 'middle', ink: INK, weight: 700 }) +
    rail(22, two ? 82 : 96, 28, 8, highContrast ? 9 : 7, color) +
    caption +
    `</svg>`
  );
}

/** The flat quota ground. The level is no longer told by the ground at all; this stays exported for callers measuring contrast. */
export const QUOTA_GROUND: Record<QuotaLevel, { from: string; to: string }> = {
  normal: { from: KEY_BG, to: KEY_BG },
  warning: { from: KEY_BG, to: KEY_BG },
  critical: { from: KEY_BG, to: KEY_BG },
  unknown: { from: KEY_BG, to: KEY_BG },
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

const QUOTA_ACCENT: Record<QuotaLevel, string> = {
  normal: '#43d68a',
  warning: '#ffb02e',
  critical: '#ff5267',
  unknown: '#858f9d',
};
const QUOTA_WAITING = '#ffb02e';
const QUOTA_NONE = '#5f6873';

/** Clock glyph on a 16 grid, drawn in `ink`, scaled to `size`. */
function clockGlyph(ink: string, size: number): string {
  return `<g transform="scale(${(size / 16).toFixed(4)})" fill="none" stroke="${ink}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.5 A6.5 6.5 0 1 1 7.99 1.5"/><path d="M8 4 V8 L11 10"/></g>`;
}

/** Circular-arrow reset glyph on a 16 grid, drawn in `ink`, scaled to `size`. */
function resetGlyph(ink: string, size: number): string {
  return `<g transform="scale(${(size / 16).toFixed(4)})" fill="none" stroke="${ink}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8 A5.5 5.5 0 1 1 8 2.5"/><path d="M8 0.5 L11 2.5 L8 4.5" fill="${ink}" stroke="none"/></g>`;
}

const pct = (v: number | null) => (v === null ? '—' : `${v}%`);

/** Width of the retired quota character, kept for compatibility with older callers. Never drawn in refine-3. */
export const QUOTA_CHARACTER_PX = 44;

/**
 * Account name at 26/24/22 px, then ellipsized at 22 px. The width passed by the renderer accounts
 * for the big number, so a six-letter name such as `renota` is not cut merely because it is six letters.
 */
export function fitQuotaName(name: string, width: number): { text: string; size: number } {
  if ([...name].length > 6)
    return {
      text: truncate(name, MIN_AUX_PX, Math.min(width, textWidth(name, MIN_AUX_PX) - 0.1)),
      size: MIN_AUX_PX,
    };
  for (const size of [26, 24, MIN_AUX_PX])
    if (textWidth(name, size) <= width + 0.01) return { text: name, size };
  return { text: truncate(name, MIN_AUX_PX, width), size: MIN_AUX_PX };
}

const PERCENT_GAP = 0;
const NUMBER_RIGHT_INK = 140;
/** Drawn ink is this much wider than the `textWidth` advance model; right-edge rules multiply by it. */
export const TEXT_INK_SCALE = 1.045;
/** The footer line ends this short of the key's right edge (4 px), whatever its text. */
export const QUOTA_FOOTER_RIGHT_INK = 140;
/** The footer text starts here when the whole text fits after a glyph drawn at the margin. */
const FOOTER_GLYPH_X = MX + 23;

/** Raster-ink width of digits plus percent sign at the given sizes. */
function pctWidth(value: number, digitSize: number, percentSize: number): number {
  return (
    textWidth(String(Math.round(value)), digitSize) +
    PERCENT_GAP +
    textWidth('%', percentSize) * TEXT_INK_SCALE
  );
}

/** Largest digit size (never below the main-text minimum) whose percent group fits `maxWidth` of raster ink. */
function fitDigitSize(
  value: number | null,
  maxWidth: number,
  start = 34,
  percentSize = MIN_AUX_PX,
): number {
  if (value === null) return start;
  for (let size = start; size >= MIN_MAIN_PX; size--)
    if (pctWidth(value, size, percentSize) <= maxWidth) return size;
  return MIN_MAIN_PX;
}

function quotaAccent(q: QuotaView, value: number | null, highContrast: boolean): string {
  if (value === null) return QUOTA_NONE;
  if (q.waiting || value === 0) return highContrast ? '#ffd400' : QUOTA_WAITING;
  if (q.stale) return QUOTA_ACCENT.unknown;
  const base = QUOTA_ACCENT[q.level];
  if (!highContrast) return base;
  if (q.level === 'normal') return '#00d364';
  if (q.level === 'warning') return '#ffd400';
  if (q.level === 'critical') return '#ff3344';
  return base;
}

function meter(
  x: number,
  y: number,
  w: number,
  h: number,
  fraction: number | null,
  color: string,
  o: { opacity?: number; emptyMark?: boolean } = {},
): string {
  const track = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${TRACK}"/>`;
  if (fraction === null) return track;
  const f = Math.max(0, Math.min(1, fraction));
  if (f <= 0)
    return (
      track +
      (o.emptyMark
        ? `<rect x="${x}" y="${y}" width="${Math.max(8, h * 2)}" height="${h}" rx="${h / 2}" fill="none" stroke="${color}" stroke-width="2"/>`
        : '')
    );
  const fw = Math.max(h, w * f);
  return (
    track +
    `<rect x="${x}" y="${y}" width="${fw.toFixed(1)}" height="${h}" rx="${h / 2}" fill="${color}"${o.opacity !== undefined ? ` opacity="${o.opacity}"` : ''}/>`
  );
}

function quotaBarRow(
  q: QuotaView,
  key: QuotaWindowKey,
  label: string,
  y: number,
  minKey: string | null,
  color: string,
): string {
  const value = q[key]?.remaining ?? null;
  const isMin = key === minKey && value !== null;
  const fill = isMin ? color : INK;
  const opacity = q.stale ? 0.72 : isMin ? 1 : 0.78;
  return (
    text(12, y, MIN_AUX_PX, label, { ink: isMin ? INK : DIM, weight: isMin ? 700 : 600 }) +
    meter(80, y - 15, 52, 6.5, value === null ? null : value / 100, fill, {
      opacity,
      emptyMark: value === 0,
    })
  );
}

/** Defensive display name: never a whole e-mail address, even when a caller hand-builds a model. */
function displayQuotaName(index: number, name: string): string {
  const raw = name.trim();
  const local = raw.includes('@') ? (raw.split('@', 1)[0] ?? '') : raw;
  return local && !/\s/.test(local) ? local : `A${index}`;
}

/**
 * Rows of quota bars. Claude keeps the three rows of 0.3.4 exactly; provider-wide keys show the
 * windows Orca actually reports (or session/weekly placeholders before the first read).
 */
function quotaRows(
  q: QuotaView,
  provider: QuotaProvider,
): { key: QuotaWindowKey; label: string; window: NonNullable<QuotaView['session']> | null }[] {
  const all = quotaWindowKeys(provider).map((key) => ({
    key,
    label: QUOTA_WINDOW_LABEL[key],
    window: q[key] ?? null,
  }));
  if (provider === 'claude') return all;
  const present = all.filter((row) => row.window !== null);
  return present.length > 0 ? present : all.filter((row) => row.key !== 'monthly');
}

/**
 * "AI の残り" key, refine-3: flat black ground, the account or provider name, the weekly
 * all-model remaining share as the big number, thin bars with readable window names, and the selected
 * window's reset. A provider sign-in failure replaces the number with a short Japanese notice.
 */
export function quotaFooterText(q: QuotaView): string {
  return q.footer.text
    ? q.footer.kind === 'reset' && q.footer.letter
      ? `${q.footer.letter}${q.footer.text}`
      : q.footer.text
    : q.footer.kind === 'none'
      ? '未取得'
      : '';
}

/**
 * The footer line, decided with the same numbers it is drawn with: x + textWidth(text, MIN_AUX_PX) *
 * TEXT_INK_SCALE <= QUOTA_FOOTER_RIGHT_INK. The reset arrow comes first when the text without
 * its window letter fits after it (the key shows the weekly window by itself, so the letter is
 * redundant); then the whole text at the margin, dropping the letter when that is still too wide
 * (two-digit hours, three-digit days), so `あと23時間` loses nothing the key has not said.
 * Only an absurd text (five-digit days) is shifted left, never nearer than 4 px to the edge.
 */
export function quotaFooterLayout(q: QuotaView): {
  text: string;
  x: number;
  glyph: 'reset' | 'clock' | null;
} {
  const glyph =
    q.footer.kind === 'reset'
      ? 'reset'
      : q.footer.kind === 'last' || q.footer.kind === 'retry'
        ? 'clock'
        : null;
  const full = quotaFooterText(q);
  if (!full) return { text: '', x: MX, glyph: null };
  const width = (s: string) => textWidth(s, MIN_AUX_PX) * TEXT_INK_SCALE;
  const withoutLetter = full.slice(q.footer.letter?.length ?? 0);
  const fits = (x: number, s: string) => x + width(s) <= QUOTA_FOOTER_RIGHT_INK;
  if (glyph && fits(FOOTER_GLYPH_X, withoutLetter))
    return { text: withoutLetter, x: FOOTER_GLYPH_X, glyph };
  if (fits(MX, full)) return { text: full, x: MX, glyph: null };
  if (withoutLetter !== full && fits(MX, withoutLetter))
    return { text: withoutLetter, x: MX, glyph: null };
  return { text: full, x: Math.max(4, QUOTA_FOOTER_RIGHT_INK - width(full)), glyph: null };
}

/** What the kept mark says about the wait: the whole interval when it is not known, else what is left of it. */
export function keptWaitText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !(ms > 0)) return '2 分待ち';
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `あと${Math.ceil(s / 60)}分` : `あと${Math.max(1, s)}秒`;
}

/**
 * The neutral mark of a press that kept its previous answer (0.3.12): `svg`, the key's own image,
 * with a band over its middle that says so in two short lines (`what` in ink, `wait` dim). Neither
 * the OK mark nor the alert: nothing was read, so nothing can be vouched for, but the press is
 * seen. Shown for a moment by the key; the log says `kept` as before. The band is opaque and covers
 * the rows between the name and number on top and the date line below (nothing shows through); its
 * lines are kept inside it (136 px) whatever they are. Its lower edge is 110 (0.3.13: it was 118),
 * above the footer's glyph and text (which start at 115), so the footer is never covered.
 */
export function withKeptMark(svg: string, what: string, wait: string): string {
  const fit = (s: string): { text: string; size: number } => {
    for (const size of [MIN_AUX_PX, 20, 18])
      if (textWidth(s, size) * TEXT_INK_SCALE <= 124) return { text: s, size };
    return { text: truncate(s, 18, 124), size: 18 };
  };
  const a = fit(what);
  const b = fit(wait);
  return svg.replace(
    '</svg>',
    `<rect x="4" y="38" width="136" height="72" rx="8" fill="${KEY_BG}" stroke="${TRACK}" stroke-width="1" data-kept="band"/>` +
      `<text x="72" y="67" font-size="${a.size}" font-weight="700" text-anchor="middle" fill="${INK}">${esc(a.text)}</text>` +
      `<text x="72" y="94" font-size="${b.size}" font-weight="600" text-anchor="middle" fill="${DIM}">${esc(b.text)}</text>` +
      `</svg>`,
  );
}

/** The AI の残り key's kept mark: its own image with「前の値」and how long a new read waits. */
export function renderQuotaKeptMark(q: QuotaView, waitMs: number | null | undefined): string {
  return withKeptMark(renderQuotaKey(q), '前の値', keptWaitText(waitMs));
}

/**
 * The AI の残り key's mark of an account switch (0.3.15): its own image with a band over its middle
 * that says `what` in ink (「切替?」,「使用中」,「✓ 切替済」) and `note` dim below (a short reason, or
 * ''). Small on purpose: the key is a number, the mark only says what the press came to.
 */
export function renderQuotaMark(q: QuotaView, what: string, note = ''): string {
  return withKeptMark(renderQuotaKey(q), what, note);
}

export function renderQuotaKey(q: QuotaView, o: RenderOptions = {}): string {
  const size = o.size ?? 144;
  const highContrast = o.highContrast === true;
  const provider = q.provider ?? 'claude';
  const signin = q.providerError === 'signin';
  // A key read by name (its id is not in Orca's list) shows that account's numbers, not the notice.
  const missing = q.accountMissing === true && q.matchedByName !== true;
  const value = signin || missing ? null : (q.weekly?.remaining ?? null);
  const color = signin || missing ? QUOTA_WAITING : quotaAccent(q, value, highContrast);
  let digitSize = 34;
  let fitted = { text: displayQuotaName(q.index, q.name), size: 26 };
  let numberLeft = NUMBER_RIGHT_INK - 44;
  const rawName = displayQuotaName(q.index, q.name);
  const standardNameX = q.active ? 20 : MX;
  let nameX = standardNameX;
  // Keep visual room between the name and digits: 7.5 px in the advance model is about 6 px of
  // rendered ink after font side bearings. The name is first reduced 26→24→22 px; only when
  // even 22 px does not fit is the digit reduced, never below 26 px.
  // The final 100%-style edge case may move an inactive long name 7 px left (still inside the
  // 4 px outer-text rule); ordinary keys keep the sample's left alignment.
  for (const start of [34, 32, 30, 28, 26]) {
    digitSize = fitDigitSize(value, 80, start, MIN_AUX_PX);
    const nw = value === null ? textWidth('—', digitSize) : pctWidth(value, digitSize, MIN_AUX_PX);
    numberLeft = NUMBER_RIGHT_INK - nw;
    const nameXs = start === MIN_MAIN_PX ? [standardNameX, q.active ? 16 : 5] : [standardNameX];
    for (const x of nameXs) {
      const available = Math.max(24, numberLeft - x - 7.5);
      fitted = fitQuotaName(rawName, available);
      if (fitted.text === rawName) {
        nameX = x;
        break;
      }
    }
    if (fitted.text === rawName || start === MIN_MAIN_PX) break;
  }
  const nameY = 28;
  const activeRing = q.active
    ? `<rect x="8" y="5" width="${(textWidth(fitted.text, fitted.size) + 16).toFixed(1)}" height="30" rx="15" fill="none" stroke="${INK}" stroke-width="2"/>`
    : '';
  let number = '';
  if (signin || missing) {
    // The notice is too wide to share the name row, so it takes the centre of the key; the
    // segmented warning rail is the single coloured element of this error state.
    number = missing
      ? text(72, 68, MIN_MAIN_PX, 'アカウント', { anchor: 'middle', ink: INK, weight: 700 }) +
        text(72, 96, MIN_MAIN_PX, 'なし', { anchor: 'middle', ink: INK, weight: 700 }) +
        rail(22, 108, 28, 8, 7, color)
      : text(72, 78, MIN_AUX_PX, '要サインイン', { anchor: 'middle', ink: INK, weight: 700 }) +
        rail(22, 92, 28, 8, 7, color);
  } else if (value === null) {
    number = text(NUMBER_RIGHT_INK, 34, digitSize, '—', { anchor: 'end', ink: INK, weight: 650 });
  } else {
    const percentX = NUMBER_RIGHT_INK - textWidth('%', MIN_AUX_PX) * TEXT_INK_SCALE;
    const digits = String(Math.round(value));
    const digitEnd = percentX - PERCENT_GAP;
    number =
      text(digitEnd.toFixed(1), 34, digitSize, digits, {
        anchor: 'end',
        ink: INK,
        weight: 700,
      }) + text(percentX.toFixed(1), 34, MIN_AUX_PX, '%', { ink: DIM, weight: 650 });
  }
  const rows = quotaRows(q, provider);
  const ys = rows.length === 1 ? [84] : rows.length === 2 ? [69, 104] : [59, 84, 109];
  const bars =
    signin || missing
      ? ''
      : rows
          .map((row, i) => quotaBarRow(q, row.key, row.label, ys[i] ?? 109, 'weekly', color))
          .join('');
  const staleFooter = q.footer.kind === 'last' || q.footer.kind === 'retry';
  const footerInk = staleFooter ? DIM : INK;
  // An account that is not in Orca's list says so in its footer (0.3.15); a sign-in expiry has none.
  const layout = missing
    ? { text: q.footer.text, x: MX, glyph: null }
    : signin
      ? { text: '', x: MX, glyph: null }
      : quotaFooterLayout(q);
  const glyph =
    layout.glyph === 'reset'
      ? resetGlyph(footerInk, 18)
      : layout.glyph === 'clock'
        ? clockGlyph(footerInk, 18)
        : '';
  const footer =
    (glyph ? `<g transform="translate(${MX} 115)">${glyph}</g>` : '') +
    (layout.text
      ? text(layout.x, 134, MIN_AUX_PX, layout.text, { ink: footerInk, weight: 600 })
      : '');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(
      'quota',
      fitted.text,
      signin ? '要サインイン' : missing ? 'アカウントなし' : pct(value),
      undefined,
      provider === 'claude' ? String(q.index) : null,
    ) +
    `data-level="${q.level}" data-expression="${q.expression}" data-active="${q.active}" data-window="weekly" data-provider="${provider}" data-provider-error="${q.providerError ?? ''}" data-account-missing="${missing}" ` +
    `font-family="${FONT_STACK}" font-weight="600" fill="${INK}">` +
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    activeRing +
    text(nameX, nameY, fitted.size, fitted.text, { ink: INK, weight: q.active ? 700 : 650 }) +
    number +
    bars +
    footer +
    `</svg>`
  );
}

/** Status key content: health mode and the worst problem. */
export function statusInfo(o: {
  mode: 'live' | 'degraded' | 'down';
  version: string | null;
  unsupported: boolean;
  badResponse?: boolean;
  hostsDown: number;
}): InfoModel {
  if (o.mode === 'down') return { tone: 'offline', value: 'OFF', caption: 'Orca 停止中' };
  if (o.unsupported) return { tone: 'error', value: '!', caption: `Orca ${o.version} は古い` };
  if (o.badResponse) return { tone: 'error', value: '!', caption: 'Orca 応答エラー' };
  if (o.hostsDown > 0) {
    return {
      tone: 'idle',
      value: String(o.hostsDown),
      caption: 'ホスト停止',
    };
  }
  return o.mode === 'live'
    ? { tone: 'completed', value: 'OK', caption: '即時更新' }
    : { tone: 'idle', value: 'OK', caption: '更新おそめ' };
}

/**
 * Attention key content: number of urgent panes, coloured by the most urgent state, plus "+N" for
 * the ones that are on no key.
 */
export function attentionInfo(urgent: number, top: DeckState | null, offDeck = 0): InfoModel {
  if (urgent === 0 || !top) return { tone: 'unmapped', value: '0', caption: '待ちなし' };
  const caption = top === 'error' ? 'エラー' : '手待ち';
  return {
    tone: top,
    value: String(urgent),
    caption: offDeck > 0 ? `${caption} +${offDeck}` : caption,
  };
}
