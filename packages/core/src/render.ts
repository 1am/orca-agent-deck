import type { AttentionTier } from './overview.ts';
import type { DeckState } from './status.ts';
import { naturalMode, orcaIconArt, type IconMode } from './agent-icon-art.ts';
import { ORCA_ICONS, type OrcaIcon } from './agent-icons.generated.ts';
import {
  FLOOD_STATES,
  FOCUS_BG,
  HIGH_CONTRAST,
  ICONS,
  ICON_OVERRIDES,
  PALETTE,
  PICTOGRAM,
  blend,
  contrast,
  framePalette,
  harnessLabel,
  lighten,
  stateGlyph,
  type FramePalette,
} from './render-art.ts';
import { KeyTheme } from './key-theme.ts';
import {
  BOX,
  CAP,
  FONT_STACK,
  LINE,
  ellipsis,
  esc,
  fitLine,
  layoutLabel,
  textWidth,
  type LabelBox,
} from './layout.ts';
export { ICON_OVERRIDES, harnessLabel } from './render-art.ts';
export { KEY_THEMES, KeyTheme } from './key-theme.ts';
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
  /** The key look; classic (today's flat keys) when not given. */
  theme?: KeyTheme;
  /**
   * Spinner rotation in eighth turns (taken modulo `SPIN_STEPS`), advanced by the caller for
   * 'working' keys at the pace `spinnerAdvances` allows.
   */
  spin?: number;
  /** Jewel: the gloss wave and bubbles drift slowly; static when not given. */
  drift?: Drift;
}

/** Where a key's Jewel decoration has drifted to: `t` is a clock in ms, `seed` gives each key its own pace. */
export interface Drift {
  t: number;
  seed: number;
}

/** Image updates per second the drift may spend across the keys of one action, and its shortest step. */
const DRIFT_RATE = 6;
const DRIFT_MIN_STEP_MS = 500;

/**
 * The drift clock: `now` rounded down to a step that keeps `keys` drifting keys at about `DRIFT_RATE` images per second
 * together (Elgato's guideline is about 10), never under `DRIFT_MIN_STEP_MS`. Between steps the images do not change, so
 * the canvas sends nothing.
 */
export function driftClock(now: number, keys: number): number {
  const step = Math.max(DRIFT_MIN_STEP_MS, Math.ceil((keys * 1000) / DRIFT_RATE));
  return Math.floor(now / step) * step;
}

/** A stable seed for `driftClock` from a key's id. */
export function driftSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 1000;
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

const markersOf = (m: KeyModel, kind: string) =>
  markers(m.state, m.label, m.line2, kind, m.keyNumber);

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

/** Orca's agent type, lower-cased once; a pane with no detected agent but a live mapping is a plain shell. */
const agentKind = (m: KeyModel) =>
  (m.agent ? m.agent : m.state === 'unmapped' ? '' : 'shell').toLowerCase();

/**
 * How an agent is shown: an own pictogram where the override table says so, else Orca's icon, else our pictogram,
 * else a letter. Null for no agent.
 */
function agentIcon(
  kind: string,
): { orca?: { icon: OrcaIcon; mode: IconMode }; pictogram?: string; letter?: string } | null {
  if (!kind) return null;
  const override = ICON_OVERRIDES[kind];
  const orca = override !== 'own' ? ORCA_ICONS[kind] : undefined;
  if (orca)
    return {
      orca: {
        icon: orca,
        mode: override === 'mask' || override === 'chip' ? override : naturalMode(orca),
      },
    };
  const pictogram = PICTOGRAM[kind];
  return pictogram ? { pictogram } : { letter: harnessLabel(kind) };
}

