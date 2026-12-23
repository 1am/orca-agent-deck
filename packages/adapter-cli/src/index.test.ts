import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CliAdapter, unreachableHostIds, type Exec } from './index.ts';

const fx = (n: string) => readFileSync(`test/fixtures/orca/${n}`, 'utf8');

const fixtureExec: Exec = async (args) => {
  const k = args.slice(0, 2).join(' ');
  if (k === 'terminal list') return fx('terminal-list.json');
  if (k === 'worktree ps') return fx('worktree-ps.json');
  if (k === 'terminal switch')
    return JSON.stringify({ ok: true, result: { focus: { navigated: true } } });
  throw new Error(`unexpected ${k}`);
};

it('builds a snapshot from terminal list + worktree ps', async () => {
  const s = await new CliAdapter(fixtureExec).snapshot();
  expect(s.panes.length).toBeGreaterThan(0);
  expect(s.panes[0]?.paneKey).toMatch(/^[\w-]+:[\w-]+$/);
  const claude = s.statuses.find(
    (x) => x.paneKey === s.panes.find((p) => p.agentType === 'claude')?.paneKey,
  );
  expect(claude?.state).toBe('done');
});

it('focus returns ok', async () => {
  expect(
    await new CliAdapter(fixtureExec).focus({ paneKey: 'a:b', hostId: 'local', handle: 'h' }),
  ).toEqual({ ok: true });
});

it('revealLocal focuses a local pane through terminal reveal, without an execution host', async () => {
  const calls: string[][] = [];
  const exec: Exec = async (args) => {
    calls.push(args);
    return JSON.stringify({ ok: true, result: { reveal: { navigated: true } } });
  };
  const a = new CliAdapter(exec);
  a.revealLocal = true;
  const pane = {
    paneKey: 't1:l1',
    tabId: 't1',
    leafId: 'l1',
    hostId: 'local',
    handle: 'h',
    worktreeId: 'w1',
  };
  expect(await a.focus(pane)).toEqual({ ok: true });
  expect(calls).toEqual([
    ['terminal', 'reveal', '--worktree', 'w1', '--tab', 't1', '--leaf', 'l1', '--json'],
  ]);
});

it('revealLocal falls back to terminal switch when reveal is not available', async () => {
  const calls: string[] = [];
  const exec: Exec = async (args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[1] === 'reveal') throw new Error('reveal needs the runtime socket');
    return fixtureExec(args);
  };
  const a = new CliAdapter(exec);
  a.revealLocal = true;
  const pane = {
    paneKey: 't1:l1',
    tabId: 't1',
    leafId: 'l1',
    hostId: 'local',
    handle: 'h',
    worktreeId: 'w1',
  };
  expect(await a.focus(pane)).toEqual({ ok: true });
  expect(calls).toEqual(['terminal reveal', 'terminal switch']);
});

it('reveals a folder workspace pane with the ids Orca listed, colons and all', async () => {
  const calls: string[][] = [];
  const exec: Exec = async (args) => {
    calls.push(args);
    return JSON.stringify({ ok: true, result: { reveal: { navigated: true } } });
  };
  const a = new CliAdapter(exec);
  a.revealLocal = true;
  const id = 'pty:01c08ce0-a871-4445-bfbf-21f58f29dc96::/Users/me/folder@@a3639353';
  const wt = '01c08ce0-a871-4445-bfbf-21f58f29dc96::/Users/me/folder';
  const pane = {
    paneKey: `${id}:${id}`,
    tabId: id,
    leafId: id,
    hostId: 'local',
    handle: 'h',
    worktreeId: wt,
  };
  expect(await a.focus(pane)).toEqual({ ok: true });
  expect(calls).toEqual([
    ['terminal', 'reveal', '--worktree', wt, '--tab', id, '--leaf', id, '--json'],
  ]);
});

it('a pane without tab and leaf ids is switched by its handle, never revealed by a guess', async () => {
  const calls: string[] = [];
  const exec: Exec = async (args) => {
    calls.push(args.slice(0, 2).join(' '));
    return fixtureExec(args);
  };
  const a = new CliAdapter(exec);
  a.revealLocal = true;
  await a.focus({ paneKey: 't1:l1', hostId: 'local', handle: 'h', worktreeId: 'w1' });
  expect(calls).toEqual(['terminal switch']);
});

