import { describe, expect, it } from 'vitest';
import {
  EDGE_PX,
  MIN_AUX_PX,
  MIN_PANE_PX,
  PANE_NAME_WIDTH,
  QUOTA_GROUND,
  contrastRatio,
  fitQuotaName,
  isWide,
  layoutPaneName,
  renderKey,
  renderQuotaKey,
  textWidth,
  TEXT_INK_SCALE,
  keptWaitText,
  renderQuotaKeptMark,
  withKeptMark,
  type KeyModel,
} from './render.ts';
import type { QuotaLevel, QuotaView } from './quota.ts';

/** Left margin of a pane name and the half-width of its outline: where the ink can reach to. */
const NAME_X = 12;
const OUTLINE = 0;
const rightEdge = (line: string, size: number) => NAME_X + textWidth(line, size) + OUTLINE;

const LONG_NAMES: Record<string, string> = {
  japanese: '7: worker2｜日本語の長い名前のペインですここまで入りますか',
  english: '8: orchestrator｜a rather long english pane name that overflows two lines',
  mixed: '9: ビルドとtestの pane for orca-agent-deck release',
  wideOnly: '＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿',
  noBreakLatin: 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
};

describe('pane name: two big lines, the rest cut with an ellipsis', () => {
  it('measures Japanese and other em-wide characters a full em', () => {
    for (const c of '日本語のペイン仕事・。「」｜あアー') expect(isWide(c), c).toBe(true);
    for (const c of 'aZ0 -mW…') expect(isWide(c), c).toBe(false);
    expect(textWidth('日本', 24)).toBe(48);
  });

  it('short names are untouched: one line at 28 px', () => {
    expect(layoutPaneName('5: main')).toEqual({ lines: ['main'], size: 28 });
  });

  it.each(Object.entries(LONG_NAMES))(
    '%s: two lines at 24–28 px, the second ends in …',
    (_, label) => {
      const { lines, size } = layoutPaneName(label!);
      expect(lines).toHaveLength(2);
      expect(size).toBeGreaterThanOrEqual(MIN_PANE_PX);
      expect(size).toBeLessThanOrEqual(28);
      expect(lines[1]!.endsWith('…')).toBe(true);
    },
  );

  it.each(Object.entries(LONG_NAMES))(
    '%s: no line runs past 8 px from the right edge',
    (_, label) => {
      const { lines, size } = layoutPaneName(label!);
      for (const line of lines) {
        expect(textWidth(line, size)).toBeLessThanOrEqual(PANE_NAME_WIDTH);
        expect(rightEdge(line, size)).toBeLessThanOrEqual(144 - EDGE_PX);
      }
    },
  );

  it('the drawn key carries the cut lines at the measured size', () => {
    const m: KeyModel = { state: 'idle', label: LONG_NAMES.mixed!, line2: '' };
    const { lines, size } = layoutPaneName(m.label);
    const svg = renderKey(m);
    // Each line is drawn at `size`, twice (the outline copy under it carries the same attributes).
    const drawn = [
      ...svg.matchAll(/<text x="12" y="([\d.]+)" font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g),
    ];
    expect(drawn.map((d) => d[3])).toEqual(lines);
    expect(drawn.every((d) => Number(d[2]) === size)).toBe(true);
    // The tail that did not fit is not drawn anywhere.
    expect(svg).not.toContain('>release</text>');
  });
});

describe('quota key: white text on every ground', () => {
  it.each(Object.keys(QUOTA_GROUND) as QuotaLevel[])(
    '%s: white reads on both ends of the ground at 4.5 or better',
    (level) => {
      for (const ground of [QUOTA_GROUND[level].from, QUOTA_GROUND[level].to])
        expect(contrastRatio('#ffffff', ground!), level).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('the contrast ratio is the WCAG one', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 0);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
    expect(contrastRatio('#ffffff', '#e89c10')).toBeCloseTo(2.28, 1);
  });

  it('the remaining number is white on every level', () => {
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
      footer: { kind: 'reset', text: '22:00', letter: 'W' },
      expression: 'neutral',
    };
    const levels: QuotaLevel[] = ['normal', 'warning', 'critical', 'unknown'];
    for (const level of levels) {
      const svg = renderQuotaKey({ ...base, level });
      const ink = [...svg.matchAll(/text-anchor="end" fill="(#[0-9a-f]{6})">[^<]*<\/text>/g)].map(
        (m) => m[1],
      );
      expect(ink, level).toEqual(['#f6f7f4']);
    }
  });
});