export function renderKey(m: KeyModel, o: RenderOptions = {}): string {
  if (o.theme && o.theme !== KeyTheme.Classic)
    return framedKey(m, o, framePalette(o.theme, !!o.highContrast));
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
  const kind = agentKind(m);
  const mark = agentIcon(kind);
  const orca = mark?.orca;
  const glyph =
    mark?.pictogram ??
    (mark?.letter
      ? `<text x="12" y="${mark.letter.length > 1 ? 16 : 17}" font-size="${mark.letter.length > 1 ? 11 : 14}" font-weight="500" text-anchor="middle" fill="${pal.bg}" stroke="none">${esc(mark.letter)}</text>`
      : '');
  const badge = orca
    ? `<circle cx="${MX + 12}" cy="${MY + 12}" r="12" fill="${pal.fg}" fill-opacity=".85"/><g transform="translate(${MX} ${MY})">${orcaIconArt(orca.icon, orca.mode, pal.bg)}</g>`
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
    markersOf(m, kind) +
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
  /** Framed themes: the heading in the key-number slot (ORCA, ATTENTION). */
  heading?: string;
  /** Framed themes: the state glyph beside the caption; `tone` when not given. */
  glyph?: DeckState;
  /** Framed themes: a caption short enough for the one-line status row; `caption` when not given. */
  short?: string;
}