it('focus of a local pane uses terminal switch unless revealLocal is set', async () => {
  const calls: string[] = [];
  const exec: Exec = async (args) => {
    calls.push(args.slice(0, 2).join(' '));
    return fixtureExec(args);
  };
  await new CliAdapter(exec).focus({
    paneKey: 't1:l1',
    hostId: 'local',
    handle: 'h',
    worktreeId: 'w1',
  });
  expect(calls).toEqual(['terminal switch']);
});

it('focus reports errors instead of throwing', async () => {
  const bad: Exec = async () => {
    throw new Error('boom');
  };
  expect(
    (await new CliAdapter(bad).focus({ paneKey: 'a:b', hostId: 'local', handle: 'h' })).ok,
  ).toBe(false);
});

it('counts a host as down only when no listing covered it', () => {
  const scope = (hostIds: string[], omittedHostIds: string[]) => ({ hostIds, omittedHostIds });
  // An SSH host with worktrees but no terminals: covered by worktree ps, absent from terminal list.
  expect(
    unreachableHostIds(
      scope(['local'], ['ssh:build', 'runtime:peer']),
      scope(['local', 'ssh:build'], ['runtime:peer']),
    ),
  ).toEqual(['runtime:peer']);
  // No listing reached it: down.
  expect(
    unreachableHostIds(scope(['local'], ['ssh:build']), scope(['local'], ['ssh:build'])),
  ).toEqual(['ssh:build']);
  // `local` answered the call it came from.
  expect(unreachableHostIds(scope([], ['local']), scope([], ['local']))).toEqual([]);
});

it('keeps the gaps of the only scope a listing publishes', () => {
  const scope = { hostIds: ['local'], omittedHostIds: ['ssh:build'] };
  expect(unreachableHostIds(scope, undefined)).toEqual(['ssh:build']);
  expect(unreachableHostIds(undefined, scope)).toEqual(['ssh:build']);
  expect(unreachableHostIds(undefined, undefined)).toEqual([]);
});

it('keeps the union of omissions for state, and counts only hosts no listing reached', async () => {
  const exec: Exec = async (args) => {
    const o = JSON.parse(await fixtureExec(args));
    if (args[0] === 'terminal' && args[1] === 'list')
      o.result.hostScope = { hostIds: ['local'], omittedHostIds: ['ssh:build', 'runtime:peer'] };
    if (args[0] === 'worktree' && args[1] === 'ps')
      o.result.hostScope = {
        hostIds: ['local', 'ssh:build'],
        omittedHostIds: ['runtime:peer'],
      };
    return JSON.stringify(o);
  };
  const s = await new CliAdapter(exec).snapshot();
  // The key keeps its last known state for both.
  expect(s.omittedHostIds).toEqual(['ssh:build', 'runtime:peer']);
  // Only the host no listing reached counts as down.
  expect(s.downHostIds).toEqual(['runtime:peer']);
});

it('reports the hosts a read shows a worktree or terminal on as busy', async () => {
  const exec: Exec = async (args) => {
    const k = args.slice(0, 2).join(' ');
    if (k === 'host list') return JSON.stringify({ ok: true, result: { hosts: [] } });
    if (k === 'worktree ps')
      return JSON.stringify({
        ok: true,
        result: {
          worktrees: [{ worktreeId: 'w', hostId: 'ssh:box', agents: [] }],
          hostScope: { hostIds: ['local', 'ssh:box', 'ssh:idle'], omittedHostIds: [] },
        },
      });
    if (k === 'terminal list') return JSON.stringify({ ok: true, result: { terminals: [] } });
    throw new Error(`unexpected ${k}`);
  };
  const s = await new CliAdapter(exec).snapshot();
  expect(s.busyHostIds).toEqual(['ssh:box']);
});

it('health is down when orca is unreachable', async () => {
  const bad: Exec = async () => {
    throw new Error('ECONNREFUSED');
  };
  expect(await new CliAdapter(bad).health()).toEqual({ orcaRunning: false, version: null });
});

const statusWith =
  (appVersion: string): Exec =>
  async () =>
    JSON.stringify({
      ok: true,
      result: { app: { running: true }, runtime: { state: 'ready', appVersion } },
    });

