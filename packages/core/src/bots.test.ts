import { describe, expect, it } from 'vitest';
import {
  BotCache,
  mergeBotReads,
  parseBotList,
  parseBotWorktrees,
  renderBotKey,
  type BotRead,
} from './index.ts';

const T = Date.UTC(2026, 10, 28, 12, 0);
const botRow = (id: string, name: string, paused = false) => ({
  id,
  name,
  paused,
  updatedAt: T,
});
const botList = (
  o: { needs?: Record<string, number>; rows?: unknown[]; dropNeeds?: boolean } = {},
) =>
  JSON.stringify({
    result: {
      bots: o.rows ?? [
        botRow('id-orca', 'Orca Bots'),
        botRow('id-cursorvers', 'Cursorvers Bot'),
        botRow('id-kyorin', '杏林 救急救命学科 Bot'),
      ],
      ...(o.dropNeeds ? {} : { needsYou: o.needs ?? { 'id-kyorin': 2 } }),
    },
  });
const wt = (bot: string, botHome: boolean, states: string[] = []) => ({
  id: 'wt',
  name: 'workspace',
  bot,
  botHome,
  lastActivityAt: T,
  agents: states.map((state) => ({
    id: `a-${state}`,
    agentType: 'claude',
    connected: true,
    state,
    updatedAt: T,
    mainAgent: { state, outcome: null, stateStartedAt: T },
  })),
});
const ps = (worktrees: unknown[]) => JSON.stringify({ result: { worktrees } });

describe('parseBotList', () => {
  it('identifies the three fixed Bots by exact Orca names and reads paused and Needs you', () => {
    const r = parseBotList(botList(), T)!;
    expect(r.exact).toBe(true);
    expect(r.bots.map((b) => b.key)).toEqual(['orca', 'cursorvers', 'kyorin']);
    expect(r.bots.map((b) => b.found)).toEqual([true, true, true]);
    expect(r.bots.find((b) => b.key === 'kyorin')?.needs).toBe(2);
    // The sparse runtime object omits zero counts; absence inside it is a real zero.
    expect(r.bots.find((b) => b.key === 'orca')?.needs).toBe(0);
    expect(r.bots.every((b) => b.paused === false)).toBe(true);
  });

  it('reads a paused Bot and leaves Needs you unknown when the count object is absent', () => {
    const rows = [botRow('id-orca', 'Orca Bots', true)];
    const r = parseBotList(botList({ rows, dropNeeds: true }), T)!;
    expect(r.bots.find((b) => b.key === 'orca')).toMatchObject({
      found: true,
      paused: true,
      needs: null,
    });
  });

  it('does not expose ids, paths, chat titles or previews', () => {
    const text = JSON.stringify(parseBotList(botList(), T));
    for (const secret of ['id-orca', 'id-cursorvers', 'id-kyorin'])
      expect(text).not.toContain(secret);
  });

  it('a renamed Bot is not found (shown as missing), never matched to another Bot', () => {
    // The keys match the CLI display names; a rename in Orca makes the key say missing, not lie.
    const read = parseBotList(
      JSON.stringify({
        result: {
          bots: [
            { id: 'id-orca', name: 'Orca Bots', paused: false },
            { id: 'id-renamed', name: 'Cursorvers v2', paused: false },
          ],
          needsYou: { 'id-renamed': 3 },
        },
      }),
    )!;
    expect(read.bots.find((b) => b.key === 'orca')?.found).toBe(true);
    expect(read.bots.find((b) => b.key === 'cursorvers')).toMatchObject({
      found: false,
      needs: null,
      paused: null,
    });
    expect(read.bots.find((b) => b.key === 'kyorin')?.found).toBe(false);
  });

  it('returns null for a wrong shape', () => {
    expect(parseBotList('not json', T)).toBeNull();
    expect(parseBotList('{}', T)).toBeNull();
    expect(parseBotList(JSON.stringify({ result: { bots: null } }), T)).toBeNull();
  });
});

describe('parseBotWorktrees', () => {
  it('aggregates the Bot home and child worktrees without reading agent content', () => {
    const r = parseBotWorktrees(
      ps([
        wt('Orca Bots', true, ['idle']),
        wt('Orca Bots', false, ['working']),
        wt('Cursorvers Bot', true, ['waiting']),
      ]),
      T,
    )!;
    expect(r.exact).toBe(false);
    expect(r.bots.find((b) => b.key === 'orca')).toMatchObject({
      found: true,
      working: true,
      attention: false,
    });
    expect(r.bots.find((b) => b.key === 'cursorvers')).toMatchObject({
      found: true,
      working: false,
      attention: true,
    });
    expect(r.bots.find((b) => b.key === 'kyorin')?.found).toBe(false);
  });

  it('returns null for a wrong shape and keeps exact state unknown', () => {
    expect(parseBotWorktrees('{}', T)).toBeNull();
    const r = parseBotWorktrees(ps([wt('Orca Bots', true)]), T)!;
    expect(r.bots[0]).toMatchObject({ paused: null, needs: null });
  });
});

describe('mergeBotReads', () => {
  it('combines exact paused/needs with activity working/attention', () => {
    const exact = parseBotList(botList(), T);
    const activity = parseBotWorktrees(ps([wt('Orca Bots', true, ['working'])]), T);
    const r = mergeBotReads(exact, activity, T);
    expect(r.bots.find((b) => b.key === 'orca')).toMatchObject({
      found: true,
      paused: false,
      needs: 0,
      working: true,
    });
    expect(r.bots.find((b) => b.key === 'kyorin')?.needs).toBe(2);
  });
});

