import { describe, expect, it } from 'vitest';
import {
  decodeKey,
  harnessLabel,
  layoutLabel,
  renderInfoKey,
  renderKey,
  renderQuotaKey,
  spinnerAdvances,
  MIN_AUX_PX,
  textWidth,
  TEXT_INK_SCALE,
  type KeyModel,
} from './render.ts';
import type { QuotaView } from './quota.ts';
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
  // A key with no pane says 「空き」 in dim ink (0.3.10: it was blank, and a press on it does nothing).
  const empty = renderKey({ ...m, agent: null, state: 'unmapped', label: '' });
  expect(empty).toContain('>空き</text>');
  expect(empty).toMatch(/font-size="24"[^>]*fill="#c9ced6">空き<\/text>/); // dim, but readable on the deck
  expect(renderKey(m)).not.toContain('空き'); // a mapped key never says it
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
  expect(codex).toContain(
    'x="35" y="134" font-size="22" font-weight="600" fill="#f6f7f4">あと3日</text>',
  );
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

type DrawnFooter = { x: number; size: number; text: string };
/** What renderQuotaKey draws on the footer line, read back from the SVG. */
const drawnFooter = (q: QuotaView, svg = renderQuotaKey(q)): DrawnFooter | null => {
  const m = svg.match(/<text x="([\d.]+)" y="134" font-size="(\d+)"[^>]*>([^<]*)<\/text>/);
  return m ? { x: Number(m[1]), size: Number(m[2]), text: m[3] ?? '' } : null;
};
const pad2 = (n: number) => String(n).padStart(2, '0');
const FOOTER_TIMES = [
  ...Array.from({ length: 24 }, (_, h) => `${pad2(h)}:00`),
  ...Array.from({ length: 24 }, (_, h) => `${pad2(h)}:59`),
  ...Array.from({ length: 60 }, (_, m) => `08:${pad2(m)}`),
];
const FOOTER_DATES = [
  ...Array.from({ length: 12 }, (_, i) => `${i + 1}/28`),
  ...Array.from({ length: 31 }, (_, i) => `1/${i + 1}`),
  '12/31',
];
/** Every footer the views can hand the renderer, for Claude, Codex and Grok keys. */
function quotaFooterCases(): { label: string; q: QuotaView }[] {
  const base = {
    index: 1,
    name: 'A1',
    active: false,
    level: 'normal',
    session: null,
    weekly: { remaining: 60, resetsAt: 0 },
    fable: null,
    stale: false,
    waiting: false,
    expression: 'neutral',
  } satisfies Omit<QuotaView, 'provider' | 'footer'>;
  const cases: { label: string; q: QuotaView }[] = [];
  for (const provider of ['claude', 'codex', 'grok'] as const) {
    const view = (footer: QuotaView['footer'], stale = false, waiting = false): QuotaView => ({
      ...base,
      provider,
      footer,
      stale,
      waiting,
    });
    const resets = [
      ...Array.from({ length: 60 }, (_, i) => `あと${i}分`), // あと0分: the reset just passed
      ...Array.from({ length: 23 }, (_, i) => `あと${i + 1}時間`),
      ...Array.from({ length: 365 }, (_, i) => `あと${i + 1}日`), // three-digit days too
    ];
    for (const text of resets) {
      cases.push({
        label: `${provider} 週${text}`,
        q: view({ kind: 'reset', text, letter: '週' }),
      });
      cases.push({ label: `${provider} ${text}`, q: view({ kind: 'reset', text }) });
    }
    for (const kind of ['last', 'retry'] as const)
      for (const t of [...FOOTER_TIMES, ...FOOTER_DATES]) {
        const stale = kind === 'last';
        const waiting = kind === 'retry';
        cases.push({
          label: `${provider} ${kind} ${t}`,
          q: view({ kind, text: t }, stale, waiting),
        });
        for (const word of ['待機', '失敗', '旧値'])
          cases.push({
            label: `${provider} ${kind} ${word} ${t}`,
            q: view({ kind, text: `${word} ${t}` }, stale, waiting),
          });
      }
    for (const text of ['待機', '失敗', ''])
      cases.push({
        label: `${provider} retry ${text}`,
        q: view({ kind: 'retry', text }, false, true),
      });
    cases.push({ label: `${provider} none 未取得`, q: view({ kind: 'none', text: '' }) });
  }
  return cases;
}