it('accepts the minimum Orca version and flags the one before it', async () => {
  expect((await new CliAdapter(statusWith('1.4.245')).health()).unsupported).toBe(false);
  expect((await new CliAdapter(statusWith('1.4.244')).health()).unsupported).toBe(true);
});

it('flags old Orca versions and refuses further calls', async () => {
  let calls = 0;
  const old: Exec = async (...args) => {
    calls++;
    return statusWith('1.3.9')(...args);
  };
  const a = new CliAdapter(old);
  expect((await a.health()).unsupported).toBe(true);
  const before = calls;
  await expect(a.snapshot()).rejects.toThrow(/unsupported/);
  expect(calls).toBe(before);
});

it('never reports the local host as omitted and hides stale toolName', async () => {
  const withOmitted: Exec = async (args) => {
    const o = JSON.parse(await fixtureExec(args));
    o.result.hostScope = { hostIds: [], omittedHostIds: ['local', 'ssh-1'] };
    return JSON.stringify(o);
  };
  const s = await new CliAdapter(withOmitted).snapshot();
  expect(s.omittedHostIds).toEqual(['ssh-1']);
  expect(s.downHostIds).toEqual(['ssh-1']);
  expect(s.statuses.every((x) => x.toolName === null)).toBe(true);
});

it('queries paired environments with --environment and focuses with it', async () => {
  const calls: string[][] = [];
  const exec: Exec = async (args) => {
    calls.push(args);
    const env = args.includes('--environment');
    const k = args.slice(0, 2).join(' ');
    if (k === 'host list')
      return JSON.stringify({
        ok: true,
        result: { hosts: [{ id: 'E1', kind: 'environment', name: 'remote' }] },
      });
    if (k === 'terminal list') {
      const o = JSON.parse(await fixtureExec(args));
      if (env) o.result.terminals = o.result.terminals.slice(0, 1);
      o.result.hostScope = { hostIds: ['local'], omittedHostIds: env ? [] : ['runtime:E1'] };
      return JSON.stringify(o);
    }
    if (k === 'terminal switch')
      return JSON.stringify({ ok: true, result: { focus: { navigated: true } } });
    return fixtureExec(args);
  };
  const a = new CliAdapter(exec);
  const s = await a.snapshot();
  const remote = s.panes.filter((p) => p.environment === 'E1');
  expect(remote).toHaveLength(1);
  expect(remote[0]?.hostId).toBe('env:E1');
  expect(s.omittedHostIds).toEqual([]);
  expect(s.downHostIds).toEqual([]);
  // The server's own `local` rows are the server's.
  expect(s.busyHostIds).toContain('env:E1');
  await a.focus(remote[0]!);
  expect(calls.at(-1)).toContain('E1');
});

it('names a paired server after the SSH connection it runs on, keeping the address', async () => {
  const exec: Exec = async (args) => {
    const k = args.slice(0, 2).join(' ');
    if (k === 'host list')
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { id: 'ssh-1', kind: 'ssh', name: 'RemoteLaptop', connected: true },
            { id: 'E1', kind: 'environment', name: '192.168.1.12' },
          ],
        },
      });
    if (k === 'environment list')
      return JSON.stringify({
        ok: true,
        result: {
          environments: [
            { id: 'E1', name: '192.168.1.12', orcadDeployment: { sshTargetId: 'ssh-1' } },
          ],
        },
      });
    if (k === 'terminal list') {
      const o = JSON.parse(await fixtureExec(args));
      if (args.includes('--environment')) o.result.terminals = o.result.terminals.slice(0, 1);
      o.result.hostScope = { hostIds: ['local'], omittedHostIds: [] };
      return JSON.stringify(o);
    }
    return fixtureExec(args);
  };
  const a = new CliAdapter(exec);
  const hosts = await a.listHosts();
  expect(hosts.find((h) => h.id === 'E1')).toMatchObject({
    name: '192.168.1.12',
    label: 'RemoteLaptop',
  });
  const remote = (await a.snapshot()).panes.filter((p) => p.environment === 'E1');
  expect(remote[0]).toMatchObject({ hostName: 'RemoteLaptop', hostAddress: '192.168.1.12' });
});

it('takes agentType from hook status when the pane has no agent identity', async () => {
  const s = await new CliAdapter(async (args) => {
    const o = JSON.parse(await fixtureExec(args));
    if (args[0] === 'terminal' && args[1] === 'list') {
      for (const t of o.result.terminals) t.agentIdentity = null;
    }
    return JSON.stringify(o);
  }).snapshot();
  expect(s.panes.some((p) => p.agentType === 'claude')).toBe(true);
});

