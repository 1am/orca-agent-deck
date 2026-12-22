import { describe, expect, it } from 'vitest';
import { silentTmuxHosts, TMUX_LIVE_MS, TmuxHint } from './tmux-hint.ts';

const NOW = 1_800_000_000_000;
const pane = (
  key: string,
  hostId: string,
  o: { title?: string; agentType?: string | null; out?: number | null; orphaned?: boolean } = {},
) => ({
  paneKey: key,
  hostId,
  title: o.title ?? 'tmux',
  agentType: o.agentType ?? null,
  lastOutputAt: o.out === undefined ? NOW - 1000 : o.out,
  orphaned: o.orphaned ?? false,
});
const run = (
  panes: ReturnType<typeof pane>[],
  o: { status?: string[]; mapped?: string[]; down?: string[]; localEnvOk?: boolean } = {},
) =>
  silentTmuxHosts({
    panes,
    statusKeys: new Set(o.status ?? []),
    mapped: new Set(o.mapped ?? panes.map((p) => p.paneKey)),
    down: new Set(o.down ?? []),
    now: NOW,
    localEnvOk: o.localEnvOk,
  });

const R = 'ssh:r';

describe('silentTmuxHosts', () => {
  it('flags a silent mapped tmux pane when a sibling on the host has state', () => {
    const r = run([pane('a', R), pane('b', R, { title: 'Claude Code', agentType: 'claude' })]);
    expect(r).toEqual([{ hostId: R, paneKeys: ['a'] }]);
  });

  it('counts a pushed status of the sibling, not only its agentType', () => {
    expect(run([pane('a', R), pane('b', R, { title: 'zsh' })], { status: ['b'] })).toHaveLength(1);
  });

  it('says nothing when no pane on the host has state: the deck cannot tell a broken setup from no agent', () => {
    expect(run([pane('a', R), pane('b', R)])).toEqual([]);
  });

  it('says nothing for this machine, where the real check runs', () => {
    expect(run([pane('a', 'local'), pane('b', 'local', { agentType: 'claude' })])).toEqual([]);
  });

  it('hints this machine only when its own tmux was checked and passes the variables on', () => {
    const panes = [pane('a', 'local'), pane('b', 'local', { agentType: 'claude' })];
    expect(run(panes, { localEnvOk: true })).toEqual([{ hostId: 'local', paneKeys: ['a'] }]);
    expect(run(panes, { localEnvOk: false })).toEqual([]);
  });

  it('says nothing while the host is down', () => {
    const panes = [pane('a', R), pane('b', R, { agentType: 'claude' })];
    expect(run(panes, { down: [R] })).toEqual([]);
  });

  it('ignores a tmux pane that is not on a key', () => {
    const panes = [pane('a', R), pane('b', R, { agentType: 'claude' })];
    expect(run(panes, { mapped: ['b'] })).toEqual([]);
  });

  it('ignores a pane whose last output is old or unknown', () => {
    const old = pane('a', R, { out: NOW - TMUX_LIVE_MS });
    const unknown = pane('c', R, { out: null });
    const sib = pane('b', R, { agentType: 'claude' });
    expect(run([old, sib])).toEqual([]);
    expect(run([unknown, sib])).toEqual([]);
  });

  it('ignores a pane that does not read tmux, and an orphaned one', () => {
    const sib = pane('b', R, { agentType: 'claude' });
    expect(run([pane('a', R, { title: 'zsh' }), sib])).toEqual([]);
    expect(run([pane('a', R, { orphaned: true }), sib])).toEqual([]);
  });

  it('needs a sibling other than the silent pane itself', () => {
    expect(run([pane('a', R), pane('c', R)], { status: [] })).toEqual([]);
    // a pane with state that also reads tmux is the sibling, not silent
    expect(run([pane('a', R), pane('c', R, { agentType: 'codex' })])).toEqual([
      { hostId: R, paneKeys: ['a'] },
    ]);
  });

  it('reports each host on its own', () => {
    const r = run([
      pane('a', R),
      pane('b', R, { agentType: 'claude' }),
      pane('c', 'env:p'),
      pane('d', 'env:p', { agentType: 'pi' }),
      pane('e', 'ssh:q'),
    ]);
    expect(r.map((h) => h.hostId).sort()).toEqual(['env:p', R]);
  });
});

describe('TmuxHint.Reason', () => {
  it('uses the singular verbs for one pane', () => {
    expect(TmuxHint.Reason('RemoteLaptop', 1)).toContain(
      'A tmux pane on RemoteLaptop reads tmux and sends no agent state',
    );
  });
  it('uses the plural verbs for several panes', () => {
    expect(TmuxHint.Reason('RemoteLaptop', 2)).toContain(
      '2 tmux panes on RemoteLaptop read tmux and send no agent state',
    );
  });
});
