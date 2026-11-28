import { describe, expect, it } from 'vitest';
import {
  decodeKey,
  harnessLabel,
  layoutLabel,
  renderInfoKey,
  renderKey,
  renderQuotaKey,
  spinnerAdvances,
  textWidth,
  type KeyModel,
} from './render.ts';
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

it('renders every state at both sizes with its label', () => {
  for (const state of STATES) {
    const m: KeyModel = { state, label: 'main', line2: state.slice(0, 8) };
    for (const size of [72, 144] as const) {
      const svg = renderKey(m, { size });
      expect(svg).toContain(`width="${size}"`);
      expect(svg).toContain('viewBox="0 0 144 144"');
      expect(svg).toContain('>main<');
    }
  }
});

it('uses a different icon shape per attention state, not only colour', () => {
  const icon = (state: DeckState) =>
    /<g transform="translate\(12 12\) scale\(\.85\)" opacity="1">([\s\S]*?)<\/g><text/.exec(
      renderKey({ state, label: 'x', line2: 'y' }),
    )?.[1];
  const shapes = new Set(
    ['needs_input', 'awaiting_reply', 'completed', 'error', 'working'].map((s) =>
      icon(s as DeckState),
    ),
  );
  expect(shapes.size).toBe(5);
});

it('awaiting_reply has its own accent colour, distinct from needs_input, in both themes', () => {
  const rail = (state: DeckState, highContrast = false) =>
    /<rect x="12" y="124" width="36" height="[79]" rx="2" fill="(#[0-9a-f]{6})"/i.exec(
      renderKey({ state, label: 'x', line2: 'asks you' }, { highContrast }),
    )?.[1];
  expect(rail('awaiting_reply')).toBeDefined();
  expect(rail('awaiting_reply')).not.toBe(rail('needs_input'));
  expect(rail('awaiting_reply', true)).not.toBe(rail('needs_input', true));
  const bg = /<rect width="144" height="144" fill="([^"]+)"/.exec(
    renderKey({ state: 'needs_input', label: 'x', line2: '' }),
  )?.[1];
  expect(bg).toBe('#0b0d10');
});

it('escapes label text', () => {
  expect(renderKey({ state: 'idle', label: '<b>&"', line2: '' })).toContain('&lt;b&gt;&amp;&quot;');
});

it('picks the biggest font that fits: 20 for short names, down to 12 for long ones', () => {
  expect(layoutLabel('main')).toEqual({ lines: ['main'], size: 20 });
  const mid = layoutLabel('agent-deck/feature/very-long-branch-name');
  expect(mid.lines.join('')).toBe('agent-deck/feature/very-long-branch-name');
  expect(mid.size).toBeLessThan(20);
  expect(mid.size).toBeGreaterThanOrEqual(10);
  expect(layoutLabel('ab '.repeat(40)).size).toBeLessThan(layoutLabel('ab '.repeat(5)).size);
});

it('cuts labels at 128 characters and ellipsises what does not fit', () => {
  const l = layoutLabel('word '.repeat(100));
  expect(l.size).toBe(12);
  expect(l.lines.join(' ').length).toBeLessThanOrEqual(128);
  expect(l.lines.at(-1)?.endsWith('…')).toBe(true);
  // The drawing is cut; the data-label marker keeps the whole label for the replay suite.
  const svg = renderKey({ state: 'idle', label: 'y'.repeat(300), line2: '' });
  expect(svg.slice(svg.indexOf('<rect'))).not.toContain('y'.repeat(129));
});

it('shows agent and host badges, link-broken marker; only the working icon spins', () => {
  const m: KeyModel = {
    state: 'working',
    label: 'a',
    line2: 'b',
    agent: 'claude',
    host: 'devbox',
    stale: true,
  };
  const svg = renderKey(m, { spin: 0 });
  expect(svg).toContain('M12 5v14');
  expect(renderKey({ ...m, agent: 'pi' })).toContain('M165.29 165.29'); // Orca's icon
  expect(renderKey({ ...m, agent: null })).toContain('M10 6.5l-1.2 11');
  expect(renderKey({ ...m, agent: 'kimi' })).toContain('data:image/png;base64,');
  expect(renderKey({ ...m, agent: 'mystery-agent' })).toContain('>M</text>');
  expect(renderKey({ ...m, agent: null, state: 'unmapped' })).not.toContain('stroke-width="2.2"');
  expect(svg).toContain('devbox');
  expect(renderKey(m, { spin: 1 })).toContain('rotate(45 20 20)');
  expect(renderKey(m, { spin: 8 })).toBe(renderKey(m, { spin: 0 }));
  expect(renderKey({ ...m, state: 'completed' }, { spin: 1 })).toBe(
    renderKey({ ...m, state: 'completed' }, { spin: 0 }),
  );
});