const ps = (isActive: boolean) =>
  JSON.stringify({ ok: true, result: { worktrees: [{ worktreeId: 'w', isActive, agents: [] }] } });

const terms = (layouts?: unknown) =>
  JSON.stringify({ ok: true, result: { terminals: [], visualLayouts: layouts } });

const layout = (activeTabId: string) => [
  {
    worktreeId: 'w',
    root: {
      type: 'group',
      activeTabId,
      tabs: [
        { tabId: 't1', activeLeafId: 'l1', panes: {} },
        { tabId: 't2', activeLeafId: 'l2', panes: {} },
      ],
    },
  },
];

it('focusedPaneKey follows the selected tab of the layout, not the first one', async () => {
  const exec: Exec = async (args) => (args[0] === 'worktree' ? ps(true) : terms(layout('t2')));
  expect(await new CliAdapter(exec).focusedPaneKey()).toBe('t2:l2');
});

it('focusedPaneKey falls back to terminal show when the layout has no active tab', async () => {
  const exec: Exec = async (args) =>
    args[0] === 'worktree'
      ? ps(true)
      : args[1] === 'list'
        ? terms()
        : JSON.stringify({ ok: true, result: { terminal: { tabId: 't1', leafId: 'l1' } } });
  expect(await new CliAdapter(exec).focusedPaneKey()).toBe('t1:l1');
});

it('focusedPaneKey refuses to guess when no local worktree is active', async () => {
  expect(await new CliAdapter(async () => ps(false)).focusedPaneKey()).toBeNull();
});

it('focusedPaneKey answers from the snapshot it just made, and reads again once that is old', async () => {
  const calls: string[] = [];
  let now = 1000;
  const exec: Exec = async (args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'host') throw new Error('no hosts');
    return args[0] === 'worktree' ? ps(true) : terms(layout('t2'));
  };
  const a = new CliAdapter(exec, () => now);
  await a.snapshot();
  const before = calls.length;
  expect(await a.focusedPaneKey(300)).toBe('t2:l2');
  expect(calls.length).toBe(before);
  now += 300;
  expect(await a.focusedPaneKey(300)).toBe('t2:l2');
  expect(calls.length).toBe(before + 2);
  // Without a max age (hold-to-assign) the read is always fresh.
  expect(await a.focusedPaneKey()).toBe('t2:l2');
  expect(calls.length).toBe(before + 4);
});

it('a failing host list alone marks nothing down: the servers of the last list are still read', async () => {
  let hostsFail = false;
  let envFails = false;
  const exec: Exec = async (args) => {
    const k = args.slice(0, 2).join(' ');
    if (k === 'host list') {
      if (hostsFail) throw new Error('timeout');
      return JSON.stringify({
        ok: true,
        result: { hosts: [{ id: 'E1', kind: 'environment', name: 'remote' }] },
      });
    }
    if (args.includes('--environment') && envFails) throw new Error('remote_runtime_unavailable');
    return fixtureExec(args);
  };
  const a = new CliAdapter(exec);
  const first = await a.snapshot();
  expect(first.omittedHostIds).toEqual([]);
  expect(first.panes.some((p) => p.hostId === 'env:E1')).toBe(true);
  hostsFail = true;
  const s = await a.snapshot();
  expect(s.omittedHostIds).not.toContain('env:E1');
  expect(s.downHostIds ?? []).not.toContain('env:E1');
  expect(s.panes.some((p) => p.hostId === 'env:E1')).toBe(true);
  // Only a server whose own read fails is down, and it is kept (marked), not dropped.
  envFails = true;
  const down = await a.snapshot();
  expect(down.omittedHostIds).toContain('env:E1');
  expect(down.downHostIds).toContain('env:E1');
  expect(down.panes.some((p) => p.hostId === 'env:E1')).toBe(false);
});

