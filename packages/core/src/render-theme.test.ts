import { describe, expect, it } from 'vitest';
import {
  BUBBLE_LAP_MAX_S,
  BUBBLE_LAP_MIN_S,
  attentionInfo,
  decodeKey,
  driftClock,
  driftSeed,
  dimOpacity,
  fitCaption,
  frameColors,
  frameLabel,
  renderInfoKey,
  renderKey,
  stateCaption,
  statusInfo,
  type InfoModel,
  type KeyModel,
} from './render.ts';
import { FLOOD_STATES, blend, contrast, framePalette, stateGlyph } from './render-art.ts';
import { KeyTheme } from './key-theme.ts';
import { lineTwo, type DeckState } from './status.ts';

const STATES: DeckState[] = [
  'unmapped',
  'offline',
  'unreachable',
  'idle',
  'working',
  'needs_input',
  'awaiting_reply',
  'completed',
  'error',
  'cancelled',
];
const THEMES = [KeyTheme.Graphite, KeyTheme.Jewel] as const;
const VARIANTS = THEMES.flatMap((theme) => [false, true].map((hc) => ({ theme, hc })));

const key = (state: DeckState, extra: Partial<KeyModel> = {}): KeyModel => ({
  state,
  label: state === 'unmapped' ? '' : 'agent-deck/main',
  line2: lineTwo(state, { elapsedMs: 42000, agentName: 'claude' }),
  agent: state === 'unmapped' ? null : 'claude',
  keyNumber: '4',
  ...extra,
});

/** Every info case the plugin can show, with realistic values. */
const INFOS: InfoModel[] = [
  statusInfo({ mode: 'down', version: null, unsupported: false, hostsDown: 0 }),
  statusInfo({ mode: 'live', version: '1.4.256', unsupported: true, hostsDown: 0 }),
  statusInfo({ mode: 'live', version: '1.12.1043', unsupported: true, hostsDown: 0 }),
  statusInfo({
    mode: 'degraded',
    version: '1.4.281',
    unsupported: false,
    badResponse: true,
    hostsDown: 0,
  }),
  statusInfo({ mode: 'live', version: '1.4.281', unsupported: false, hostsDown: 1 }),
  statusInfo({ mode: 'live', version: '1.4.281', unsupported: false, hostsDown: 12 }),
  statusInfo({ mode: 'live', version: '1.12.1043', unsupported: false, hostsDown: 0 }),
  statusInfo({ mode: 'degraded', version: '1.12.1043', unsupported: false, hostsDown: 0 }),
  attentionInfo(0, null),
  attentionInfo(3, 'needs_input'),
  attentionInfo(31, 'awaiting_reply', 28),
  attentionInfo(2, 'error', 1),
  attentionInfo(0, null, 0, { tier: 2, finished: 4, finishedOffDeck: 2 }),
  attentionInfo(0, null, 0, { tier: 3 }),
];