it('draws a distinct pictogram per known agent and two letters where first letters clash', () => {
  const m: KeyModel = { state: 'idle', label: 'a', line2: 'b' };
  const glyphs = ['opencode', 'droid', 'devin', 'gemini', 'copilot', 'cursor', 'amp'].map(
    (agent) => {
      const svg = renderKey({ ...m, agent });
      expect(svg).not.toContain('text-anchor="middle"');
      return svg;
    },
  );
  expect(new Set(glyphs).size).toBe(glyphs.length);
  // Orca's agent type may come in any case.
  expect(renderKey({ ...m, agent: 'DROID' })).toBe(renderKey({ ...m, agent: 'droid' }));
  expect(harnessLabel('cline')).toBe('Cl');
  expect(harnessLabel('crush')).toBe('Cr');
  expect(harnessLabel('kimi')).toBe('K');
  expect(harnessLabel('mystery')).toBe('M');
});

it('asks for a metric-compatible font before DejaVu Sans', () => {
  const stack = 'font-family="Helvetica, Arial, Liberation Sans, DejaVu Sans, sans-serif"';
  expect(renderKey({ state: 'idle', label: 'a', line2: 'b' })).toContain(stack);
  expect(renderInfoKey({ tone: 'idle', value: '1', caption: 'a' })).toContain(stack);
});

it('spinner: 4 fps up to 2 working keys, 2 fps above', () => {
  const ticks = [0, 1, 2, 3, 4, 5, 6, 7];
  expect(ticks.filter((t) => spinnerAdvances(t, 2))).toHaveLength(8);
  expect(ticks.filter((t) => spinnerAdvances(t, 3))).toEqual([0, 2, 4, 6]);
  expect(ticks.filter((t) => spinnerAdvances(t, 32))).toHaveLength(4);
  expect(ticks.filter((t) => spinnerAdvances(t, 0))).toHaveLength(8);
});

it('high-contrast theme changes the palette', () => {
  const m: KeyModel = { state: 'needs_input', label: 'a', line2: 'b' };
  expect(renderKey(m, { highContrast: true })).not.toBe(renderKey(m));
});

it('keeps every line, including a trailing ellipsis, inside the name box', () => {
  const samples = [
    'he gap came from where the first line of text was placed. Its baseline was a fixed distance down',
    'mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm WWWWWWWWWWWWWW',
    'word '.repeat(100),
    'iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii',
  ];
  for (const s of samples) {
    const { lines, size } = layoutLabel(s);
    for (const l of lines) expect(textWidth(l, size)).toBeLessThanOrEqual(110.5);
  }
});

it('status and attention info keys', async () => {
  const { statusInfo, attentionInfo, renderInfoKey } = await import('./render.ts');
  expect(
    statusInfo({ mode: 'down', version: null, unsupported: false, hostsDown: 0 }).caption,
  ).toBe('Orca 停止中');
  expect(
    statusInfo({ mode: 'degraded', version: '1.4.0', unsupported: false, hostsDown: 0 }).caption,
  ).toBe('更新おそめ');
  expect(attentionInfo(3, 'error')).toMatchObject({ tone: 'error', value: '3', caption: 'エラー' });
  expect(attentionInfo(3, 'needs_input', 2).caption).toBe('手待ち +2');
  expect(renderInfoKey(attentionInfo(0, null))).toContain('待ちなし');
});

it('draws the focused pane with a white frame and a bold label on the same black ground', () => {
  for (const state of STATES) {
    const m: KeyModel = { state, label: 'main', line2: '' };
    const plain = renderKey(m);
    const framed = renderKey({ ...m, focused: true });
    const bg = (svg: string) => /<rect width="144" height="144" fill="([^"]+)"/.exec(svg)?.[1];
    const fg = (svg: string) => /color="([^"]+)"/.exec(svg)?.[1];
    expect(bg(framed)).toBe('#0b0d10');
    expect(fg(framed)).toBe(fg(plain));
    expect(framed).toContain('stroke="#f6f7f4" stroke-width="3"');
    expect(plain).not.toContain('data-focus');
    expect(framed).toContain('data-focus');
    expect(framed).toContain('font-weight="700"');
    expect(plain).not.toContain('font-weight="700"');
  }
});

it('draws the host badge for a remote pane, ellipsized to 7 characters', () => {
  const svg = renderKey({ state: 'working', label: 'x', line2: '', host: 'build-server-01' });
  expect(svg).toContain('>build-…</text>');
  expect(renderKey({ state: 'working', label: 'x', line2: '' })).not.toContain('text-anchor="end"');
});

