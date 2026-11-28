import { describe, expect, it } from 'vitest';
import {
  MIN_AUX_PX,
  MIN_MAIN_PX,
  MIN_PANE_PX,
  attentionInfo,
  layoutPaneName,
  renderInfoKey,
  renderKey,
  statusInfo,
  type KeyModel,
} from './render.ts';
import { renderQuotaKey } from './render.ts';
import { type QuotaView } from './quota.ts';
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

describe('refine-3 text minimums', () => {
  it('declares the minimums of the refine-3 rule: nothing under 22 px, main text 26', () => {
    expect(MIN_AUX_PX).toBe(22);
    expect(MIN_MAIN_PX).toBe(26);
    expect(MIN_PANE_PX).toBe(26);
  });

  it('pane name: 28 px when it fits in two lines, else smaller down to 26 px', () => {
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
    footer: { kind: 'reset', text: 'あと1時間', letter: '週' },
    expression: 'neutral',
  };
  const variants: Record<string, QuotaView> = {
    normal: base,
    low: { ...base, level: 'warning', expression: 'surprised', weekly: w(12) },
    critical: { ...base, level: 'critical', expression: 'surprised', weekly: w(3) },
    'low S only': { ...base, level: 'critical', expression: 'surprised', session: w(2) },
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
        expect(svg).not.toContain('data-character');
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
    // One big number only: the smallest share (weekly 60). Bars carry no numbers or one-letter names.
    expect(svg).toContain('data-line2="60%"');
    expect(svg).toContain('>60</text>');
    expect(svg).toContain('>%</text>');
    expect(svg).not.toContain('>W<');
    expect(svg).not.toContain('>S<');
    expect(svg).not.toContain('>F<');
    expect(svg).toContain('>5時間</text>');
    expect(svg).toContain('>週</text>');
    expect(svg).toContain('>Fable</text>');
    // The footer follows the reset arrow, 4 px short of the edge; the letter is the bar's name.
    expect(svg).toContain(
      'x="35" y="134" font-size="22" font-weight="600" fill="#f6f7f4">あと1時間</text>',
    );
    // Account names are 26 px or less, the big digits up to 34 px, never below the minimums.
    expect(fontSizes(svg)).toEqual(expect.arrayContaining([26, 34]));
    expect(svg).toContain('data-active="true"');
    const idle = renderQuotaKey({ ...base, active: false, name: '仕事' });
    expect(idle).toContain('data-active="false"');
    expect(idle).toContain('>仕事<');
  });

  it('shows a dash when the weekly total is unknown, even when another window has a value', () => {
    const noWeekly = renderQuotaKey({ ...base, weekly: null });
    expect(noWeekly).toContain('data-window="weekly"');
    expect(noWeekly).toContain('data-line2="—"');
    const none = renderQuotaKey({
      ...base,
      session: null,
      weekly: null,
      fable: null,
      footer: { kind: 'none', text: '' },
    });
    expect(none.match(/<text[^>]*>—<\/text>/g)).toHaveLength(1);
    expect(none).toContain('>未取得</text>');
    expect(none).not.toContain('>0%<');
  });

  it('footer kinds: relative reset, retry and last-read times', () => {
    expect(renderQuotaKey(base)).toContain(
      'x="35" y="134" font-size="22" font-weight="600" fill="#f6f7f4">あと1時間</text>',
    );
    expect(renderQuotaKey(base)).toContain('translate(12 115)');
    // Two-digit hours cannot follow the arrow: the text starts at the margin, without the letter.
    const hours = renderQuotaKey({
      ...base,
      footer: { kind: 'reset', text: 'あと23時間', letter: '週' },
    });
    expect(hours).toContain(
      'x="12" y="134" font-size="22" font-weight="600" fill="#f6f7f4">あと23時間</text>',
    );
    expect(hours).not.toContain('translate(12 115)');
    const retry = renderQuotaKey({
      ...base,
      waiting: true,
      stale: true,
      footer: { kind: 'retry', text: '22:05' },
    });
    expect(retry).toContain('>22:05</text>');
    const stale = renderQuotaKey({
      ...base,
      level: 'unknown',
      stale: true,
      expression: 'sleepy',
      footer: { kind: 'last', text: '19:50' },
    });
    expect(stale).toContain('>19:50</text>');
    expect(stale).not.toContain('最終');
  });

  it('keeps the ground black and changes only the minimum bar accent by level', () => {
    const svg = (q: QuotaView) => renderQuotaKey(q);
    for (const q of Object.values(variants))
      expect(svg(q)).toContain('<rect width="144" height="144" fill="#0b0d10"/>');
    expect(svg(variants.normal!)).toContain('fill="#43d68a" opacity="1"');
    expect(svg(variants.low!)).toContain('fill="#ffb02e" opacity="1"');
    expect(svg(variants.critical!)).toContain('fill="#ff5267" opacity="1"');
    expect(svg(variants['low S only']!)).toContain('fill="#ff5267" opacity="1"');
    expect(svg(variants['no value']!)).not.toContain('opacity="1"');
    const ink = (q: QuotaView) =>
      [...svg(q).matchAll(/text-anchor="end" fill="(#[0-9a-f]{6})">\d+<\/text>/g)].map((m) => m[1]);
    expect(ink(variants.normal!)).toEqual(['#f6f7f4']);
    expect(ink(variants.low!)).toEqual(['#f6f7f4']);
    expect(ink(variants.critical!)).toEqual(['#f6f7f4']);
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
