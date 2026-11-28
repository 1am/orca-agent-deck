import type { DeckState } from './status.ts';
import { naturalMode, orcaIconArt, type IconMode } from './agent-icon-art.ts';
import { ORCA_ICONS } from './agent-icons.generated.ts';
import {
  FOCUS_BG,
  HIGH_CONTRAST,
  ICONS,
  ICON_OVERRIDES,
  PALETTE,
  PICTOGRAM,
  harnessLabel,
} from './render-art.ts';
import { BOX, CAP, FONT_STACK, LINE, ellipsis, esc, layoutLabel } from './layout.ts';
export { ICON_OVERRIDES, harnessLabel } from './render-art.ts';
export { layoutLabel, textWidth } from './layout.ts';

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
  /** Key number, prefixed to the label as `5: title`. */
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

/** Margins: 10% left/right, 15% top/bottom of the 144-unit key. */
const MX = 14;
const MY = 22;
const RIGHT = 144 - MX;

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

export function renderKey(m: KeyModel, o: RenderOptions = {}): string {
  const size = o.size ?? 144;
  const base = (o.highContrast && HIGH_CONTRAST[m.state]) || PALETTE[m.state];
  // The focused key goes light (never the near-black text colour of the state palette): it stands out
  // from every other key at a glance and keeps its state colour in the frame.
  const pal = m.focused ? { bg: FOCUS_BG, fg: base.fg } : base;
  const { lines, size: fs } = layoutLabel(m.keyNumber ? `${m.keyNumber}: ${m.label}` : m.label);
  // Pane name fills the box below the top line, top-aligned.
  const text = lines
    .map(
      (l, i) =>
        `<text x="${MX}" y="${(BOX.top + CAP * fs + i * fs * LINE).toFixed(1)}" font-size="${fs}" font-weight="${m.focused ? 700 : 500}">${esc(l)}</text>`,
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
        `<text x="12" y="${harnessLabel(kind).length > 1 ? 16 : 17}" font-size="${harnessLabel(kind).length > 1 ? 11 : 14}" font-weight="500" text-anchor="middle" fill="${pal.bg}" stroke="none">${esc(harnessLabel(kind))}</text>`)
      : '';
  const mode: IconMode | null = orca
    ? override === 'mask' || override === 'chip'
      ? override
      : naturalMode(orca)
    : null;
  const badge = orca
    ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="12" fill="${pal.fg}" fill-opacity=".85"/><g transform="translate(${MX} ${MY})">${orcaIconArt(orca, mode!, pal.bg)}</g>`
    : glyph
      ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="12" fill="${pal.fg}" fill-opacity=".85"/><g transform="translate(${MX} ${MY})" fill="none" stroke="${pal.bg}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`
      : '';
  const host = m.host
    ? `<text x="${RIGHT}" y="${MY + 17}" font-size="12" text-anchor="end">${esc(ellipsis(m.host, 7))}</text>`
    : '';
  // The working arc turns an eighth per step; other icons are static.
  const art = ICONS[m.state].replace(/var\(--bg\)/g, pal.bg);
  const icon =
    m.state === 'working'
      ? `<g transform="rotate(${(((o.spin ?? 0) % SPIN_STEPS) * 360) / SPIN_STEPS} 20 20)">${art}</g>`
      : art;
  // Top line: agent badge, then the state icon; host name on the right.
  const iconX = glyph || orca ? MX + 32 : MX;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(m.state, m.label, m.line2, kind, m.keyNumber) +
    `style="--bg:${pal.bg}" font-family="${FONT_STACK}" font-weight="400" color="${pal.fg}" fill="${pal.fg}">` +
    `<rect width="144" height="144" fill="${pal.bg}"/>` +
    badge +
    `<g transform="translate(${iconX} ${MY}) scale(.6)" opacity="${m.state === 'unmapped' ? 0.6 : 1}">${icon}</g>` +
    host +
    text +
    // Frame in the state colour, readable in high contrast too.
    (m.focused
      ? `<rect data-focus="1" x="4" y="4" width="136" height="136" rx="10" fill="none" stroke="${base.bg}" stroke-width="10"/>`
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
  const pal = (o.highContrast && HIGH_CONTRAST[m.tone]) || PALETTE[m.tone];
  const { lines, size: fs } = layoutLabel(m.caption);
  const caption = lines
    .slice(0, 2)
    .map(
      (l, i) =>
        `<text x="72" y="${(112 + i * 16).toFixed(1)}" font-size="${Math.min(fs, 16)}" text-anchor="middle">${esc(l)}</text>`,
    )
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ` +
    markers(m.tone, m.caption, m.value) +
    `font-family="${FONT_STACK}" font-weight="500" fill="${pal.fg}">` +
    `<rect width="144" height="144" fill="${pal.bg}"/>` +
    `<text x="72" y="84" font-size="${m.value.length > 3 ? 40 : 56}" text-anchor="middle">${esc(m.value)}</text>` +
    caption +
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
