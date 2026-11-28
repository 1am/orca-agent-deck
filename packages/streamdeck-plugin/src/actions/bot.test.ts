import { describe, expect, it } from 'vitest';
import { botReadSource } from './bot.ts';

const list = JSON.stringify({
  result: {
    bots: [
      { id: 'id-orca', name: 'Orca Bots', paused: false, updatedAt: 1 },
      { id: 'id-cursorvers', name: 'Cursorvers Bot', paused: false, updatedAt: 1 },
      { id: 'id-kyorin', name: '杏林 救急救命学科 Bot', paused: false, updatedAt: 1 },
    ],
    needsYou: { 'id-kyorin': 2 },
  },
});
const ps = JSON.stringify({
  result: {
    worktrees: [
      {
        id: 'w',
        name: 'bot home',
        bot: 'Orca Bots',
        botHome: true,
        agents: [
          {
            id: 'a',
            agentType: 'claude',
            connected: true,
            state: 'working',
            updatedAt: 1,
            mainAgent: { state: 'working', outcome: null },
          },
        ],
      },
    ],
  },
});

describe('botReadSource', () => {
  it('uses the runtime-shaped Bot list plus worktree activity', async () => {
    const source = botReadSource(async (args) => {
      if (args[0] === 'bot') return list;
      if (args[0] === 'worktree') return ps;
      throw new Error('unexpected command');
    });
    const out = await source();
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.read.exact).toBe(true);
    expect(out.read.bots.find((b) => b.key === 'orca')).toMatchObject({
      found: true,
      needs: 0,
      working: true,
    });
    expect(out.read.bots.find((b) => b.key === 'kyorin')?.needs).toBe(2);
  });

  it('falls back to the CLI worktree read with exact fields unknown', async () => {
    const source = botReadSource(async (args) => {
      if (args[0] === 'worktree') return ps;
      throw new Error('no runtime bot list');
    });
    const out = await source();
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.read.exact).toBe(false);
    expect(out.read.bots.find((b) => b.key === 'orca')).toMatchObject({
      found: true,
      needs: null,
      paused: null,
      working: true,
    });
  });

  it('is offline when neither read answers, unreadable when they answer wrongly', async () => {
    const offline = botReadSource(() => Promise.reject(new Error('orca off')));
    expect((await offline()).kind).toBe('offline');
    const unreadable = botReadSource(() => Promise.resolve('{}'));
    expect((await unreadable()).kind).toBe('unreadable');
  });
});
