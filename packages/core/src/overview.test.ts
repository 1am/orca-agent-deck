import { describe, expect, it } from 'vitest';
import type { PaneInfo } from './adapter.ts';
import { attentionPanes, type AttentionFacts } from './overview.ts';
import { attentionInfo, renderInfoKey } from './render.ts';

const pane = (paneKey: string, over: Partial<PaneInfo> = {}): PaneInfo => ({
  paneKey,
  tabId: paneKey,
  leafId: '1',
  hostId: 'local',
  handle: `h-${paneKey}`,
  worktreeId: 'w',
  title: paneKey,
  connected: true,
  agentType: 'claude',
  ...over,
});

const fact = (over: Partial<AttentionFacts> = {}): AttentionFacts => ({
  state: 'idle',
  unread: false,
  beforeStart: false,
  startedAt: 0,
  seenAt: 0,
  lastOutputAt: null,
  ...over,
});

function pick(rows: Array<[PaneInfo, AttentionFacts | null]>) {
  const byKey = new Map(rows.map(([p, f]) => [p.paneKey, f]));
  const r = attentionPanes(
    rows.map(([p]) => p),
    (p) => byKey.get(p.paneKey) ?? null,
  );
  return { tier: r.tier, keys: r.panes.map((p) => p.paneKey) };
}

describe('attentionPanes', () => {
  it('tier 1: errors first, then needs_input, then awaiting_reply, longest waiting first', () => {
    expect(
      pick([
        [pane('ask'), fact({ state: 'awaiting_reply', unread: true, startedAt: 1 })],
        [pane('perm2'), fact({ state: 'needs_input', unread: true, startedAt: 30 })],
        [pane('perm1'), fact({ state: 'needs_input', unread: true, startedAt: 20 })],
        [pane('err'), fact({ state: 'error', unread: true, startedAt: 50 })],
        [pane('done'), fact({ state: 'completed', unread: true })],
      ]),
    ).toEqual({ tier: 1, keys: ['err', 'perm1', 'perm2', 'ask'] });
  });

  it('tier 1 leaves out a read error, an orphaned pane and a host that is down', () => {
    expect(
      pick([
        [pane('err'), fact({ state: 'error', unread: false })],
        [pane('gone', { orphaned: true }), fact({ state: 'needs_input', unread: true })],
        [pane('down'), null],
        [pane('done'), fact({ state: 'completed', unread: true, startedAt: 5 })],
      ]),
    ).toEqual({ tier: 2, keys: ['done'] });
  });

  it('tier 1 counts a crashed plain terminal, not a plain terminal in another state', () => {
    const crashed = pane('crash', { agentType: null, exitCause: 'crash' });
    expect(pick([[crashed, fact({ state: 'error', unread: true })]]).tier).toBe(1);
  });

  it('tier 2: unread completions, the one seen finishing first first; read ones and ones from before start are out', () => {
    expect(
      pick([
        [pane('late'), fact({ state: 'completed', unread: true, seenAt: 300 })],
        [pane('early'), fact({ state: 'completed', unread: true, seenAt: 100 })],
        [pane('read'), fact({ state: 'completed', unread: false, seenAt: 50 })],
        [pane('old'), fact({ state: 'completed', unread: true, beforeStart: true, seenAt: 1 })],
        [pane('work'), fact({ state: 'working' })],
      ]),
    ).toEqual({ tier: 2, keys: ['early', 'late'] });
  });

  it('tier 3: every live pane, plain terminals included, most recently active first', () => {
    expect(
      pick([
        [pane('agent'), fact({ state: 'working', startedAt: 200 })],
        [pane('shell', { agentType: null }), fact({ state: 'idle', lastOutputAt: 500 })],
        [pane('quiet', { agentType: null }), fact({ state: 'idle' })],
        [
          pane('read'),
          fact({ state: 'completed', unread: false, startedAt: 300, lastOutputAt: 100 }),
        ],
        [pane('gone', { orphaned: true }), fact({ lastOutputAt: 900 })],
        [pane('down'), null],
      ]),
    ).toEqual({ tier: 3, keys: ['shell', 'agent', 'read', 'quiet'] });
  });

  it('tier 0 with no live pane', () => {
    expect(pick([[pane('gone', { orphaned: true }), fact()]])).toEqual({ tier: 0, keys: [] });
  });
});

describe('attentionInfo by tier', () => {
  it('tier 1 is unchanged: count, top state, +N off the deck', () => {
    expect(attentionInfo(3, 'needs_input', 1, { tier: 1 })).toMatchObject({
      tone: 'needs_input',
      value: '3',
      caption: 'need you +1',
    });
  });
  it('tier 2: the unread count in the completed colour and glyph, +N off the deck', () => {
    expect(attentionInfo(0, null, 0, { tier: 2, finished: 3, finishedOffDeck: 1 })).toEqual({
      tone: 'completed',
      value: '3',
      caption: 'finished +1',
      heading: 'ATTENTION',
      glyph: 'completed',
      short: '3 finished +1',
    });
  });
  it('tier 3: calm, no number, says a press cycles recent panes', () => {
    expect(attentionInfo(0, null, 0, { tier: 3 })).toMatchObject({
      tone: 'unmapped',
      value: '',
      caption: 'all calm',
      short: 'press: recent',
    });
  });
  it('tier 0: the calm "0"', () => {
    expect(attentionInfo(0, null)).toMatchObject({ value: '0', caption: 'all calm' });
  });
  it('Classic draws the tier 3 hint as the second caption line', () => {
    const svg = renderInfoKey(attentionInfo(0, null, 0, { tier: 3 }));
    expect(svg).toContain('>all calm</text>');
    expect(svg).toContain('>press: recent</text>');
  });
});