describe.each(VARIANTS)('framed theme $theme, high contrast $hc', ({ theme, hc }) => {
  const o = { theme, highContrast: hc };

  it('renders every state at both sizes, with the markers of Classic', () => {
    for (const state of STATES)
      for (const stale of [false, true])
        for (const focused of [false, true]) {
          const m = key(state, { stale, focused, host: 'devbox' });
          for (const size of [72, 144] as const) {
            const svg = renderKey(m, { ...o, size });
            expect(svg).toContain(`width="${size}"`);
            expect(svg).toContain('viewBox="0 0 144 144"');
            expect(decodeKey(svg)).toEqual(decodeKey(renderKey(m, { size })));
          }
        }
  });

  it('floods only the urgent states, and not when stale', () => {
    const p = framePalette(theme, hc);
    for (const state of STATES) {
      const svg = renderKey(key(state), o);
      const flooded = svg.includes(`stop-color="${p.accent[state]}"`);
      expect(flooded).toBe(FLOOD_STATES.has(state));
      // A flooded key has no bar; a calm one has its 5 px (8 px in high contrast) bar.
      expect(svg.includes(`height="${p.bar}"`)).toBe(!flooded && state !== 'unmapped');
    }
    expect(renderKey(key('needs_input', { stale: true }), o)).toContain('stroke-dasharray="10 6"');
  });

  it('draws a distinct glyph shape per state', () => {
    const shapes = new Set(STATES.map((s) => stateGlyph(s, '#fff', '#000')));
    expect(shapes.size).toBe(STATES.length);
  });

  it('focused: ring and a stronger gradient; stale and offline: dimmed content', () => {
    const plain = renderKey(key('completed'), o);
    const focused = renderKey(key('completed', { focused: true }), o);
    expect(plain).not.toContain('data-focus');
    expect(focused).toContain('data-focus="1"');
    expect(focused).toContain('stroke="#ffffff"');
    expect(focused).toContain('font-weight="700" letter-spacing="-.2"');
    const p = framePalette(theme, hc);
    expect(renderKey(key('needs_input', { focused: true }), o)).toContain(`stroke="${p.ink}"`);
    const dim = `<g opacity="${dimOpacity(hc)}">`;
    expect(renderKey(key('offline'), o)).toContain(dim);
    expect(renderKey(key('working', { stale: true }), o)).toContain(dim);
    expect(plain).not.toContain(dim);
  });

  it('unmapped: only the number and a dashed plus', () => {
    const svg = renderKey(key('unmapped', { keyNumber: '12' }), o);
    expect(svg).toContain('>12</text>');
    expect(svg).toContain('stroke-dasharray="5 5"');
    expect(svg).not.toContain('font-size="16"');
    expect(renderKey(key('unmapped', { keyNumber: null }), o)).not.toContain('</text>');
  });

  it('shows the two-digit key number, the host pill and the agent mark', () => {
    const svg = renderKey(key('working', { host: 'build-server-01', agent: 'gemini' }), o);
    expect(svg).toContain('>04</text>');
    expect(svg).toContain('>build-s…</text>');
    expect(svg).toContain('translate(108 12)');
    expect(renderKey(key('idle', { agent: 'mystery' }), o)).toContain('>M</text>');
    expect(renderKey(key('idle', { agent: 'goose' }), o)).toContain('url(#chip)');
  });

  it('turns the working glyph with the spinner, nothing else', () => {
    const m = key('working');
    expect(renderKey(m, { ...o, spin: 1 })).toContain('rotate(45 10 10)');
    expect(renderKey(m, { ...o, spin: 9 })).toBe(renderKey(m, { ...o, spin: 1 }));
    expect(renderKey(key('idle'), { ...o, spin: 3 })).toBe(renderKey(key('idle'), o));
  });

  it('info keys: heading, left-aligned value (56, 40 above 3 characters), glyph and short caption', () => {
    for (const m of INFOS) {
      const svg = renderInfoKey(m, o);
      expect(svg).toContain(`>${m.heading}</text>`);
      expect(svg).toContain(`>${m.short ?? m.caption}</text>`);
      expect(svg).toContain(`font-size="${m.value.length > 3 ? 40 : 56}"`);
      expect(decodeKey(svg)).toEqual(decodeKey(renderInfoKey(m)));
    }
  });

  it('high contrast: every caption, glyph and label is readable (4.5:1) on both stops', () => {
    if (!hc) return;
    const p = framePalette(theme, hc);
    // The frames the renderer makes: pane keys (dimmed when offline or stale, but never when focused in high
    // contrast) and info keys (unmapped tone, never dimmed or focused).
    const frames = STATES.flatMap((tone) =>
      [false, true].flatMap((focused) =>
        [false, true]
          .filter((dim) => !(dim && focused) && !(tone === 'unmapped' && (dim || focused)))
          .map((dim) => ({ tone, focused, dim, flood: FLOOD_STATES.has(tone) && !dim })),
      ),
    );
    for (const f of frames) {
      const c = frameColors(p, hc, f);
      for (const stop of c.stops)
        for (const color of [c.fg, c.caption]) {
          const seen = f.dim ? blend(color, stop, dimOpacity(hc)) : color;
          expect(
            contrast(seen, stop),
            `${theme} ${f.tone} focused=${f.focused} dim=${f.dim} ${color} on ${stop}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
    }
    expect(renderKey(key('working', { stale: true, focused: true }), o)).not.toContain(
      'opacity="0.5"',
    );
  });
});

describe('framed text sizes', () => {
  it('label: 22 for short names, never below 12, inside the name box', () => {
    expect(frameLabel('main')).toEqual({ lines: ['main'], size: 22 });
    for (const s of [
      'agent-deck/feature/very-long-branch-name',
      'word '.repeat(100),
      'm'.repeat(90),
    ]) {
      const l = frameLabel(s);
      expect(l.size).toBeGreaterThanOrEqual(12);
      expect(l.size).toBeLessThanOrEqual(22);
      // The last line's baseline stays above the status row.
      expect(50 + 0.72 * l.size + (l.lines.length - 1) * l.size * 1.12).toBeLessThanOrEqual(106);
    }
  });

  it('caption: the state word without the seconds, 16 beside the glyph', () => {
    expect(stateCaption({ state: 'working', line2: 'working 42s' })).toBe('working');
    expect(stateCaption({ state: 'idle', line2: 'done 12m', agent: 'claude' })).toBe('done 12m');
  });

  it('caption: an idle key says idle, not its agent name; line2 and its marker stay', () => {
    const m = key('idle', { agent: 'claude' });
    expect(m.line2).toBe('claude');
    expect(stateCaption(m)).toBe('idle');
    for (const theme of THEMES) {
      const svg = renderKey(m, { theme });
      expect(svg).toContain('>idle</text>');
      expect(svg).not.toContain('>claude</text>');
      expect(decodeKey(svg)?.line2).toBe('claude');
    }
    expect(fitCaption('working')).toEqual({ text: 'working', size: 16, glyph: true });
  });

  it('caption: too long beside the glyph drops the glyph; the ellipsis is a last resort', () => {
    const alone = fitCaption('a rather long caption');
    expect(alone.glyph).toBe(false);
    expect(alone.size).toBeGreaterThanOrEqual(12);
    const cut = fitCaption('Orca 1.4.256-nightly.20261129 is too old');
    expect(cut).toMatchObject({ size: 12, glyph: false });
    expect(cut.text.endsWith('…')).toBe(true);
  });

  it('no realistic Status or Attention caption needs the ellipsis', () => {
    for (const m of INFOS) {
      const c = fitCaption(m.short ?? m.caption);
      expect(c.text, m.caption).toBe(m.short ?? m.caption);
    }
  });

  it('no text below 12 on any framed key; info value 56, 40 for long values', () => {
    const sizes = (svg: string) => [...svg.matchAll(/font-size="(\d+)"/g)].map((x) => Number(x[1]));
    for (const { theme, hc } of VARIANTS) {
      const o = { theme, highContrast: hc };
      for (const m of INFOS)
        expect(Math.min(...sizes(renderInfoKey(m, o)))).toBeGreaterThanOrEqual(12);
      for (const state of STATES)
        for (const label of ['a', 'word '.repeat(100)])
          for (const svg of [renderKey(key(state, { label, host: 'devbox' }), o)])
            if (state !== 'unmapped') expect(Math.min(...sizes(svg))).toBeGreaterThanOrEqual(12);
    }
    const value = (v: string) =>
      sizes(renderInfoKey({ tone: 'idle', value: v, caption: 'x' }, { theme: 'jewel' }));
    expect(value('1234')).toContain(40);
    expect(value('OK')).toContain(56);
  });
});

it('Classic is the default theme', () => {
  const m: KeyModel = { state: 'needs_input', label: 'a', line2: 'b', keyNumber: '2' };
  expect(renderKey(m, { theme: 'classic' })).toBe(renderKey(m));
  const i = attentionInfo(1, 'error');
  expect(renderInfoKey(i, { theme: 'classic', highContrast: true })).toBe(
    renderInfoKey(i, { highContrast: true }),
  );
});

it('both framed themes tint calm keys per state', () => {
  const stop = (theme: KeyTheme, state: DeckState) =>
    /stop-color="([^"]+)"/.exec(renderKey(key(state), { theme }))?.[1];
  for (const theme of THEMES) expect(stop(theme, 'working')).not.toBe(stop(theme, 'completed'));
  expect(stop('jewel', 'working')).not.toBe(stop('graphite', 'working'));
});

it('Jewel is playful: diagonal gems, a gloss, the caption in a chip; Graphite stays plain', () => {
  for (const hc of [false, true]) {
    const jewel = renderKey(key('working'), { theme: 'jewel', highContrast: hc });
    const graphite = renderKey(key('working'), { theme: 'graphite', highContrast: hc });
    expect(jewel).toContain('x2="1" y2="1"');
    expect(jewel).toContain('fill-opacity=".13"');
    expect(jewel).toContain('rx="14"');
    expect(graphite).toContain('x2="0" y2="1"');
    expect(graphite).not.toContain('rx="14"');
    // Calm Jewel captions are in the text colour, Graphite's in the state's accent (high contrast may fall back).
    if (!hc)
      expect(graphite).toContain(
        `fill="${framePalette('graphite', hc).accent.working}">working</text>`,
      );
    expect(jewel).toContain(`fill="${framePalette('jewel', hc).text}">working</text>`);
  }
});

describe('Jewel drift', () => {
  const gemOf = (svg: string) => svg.match(/<path d="M0 0H144[^>]*>(<circle[^>]*>){2}/)?.[0];
  const jewel = (drift?: { t: number; seed: number }, theme: KeyTheme = 'jewel') =>
    renderKey(key('idle'), { theme, ...(drift ? { drift } : {}) });

  it('rests where it always did without a drift', () => {
    expect(gemOf(jewel())).toContain('M0 0H144V44C100 58 44 58 0 44Z');
    expect(gemOf(jewel())).toContain('cx="128" cy="116"');
  });

  it('moves with time, each key at its own pace', () => {
    expect(gemOf(jewel({ t: 4000, seed: 7 }))).not.toBe(gemOf(jewel({ t: 0, seed: 7 })));
    expect(gemOf(jewel({ t: 4000, seed: 7 }))).not.toBe(gemOf(jewel({ t: 4000, seed: 300 })));
  });

  describe('big bubble', () => {
    const bigs = (svg: string) =>
      [...svg.matchAll(/cx="(-?[\d.]+)" cy="([\d.]+)" r="30"/g)].map((m) => [
        Number(m[1]),
        Number(m[2]),
      ]);

    it('travels right, never back, wrapping from the right edge to the left within 6 minutes', () => {
      for (const seed of [0, 7, 300, 999]) {
        let prev: number | undefined;
        let travelled = 0;
        for (let t = 0; t <= BUBBLE_LAP_MAX_S * 1000; t += 1000) {
          const all = bigs(jewel({ t, seed }));
          expect(all.length).toBeGreaterThanOrEqual(1);
          expect(all.length).toBeLessThanOrEqual(2);
          for (const [cx, cy] of all) {
            expect(cx! + 30).toBeGreaterThan(0);
            expect(cx! - 30).toBeLessThan(144);
            expect(Math.abs(cy! - 116)).toBeLessThanOrEqual(4);
          }
          // The copy whose centre is on the key is the bubble's position along its lap.
          const x = all.map(([cx]) => cx!).find((cx) => cx >= 0 && cx < 144)!;
          if (prev !== undefined) {
            const step = (x - prev + 144) % 144;
            expect(step).toBeLessThan(10);
            travelled += step;
          }
          prev = x;
        }
        // About a lap, give or take the wavering speed's swing (under 15 units either way).
        expect(travelled).toBeGreaterThan(144 - 15);
        expect(travelled).toBeLessThan(144 * (BUBBLE_LAP_MAX_S / BUBBLE_LAP_MIN_S) + 15);
      }
    });

    it('shows on both edges while it wraps', () => {
      const straddling = Array.from({ length: 360 }, (_, i) =>
        bigs(jewel({ t: i * 1000, seed: 7 })),
      ).find((all) => all.length === 2);
      expect(straddling).toBeDefined();
      const [a, b] = straddling!.map(([cx]) => cx!);
      expect(Math.abs(a! - b!)).toBe(144);
    });
  });

  it('leaves Graphite and Classic alone', () => {
    const d = { t: 5000, seed: 3 };
    expect(jewel(d, 'graphite')).toBe(jewel(undefined, 'graphite'));
    expect(jewel(d, 'classic')).toBe(jewel(undefined, 'classic'));
  });

  it('steps its clock so a deck stays near the image rate guideline', () => {
    expect(driftClock(1234, 1)).toBe(1000);
    // 30 keys: one step every 5 s, 6 images per second together.
    expect(driftClock(12_345, 30)).toBe(10_000);
    expect(driftSeed('abc')).toBe(driftSeed('abc'));
    expect(driftSeed('abc')).not.toBe(driftSeed('abd'));
  });
});