export function renderInfoKey(m: InfoModel, o: RenderOptions = {}): string {
  if (o.theme && o.theme !== KeyTheme.Classic)
    return framedInfo(m, o, framePalette(o.theme, !!o.highContrast));
  const size = o.size ?? 144;
  const pal = (o.highContrast && HIGH_CONTRAST[m.tone]) || PALETTE[m.tone];
  // No value (the Attention key cycling recent panes): the caption and the short form make the two lines.
  const { lines, size: fs } =
    m.value === '' && m.short ? { lines: [m.caption, m.short], size: 16 } : layoutLabel(m.caption);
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

// ---- Framed themes (Graphite, Jewel): one frame() draws pane keys and info keys alike ----

/** Name box of the framed themes: between the top row and the status row. */
const FRAME_BOX: LabelBox = {
  top: 50,
  bottom: 106,
  width: 116,
  minSize: 12,
  maxSize: 22,
  line: 1.12,
  widthScale: 1.04,
};
/** Info value: 56, 40 for values longer than 3 characters. */
const infoValueSize = (v: string) => (v.length > 3 ? 40 : 56);
/** Caption sizes, largest first; never below 12. */
const CAPTION_SIZES = [16, 15, 14, 13, 12];
/** Width of the caption beside the glyph, and alone. */
const CAPTION_W_GLYPH = 92;
const CAPTION_W = 116;
/** Opacity of the content of offline and stale keys; high contrast dims less, so the text stays readable. */
export const dimOpacity = (hc: boolean) => (hc ? 0.6 : 0.5);
/** Minimum contrast of text and glyphs on a high-contrast key. */
const HC_MIN_CONTRAST = 4.5;

/** One key of a framed theme; only the slots differ between pane keys and info keys. */
interface Frame {
  markers: string;
  tone: DeckState;
  flood: boolean;
  focused: boolean;
  /** Content at half opacity (offline, stale). */
  dim: boolean;
  /** Dashed bar. */
  stale: boolean;
  /** Top left: the key number ("04") or a heading ("ORCA"). */
  corner: string;
  heading: boolean;
  host: string;
  /** Top right, drawn in the given colour (agent mark). */
  mark: (color: string) => string;
  /** The body, drawn in the given colour. */
  body: (fg: string) => string;
  glyph: DeckState;
  caption: string;
  /** Rotation of the working glyph in degrees. */
  turn: number;
}

/**
 * Background gradient (start, end): gently lighter towards the end, much stronger on the focused key. Urgent keys
 * flood with their accent. A theme with its own end colours (Jewel) goes from one colour to the other, the end lighter
 * on the focused key.
 */
function background(
  p: FramePalette,
  f: Pick<Frame, 'tone' | 'flood' | 'focused'>,
): [string, string] {
  const top = f.flood ? p.accent[f.tone] : (p.tint[f.tone] ?? p.key);
  const end = f.flood ? p.floodEnd[f.tone] : p.tintEnd[f.tone];
  if (end) return [top, f.focused ? lighten(end, f.flood ? 0.3 : 0.12) : end];
  const lift = f.focused ? (f.flood ? 0.5 : 0.24) : f.flood ? 0.16 : p.calmLift;
  return [top, lighten(top, lift)];
}

/** Is `color` (dimmed or not) readable on both stops of the background? */
const readable = (color: string, stops: string[], dim: boolean) =>
  stops.every(
    (s) => contrast(dim ? blend(color, s, dimOpacity(true)) : color, s) >= HC_MIN_CONTRAST,
  );

/**
 * Colours of the slots of a frame: label/body, caption and glyph. The caption is in the state's accent, or in the text
 * colour on a playful theme (its keys are already in the state's colour). High contrast checks every one against the
 * background and draws a caption whose accent is not readable there in the text colour (the bar keeps the accent).
 */
export function frameColors(
  p: FramePalette,
  hc: boolean,
  f: Pick<Frame, 'tone' | 'flood' | 'focused' | 'dim'>,
): { stops: [string, string]; fg: string; caption: string } {
  const stops = background(p, f);
  const fg = f.flood ? p.ink : p.text;
  const accent = f.flood
    ? p.ink
    : f.tone === 'unmapped'
      ? p.muted
      : p.playful
        ? p.text
        : p.accent[f.tone];
  const caption = hc && !readable(accent, stops, f.dim) ? fg : accent;
  return { stops, fg, caption };
}

const svgOpen = (size: number, markers: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" ${markers}font-family="${FONT_STACK}">`;

/**
 * The background gradient: top to bottom, or top left to bottom right on a playful theme. Its id is made of its
 * direction and colours: keys inlined into one page (the render gallery) share an id space, and two gradients with the
 * same id are then the same gradient.
 */
const gradient = ([a, b]: [string, string], diagonal = false) => {
  const id = `${diagonal ? 'bd' : 'bg'}${a.slice(1)}${b.slice(1)}`;
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="${diagonal ? 1 : 0}" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="144" height="144" fill="url(#${id})"/>`;
};

/** Seconds one bubble lap across the key takes, shortest and longest; each key picks its own in between. */
export const BUBBLE_LAP_MIN_S = 180;
export const BUBBLE_LAP_MAX_S = 360;

/**
 * How far along its lap (0 to 1, growing without bound) a bubble is after `s` seconds. The speed wavers around the
 * mean at two unrelated rates, never stopping or going back: the swing's top speed stays under the mean's.
 */
function lap(s: number, lapS: number, phase: number): number {
  const mean = s / lapS;
  const a = (2 * Math.PI) / 70;
  const b = (2 * Math.PI) / 113;
  // d/ds of the swing peaks at (0.45 + 0.35) / lapS, below the mean speed 1 / lapS.
  const swing =
    ((0.45 / a) * Math.sin(a * s + phase) + (0.35 / b) * Math.sin(b * s + phase * 1.7)) / lapS;
  return mean + swing;
}

/** A bubble at `x` drawn again one key width to either side where it shows, so it leaves right and enters left. */
function wrapped(
  x: number,
  y: string,
  r: number,
  opacity: string,
  n: (v: number) => string,
): string {
  const at = ((x % 144) + 144) % 144;
  return [at - 144, at, at + 144]
    .map((cx) => +n(cx))
    .filter((cx) => cx + r > 0 && cx - r < 144)
    .map((cx) => `<circle cx="${cx}" cy="${y}" r="${r}" fill="#ffffff" fill-opacity="${opacity}"/>`)
    .join('');
}

/**
 * Playful decoration under the content: a gloss over the top and two soft bubbles in the bottom right corner. With a
 * drift the wave sways (a turn every 24 to 30 s at the key's own pace, 0.6x to 1.4x) and the bubbles travel right,
 * wrapping round to the left, a lap every 3 to 6 minutes at a wavering speed of the key's own; without one they rest
 * where the static key has them.
 */
function gem(d?: Drift): string {
  const n = (v: number) => String(+v.toFixed(1));
  let wave = [44, 58, 58, 44];
  let big = [128, 116];
  let small = [102, 140];
  if (d) {
    const r1 = (d.seed * 0.618034) % 1;
    const r2 = (d.seed * 0.414214) % 1;
    const r3 = (d.seed * 0.732051) % 1;
    const pace = 0.6 + r1 * 0.8;
    const phase = d.seed * 2.39996;
    const sec = d.t / 1000;
    const s = sec * pace;
    const w = (2 * Math.PI * s) / 24 + phase;
    const b = (2 * Math.PI * s) / 30 + phase * 1.3;
    wave = [
      44 + 3 * Math.sin(w),
      58 + 3 * Math.sin(w * 0.7 + 1),
      58 + 3 * Math.cos(w * 0.9),
      44 - 3 * Math.sin(w),
    ];
    const lapBig = BUBBLE_LAP_MIN_S + r2 * (BUBBLE_LAP_MAX_S - BUBBLE_LAP_MIN_S);
    const lapSmall = BUBBLE_LAP_MIN_S + r3 * (BUBBLE_LAP_MAX_S - BUBBLE_LAP_MIN_S);
    // Start from a different spot on every key, so a deck's bubbles are not in step.
    big = [128 + 144 * (r2 + lap(sec, lapBig, phase)), 116 + 4 * Math.cos(b * 0.8)];
    small = [102 + 144 * (r3 + lap(sec, lapSmall, phase + 2)), 138 + 3 * Math.cos(b * 1.1)];
  }
  const [r, c1, c2, l] = wave.map(n);
  return (
    `<path d="M0 0H144V${r}C100 ${c1} 44 ${c2} 0 ${l}Z" fill="#ffffff" fill-opacity=".13"/>` +
    (d
      ? wrapped(big[0]!, n(big[1]!), 30, '.09', n) + wrapped(small[0]!, n(small[1]!), 11, '.07', n)
      : `<circle cx="128" cy="116" r="30" fill="#ffffff" fill-opacity=".09"/>` +
        `<circle cx="102" cy="140" r="11" fill="#ffffff" fill-opacity=".07"/>`)
  );
}

/** Caption size and whether the glyph fits beside it; a caption too long for either is cut to fit at 12. */
export function fitCaption(caption: string): { text: string; size: number; glyph: boolean } {
  const fit = (w: number) => CAPTION_SIZES.find((z) => textWidth(caption, z * 1.06) <= w);
  const beside = fit(CAPTION_W_GLYPH);
  if (beside) return { text: caption, size: beside, glyph: true };
  const alone = fit(CAPTION_W);
  if (alone) return { text: caption, size: alone, glyph: false };
  return { text: fitLine(caption, 12 * 1.06, CAPTION_W), size: 12, glyph: false };
}

function frame(p: FramePalette, hc: boolean, f: Frame, size: number, drift?: Drift): string {
  const { stops, fg, caption: sc } = frameColors(p, hc, f);
  const sub = f.flood ? p.ink : p.muted;
  const out = [
    svgOpen(size, f.markers),
    gradient(stops, p.playful),
    p.playful ? gem(drift) : '',
    f.dim ? `<g opacity="${dimOpacity(hc)}">` : '<g>',
  ];
  let x = MX;
  if (f.corner) {
    out.push(
      f.heading
        ? `<text x="${MX}" y="30" font-size="12" font-weight="700" letter-spacing="1.2" fill="${sub}" fill-opacity="${f.flood ? 0.7 : 1}">${esc(f.corner)}</text>`
        : `<text x="${MX}" y="31" font-size="15" font-weight="700" letter-spacing=".4" fill="${sub}" fill-opacity="${f.flood ? 0.65 : 1}">${esc(f.corner)}</text>`,
    );
    x = 40;
  }
  if (f.host) {
    const h = ellipsis(f.host, 8);
    out.push(
      `<rect x="${x}" y="16" width="${(textWidth(h, 12) + 14).toFixed(1)}" height="20" rx="10" fill="${fg}" fill-opacity="${f.flood ? 0.14 : 0.1}"/>`,
      `<text x="${x + 7}" y="30.5" font-size="12" font-weight="600" fill="${fg}" fill-opacity=".85">${esc(h)}</text>`,
    );
  }
  out.push(f.mark(f.flood ? p.ink : p.mark), f.body(fg));
  const c = fitCaption(f.caption);
  // Playful: the glyph and caption sit in a chip, darker on calm keys, lighter on flooded ones.
  if (p.playful && c.text) {
    const w = Math.min(130, (c.glyph ? 31 : MX - 7) + textWidth(c.text, c.size * 1.06) + 8);
    out.push(
      `<rect x="7" y="108" width="${w.toFixed(1)}" height="28" rx="14" fill="${f.flood ? '#ffffff' : '#000000'}" fill-opacity="${f.flood ? 0.3 : 0.22}"/>`,
    );
  }
  if (c.glyph)
    out.push(`<g transform="translate(13 113)">${stateGlyph(f.glyph, sc, stops[0], f.turn)}</g>`);
  out.push(
    `<text x="${c.glyph ? 38 : MX}" y="128.5" font-size="${c.size}" font-weight="700" fill="${sc}">${esc(c.text)}</text>`,
    '</g>',
  );
  const a = p.accent[f.tone];
  if (!f.flood)
    out.push(
      f.stale
        ? `<path d="M0 ${144 - p.bar / 2}H144" stroke="${a}" stroke-width="${p.bar}" stroke-dasharray="10 6"/>`
        : `<rect y="${144 - p.bar}" width="144" height="${p.bar}" fill="${f.tone === 'unmapped' ? p.faint : a}"/>`,
    );
  if (f.focused)
    out.push(
      `<rect data-focus="1" x="3" y="3" width="138" height="138" rx="13" fill="none" stroke="${f.flood ? p.ink : '#ffffff'}" stroke-width="5"/>`,
    );
  out.push('</svg>');
  return out.join('');
}

/** Monochrome agent mark, top right (no disc; Orca icons shown as a chip keep theirs). */
function agentMark(kind: string, color: string): string {
  const mark = agentIcon(kind);
  if (!mark) return '';
  const at = 'translate(108 12)';
  if (mark.orca)
    return `<g transform="${at}">${orcaIconArt(mark.orca.icon, mark.orca.mode, color)}</g>`;
  if (mark.pictogram)
    return `<g transform="${at}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${mark.pictogram}</g>`;
  const l = mark.letter ?? '';
  return `<text x="120" y="31" font-size="${l.length > 1 ? 14 : 17}" font-weight="700" text-anchor="middle" fill="${color}">${esc(l)}</text>`;
}

/**
 * The state word of a framed key: line two without the per-second counter. An idle key's line two is its agent's name,
 * which the agent mark already shows: it says "idle" (an acknowledged completion keeps its "done 12m").
 */
export const stateCaption = (m: Pick<KeyModel, 'state' | 'line2' | 'agent'>) =>
  m.state === 'idle' && m.agent && m.line2 === m.agent ? 'idle' : m.line2.replace(/\s+\d+s$/, '');

/** Label layout of a framed pane key (22..12 in the name box). */
export const frameLabel = (label: string) => layoutLabel(label, FRAME_BOX);

function framedKey(m: KeyModel, o: RenderOptions, p: FramePalette): string {
  const size = o.size ?? 144;
  const kind = agentKind(m);
  const markers = markersOf(m, kind);
  const corner = m.keyNumber ? m.keyNumber.padStart(2, '0') : '';
  if (m.state === 'unmapped') {
    // An empty slot: the number and a dashed "+", nothing else.
    return (
      svgOpen(size, markers) +
      gradient(background(p, { tone: 'unmapped', flood: false, focused: false }), p.playful) +
      `<rect x="50" y="50" width="44" height="44" rx="12" fill="none" stroke="${p.faint}" stroke-width="2" stroke-dasharray="5 5"/>` +
      `<path d="M72 63v18M63 72h18" stroke="${p.faint}" stroke-width="2.4" stroke-linecap="round"/>` +
      (corner
        ? `<text x="${MX}" y="31" font-size="15" font-weight="600" fill="${p.faint}">${esc(corner)}</text>`
        : '') +
      '</svg>'
    );
  }
  const stale = !!m.stale;
  const focused = !!m.focused;
  const { lines, size: fs } = frameLabel(m.label);
  return frame(
    p,
    !!o.highContrast,
    {
      markers,
      tone: m.state,
      flood: FLOOD_STATES.has(m.state) && !stale,
      focused,
      // High contrast keeps the focused key at full strength; the dashed bar still says stale.
      dim: (stale || m.state === 'offline') && !(o.highContrast && focused),
      stale,
      corner,
      heading: false,
      host: m.host ?? '',
      mark: (c) => agentMark(kind, c),
      body: (fg) =>
        lines
          .map(
            (l, i) =>
              `<text x="${MX}" y="${(FRAME_BOX.top + CAP * fs + i * fs * FRAME_BOX.line).toFixed(1)}" font-size="${fs}" font-weight="${focused ? 700 : 600}" letter-spacing="-.2" fill="${fg}">${esc(l)}</text>`,
          )
          .join(''),
      glyph: m.state,
      caption: stateCaption(m),
      turn: (((o.spin ?? 0) % SPIN_STEPS) * 360) / SPIN_STEPS,
    },
    size,
    o.drift,
  );
}

function framedInfo(m: InfoModel, o: RenderOptions, p: FramePalette): string {
  const vs = infoValueSize(m.value);
  return frame(
    p,
    !!o.highContrast,
    {
      markers: markers(m.tone, m.caption, m.value),
      tone: m.tone,
      flood: FLOOD_STATES.has(m.tone),
      focused: false,
      dim: false,
      stale: false,
      corner: m.heading ?? '',
      heading: true,
      host: '',
      mark: () => '',
      body: (fg) =>
        `<text x="12" y="${(FRAME_BOX.top + CAP * vs).toFixed(1)}" font-size="${vs}" font-weight="700" letter-spacing="-1.5" fill="${m.tone === 'unmapped' ? p.muted : fg}">${esc(m.value)}</text>`,
      glyph: m.glyph ?? m.tone,
      caption: m.short ?? m.caption,
      turn: 0,
    },
    o.size ?? 144,
    o.drift,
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
  const heading = 'ORCA';
  if (o.mode === 'down')
    return {
      tone: 'offline',
      value: 'OFF',
      caption: 'Orca not running',
      heading,
      glyph: 'offline',
      short: 'not running',
    };
  if (o.unsupported)
    return {
      tone: 'error',
      value: '!',
      caption: `Orca ${o.version} too old`,
      heading,
      glyph: 'error',
      short: `${o.version} too old`,
    };
  if (o.badResponse)
    return {
      tone: 'error',
      value: '!',
      caption: 'unexpected Orca response',
      heading,
      glyph: 'error',
      short: 'bad response',
    };
  if (o.hostsDown > 0) {
    const caption = o.hostsDown === 1 ? 'host down' : 'hosts down';
    return {
      tone: 'idle',
      value: String(o.hostsDown),
      caption,
      heading,
      glyph: 'unreachable',
      short: `${o.hostsDown} ${caption}`,
    };
  }
  return o.mode === 'live'
    ? {
        tone: 'completed',
        value: 'OK',
        caption: `live ${o.version ?? ''}`.trim(),
        heading,
        glyph: 'completed',
      }
    : {
        tone: 'idle',
        value: 'OK',
        caption: `slow updates ${o.version ?? ''}`.trim(),
        heading,
        glyph: 'idle',
        short: 'slow updates',
      };
}

/**
 * Attention key content, by the tier an Attention press walks (`Overview.attentionTier`):
 * 1. the number of urgent panes, coloured by the most urgent state;
 * 2. none urgent: the number of finished panes not read yet, in the completed colour;
 * 3. nothing new: a calm key with no number, a press cycles the recent panes;
 * 0. no live pane: a calm "0".
 * The counted tiers add "+N" for their panes that are on no key.
 */
export function attentionInfo(
  urgent: number,
  top: DeckState | null,
  offDeck = 0,
  next: { tier: AttentionTier; finished?: number; finishedOffDeck?: number } = { tier: 0 },
): InfoModel {
  const heading = 'ATTENTION';
  const plus = (caption: string, n: number) => (n > 0 ? `${caption} +${n}` : caption);
  if (urgent > 0 && top) {
    const caption = top === 'error' ? 'errors' : 'need you';
    return {
      tone: top,
      value: String(urgent),
      caption: plus(caption, offDeck),
      heading,
      glyph: top,
    };
  }
  const finished = next.finished ?? 0;
  if (next.tier === 2 && finished > 0)
    return {
      tone: 'completed',
      value: String(finished),
      caption: plus('finished', next.finishedOffDeck ?? 0),
      heading,
      glyph: 'completed',
      short: plus(`${finished} finished`, next.finishedOffDeck ?? 0),
    };
  if (next.tier === 3)
    return {
      tone: 'unmapped',
      value: '',
      caption: 'all calm',
      heading,
      glyph: 'unmapped',
      short: 'press: recent',
    };
  return { tone: 'unmapped', value: '0', caption: 'all calm', heading, glyph: 'unmapped' };
}