/** Snapshot with one paired environment; each listing says which hosts it left out. */
async function pairedSnapshot(o: {
  envId: string;
  local: string[];
  paired: string[];
  hostListFails?: boolean;
}) {
  const exec: Exec = async (args) => {
    const env = args.includes('--environment');
    const k = args.slice(0, 2).join(' ');
    if (k === 'host list') {
      if (o.hostListFails) throw new Error('host list failed');
      return JSON.stringify({
        ok: true,
        result: { hosts: [{ id: o.envId, kind: 'environment', name: 'remote' }] },
      });
    }
    if (k === 'terminal list' || k === 'worktree ps') {
      const out = JSON.parse(await fixtureExec(args));
      out.result.hostScope = { hostIds: ['local'], omittedHostIds: env ? o.paired : o.local };
      return JSON.stringify(out);
    }
    return fixtureExec(args);
  };
  return new CliAdapter(exec).snapshot();
}

it('ignores the runtime peers a paired server lists, its own census', async () => {
  const s = await pairedSnapshot({
    envId: 'E1',
    local: ['runtime:E1'],
    paired: ['runtime:retired'],
  });
  expect(s.omittedHostIds).toContain('runtime:retired');
  expect(s.downHostIds).toEqual([]);
});

it('still counts a local-runtime peer with no matching environment as down', async () => {
  const known = await pairedSnapshot({ envId: 'E1', local: ['runtime:gone'], paired: [] });
  expect(known.downHostIds).toEqual(['runtime:gone']);
  const unknown = await pairedSnapshot({
    envId: 'E1',
    local: ['runtime:gone'],
    paired: [],
    hostListFails: true,
  });
  expect(unknown.downHostIds).toContain('runtime:gone');
});

it('matches runtime ids by the URL-encoded environment id', async () => {
  const s = await pairedSnapshot({ envId: 'env 1', local: ['runtime:env%201'], paired: [] });
  expect(s.omittedHostIds).toEqual([]);
  expect(s.downHostIds).toEqual([]);
});

const psOn = (hostId: string) =>
  JSON.stringify({
    ok: true,
    result: { worktrees: [{ worktreeId: 'w', hostId, isActive: true, agents: [] }] },
  });

it('focusedPaneKey reads the layout of a remote host shown and names that host', async () => {
  const exec: Exec = async (args) =>
    args[0] === 'worktree' ? psOn('ssh:box') : terms(layout('t2'));
  const a = new CliAdapter(exec);
  expect(await a.focusedPaneKey()).toBe('t2:l2');
  expect(a.focusHostId).toBe('ssh:box');
});

it('focusedPaneKey does not ask terminal show (local only) while a remote worktree has no layout', async () => {
  const asked: string[] = [];
  const exec: Exec = async (args) => {
    asked.push(args.join(' '));
    return args[0] === 'worktree'
      ? psOn('ssh:box')
      : args[1] === 'list'
        ? terms()
        : JSON.stringify({ ok: true, result: { terminal: { tabId: 'local', leafId: 'first' } } });
  };
  const a = new CliAdapter(exec);
  expect(await a.focusedPaneKey()).toBeNull();
  expect(a.focusHostId).toBe('ssh:box');
  expect(a.focusNote).toContain('remote-worktree');
  expect(asked.some((c) => c.startsWith('terminal show'))).toBe(false);
});

it('snapshots around a terminal with a null title and logs a skipped one once', async () => {
  const terminals = [
    { handle: 'term_a', worktreeId: 'w', tabId: 't1', leafId: 'l1', title: null, connected: true },
    { handle: 'term_b', worktreeId: 'w', tabId: 't2', leafId: 7, connected: true },
  ];
  const exec: Exec = async (args) =>
    args[0] === 'terminal'
      ? JSON.stringify({ ok: true, result: { terminals } })
      : JSON.stringify({ ok: true, result: { worktrees: [] } });
  const a = new CliAdapter(exec);
  const logs: string[] = [];
  a.diag = (m) => logs.push(m);
  const s = await a.snapshot();
  await a.snapshot();
  expect(s.panes.map((p) => [p.handle, p.title])).toEqual([['term_a', '']]);
  expect(logs).toEqual(['orca terminal list: skipped terminals[1] (term_b): leafId invalid_type']);
});