it('renders Codex usage with readable window names and Grok sign-in expiry as Japanese', async () => {
  const w = (remaining: number) => ({ remaining, resetsAt: Date.UTC(2026, 11, 1, 15, 0) });
  const base = {
    index: 1,
    active: false,
    level: 'normal' as const,
    session: null,
    weekly: w(42),
    fable: null,
    monthly: null,
    stale: false,
    waiting: false,
    footer: { kind: 'reset' as const, text: 'あと3日', letter: '週' },
    expression: 'neutral' as const,
  };
  const codex = renderQuotaKey({ ...base, provider: 'codex', name: 'Codex' });
  expect(codex).toContain('data-provider="codex"');
  expect(codex).toContain('>Codex</text>');
  expect(codex).toContain('>週</text>');
  expect(codex).toContain('>週あと3日</text>');
  expect(codex).not.toContain('>Fable</text>');
  const grok = renderQuotaKey({
    ...base,
    provider: 'grok',
    name: 'Grok',
    weekly: null,
    level: 'unknown',
    waiting: true,
    providerError: 'signin',
    footer: { kind: 'none', text: '' },
    expression: 'sleepy',
  });
  expect(grok).toContain('サインイン');
  expect(grok).toContain('data-provider-error="signin"');
  expect(grok).not.toContain('data-number=');
});

describe('decodeKey', () => {
  it('reads back what the key says, including escaped text and the info key mapping', () => {
    const svg = renderKey({
      state: 'needs_input',
      label: 'a "b" <c> & d',
      line2: 'permission',
      agent: 'claude',
      keyNumber: '3',
    });
    expect(decodeKey(svg)).toEqual({
      state: 'needs_input',
      label: 'a "b" <c> & d',
      line2: 'permission',
      agent: 'claude',
      number: '3',
    });
    expect(decodeKey(`data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`)?.state).toBe(
      'needs_input',
    );
    expect(
      decodeKey(renderInfoKey({ tone: 'completed', value: 'OK', caption: '即時更新' })),
    ).toEqual({ state: 'completed', label: '即時更新', line2: 'OK' });
    expect(decodeKey('<svg xmlns="x"></svg>')).toBeNull();
  });
});

describe('Orca agent icons', () => {
  const m: KeyModel = { state: 'idle', label: 'a', line2: 'b' };

  it('reduces even a solid favicon to a monochrome mark so the rail is the only colour', () => {
    const svg = renderKey({ ...m, agent: 'cursor' });
    expect(svg).toContain('filter="url(#tint)"');
    expect(svg).toContain('flood-color="#0b0d10"');
    expect(svg).not.toContain('clip-path="url(#chip)"');
  });

  it('tints a logo on a transparent background with the key colour (mask)', () => {
    const svg = renderKey({ ...m, agent: 'amp' });
    expect(svg).toContain('filter="url(#tint)"');
    expect(svg).toContain('<feFlood flood-color=');
    expect(svg).not.toContain('url(#chip)');
  });

  it('an SVG glyph is still present, but monochrome rather than in the state colour', () => {
    expect(renderKey({ ...m, agent: 'goose' })).toContain('filter="url(#tint)"');
    const codex = renderKey({ ...m, agent: 'codex' });
    expect(codex).toContain('fill-rule="evenodd"');
    expect(codex).toContain('fill="#0b0d10"');
    expect(codex).not.toContain('<image');
  });

  it('keeps our own pictogram where Orca has no icon, and the letter where we have neither', () => {
    expect(renderKey({ ...m, agent: 'claude' })).toContain('M12 5v14');
    expect(renderKey({ ...m, agent: 'zzz-unknown' })).toContain('>Z</text>');
  });
});

it('statusInfo says the Orca response was unexpected, not that Orca is down', async () => {
  const { statusInfo } = await import('./render.ts');
  expect(
    statusInfo({
      mode: 'degraded',
      version: '1.4.256',
      unsupported: false,
      badResponse: true,
      hostsDown: 0,
    }),
  ).toEqual({ tone: 'error', value: '!', caption: 'Orca 応答エラー' });
});

it('statusInfo says the Orca response was unexpected, not that Orca is down', async () => {
  const { statusInfo } = await import('./render.ts');
  expect(
    statusInfo({
      mode: 'degraded',
      version: '1.4.256',
      unsupported: false,
      badResponse: true,
      hostsDown: 0,
    }),
  ).toEqual({ tone: 'error', value: '!', caption: 'Orca 応答エラー' });
});

it('quota footer exact drawn strings stay inside 4 px margins at 22 px', async () => {
  const { quotaFooterText, textWidth } = await import('./render.ts');
  const base = { kind: 'reset' as const, letter: '週' };
  const cases = [
    ...Array.from({ length: 59 }, (_, i) => `あと${i + 1}分`),
    ...Array.from({ length: 23 }, (_, i) => `あと${i + 1}時間`),
    ...Array.from({ length: 7 }, (_, i) => `あと${i + 1}日`),
  ].map((text) => ({ ...base, text }));
  for (const footer of cases) {
    const drawn = quotaFooterText({ footer } as never);
    expect(textWidth(drawn, 22) * 0.92, drawn).toBeLessThanOrEqual(128);
  }
  for (const text of ['待機 08:37', '失敗 08:37', '旧値 08:37']) {
    const drawn = quotaFooterText({ footer: { kind: 'retry', text } } as never);
    expect(drawn).toBe(text);
    expect(textWidth(drawn, 22) * 0.92, drawn).toBeLessThanOrEqual(128);
  }
});
