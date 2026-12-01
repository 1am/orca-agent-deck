// What a key's state and harness look like: colours, state icons and the pictograms of harnesses without an Orca icon.
import type { DeckState } from './status.ts';
import type { IconMode } from './agent-icon-art.ts';

/** Colour-blind-safe default palette (blue / amber / green / red differ in lightness and icon shape). */
export const PALETTE: Record<DeckState, { bg: string; fg: string }> = {
  unmapped: { bg: '#2b2b2b', fg: '#9a9a9a' },
  offline: { bg: '#4a4a4a', fg: '#d0d0d0' },
  unreachable: { bg: '#4a4a4a', fg: '#d0d0d0' },
  idle: { bg: '#9aa3b0', fg: '#12161c' },
  working: { bg: '#7fb0ff', fg: '#0b1f3a' },
  needs_input: { bg: '#ffd166', fg: '#2b1d00' },
  awaiting_reply: { bg: '#ffa64d', fg: '#2e1500' },
  completed: { bg: '#86e3a6', fg: '#0a2e1a' },
  error: { bg: '#ff9a9a', fg: '#3a0a0a' },
  cancelled: { bg: '#bdb6dc', fg: '#1e1a33' },
};

export const FOCUS_BG = '#f4f4f4';

export const HIGH_CONTRAST: Partial<Record<DeckState, { bg: string; fg: string }>> = {
  idle: { bg: '#000000', fg: '#ffffff' },
  working: { bg: '#0000cc', fg: '#ffffff' },
  needs_input: { bg: '#ffd400', fg: '#000000' },
  awaiting_reply: { bg: '#ff8c00', fg: '#000000' },
  completed: { bg: '#006400', fg: '#ffffff' },
  error: { bg: '#cc0000', fg: '#ffffff' },
};

/** State icons on a 40 x 40 grid, drawn in the foreground colour (shape differs per state). */
export const ICONS: Record<DeckState, string> = {
  unmapped:
    '<circle cx="20" cy="20" r="12" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="4 5"/>',
  offline: '<path d="M8 8 L32 32 M32 8 L8 32" stroke="currentColor" stroke-width="4" fill="none"/>',
  unreachable:
    '<path d="M8 8 L32 32 M32 8 L8 32" stroke="currentColor" stroke-width="4" fill="none"/>',
  idle: '<circle cx="20" cy="20" r="9" fill="currentColor"/>',
  working: '<path d="M20 5 A15 15 0 1 1 5 20" stroke="currentColor" stroke-width="5" fill="none"/>',
  needs_input:
    '<path d="M20 4 L37 34 L3 34 Z" fill="currentColor"/><path d="M20 14 V25 M20 29 V31" stroke="var(--bg)" stroke-width="4" fill="none"/>',
  awaiting_reply:
    '<path d="M4 6 H36 V28 H22 L12 37 V28 H4 Z" fill="currentColor"/><path d="M16 13 Q16 9 20 9 Q24 9 24 13 Q24 16 20 18 V20 M20 24 V26" stroke="var(--bg)" stroke-width="3" fill="none"/>',
  completed: '<path d="M6 21 L16 31 L34 9" stroke="currentColor" stroke-width="6" fill="none"/>',
  error:
    '<path d="M13 3 H27 L37 13 V27 L27 37 H13 L3 27 V13 Z" fill="currentColor"/><path d="M13 13 L27 27 M27 13 L13 27" stroke="var(--bg)" stroke-width="4" fill="none"/>',
  cancelled: '<rect x="9" y="9" width="22" height="22" rx="3" fill="currentColor"/>',
};

/**
 * Harness pictograms on a 24x24 grid, drawn as strokes in the badge's background colour.
 * Simplified original glyphs (no vendor artwork): spark for Claude Code, prompt for Codex,
 * pi for Pi, "#" for a plain shell, a split window for tmux without a detected agent. Agents
 * without a glyph show their first letter (see `harnessLabel`).
 */