it('logs skipped items under the call that produced them even when its parse then throws', async () => {
  const terminals = [
    { handle: 'term_b', worktreeId: 'w', tabId: 't2', leafId: 7, connected: true },
  ];
  const exec: Exec = async (args) =>
    args[0] === 'terminal'
      ? JSON.stringify({ ok: true, result: { terminals } })
      : JSON.stringify({ ok: true, result: { worktrees: 'nope' } });
  const a = new CliAdapter(exec);
  const logs: string[] = [];
  a.diag = (m) => logs.push(m);
  await expect(a.snapshot()).rejects.toThrow();
  expect(logs).toEqual(['orca terminal list: skipped terminals[0] (term_b): leafId invalid_type']);
});

/** One Orca with two projects (repo list order: r2 before r1) and a paired server. */
function sidebarWorld() {
  const calls: string[] = [];
  const term = (worktreeId: string, tabId: string, leafId: string, host = 'local') => ({
    handle: `h-${tabId}-${leafId}`,
    worktreeId,
    tabId,
    leafId,
    title: '',
    connected: true,
    executionHostId: host,
  });
  const layout = (worktreeId: string, tabs: Array<[string, string[]]>) => ({
    worktreeId,
    root: {
      type: 'group',
      tabs: tabs.map(([tabId, leaves]) => ({
        tabId,
        panes:
          leaves.length === 1
            ? { type: 'terminal', tabId, leafId: leaves[0] }
            : {
                type: 'pane-split',
                first: { type: 'terminal', tabId, leafId: leaves[0] },
                second: { type: 'terminal', tabId, leafId: leaves[1] },
              },
      })),
    },
  });
  const ok = (result: unknown) => JSON.stringify({ ok: true, result });
  const exec: Exec = async (args) => {
    const k = args.slice(0, 2).join(' ');
    const env = args.includes('--environment');
    calls.push(env ? `${k} env` : k);
    if (k === 'host list')
      return ok({
        hosts: [
          { kind: 'local', name: 'this machine', id: 'local' },
          { kind: 'ssh', name: 'box', id: 'ssh-1', connected: true },
          { kind: 'environment', name: 'srv', id: 'e1' },
        ],
      });
    if (env) {
      if (k === 'terminal list') return ok({ terminals: [term('ew', 'et', 'el')] });
      if (k === 'worktree ps') return ok({ worktrees: [{ worktreeId: 'ew', repoId: 'er' }] });
      if (k === 'repo list') return ok({ repos: [{ id: 'er' }] });
    }
    if (k === 'terminal list')
      return ok({
        // Listed in an order unlike the sidebar on purpose.
        terminals: [
          term('w-ssh', 's', '1', 'ssh-1'),
          term('w-unknown', 'u', '1'),
          term('w-old', 'o', '1'),
          term('w-new', 'n2', '1'),
          term('w-new', 'n1', '2'),
          term('w-new', 'n1', '1'),
          term('w-pin', 'p', '1'),
          term('w-r2', 'x', '1'),
        ],
        visualLayouts: [
          layout('w-new', [
            ['n1', ['1', '2']],
            ['n2', ['1']],
          ]),
        ],
      });
    if (k === 'worktree ps')
      return ok({
        worktrees: [
          { worktreeId: 'w-ssh', repoId: 'r1', hostId: 'ssh-1', sortOrder: 9 },
          { worktreeId: 'w-unknown', repoId: 'gone', sortOrder: 99 },
          { worktreeId: 'w-old', repoId: 'r1', sortOrder: 1 },
          { worktreeId: 'w-new', repoId: 'r1', sortOrder: 5 },
          { worktreeId: 'w-pin', repoId: 'r1', sortOrder: 0, isPinned: true },
          { worktreeId: 'w-r2', repoId: 'r2', sortOrder: 0 },
        ],
      });
    if (k === 'repo list') return ok({ repos: [{ id: 'r2' }, { id: 'r1' }] });
    throw new Error(`unexpected ${k}`);
  };
  return { exec, calls };
}

const bySidebar = (panes: import('@orca-agent-deck/core').PaneInfo[]) =>
  [...panes]
    .sort((a, b) => {
      const x = a.sidebarRank ?? [];
      const y = b.sidebarRank ?? [];
      for (let i = 0; i < x.length; i++)
        if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    })
    .map((p) => `${p.worktreeId}/${p.paneKey}`);

