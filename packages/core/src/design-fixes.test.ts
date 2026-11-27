import { describe, expect, it } from 'vitest';
import { claudeCells } from './claude-character.ts';
import {
  EDGE_PX,
  MIN_AUX_PX,
  MIN_PANE_PX,
  WIDE_CAPTION_WIDTH,
  PANE_NAME_WIDTH,
  QUOTA_CHARACTER_PX,
  QUOTA_GROUND,
  contrastRatio,
  fitQuotaName,
  isWide,
  layoutPaneName,
  renderKey,
  renderQuotaKey,
  textWidth,
  type KeyModel,
} from './render.ts';
import type { QuotaLevel, QuotaView } from './quota.ts';

/** Left margin of a pane name and the half-width of its outline: where the ink can reach to. */
const NAME_X = 12;
const OUTLINE = 1.5;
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
    expect(drawn.map((d) => d[3])).toEqual(lines.flatMap((l) => [l, l]));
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
      expect(ink, level).toEqual(['#ffffff']);
    }
  });
});

describe('quota key: a character big enough for its face', () => {
  it('is 44 px wide, 33 tall', () => {
    expect(QUOTA_CHARACTER_PX).toBeGreaterThanOrEqual(40);
    expect(QUOTA_CHARACTER_PX).toBeLessThanOrEqual(44);
  });

  it('neutral, surprised and sleepy do not share their eye cells', () => {
    const key = (e: 'neutral' | 'surprised' | 'sleepy') => JSON.stringify(claudeCells(e).eyes);
    expect(key('neutral')).not.toBe(key('surprised'));
    expect(key('neutral')).not.toBe(key('sleepy'));
    expect(key('surprised')).not.toBe(key('sleepy'));
  });

  it('the name starts beside the character and stays 8 px short of the right edge', () => {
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
      footer: { kind: 'reset', text: '22:00', letter: 'W' },
      expression: 'neutral',
    };
    for (const name of ['A1', '仕事', 'ab', 'abcdef', 'ひらがな文字']) {
      const svg = renderQuotaKey({ ...base, name });
      const [, cx, cy] = /<g transform="translate\(([\d.]+) ([\d.]+)\)"><g transform="scale\(/.exec(
        svg,
      )!;
      const nameText =
        /<text x="([\d.]+)" y="([\d.]+)" font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/.exec(svg)!;
      const [, nx, , ns, drawn] = nameText;
      expect(Number(cx), name).toBe(12);
      expect(Number(nx)).toBeGreaterThanOrEqual(12 + QUOTA_CHARACTER_PX);
      expect(Number(cy) + (QUOTA_CHARACTER_PX * 12) / 16 + 2).toBeLessThan(68); // above the W line
      expect(Number(nx) + textWidth(drawn!, Number(ns))).toBeLessThanOrEqual(144 - EDGE_PX);
    }
    expect(fitQuotaName('abcdef', 64).size).toBe(22);
    expect(fitQuotaName('abcdef', 64).text.endsWith('…')).toBe(true);
    expect(fitQuotaName('A1', 64)).toEqual({ text: 'A1', size: 28 });
  });
});

describe('Status key: a long caption breaks before its last word', () => {
  const degraded = {
    mode: 'degraded',
    version: '0.3.3',
    unsupported: false,
    hostsDown: 0,
  } as const;

  it('the caption is unchanged, with the version', async () => {
    const { statusInfo } = await import('./render.ts');
    expect(statusInfo(degraded).caption).toBe('slow updates 0.3.3');
    expect(statusInfo({ ...degraded, mode: 'live' }).caption).toBe('live 0.3.3');
  });

  it('wraps as「slow updates」then the version, both lines whole and at least 22 px', async () => {
    const { layoutInfoCaption, statusInfo } = await import('./render.ts');
    for (const version of ['1.4.245', '0.3.3', '1.4.2', '1.10.123']) {
      const { lines, size } = layoutInfoCaption(statusInfo({ ...degraded, version }).caption);
      expect(lines, version).toEqual(['slow updates', version]);
      expect(size).toBeGreaterThanOrEqual(22);
    }
  });

  it('「slow updates」is allowed nearer the edge than 8 px, but never off the key', async () => {
    const { layoutInfoCaption, statusInfo, textWidth } = await import('./render.ts');
    const [head, tail] = layoutInfoCaption(
      statusInfo({ ...degraded, version: '1.4.245' }).caption,
    ).lines;
    const size = MIN_AUX_PX;
    // The drawn ink (rsvg-convert, Helvetica and DejaVu alike) is 4.5 % wider than textWidth here.
    const ink = (l: string) => textWidth(l, size) * 1.045;
    const left = (l: string) => 72 - ink(l) / 2;
    expect(left(head!)).toBeLessThan(EDGE_PX);
    expect(72 - ink(head!) / 2).toBeGreaterThanOrEqual(0);
    expect(72 + ink(head!) / 2).toBeLessThanOrEqual(144);
    expect(textWidth(head!, size)).toBeLessThanOrEqual(WIDE_CAPTION_WIDTH);
    expect(72 - ink(tail!) / 2).toBeGreaterThanOrEqual(EDGE_PX - 2);
    expect(textWidth(tail!, size)).toBeLessThanOrEqual(124);
  });

  it('only a version too long for the key ends in an ellipsis, inside the edge', async () => {
    const { layoutInfoCaption, statusInfo, textWidth } = await import('./render.ts');
    const version = `1.4.245-preview-${'1234567890'.repeat(3)}`;
    const { lines, size } = layoutInfoCaption(statusInfo({ ...degraded, version }).caption);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('slow updates');
    expect(lines[1]!.endsWith('…')).toBe(true);
    expect(lines[1]!.length).toBeLessThan(version.length);
    expect(textWidth(lines[1]!, size)).toBeLessThanOrEqual(124);
  });

  it('a caption that fits by wrapping alone is left alone', async () => {
    const { layoutInfoCaption } = await import('./render.ts');
    expect(layoutInfoCaption('Orca not running').lines).toEqual(['Orca not', 'running']);
  });
});
