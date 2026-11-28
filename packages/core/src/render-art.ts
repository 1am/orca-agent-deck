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