it('ranks panes in sidebar order: host, project, pinned, sortOrder descending, tab and split', async () => {
  const { exec } = sidebarWorld();
  const s = await new CliAdapter(exec).snapshot();
  expect(bySidebar(s.panes)).toEqual([
    'w-r2/x:1', // project r2 comes first in repo list
    'w-pin/p:1', // pinned workspace first within r1
    'w-new/n1:1', // then sortOrder descending; tabs and splits as drawn
    'w-new/n1:2',
    'w-new/n2:1',
    'w-old/o:1',
    'w-unknown/u:1', // a project repo list does not know comes last
    'w-ssh/s:1', // an SSH host after this machine
    'ew/et:el', // a paired server after it, as host list orders them
  ]);
});

it('reads repo list at most once a minute per Orca, and keeps the order when a read fails', async () => {
  const { exec, calls } = sidebarWorld();
  let now = 0;
  let fail = false;
  const a = new CliAdapter(
    async (args) => {
      if (fail && args[0] === 'repo') throw new Error('down');
      return exec(args);
    },
    () => now,
  );
  await a.snapshot();
  now = 30_000;
  await a.snapshot();
  expect(calls.filter((c) => c.startsWith('repo list'))).toEqual(['repo list', 'repo list env']);
  now = 61_000;
  fail = true;
  const s = await a.snapshot();
  expect(calls.filter((c) => c.startsWith('repo list'))).toHaveLength(2);
  expect(bySidebar(s.panes)[0]).toBe('w-r2/x:1');
});

it("names panes by Orca's own pane title, not the tab title that follows focus; user-set titles win", async () => {
  const term = (tabId: string, leafId: string, title: string, paneTitle?: string) => ({
    handle: `h-${leafId}`,
    worktreeId: 'w',
    tabId,
    leafId,
    title,
    ...(paneTitle ? { paneTitle } : {}),
    connected: true,
  });
  const leaf = (tabId: string, leafId: string, title: string) => ({
    type: 'terminal',
    tabId,
    leafId,
    title,
  });
  const terminals = [
    term('t1', 'a', 'dev'),
    term('t1', 'b', 'Orca "Needs you" indicator'),
    term('t1', 'c', 'lead', 'Image setup creator'),
    term('t1', 'd', 'add-new-pane-deck-key'),
    term('t2', 'e', '..ub/agent-deck'),
    term('t3', 'f', 'zsh'),
  ];
  const visualLayouts = [
    {
      worktreeId: 'w',
      root: {
        type: 'group',
        tabs: [
          {
            // Orca titles the tab after its focused pane.
            tabId: 't1',
            title: 'dev',
            panes: {
              type: 'pane-split',
              first: {
                type: 'pane-split',
                first: leaf('t1', 'a', 'dev'),
                second: leaf('t1', 'b', 'x'),
              },
              second: {
                type: 'pane-split',
                first: leaf('t1', 'c', 'lead'),
                second: leaf('t1', 'd', 'y'),
              },
            },
          },
          // Renamed by the user, one pane: the name is the pane's.
          { tabId: 't2', title: 'Discord release', panes: leaf('t2', 'e', '..ub/agent-deck') },
          // Titled after its only pane.
          { tabId: 't3', title: 'zsh', panes: leaf('t3', 'f', 'zsh') },
        ],
      },
    },
  ];
  const exec: Exec = async (args) =>
    args[0] === 'terminal'
      ? JSON.stringify({ ok: true, result: { terminals, visualLayouts } })
      : JSON.stringify({ ok: true, result: { worktrees: [] } });
  const s = await new CliAdapter(exec).snapshot();
  expect(Object.fromEntries(s.panes.map((p) => [p.leafId, p.title]))).toEqual({
    a: 'dev',
    b: 'Orca "Needs you" indicator',
    c: 'Image setup creator',
    d: 'add-new-pane-deck-key',
    e: 'Discord release',
    f: 'zsh',
  });
  // Only a title the user set (Set pane title, a renamed single-pane tab) is shown without the tab prefix.
  expect(Object.fromEntries(s.panes.map((p) => [p.leafId, p.titleSet]))).toEqual({
    a: false,
    b: false,
    c: true,
    d: false,
    e: true,
    f: false,
  });
  // A tab's pane count, so a pane titled like a multi-pane tab keeps the tab prefix.
  expect(Object.fromEntries(s.panes.map((p) => [p.leafId, p.tabPanes]))).toEqual({
    a: 4,
    b: 4,
    c: 4,
    d: 4,
    e: 1,
    f: 1,
  });
});