describe("quota key: an account that is not in Orca's list (0.3.15)", () => {
  const missing = (o: Partial<QuotaView> = {}): QuotaView =>
    ({
      index: 6,
      provider: 'claude',
      name: 'renota',
      active: false,
      level: 'unknown',
      session: null,
      weekly: null,
      fable: null,
      accountMissing: true,
      stale: false,
      waiting: false,
      footer: { kind: 'none', text: 'アカウント不在' },
      expression: 'sleepy',
      ...o,
    }) as QuotaView;

  it('the notice in the middle and the footer「アカウント不在」(not「未取得」), no bars', () => {
    const svg = renderQuotaKey(missing());
    expect(svg).toContain('アカウント');
    expect(svg).toContain('なし');
    expect(svg).toContain('>アカウント不在<');
    expect(svg).not.toContain('未取得');
    expect(svg).not.toContain('renota2021');
  });

  it('a key read by name (its id not in the list) keeps its footer: nothing says 不在, the number is shown', () => {
    const svg = renderQuotaKey(
      missing({
        accountMissing: true,
        matchedByName: true,
        level: 'normal',
        weekly: { remaining: 42, resetsAt: Date.UTC(2026, 10, 30, 12) },
        footer: { kind: 'reset', text: 'あと2日', letter: '週' },
        expression: 'neutral',
      }),
    );
    expect(svg).not.toContain('アカウント不在');
    expect(svg).not.toContain('なし');
    expect(svg).toContain('42');
  });
});

describe('quota footer width', () => {
  it('every footer stays inside the 4 px margins, measured as drawn (x + textWidth * TEXT_INK_SCALE)', () => {
    const cases = quotaFooterCases();
    expect(cases.length).toBeGreaterThan(5000);
    const failures: string[] = [];
    for (const { label, q } of cases) {
      const svg = renderQuotaKey(q);
      const d = drawnFooter(q, svg);
      if (!d) {
        // An empty footer text is the one footer that is (rightly) not drawn.
        if (q.footer.text !== '') failures.push(`${label}: no footer text`);
        continue;
      }
      // Measured with the renderer's own function and constant, on the x it drew.
      const right = d.x + textWidth(d.text, d.size) * TEXT_INK_SCALE;
      const glyph = svg.includes('translate(12 115)');
      if (d.x < 4 || right > 140 || d.size < MIN_AUX_PX || glyph !== (d.x === 35))
        failures.push(`${label}: x=${d.x} size=${d.size} right=${right.toFixed(1)} glyph=${glyph}`);
    }
    expect(failures, `${failures.length} of ${cases.length} footers fail`).toEqual([]);
  });

  it('short reset footers take the reset arrow instead of the letter; long ones drop the letter', () => {
    const first = quotaFooterCases().filter((c) => c.label.endsWith(' 週あと0分'));
    expect(first.map((c) => c.label)).toEqual([
      'claude 週あと0分',
      'codex 週あと0分',
      'grok 週あと0分',
    ]);
    for (const { label, q: base } of first) {
      const reset = (text: string): QuotaView => ({
        ...base,
        footer: { kind: 'reset', text, letter: '週' },
      });
      const drawn = [
        'あと0分',
        'あと59分',
        'あと9時間',
        'あと7日',
        'あと99日',
        'あと10時間',
        'あと23時間',
        'あと100日',
        'あと365日',
      ].map((text) => ({ text, ...drawnFooter(reset(text)) }));
      const arrows = drawn.map((d) => renderQuotaKey(reset(d.text)).includes('translate(12 115)'));
      // After the arrow (x 35): minutes, one-digit hours and two-digit days.
      expect(drawn.slice(0, 5), label).toEqual([
        { text: 'あと0分', x: 35, size: 22 },
        { text: 'あと59分', x: 35, size: 22 },
        { text: 'あと9時間', x: 35, size: 22 },
        { text: 'あと7日', x: 35, size: 22 },
        { text: 'あと99日', x: 35, size: 22 },
      ]);
      // Two-digit hours and three-digit days: no arrow, no letter, from the margin.
      expect(drawn.slice(5), label).toEqual([
        { text: 'あと10時間', x: 12, size: 22 },
        { text: 'あと23時間', x: 12, size: 22 },
        { text: 'あと100日', x: 12, size: 22 },
        { text: 'あと365日', x: 12, size: 22 },
      ]);
      expect(arrows, label).toEqual([true, true, true, true, true, false, false, false, false]);
    }
  });
});