describe('quota key: the refine-3 account header', () => {
  const w = (remaining: number) => ({ remaining, resetsAt: Date.UTC(2026, 10, 28, 13, 0) });
  const base: QuotaView = {
    index: 2,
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

  it('draws no dot-matrix character and keeps the name inside the key', () => {
    for (const name of ['A1', '仕事', 'ab', 'abcdef', 'ひらがな文字']) {
      const svg = renderQuotaKey({ ...base, name });
      expect(svg).not.toContain('data-character');
      const nameText = /<text x="([\d.]+)" y="28" font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/.exec(
        svg,
      )!;
      const [, nx, ns, drawn] = nameText;
      expect(Number(nx)).toBeGreaterThanOrEqual(12);
      expect(Number(nx) + textWidth(drawn!, Number(ns))).toBeLessThanOrEqual(144 - EDGE_PX);
    }
  });

  it('fits a six-letter name without ellipsizing it, and ellipsizes seven letters', () => {
    expect(fitQuotaName('renota', 64)).toEqual({ text: 'renota', size: 22 });
    expect(fitQuotaName('renotaa', 70).text.endsWith('…')).toBe(true);
    const six = renderQuotaKey({ ...base, active: false, name: 'renota' });
    expect(six).toContain('>renota</text>');
    expect(six).not.toContain('>ren…</text>');
    const seven = renderQuotaKey({ ...base, active: false, name: 'renotaa' });
    expect(seven).toMatch(/>[^<]*…<\/text>/);
    expect(fitQuotaName('A1', 64)).toEqual({ text: 'A1', size: 26 });
  });

  it.each([0, 12, 100])('six letters and %i%% keep at least 6 px in the width model', (value) => {
    const svg = renderQuotaKey({
      ...base,
      active: false,
      name: 'renota',
      session: null,
      weekly: w(value),
      fable: null,
    });
    const nameText = /<text x="([\d.]+)" y="28" font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/.exec(
      svg,
    )!;
    const digitText =
      /<text x="([\d.]+)" y="34" font-size="([\d.]+)"[^>]*text-anchor="end"[^>]*>\d+<\/text>/.exec(
        svg,
      )!;
    const [, nx, ns, drawn] = nameText;
    const [, dx, ds] = digitText;
    const digits = String(value);
    expect(drawn).toBe('renota');
    expect(Number(ns)).toBeGreaterThanOrEqual(22);
    expect(Number(ds)).toBeGreaterThanOrEqual(26);
    const nameRight = Number(nx) + textWidth(drawn!, Number(ns));
    const digitLeft = Number(dx) - textWidth(digits, Number(ds));
    expect(digitLeft - nameRight).toBeGreaterThanOrEqual(6);
  });
});

describe('Status key: health captions omit the Orca app version', () => {
  const degraded = {
    mode: 'degraded',
    version: '0.3.3',
    unsupported: false,
    hostsDown: 0,
  } as const;

  it('keeps the caption short instead of showing an ambiguous bare version', async () => {
    const { statusInfo } = await import('./render.ts');
    expect(statusInfo(degraded).caption).toBe('更新おそめ');
    expect(statusInfo({ ...degraded, mode: 'live' }).caption).toBe('即時更新');
  });

  it('the captions keep even the drawn ink at least 4 px from the edge', async () => {
    const { layoutInfoCaption, statusInfo, textWidth } = await import('./render.ts');
    for (const mode of ['degraded', 'live'] as const) {
      const lines = layoutInfoCaption(statusInfo({ ...degraded, mode }).caption).lines;
      for (const line of lines) {
        const ink = textWidth(line!, MIN_AUX_PX) * 1.045;
        expect(72 - ink / 2, line!).toBeGreaterThanOrEqual(4);
        expect(72 + ink / 2, line!).toBeLessThanOrEqual(140);
      }
    }
  });

  it('a caption that fits by wrapping alone is left alone', async () => {
    const { layoutInfoCaption } = await import('./render.ts');
    expect(layoutInfoCaption('Orca 停止中').lines).toEqual(['Orca', '停止中']);
  });
});

describe('the kept mark (0.3.12): a press on AI の残り inside the shared interval is seen, neutrally', () => {
  const base: QuotaView = {
    index: 1,
    name: 'secret',
    active: true,
    level: 'normal',
    session: { remaining: 90, resetsAt: null },
    weekly: { remaining: 60, resetsAt: null },
    fable: { remaining: 70, resetsAt: null },
    stale: false,
    waiting: false,
    footer: { kind: 'none', text: '' },
    expression: 'neutral',
  };

  it('the wait text is what is left of the interval, never longer than two lines of a few characters', () => {
    expect(keptWaitText(120_000)).toBe('あと2分');
    expect(keptWaitText(90_000)).toBe('あと2分');
    expect(keptWaitText(60_000)).toBe('あと1分');
    expect(keptWaitText(58_001)).toBe('あと59秒');
    expect(keptWaitText(1000)).toBe('あと1秒');
    expect(keptWaitText(200)).toBe('あと1秒');
    expect(keptWaitText(0)).toBe('2 分待ち');
    expect(keptWaitText(null)).toBe('2 分待ち');
    for (const t of [120_000, 61_000, 60_000, 59_999, 1000, 0]) {
      const w = textWidth(keptWaitText(t), MIN_AUX_PX) * TEXT_INK_SCALE;
      expect(w, keptWaitText(t)).toBeLessThanOrEqual(124);
    }
  });

  it('is the key’s own image, with one band over its middle:「前の値」and the wait, inside the 136 px band', () => {
    const svg = renderQuotaKeptMark(base, 90_000);
    expect(svg.match(/<svg /g)).toHaveLength(1);
    expect(svg).toContain('data-kept="band"');
    expect(svg).toContain('>前の値<');
    expect(svg).toContain('>あと2分<');
    // The key's own content is still there (name, number, footer): the band is an overlay, not a new key.
    expect(svg).toContain('data-label="secret"');
    expect(svg).toContain('data-line2="60%"');
    // Both lines are centred and at least the auxiliary size; each fits the band with its drawn ink.
    const lines = [
      ...svg.matchAll(/<text x="72" y="(67|94)" font-size="(\d+)"[^>]*>([^<]*)<\/text>/g),
    ];
    expect(lines.map((m) => m[3])).toEqual(['前の値', 'あと2分']);
    for (const [, , size, t] of lines) {
      expect(Number(size)).toBeGreaterThanOrEqual(MIN_AUX_PX);
      expect(textWidth(t!, Number(size)) * TEXT_INK_SCALE).toBeLessThanOrEqual(136 - 12);
    }
    // Nothing smaller than the rule anywhere on the marked key.
    expect(
      Math.min(...[...svg.matchAll(/font-size="(\d+)"/g)].map((m) => Number(m[1]))),
    ).toBeGreaterThanOrEqual(MIN_AUX_PX);
    expect(svg).not.toContain('example');
  });

  it('a stale key (the last read failed) says the same two things: the mark never claims OK or failure', () => {
    const svg = renderQuotaKeptMark(
      { ...base, stale: true, level: 'unknown', footer: { kind: 'last', text: '20:57' } },
      45_000,
    );
    expect(svg).toContain('>前の値<');
    expect(svg).toContain('>あと45秒<');
    expect(svg).not.toContain('>OK<');
  });

  it('a line that is too long is shrunk, never let out of the band', () => {
    const svg = withKeptMark(renderQuotaKey(base), '前の値', 'とても長い待ち時間の説明です');
    const [, size, t] = [
      ...svg.matchAll(/<text x="72" y="94" font-size="(\d+)"[^>]*>([^<]*)<\/text>/g),
    ][0]!;
    expect(textWidth(t!, Number(size)) * TEXT_INK_SCALE).toBeLessThanOrEqual(124);
    expect(Number(size)).toBeGreaterThanOrEqual(18);
  });

  it('the band ends above the footer: it never covers the reset / clock glyph or the footer text (0.3.13)', () => {
    for (const footer of [
      { kind: 'reset', text: 'あと3日', letter: '週' },
      { kind: 'last', text: '21:00' },
      { kind: 'retry', text: '22:30' },
    ] as QuotaView['footer'][]) {
      const svg = renderQuotaKeptMark({ ...base, footer }, 45_000);
      const [, y, h] = [
        ...svg.matchAll(/<rect x="4" y="(\d+)" width="136" height="(\d+)"[^>]*data-kept="band"/g),
      ][0]!;
      // The footer glyph is drawn from y=115 (18 px high) and the footer text has its baseline at 134.
      expect(Number(y) + Number(h)).toBeLessThanOrEqual(110);
      // The band is drawn after the key's own image, so the footer would be hidden if they met.
      const footerAt = svg.lastIndexOf('data-footer');
      const bandAt = svg.lastIndexOf('data-kept="band"');
      if (footerAt >= 0) expect(bandAt).toBeGreaterThan(footerAt);
    }
  });
});