export const PICTOGRAM: Record<string, string> = {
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

/** The key look: today's flat keys (classic) or one of the framed themes. */
export type KeyTheme = 'classic' | 'graphite' | 'jewel';
export const KEY_THEMES: readonly KeyTheme[] = ['classic', 'graphite', 'jewel'];

/** Colours of a framed theme (everything but classic). */
export interface FramePalette {
  /** Calm key background: top colour of the gradient. */
  key: string;
  /** Per-state top colour of calm keys; a state not listed uses `key`. */
  tint: Partial<Record<DeckState, string>>;
  /** Per-state end colour of calm keys (Jewel); a state not listed ends `calmLift` lighter than it starts. */
  tintEnd: Partial<Record<DeckState, string>>;
  /** Per-state end colour of flooded keys (Jewel); a state not listed ends lighter than its accent. */
  floodEnd: Partial<Record<DeckState, string>>;
  /** Jewel: diagonal two-colour gradients, a gloss, bubbles, and the caption in a chip in the text colour. */
  playful: boolean;
  text: string;
  muted: string;
  faint: string;
  /** Agent mark on calm keys. */
  mark: string;
  accent: Record<DeckState, string>;
  /** Text and marks on flooded (urgent) keys. */
  ink: string;
  /** Height of the bottom bar. */
  bar: number;
  /** How much lighter the bottom of a calm key is than its top. */
  calmLift: number;
}

/** The states that flood the whole key with their accent; every other key stays calm. */
export const FLOOD_STATES: ReadonlySet<DeckState> = new Set([
  'needs_input',
  'awaiting_reply',
  'error',
]);

const ACCENT: Record<DeckState, string> = {
  unmapped: '#3a3d44',
  offline: '#6b7079',
  unreachable: '#6b7079',
  idle: '#8d96a5',
  working: '#6aa6ff',
  needs_input: '#ffc845',
  awaiting_reply: '#ff9442',
  completed: '#45cf86',
  error: '#ff6464',
  cancelled: '#a597e6',
};

/** Graphite: dark keys with a deep tint per calm state; urgent keys flood with their accent. */
const GRAPHITE: FramePalette = {
  key: '#1d1f23',
  tint: {
    idle: '#262a31',
    working: '#16305c',
    completed: '#11402b',
    cancelled: '#2c2650',
    offline: '#222326',
    unreachable: '#222326',
  },
  tintEnd: {},
  floodEnd: {},
  playful: false,
  text: '#f3f4f6',
  muted: '#8a909a',
  faint: '#4a4f57',
  mark: '#c7cbd2',
  accent: ACCENT,
  ink: '#17130a',
  bar: 5,
  calmLift: 0.06,
};

/**
 * Jewel: every key a bright two-colour gem, white text on calm keys, sunny floods with dark ink on urgent ones. The
 * accents of calm states are light: they draw the bar.
 */
const JEWEL: FramePalette = {
  key: '#262238',
  tint: {
    unmapped: '#262238',
    offline: '#3b3f52',
    unreachable: '#3b3f52',
    idle: '#47507a',
    working: '#2357e8',
    completed: '#0a9a5c',
    cancelled: '#7048e8',
  },
  tintEnd: {
    unmapped: '#2e2a44',
    offline: '#4a4560',
    unreachable: '#4a4560',
    idle: '#5e5a8f',
    working: '#3f8cf0',
    completed: '#18b88a',
    cancelled: '#a855f7',
  },
  floodEnd: { needs_input: '#ffa94d', awaiting_reply: '#ff6b6b', error: '#f03e9e' },
  playful: true,
  text: '#ffffff',
  muted: '#e3e6f7',
  faint: '#6b7390',
  mark: '#ffffff',
  accent: {
    unmapped: '#3a3d55',
    offline: '#9aa0b0',
    unreachable: '#9aa0b0',
    idle: '#b3b9e6',
    working: '#9cccff',
    needs_input: '#ffd43b',
    awaiting_reply: '#ff922b',
    completed: '#7af0c0',
    error: '#ff5c7a',
    cancelled: '#dcc2ff',
  },
  ink: '#1a1208',
  bar: 5,
  calmLift: 0.06,
};

/** Jewel in high contrast: deeper gems, so white text keeps 4.5:1 on both ends. */
const JEWEL_HC: Partial<FramePalette> = {
  key: '#1c1a2b',
  tint: {
    unmapped: '#1c1a2b',
    offline: '#23263a',
    unreachable: '#23263a',
    idle: '#343a5e',
    working: '#12308a',
    completed: '#034d30',
    cancelled: '#3f2390',
  },
  tintEnd: {
    unmapped: '#24213a',
    offline: '#2c2a40',
    unreachable: '#2c2a40',
    idle: '#423c74',
    working: '#163a96',
    completed: '#034a38',
    cancelled: '#4f2a9c',
  },
  floodEnd: { needs_input: '#ffb000', awaiting_reply: '#ff6a00', error: '#ff2e6e' },
};

/** High contrast on top of a theme: white text, brighter accents, black ink, a thicker bar. */
const HC_OVERLAY = {
  text: '#ffffff',
  muted: '#d0d0d0',
  faint: '#8a8a8a',
  mark: '#ffffff',
  accent: {
    ...ACCENT,
    idle: '#ffffff',
    working: '#4d94ff',
    needs_input: '#ffd400',
    awaiting_reply: '#ff8c00',
    completed: '#22e07a',
    error: '#ff3b3b',
  },
  ink: '#000000',
  bar: 8,
  calmLift: 0.05,
} satisfies Partial<FramePalette>;

/** The palette of a framed theme; High contrast keeps Graphite's tints and deepens Jewel's gems. */
export function framePalette(theme: Exclude<KeyTheme, 'classic'>, hc: boolean): FramePalette {
  const base = theme === 'jewel' ? JEWEL : GRAPHITE;
  if (!hc) return base;
  return { ...base, ...HC_OVERLAY, ...(theme === 'jewel' ? JEWEL_HC : {}) };
}

/**
 * State glyphs of the framed themes on a 20 x 20 grid, drawn in `c` with cut-outs in `k`. Every state keeps a distinct
 * shape, so the state reads without its colour. `turn` rotates the working arc (degrees).
 */
export function stateGlyph(s: DeckState, c: string, k: string, turn = 0): string {
  switch (s) {
    case 'unmapped':
      return `<circle cx="10" cy="10" r="7" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="2.5 3"/>`;
    case 'offline':
      return `<path d="M5 5l10 10M15 5L5 15" stroke="${c}" stroke-width="2.6" stroke-linecap="round"/>`;
    case 'unreachable':
      return `<path d="M8.5 6.5l1.6-1.6a3.5 3.5 0 0 1 5 5l-1.6 1.6M11.5 13.5l-1.6 1.6a3.5 3.5 0 0 1-5-5l1.6-1.6M3 3l3 3M17 17l-3-3" stroke="${c}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    case 'idle':
      return `<circle cx="10" cy="10" r="4.5" fill="${c}"/>`;
    case 'working':
      return `<g transform="rotate(${turn} 10 10)"><circle cx="10" cy="10" r="7" fill="none" stroke="${c}" stroke-opacity=".25" stroke-width="2.6"/><path d="M10 3a7 7 0 0 1 7 7" stroke="${c}" stroke-width="2.6" fill="none" stroke-linecap="round"/></g>`;
    case 'needs_input':
      return `<path d="M10 2.2l8.6 15H1.4z" fill="${c}" stroke="${c}" stroke-width="1.2" stroke-linejoin="round"/><path d="M10 8v4.2M10 14.6v.4" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/>`;
    case 'awaiting_reply':
      return `<path d="M3 3.5h14a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-7l-4.5 3.5v-3.5H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" fill="${c}"/><path d="M8 7.3q0-2 2-2t2 1.8q0 1.3-2 2.2v.9M10 11.9v.2" stroke="${k}" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
    case 'completed':
      return `<path d="M4 10.5l4 4 8-9" stroke="${c}" stroke-width="2.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
    case 'error':
      return `<path d="M6.7 2h6.6L18 6.7v6.6L13.3 18H6.7L2 13.3V6.7z" fill="${c}"/><path d="M7.2 7.2l5.6 5.6M12.8 7.2l-5.6 5.6" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/>`;
    case 'cancelled':
      return `<rect x="4.5" y="4.5" width="11" height="11" rx="2" fill="${c}"/>`;
  }
}

/** `hex` moved towards white by `amount` (0..1). */
export function lighten(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) =>
    Math.round(Math.min(255, v + (255 - v) * amount))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(n >> 16)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

/** WCAG relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** WCAG contrast ratio of two `#rrggbb` colours (1..21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `fg` drawn at `alpha` over `bg`, as one colour. */
export function blend(fg: string, bg: string, alpha: number): string {
  const f = parseInt(fg.slice(1), 16);
  const b = parseInt(bg.slice(1), 16);
  const ch = (shift: number) =>
    Math.round(((f >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}