describe('BotCache', () => {
  const read = (patch: Partial<BotRead['bots'][number]> = {}): BotRead => ({
    exact: true,
    at: T,
    bots: [
      {
        key: 'orca',
        found: true,
        paused: false,
        needs: 0,
        working: false,
        attention: false,
        updatedAt: T,
        ...patch,
      },
      {
        key: 'cursorvers',
        found: true,
        paused: false,
        needs: 0,
        working: false,
        attention: false,
        updatedAt: T,
      },
      {
        key: 'kyorin',
        found: true,
        paused: false,
        needs: 0,
        working: false,
        attention: false,
        updatedAt: T,
      },
    ],
  });
  const cacheWith = async (r: BotRead) => {
    const c = new BotCache(() => Promise.resolve({ kind: 'ok', read: r }), { now: () => T });
    await c.refresh(true);
    return c;
  };

  it('shows working, needs with a known count, and paused', async () => {
    expect((await cacheWith(read({ working: true }))).view('orca').state).toBe('working');
    expect((await cacheWith(read({ needs: 3 }))).view('orca')).toMatchObject({
      state: 'needs',
      needs: 3,
    });
    expect((await cacheWith(read({ paused: true }))).view('orca').state).toBe('paused');
  });

  it('shows a needs ring without a count rather than a guessed zero', async () => {
    const r = read({ attention: true, needs: null });
    expect((await cacheWith(r)).view('orca')).toMatchObject({ state: 'needs', needs: null });
  });

  it('shows offline when Orca does not answer and missing when the Bot is absent', async () => {
    const off = new BotCache(() => Promise.resolve({ kind: 'offline' }), { now: () => T });
    await off.refresh(true);
    expect(off.view('orca').state).toBe('offline');
    expect((await cacheWith(read({ found: false }))).view('orca').state).toBe('missing');
  });

  it('keeps the last exact read on an unreadable answer and marks it stale', async () => {
    let fail = false;
    const c = new BotCache(
      () =>
        Promise.resolve(fail ? { kind: 'unreadable' } : { kind: 'ok', read: read({ needs: 2 }) }),
      { now: () => T },
    );
    await c.refresh(true);
    fail = true;
    await c.refresh(true);
    expect(c.view('orca')).toMatchObject({ state: 'needs', needs: 2, stale: true });
  });
});

describe('Bot key rendering', () => {
  it('draws a 144x144 dark Bot key with name at least 22 px and the state ring', () => {
    const svg = renderBotKey(
      { key: 'orca', name: 'Orca Bots', color: '#0f8b8d', state: 'needs', needs: 2, stale: false },
      { size: 144 },
    );
    expect(svg).toContain('width="144" height="144"');
    expect(svg).toContain('data-state="needs"');
    expect(svg).toContain('#ffb020');
    expect(svg).toContain('>2</text>');
    expect(svg).toContain('font-size="22"');
  });

  it('draws offline and missing keys without a count', () => {
    for (const state of ['offline', 'missing'] as const) {
      const svg = renderBotKey({
        key: 'kyorin',
        name: '杏林 救急',
        color: '#c2306a',
        state,
        needs: null,
        stale: false,
      });
      expect(svg).toContain(`data-state="${state}"`);
      expect(svg).not.toContain('data-line2="0"');
    }
  });

  describe('the user picture (0.3.7)', () => {
    const picture = 'data:image/png;base64,iVBORw0KGgo=';
    const view = {
      key: 'cursorvers' as const,
      name: 'Cursorvers',
      color: '#5b3fd6',
      state: 'needs' as const,
      needs: 3,
      stale: false,
    };

    it('draws the picture round inside the disc, instead of the mark, and keeps ring, count and name', () => {
      const plain = renderBotKey(view);
      const svg = renderBotKey(view, { picture });
      expect(svg).toContain(`href="${picture}"`);
      expect(svg).toContain('clip-path="url(#cb-bot)"');
      expect(svg).toContain('<clipPath id="cb-bot"><circle cx="72" cy="58" r="30"/></clipPath>');
      expect(svg).toContain('preserveAspectRatio="xMidYMid slice"');
      // The mark of the Bot is gone; everything about the state is the same as without a picture.
      const mark = /<g transform="translate\(50 36\)[\s\S]*?<\/g>/.exec(plain)![0];
      expect(svg).not.toContain(mark);
      expect(svg.replace(/<image [^>]+>/, '').replace(/<clipPath[^>]*>.*?<\/clipPath>/, '')).toBe(
        plain.replace(mark, ''),
      );
      for (const part of ['stroke="#ffb020"', '>3</text>', 'font-size="22"', 'data-state="needs"'])
        expect(svg).toContain(part);
    });

    it('ignores anything but a PNG or JPEG data URL (a path or a foreign URL is never drawn)', () => {
      for (const bad of [
        '/Users/x/mark.png',
        'https://example.test/a.png',
        'data:image/svg+xml;base64,AAAA',
        'data:text/plain;base64,AAAA',
      ])
        expect(renderBotKey(view, { picture: bad })).toBe(renderBotKey(view));
      expect(renderBotKey(view, { picture: null })).toBe(renderBotKey(view));
    });

    it('dims the picture with the key for missing, offline and paused, like the mark', () => {
      const svg = renderBotKey({ ...view, state: 'missing', needs: null }, { picture });
      expect(svg).toMatch(/<g opacity="\.55"><circle[^>]+\/><image /);
      expect(svg).toContain('?</text>');
    });

    it('tells copies apart by id (a sheet of several picture keys has unique clip ids)', () => {
      const a = renderBotKey(view, { picture, id: 'a' });
      const b = renderBotKey(view, { picture, id: 'b' });
      expect(a).toContain('url(#cb-a)');
      expect(b).toContain('url(#cb-b)');
      expect(a).toContain('url(#ga-a)');
      expect(renderBotKey(view, { picture, id: 'x y' })).not.toContain('cb-x y');
    });
  });
});
