import { describe, expect, it } from 'vitest';
import {
  MIN_AUX_PX,
  MIN_MAIN_PX,
  MIN_PANE_PX,
  PALETTE,
  attentionInfo,
  layoutPaneName,
  renderInfoKey,
  renderKey,
  statusInfo,
  type KeyModel,
} from './render.ts';
import { renderQuotaKey } from './render.ts';
import { formatReset, type QuotaView } from './quota.ts';
import type { DeckState } from './status.ts';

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

/** Every `font-size="…"` in the drawing. */
const fontSizes = (svg: string) =>
  [...svg.matchAll(/font-size="([\d.]+)"/g)].map((m) => Number(m[1]));

describe('A-neo text minimums', () => {
  it('declares the minimums of the page-1 rule: nothing under 22 px, main text 28, pane names 24–28', () => {
    expect(MIN_AUX_PX).toBe(22);
    expect(MIN_MAIN_PX).toBe(28);
    expect(MIN_PANE_PX).toBe(24);
  });

  it('pane name: 28 px when it fits in two lines, else smaller down to 24 px', () => {
    expect(layoutPaneName('5: main')).toEqual({ lines: ['main'], size: 28 });
    const long = layoutPaneName('3: a rather long pane title that needs more than two lines at 28');
    expect(long.size).toBeGreaterThanOrEqual(MIN_PANE_PX);
    expect(long.size).toBeLessThan(28);
    expect(long.lines).toHaveLength(2);
  });

  it('pane keys: nothing smaller than the auxiliary minimum, in every state, focused or not, with badges', () => {
    const models: KeyModel[] = [
      ...STATES.map((state) => ({ state, label: '5: main', line2: 'second line' })),
      {
        state: 'working',
        label: '12: a rather long pane title',
        line2: 'claude',
        agent: 'claude',
        host: 'host-a1',
        keyNumber: '12',
        focused: true,
      },
      {
        state: 'error',
        label: 'main',
        line2: 'second',
        stale: true,
        agent: 'codex',
        keyNumber: '7',
      },
      { state: 'idle', label: '日本語の長い名前のペイン', line2: 'pi', agent: 'pi' },
    ];
    for (const m of models)
      for (const size of [72, 144] as const)
        for (const highContrast of [false, true]) {
          const sizes = fontSizes(renderKey(m, { size, highContrast }));
          expect(sizes.length, `${m.state} ${size}`).toBeGreaterThan(0);
          expect(
            Math.min(...sizes),
            `${m.state} ${size} hc=${highContrast}`,
          ).toBeGreaterThanOrEqual(MIN_AUX_PX);
        }
  });

  it('info keys (status, attention): nothing smaller than the auxiliary minimum', () => {
    const models = [
      statusInfo({ mode: 'live', version: '0.3.2', unsupported: false, hostsDown: 0 }),
      statusInfo({ mode: 'degraded', version: null, unsupported: true, hostsDown: 2 }),
      statusInfo({
        mode: 'down',
        version: null,
        unsupported: false,
        hostsDown: 1,
        badResponse: true,
      }),
      attentionInfo(0, null),
      attentionInfo(3, 'error', 2),
      attentionInfo(12, 'awaiting_reply'),
    ];
    for (const m of models)
      for (const size of [72, 144] as const) {
        const sizes = fontSizes(renderInfoKey(m, { size }));
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(MIN_AUX_PX);
        expect(Math.max(...sizes)).toBeGreaterThanOrEqual(MIN_MAIN_PX);
      }
  });
});

describe('quota key', () => {
  const w = (remaining: number) => ({ remaining, resetsAt: Date.UTC(2026, 10, 28, 13, 0) });
  const base: QuotaView = {
    index: 1,
    name: 'A1',
    active: true,
    level: 'normal',
    session: w(84),
    weekly: w(60),
    fable: w(85),
    stale: false,
    waiting: false,
    footer: { kind: 'reset', text: '22:00', letter: 'S' },
    expression: 'neutral',
  };
  const variants: Record<string, QuotaView> = {
    normal: base,
    low: { ...base, level: 'warning', expression: 'surprised', weekly: w(12) },
    critical: { ...base, level: 'critical', expression: 'surprised', weekly: w(3) },
    'low S only': { ...base, level: 'normal', session: w(2) },
    waiting: {
      ...base,
      level: 'unknown',
      stale: true,
      waiting: true,
      expression: 'sleepy',
      footer: { kind: 'retry', text: '22:05' },
    },
    'no value': {
      ...base,
      active: false,
      level: 'unknown',
      expression: 'sleepy',
      session: null,
      weekly: null,
      fable: null,
      footer: { kind: 'none', text: '' },
    },
    stale: {
      ...base,
      level: 'unknown',
      stale: true,
      expression: 'sleepy',
      footer: { kind: 'last', text: '20:57' },
    },
  };

  it('renders the five states at both sizes with nothing smaller than the auxiliary minimum', () => {
    for (const [kind, q] of Object.entries(variants) as [string, QuotaView][])
      for (const size of [72, 144] as const) {
        const svg = renderQuotaKey(q, { size });
        expect(svg).toContain(`width="${size}"`);
        expect(svg).toContain(`data-state="quota"`);
        expect(svg).toContain(`data-expression="${q.expression}"`);
        expect(svg).toContain(`data-level="${q.level}"`);
        expect(svg).toContain('data-character="claude"');
        const sizes = fontSizes(svg);
        expect(sizes.length, kind).toBeGreaterThan(0);
        expect(Math.min(...sizes), `${kind} ${size}`).toBeGreaterThanOrEqual(MIN_AUX_PX);
        expect(Math.max(...sizes)).toBeGreaterThanOrEqual(MIN_MAIN_PX);
      }
  });

  it('shows the name, the remaining shares, the in-use mark and the footer text', () => {
    const svg = renderQuotaKey(base);
    expect(svg).toContain('>A1<');
    expect(svg).toContain('data-number="1"');
    // One number only: the lower of W (60) and F (85); S is not on the key.
    expect(svg).toContain('>W<');
    expect(svg).toContain('>60%<');
    expect(svg).not.toContain('>84%<');
    expect(svg).not.toContain('>85%<');
    expect(svg).toContain('>22:00<');
    // Name, letter and date 28 px; the number 44 px.
    expect(fontSizes(svg)).toEqual(expect.arrayContaining([28, 44]));
    expect(svg).toContain('data-active="true"');
    const idle = renderQuotaKey({ ...base, active: false, name: '仕事' });
    expect(idle).toContain('data-active="false"');
    expect(idle).toContain('>仕事<');
  });

  it('shows the other window when one is unknown, dashes when both are', () => {
    expect(renderQuotaKey({ ...base, weekly: null })).toContain('>F<');
    expect(renderQuotaKey({ ...base, weekly: null })).toContain('>85%<');
    const none = renderQuotaKey({ ...base, weekly: null, fable: null });
    expect(none.match(/<text[^>]*>—<\/text>/g)).toHaveLength(4); // letter and number, each with its outline copy; no date line
    expect(none).not.toContain('>0%<');
  });

  it('date line: the clock today, the date from tomorrow (JST)', () => {
    const now = Date.UTC(2026, 10, 28, 12, 0); // 21:00 JST
    const at = (ms: number): QuotaView => ({
      ...base,
      footer: { kind: 'reset', text: formatReset(ms, now)!, letter: 'W' },
    });
    expect(renderQuotaKey(at(Date.UTC(2026, 10, 28, 14, 30)))).toContain('>23:30<');
    expect(renderQuotaKey(at(Date.UTC(2026, 10, 30, 15, 0)))).toContain('>12/1<');
    expect(renderQuotaKey(at(Date.UTC(2026, 10, 29, 15, 0)))).toContain('>11/30<');
    const stale = renderQuotaKey({
      ...base,
      level: 'unknown',
      stale: true,
      expression: 'sleepy',
      footer: { kind: 'last', text: '19:50' },
    });
    expect(stale).toContain('>19:50<');
    expect(stale).not.toContain('最終');
  });

  it('changes the background by level; the number stays white', () => {
    // Fill of the last drawn (top) W number.

    const ground = (q: QuotaView) =>
      renderQuotaKey(q).match(/<stop offset="0" stop-color="(#[0-9a-f]{6})"/)![1];
    expect(ground(variants.normal!)).toBe(PALETTE.working.from);
    expect(ground(variants.low!)).toBe(PALETTE.needs_input.from);
    const ink = (q: QuotaView) =>
      [...renderQuotaKey(q).matchAll(/text-anchor="end" fill="(#[0-9a-f]{6})">\d+%<\/text>/g)].map(
        (m) => m[1],
      );
    expect(ink(variants.normal!)).toEqual(['#ffffff']);
    expect(ink(variants.low!)).toEqual(['#ffffff']);
    expect(ink(variants.critical!)).toEqual(['#ffffff']);
    // S is not shown: a low S alone neither colours the number nor the ground.
    expect(ink(variants['low S only']!)).toEqual(['#ffffff']);
    expect(ground(variants['low S only']!)).toBe(PALETTE.working.from);
    expect(ground(variants.critical!)).toBe(PALETTE.error.from);
    expect(ground(variants['no value']!)).toBe(PALETTE.unmapped.from);
  });

  it('the expression follows the state', () => {
    for (const q of Object.values(variants))
      expect(renderQuotaKey(q)).toContain(`data-expression="${q.expression}"`);
    expect(variants.low!.expression).toBe('surprised');
  });

  it('never draws an e-mail address, whatever the name', () => {
    const svg = renderQuotaKey({ ...base, name: 'someone@example.test' });
    expect(svg).not.toContain('example');
    expect(svg).not.toContain('@');
  });
});
