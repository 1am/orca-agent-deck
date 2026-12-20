import { describe, expect, it, vi } from 'vitest';
import type { OrcaAdapter, PaneInfo, Snapshot } from './adapter.ts';
import { DeckController } from './deck.ts';
import type { AssignResult } from './deck-types.ts';
import { MappingStore, MemoryStorage } from './mapping.ts';

const pane = (paneKey: string, over: Partial<PaneInfo> = {}): PaneInfo => ({
  paneKey,
  tabId: paneKey.split(':')[0] ?? '',
  leafId: paneKey.split(':')[1] ?? '',
  hostId: 'local',
  handle: `h-${paneKey}`,
  worktreeId: 'w',
  title: `t-${paneKey}`,
  connected: true,
  agentType: 'claude',
  ...over,
});

function fake(snap: Snapshot, running = true) {
  const focused: string[] = [];
  const a: OrcaAdapter = {
    health: async () => ({ orcaRunning: running, version: '1.4.0' }),
    snapshot: async () => snap,
    focus: async (p) => {
      focused.push(p.handle);
      return { ok: p.handle !== 'bad' };
    },
  };
  return { a, focused };
}

/** Pins the free agent panes to the keys without one, in pane-key order: a deck set up by hand. */
function pinAgents(d: DeckController, slots: string[]): void {
  const taken = (d['store'] as MappingStore).mappedPaneKeys();
  const free = (d['snapshot'] as Snapshot).panes
    .filter((p) => p.agentType && !p.orphaned && !taken.has(p.paneKey))
    .sort((a, b) => a.paneKey.localeCompare(b.paneKey));
  for (const s of slots) {
    if (d.slotConfig(s).paneKey) continue;
    const p = free.shift();
    if (!p) break;
    d.configure(s, { paneKey: p.paneKey, hostId: p.hostId });
  }
}

/** A refresh with the free agent panes pinned first (see `pinAgents`). */
async function refreshPinned(d: DeckController, slots: string[], opts?: { force?: boolean }) {
  await d.refresh(slots, opts);
  pinAgents(d, slots);
  return d.refresh(slots, { force: true });
}

it('a key shows the pane pinned to it and its state; free agent panes fill no key', async () => {
  const snap: Snapshot = {
    panes: [pane('b:1'), pane('a:1'), pane('c:1', { agentType: null })],
    statuses: [{ paneKey: 'a:1', state: 'waiting', toolName: 'Bash', stateStartedAt: 0 }],
    omittedHostIds: [],
  };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh(['s1', 's2', 's3']);
  d.configure('s2', { paneKey: 'a:1' });
  const v = await d.refresh(['s1', 's2', 's3']);
  expect(v.get('s1')?.state).toBe('unmapped');
  expect(v.get('s2')).toMatchObject({ state: 'needs_input', label: 't-a:1' });
  expect(v.get('s3')?.state).toBe('unmapped');
  expect(d.slotConfig('s1')).toEqual({ paneKey: null });
  expect(d.slotConfig('s2')).toEqual({ paneKey: 'a:1' });
});

it('keeps a mapping when its host is down and shows unreachable', async () => {
  const store = new MappingStore();
  const snap: Snapshot = {
    panes: [pane('a:1', { hostId: 'ssh:x' })],
    statuses: [],
    omittedHostIds: [],
  };
  const d = new DeckController(fake(snap).a, store);
  await refreshPinned(d, ['s1']);
  snap.panes = [];
  snap.omittedHostIds = ['ssh:x'];
  expect((await d.refresh(['s1'])).get('s1')?.state).toBe('unreachable');
  expect(store.get('s1')?.pane?.paneKey).toBe('a:1');
});

it('keeps a key on a host only one listing omitted, without counting it down', async () => {
  const store = new MappingStore();
  const snap: Snapshot = {
    panes: [pane('a:1', { hostId: 'ssh:x' })],
    statuses: [],
    omittedHostIds: [],
    downHostIds: [],
  };
  const d = new DeckController(fake(snap).a, store);
  await refreshPinned(d, ['s1']);
  snap.panes = [];
  snap.omittedHostIds = ['ssh:x'];
  snap.downHostIds = [];
  expect((await d.refresh(['s1'])).get('s1')?.state).toBe('unreachable');
  expect(store.get('s1')?.pane?.paneKey).toBe('a:1');
  expect(d.overview().hostsDown).toBe(0);

  // No listing reached it: the same key stays and the count reports it.
  snap.downHostIds = ['ssh:x'];
  expect((await d.refresh(['s1'])).get('s1')?.state).toBe('unreachable');
  expect(store.get('s1')?.pane?.paneKey).toBe('a:1');
  expect(d.overview().hostsDown).toBe(1);
  expect(d.overview().hostsDownNames).toEqual(['x']);
});

it('names a down host by alias, then Orca name, then its id', async () => {
  const snap: Snapshot = {
    panes: [
      pane('a:1', { hostId: 'ssh:box', hostName: 'build box' }),
      pane('b:1', { hostId: 'env:E1' }),
    ],
    statuses: [],
    omittedHostIds: [],
    downHostIds: [],
  };
  const d = new DeckController(fake(snap).a, new MappingStore());
  d.hostAliases = { 'env:E1': 'silver' };
  await d.refresh(['s1']);
  snap.panes = [];
  snap.omittedHostIds = ['ssh:box', 'env:E1', 'ssh:gone%201'];
  snap.downHostIds = ['ssh:box', 'env:E1', 'ssh:gone%201'];
  await d.refresh(['s1']);
  expect(d.overview().hostsDownNames).toEqual(['build box', 'silver', 'gone 1']);
});

it('counts a down host only when it showed something the last time it answered', async () => {
  const snap: Snapshot = {
    panes: [],
    statuses: [],
    omittedHostIds: [],
    downHostIds: [],
    // ssh:busy has a worktree but no terminal; ssh:idle is configured and answered with nothing.
    busyHostIds: ['local', 'ssh:busy'],
  };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh([], { force: true });
  snap.omittedHostIds = ['ssh:busy', 'ssh:idle', 'ssh:never'];
  snap.downHostIds = ['ssh:busy', 'ssh:idle', 'ssh:never'];
  snap.busyHostIds = ['local'];
  await d.refresh([], { force: true });
  expect(d.overview().hostsDownNames).toEqual(['busy']);
  // Still down on later reads: it keeps its mark.
  await d.refresh([], { force: true });
  expect(d.overview().hostsDown).toBe(1);

  // Back with nothing on it, then down again: no longer counted.
  snap.omittedHostIds = [];
  snap.downHostIds = [];
  await d.refresh([], { force: true });
  snap.omittedHostIds = ['ssh:busy'];
  snap.downHostIds = ['ssh:busy'];
  await d.refresh([], { force: true });
  expect(d.overview().hostsDown).toBe(0);
});

it('counts a down host a key is mapped to, even when it was never seen up', async () => {
  const store = new MappingStore();
  store.set('s1', {
    pane: {
      paneKey: 'a:1',
      worktreeId: 'w',
      tabId: 'a',
      leafId: '1',
      executionHostId: 'ssh:x',
      lastKnown: {},
    },
  });
  const snap: Snapshot = {
    panes: [],
    statuses: [],
    omittedHostIds: ['ssh:x', 'ssh:y'],
    downHostIds: ['ssh:x', 'ssh:y'],
    busyHostIds: ['local'],
  };
  const d = new DeckController(fake(snap).a, store);
  await d.refresh(['s1']);
  expect(d.overview().hostsDownNames).toEqual(['x']);
});

it('counts every down host for an adapter that does not report busy hosts', async () => {
  const snap: Snapshot = {
    panes: [],
    statuses: [],
    omittedHostIds: ['ssh:y'],
    downHostIds: ['ssh:y'],
  };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh([], { force: true });
  expect(d.overview().hostsDown).toBe(1);
});

it('press focuses the mapped pane and reports failures', async () => {
  const snap: Snapshot = {
    panes: [pane('a:1'), pane('b:1', { handle: 'bad' })],
    statuses: [],
    omittedHostIds: [],
  };
  const { a, focused } = fake(snap);
  const d = new DeckController(a, new MappingStore());
  await refreshPinned(d, ['s1', 's2', 's3']);
  expect(await d.press('s1')).toBe('focused');
  expect(focused).toEqual(['h-a:1']);
  expect(await d.press('s2')).toBe('failed');
  expect(await d.press('s3')).toBe('unmapped');
});

it('shows every slot empty while Orca is not running and keeps the mapping for the recovery', async () => {
  const store = new MappingStore();
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, store);
  await refreshPinned(d, ['s1']);
  const d2 = new DeckController(fake(snap, false).a, store);
  expect((await d2.refresh(['s1'])).get('s1')).toMatchObject({ state: 'unmapped', label: '' });
  expect(store.get('s1')?.pane?.paneKey).toBe('a:1');
  const d3 = new DeckController(fake(snap).a, store);
  expect((await d3.refresh(['s1'])).get('s1')).toMatchObject({ state: 'idle', label: 't-a:1' });
});

it('follows pane title changes of a mapped pane', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  expect((await refreshPinned(d, ['s1'])).get('s1')?.label).toBe('t-a:1');
  snap.panes = [pane('a:1', { title: 'renamed' })];
  expect((await d.refresh(['s1'])).get('s1')?.label).toBe('renamed');
});

it('press raises the window only for mapped panes', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const { a } = fake(snap);
  let raised = 0;
  const d = new DeckController(a, new MappingStore(), async () => void raised++);
  await refreshPinned(d, ['s1', 's2']);
  await d.press('s1');
  await d.press('s2');
  expect(raised).toBe(1);
});

it('overview counts urgent panes and press cycles through them, oldest first', async () => {
  const snap: Snapshot = {
    panes: [pane('a:1'), pane('b:1'), pane('c:1'), pane('d:1')],
    statuses: [
      { paneKey: 'a:1', state: 'waiting', stateStartedAt: 200 },
      { paneKey: 'b:1', state: 'waiting', stateStartedAt: 100 },
      { paneKey: 'c:1', state: 'working', stateStartedAt: 50 },
    ],
    omittedHostIds: [],
  };
  const { a, focused } = fake(snap);
  const d = new DeckController(a, new MappingStore());
  await d.refresh([]);
  expect(d.overview()).toMatchObject({
    mode: 'degraded',
    urgent: 2,
    topState: 'needs_input',
    offDeck: 2,
  });
  d.configure('s1', { paneKey: 'a:1' });
  await d.refresh(['s1']);
  expect(d.overview().offDeck).toBe(1);
  await d.pressAttention();
  await d.pressAttention();
  await d.pressAttention();
  expect(focused).toEqual(['h-b:1', 'h-a:1', 'h-b:1']);
});

it('overview is down and attention is empty when Orca is not running', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap, false).a, new MappingStore());
  await d.refresh([]);
  expect(d.overview()).toMatchObject({ mode: 'down', urgent: 0, topState: null });
  expect(await d.pressAttention()).toBe('unmapped');
});

it('configure pins a pane to one slot, and configure with no pane empties it for good', async () => {
  const snap: Snapshot = { panes: [pane('a:1'), pane('b:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh(['s1', 's2']);
  expect(d.listPanes().map((p) => p.paneKey)).toEqual(['a:1', 'b:1']);
  d.configure('s1', { paneKey: 'a:1' });
  d.configure('s2', { paneKey: 'a:1' });
  expect(d.slotConfig('s1')).toEqual({ paneKey: null });
  expect(d.slotConfig('s2')).toEqual({ paneKey: 'a:1' });
  expect((await d.refresh(['s1', 's2'])).get('s2')?.label).toBe('t-a:1');
  d.configure('s2', { paneKey: null });
  await d.refresh(['s1', 's2']);
  expect(d.slotConfig('s1')).toEqual({ paneKey: null });
  expect(d.slotConfig('s2')).toEqual({ paneKey: null });
});

it('picker names remote hosts and keeps listing them while a poll drops the host', async () => {
  const snap: Snapshot = {
    panes: [pane('a:1'), pane('r:1', { hostId: 'env:u-u-i-d', hostName: 'devbox' })],
    statuses: [],
    omittedHostIds: [],
  };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh([]);
  expect(d.listPanes().find((p) => p.paneKey === 'r:1')).toMatchObject({
    host: 'devbox',
    remote: true,
  });
  snap.panes = [pane('a:1')];
  snap.omittedHostIds = ['env:u-u-i-d'];
  // A refresh with no slots right after another is skipped; use a slot refresh to poll again.
  await d.refresh(['s1']);
  expect(d.listPanes().map((p) => p.paneKey)).toEqual(['a:1', 'r:1']);
  expect(d.listPanes()[1]?.state).toBe('unreachable');
});

it('overlapping refreshes do not hit Orca concurrently, and an info refresh rides on a running one', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const { a } = fake(snap);
  let inFlight = 0;
  let maxInFlight = 0;
  let healthCalls = 0;
  a.health = async () => {
    healthCalls++;
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return { orcaRunning: true, version: '1.4.0' };
  };
  const d = new DeckController(a, new MappingStore());
  await Promise.all([d.refresh(['s1']), d.refresh([]), d.refresh([]), d.refresh(['s1'])]);
  expect(maxInFlight).toBe(1);
  expect(healthCalls).toBe(2);
});

it('pressing a key whose pane is missing for now still raises Orca', async () => {
  const snap: Snapshot = {
    panes: [pane('a:1', { hostId: 'env:E1' })],
    statuses: [],
    omittedHostIds: [],
  };
  let raised = 0;
  const d = new DeckController(fake(snap).a, new MappingStore(), async () => void raised++);
  await refreshPinned(d, ['s1']);
  snap.panes = [];
  snap.omittedHostIds = ['env:E1'];
  await d.refresh(['s1']);
  expect(await d.press('s1')).toBe('failed');
  expect(raised).toBe(1);
  expect(d.slotHost('s1')).toBe('env:E1');
});

it('keeps the pressed key highlighted while Orca cannot report focus (paired server shown)', async () => {
  const snap: Snapshot = {
    panes: [pane('a:1'), pane('r:1', { hostId: 'env:E', environment: 'E' })],
    statuses: [],
    omittedHostIds: [],
  };
  const { a } = fake(snap);
  let focused: string | null = 'a:1';
  a.focusedPaneKey = async () => focused;
  a.health = async () => ({ orcaRunning: true, version: '1.4.0', fast: true });
  const d = new DeckController(a, new MappingStore());
  await refreshPinned(d, ['s1', 's2']);
  expect((await d.refresh(['s1', 's2'])).get('s1')?.focused).toBe(true);
  // Press the remote key: Orca now shows the paired server and reports no focus.
  await d.press('s2');
  focused = null;
  let v = await d.refresh(['s1', 's2']);
  expect([v.get('s1')?.focused, v.get('s2')?.focused]).toEqual([false, true]);
  v = await d.refresh(['s1', 's2']);
  expect(v.get('s2')?.focused).toBe(true);
  // The user clicks a local pane: Orca's focus wins again.
  focused = 'a:1';
  v = await d.refresh(['s1', 's2']);
  expect([v.get('s1')?.focused, v.get('s2')?.focused]).toEqual([true, false]);
});

it('traces a freed slot through diag, without pane content', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const lines: string[] = [];
  let t = 0;
  const d = new DeckController(fake(snap).a, new MappingStore(new MemoryStorage(), () => t, 1000));
  d.diag = (m) => lines.push(m);
  await d.refresh(['s1']);
  d.configure('s1', { paneKey: 'a:1' });
  await d.refresh(['s1'], { force: true });
  snap.panes = [];
  t = 2000;
  await d.refresh(['s1'], { force: true });
  expect(lines.some((l) => l.includes('freed: pane a:1 gone'))).toBe(true);
});

describe('shell activity', () => {
  it('shows a plain shell pane as working while it keeps printing, then done, and never counts it as urgent', async () => {
    let now = 1_000_000;
    const realNow = Date.now;
    Date.now = () => now;
    try {
      const sh = pane('s:1', { agentType: null, lastOutputAt: now - 500 });
      const snap: Snapshot = { panes: [sh], statuses: [], omittedHostIds: [] };
      const d = new DeckController(fake(snap).a, new MappingStore());
      await d.refresh(['s1']);
      d.configure('s1', { paneKey: 's:1' });
      const states: string[] = [];
      for (let i = 0; i < 7; i++) {
        sh.lastOutputAt = now - 500;
        states.push((await d.refresh(['s1'])).get('s1')?.state ?? '');
        now += 2000;
      }
      expect(states).toEqual(['idle', 'idle', 'idle', 'idle', 'working', 'working', 'working']);
      now += 10_000;
      expect((await d.refresh(['s1'])).get('s1')?.state).toBe('completed');
      expect(d.overview().urgent).toBe(0);
      // Pressing the key reads the finish away, like an agent's completion.
      await d.press('s1');
      expect((await d.refresh(['s1'])).get('s1')?.state).toBe('idle');
    } finally {
      Date.now = realNow;
    }
  });

  it('leaves agent panes to their own status', async () => {
    const a = pane('a:1', { lastOutputAt: Date.now() - 100 });
    const snap: Snapshot = {
      panes: [a],
      statuses: [{ paneKey: 'a:1', state: 'idle', stateStartedAt: 1 }],
      omittedHostIds: [],
    };
    const d = new DeckController(fake(snap).a, new MappingStore());
    await d.refresh(['s1']);
    d.configure('s1', { paneKey: 'a:1' });
    expect((await d.refresh(['s1'])).get('s1')?.state).toBe('idle');
  });
});

it('clear, configure with no pane and unmapSlot all empty a key, which keeps its position and stays empty', async () => {
  const { a } = fake({ panes: [pane('a:1')], statuses: [], omittedHostIds: [] });
  const store = new MappingStore();
  const d = new DeckController(a, store);
  const pos = { device: 'D', column: 0, row: 0 };
  store.locate('s1', pos, new Set(['s1']));
  await d.refresh(['s1']);
  for (const empty of [
    () => d.clear('s1'),
    () => d.configure('s1', { paneKey: null }),
    () => d.unmapSlot('s1'),
  ]) {
    d.configure('s1', { paneKey: 'a:1' });
    expect((await d.refresh(['s1'], { force: true })).get('s1')?.state).not.toBe('unmapped');
    empty();
    expect(store.get('s1')).toEqual({ pos });
    expect((await d.refresh(['s1'], { force: true })).get('s1')?.state).toBe('unmapped');
    expect((await d.refresh(['s1'], { force: true })).get('s1')?.state).toBe('unmapped');
  }
});

it('badge follows the live agent: exit becomes a shell, offline keeps the last known agent', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  expect((await refreshPinned(d, ['s1'])).get('s1')?.agent).toBe('claude');
  snap.panes = [pane('a:1', { agentType: null })];
  expect((await d.refresh(['s1'])).get('s1')?.agent).toBeNull();
  snap.panes = [];
  snap.omittedHostIds = ['local'];
  expect((await d.refresh(['s1'])).get('s1')?.state).toBe('unreachable');
});

it('a tmux pane without a detected agent shows as tmux, never as its last harness', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  expect((await refreshPinned(d, ['s1'])).get('s1')).toMatchObject({
    agent: 'claude',
    line2: 'claude',
  });
  // The agent exits and the pane runs tmux: Orca drops the identity and titles it "tmux".
  snap.panes = [pane('a:1', { agentType: null, title: 'tmux' })];
  expect((await d.refresh(['s1'])).get('s1')).toMatchObject({ agent: 'tmux', line2: 'tmux' });
  // An agent inside tmux reports through hooks: its harness wins again.
  snap.panes = [pane('a:1', { agentType: 'codex', title: 'tmux' })];
  expect((await d.refresh(['s1'])).get('s1')).toMatchObject({ agent: 'codex' });
  // A plain shell: no badge name, no stale harness on line 2.
  snap.panes = [pane('a:1', { agentType: null, title: 'zsh' })];
  expect((await d.refresh(['s1'])).get('s1')).toMatchObject({ agent: null, line2: 'idle' });
});

describe('acknowledgement', () => {
  function ackWorld(opts: { fast?: boolean; focused?: () => string | null } = {}) {
    const snap: Snapshot = {
      panes: [
        pane('a:1', { worktreeId: 'w1' }),
        pane('b:1', { worktreeId: 'w1' }),
        pane('c:1', { worktreeId: 'w2' }),
      ],
      statuses: [
        { paneKey: 'a:1', state: 'done', outcome: 'success', stateStartedAt: 1 },
        { paneKey: 'b:1', state: 'done', outcome: 'success', awaiting: 'text', stateStartedAt: 2 },
        { paneKey: 'c:1', state: 'done', outcome: 'success', stateStartedAt: 3 },
      ],
      omittedHostIds: [],
    };
    const read: string[] = [];
    const focused: string[] = [];
    const a: OrcaAdapter = {
      health: async () => ({ orcaRunning: true, version: '1.4.0', fast: opts.fast ?? true }),
      snapshot: async () => snap,
      focus: async (p) => (focused.push(p.paneKey), { ok: true }),
      focusedPaneKey: async () => opts.focused?.() ?? null,
      markWorktreeRead: async (w) => void read.push(w),
    };
    return { snap, a, read, focused };
  }
  const slots = ['s1', 's2', 's3'];

  it('marks the pane Orca has selected as focused, and none when reads are slow or unknown', async () => {
    let at: string | null = 'b:1';
    const { a } = ackWorld({ focused: () => at });
    const d = new DeckController(a, new MappingStore());
    const v = await refreshPinned(d, slots);
    expect([...v.values()].map((x) => !!x.focused)).toEqual([false, true, false]);
    at = null;
    expect([...(await d.refresh(slots)).values()].some((x) => x.focused)).toBe(false);
    const slow = ackWorld({ fast: false, focused: () => 'b:1' });
    const d2 = new DeckController(slow.a, new MappingStore());
    expect([...(await d2.refresh(slots)).values()].some((x) => x.focused)).toBe(false);
  });

  it('shows "asks you" and done until acknowledged', async () => {
    const { a } = ackWorld();
    const d = new DeckController(a, new MappingStore());
    const v = await refreshPinned(d, slots);
    expect(v.get('s1')?.state).toBe('completed');
    expect(v.get('s2')?.state).toBe('awaiting_reply');
    expect(v.get('s2')?.line2).toBe('asks you');
  });

  it('pressing a key reads a done pane ("done 0m") but a question stays until answered', async () => {
    const { a } = ackWorld();
    const d = new DeckController(a, new MappingStore());
    await refreshPinned(d, slots);
    await d.press('s2');
    await d.press('s1');
    const v = await d.refresh(slots);
    expect(v.get('s2')).toMatchObject({ state: 'awaiting_reply', line2: 'asks you' });
    expect(v.get('s1')).toMatchObject({ state: 'idle', line2: 'done 0m' });
    expect(v.get('s3')?.state).toBe('completed');
  });

  it('an acknowledged pane shows empty when Orca quits, not "done", and "done" again after', async () => {
    const { a } = ackWorld();
    let running = true;
    const d = new DeckController(
      { ...a, health: async () => ({ orcaRunning: running, version: '1.4.0', fast: true }) },
      new MappingStore(),
    );
    await refreshPinned(d, slots);
    await d.press('s1');
    running = false;
    expect((await d.refresh(slots)).get('s1')?.state).toBe('unmapped');
    running = true;
    expect((await d.refresh(slots)).get('s1')).toMatchObject({ state: 'idle', line2: 'done 0m' });
  });

  it('focusing the pane in Orca acknowledges it without a press (works with notifications off)', async () => {
    let focus: string | null = null;
    const { a } = ackWorld({ focused: () => focus });
    const d = new DeckController(a, new MappingStore());
    await refreshPinned(d, slots);
    focus = 'a:1';
    expect((await d.refresh(slots)).get('s1')?.state).toBe('idle');
    focus = 'b:1';
    expect((await d.refresh(slots)).get('s2')?.state).toBe('awaiting_reply');
  });

  it('a pane that stays focused (or Orca in the background) is not acknowledged', async () => {
    const { a, snap } = ackWorld({ focused: () => 'b:1' });
    const d = new DeckController(a, new MappingStore());
    // Already focused at startup and while the agent works, then asks: stays highlighted.
    snap.statuses[1] = { paneKey: 'b:1', state: 'working', stateStartedAt: 10 };
    await refreshPinned(d, slots);
    snap.statuses[1] = {
      paneKey: 'b:1',
      state: 'done',
      outcome: 'success',
      awaiting: 'text',
      stateStartedAt: 11,
    };
    expect((await d.refresh(slots)).get('s2')?.state).toBe('awaiting_reply');
    expect((await d.refresh(slots)).get('s2')?.state).toBe('awaiting_reply');
  });

  it('switching away and back to the pane acknowledges it', async () => {
    let focus: string | null = 'a:1';
    const { a } = ackWorld({ focused: () => focus });
    const d = new DeckController(a, new MappingStore());
    await refreshPinned(d, slots);
    focus = 'c:1';
    await d.refresh(slots);
    focus = 'a:1';
    expect((await d.refresh(slots)).get('s1')?.state).toBe('idle');
  });

  it('does not read the focused pane when reads are expensive (CLI fallback)', async () => {
    let calls = 0;
    const { a } = ackWorld({
      fast: false,
      focused: () => (calls++, 'b:1'),
    });
    const d = new DeckController(a, new MappingStore());
    expect((await refreshPinned(d, slots)).get('s2')?.state).toBe('awaiting_reply');
    expect(calls).toBe(0);
  });

  it('a new episode (agent works and asks again) is unacknowledged again', async () => {
    const { a, snap } = ackWorld();
    const d = new DeckController(a, new MappingStore());
    await refreshPinned(d, slots);
    await d.press('s2');
    snap.statuses[1] = { paneKey: 'b:1', state: 'working', stateStartedAt: 10 };
    await d.refresh(slots);
    snap.statuses[1] = {
      paneKey: 'b:1',
      state: 'done',
      outcome: 'success',
      awaiting: 'text',
      stateStartedAt: 20,
    };
    expect((await d.refresh(slots)).get('s2')?.state).toBe('awaiting_reply');
  });

  it('clears the Orca unread dot only when the last unread pane of the worktree is acknowledged', async () => {
    const { a, read } = ackWorld();
    const d = new DeckController(a, new MappingStore());
    await refreshPinned(d, slots);
    await d.press('s1'); // a:1 acked, b:1 (same worktree) still asks
    expect(read).toEqual([]);
    await d.press('s2');
    expect(read).toEqual(['w1']);
    await d.press('s3');
    expect(read).toEqual(['w1', 'w2']);
  });

  it('never marks a remote worktree read', async () => {
    const { a, snap, read } = ackWorld();
    snap.panes = [pane('r:1', { hostId: 'ssh:x', worktreeId: 'wr' })];
    snap.statuses = [{ paneKey: 'r:1', state: 'done', outcome: 'success', stateStartedAt: 1 }];
    const d = new DeckController(a, new MappingStore());
    await d.refresh(['s1']);
    await d.press('s1');
    expect(read).toEqual([]);
  });

  it('a failing markWorktreeRead never breaks a press', async () => {
    const { a } = ackWorld();
    a.markWorktreeRead = async () => {
      throw new Error('boom');
    };
    const d = new DeckController(a, new MappingStore());
    await refreshPinned(d, slots);
    expect(await d.press('s1')).toBe('focused');
  });

  it('the Attention key keeps permission prompts and questions until answered, permission first', async () => {
    const { a, snap, focused } = ackWorld();
    snap.statuses.push({ paneKey: 'a:1', state: 'waiting', toolName: 'Bash', stateStartedAt: 99 });
    snap.statuses = snap.statuses.filter((s, i) => !(s.paneKey === 'a:1' && i === 0));
    const d = new DeckController(a, new MappingStore());
    await d.refresh(slots);
    expect(d.overview().urgent).toBe(2);
    await d.pressAttention(); // permission first
    await d.pressAttention(); // then the question
    expect(focused.slice(0, 2)).toEqual(['a:1', 'b:1']);
    await d.refresh(slots);
    expect(d.overview().urgent).toBe(2); // visiting either one answers nothing
    expect(d.overview().topState).toBe('needs_input');
  });
});

it('assignPane: names the pane A sent, pins it on the key and moves it off the key it was on', async () => {
  const snap: Snapshot = { panes: [pane('a:1'), pane('b:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await refreshPinned(d, ['s1', 's2']);
  expect((await d.resolvePane('b:1'))?.paneKey).toBe('b:1');
  // b:1 was pinned to s2: it moves to s1.
  expect(await d.assignPane('s1', true, true, 'b:1')).toEqual({
    ok: true,
    slot: 's1',
    action: 'moved',
  });
  expect((await d.refresh(['s1', 's2'])).get('s1')).toMatchObject({ label: 't-b:1' });
});

it('resolvePane: a named pane that is not listed resolves to null', async () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh(['s1']);
  expect(await d.resolvePane('nope:1')).toBeNull();
});

it('a host alias replaces the host name on the key and in the picker, and clears with the alias', async () => {
  const remote = pane('r:1', { hostId: 'ssh:b1', hostName: 'build-server-01' });
  const snap: Snapshot = { panes: [remote], statuses: [], omittedHostIds: [] };
  const d = new DeckController(fake(snap).a, new MappingStore());
  expect((await refreshPinned(d, ['s1'])).get('s1')?.host).toBe('build-server-01');
  d.hostAliases = { 'ssh:b1': 'build' };
  expect((await d.refresh(['s1'])).get('s1')?.host).toBe('build');
  expect(d.listPanes()[0]?.host).toBe('build');
  d.hostAliases = { 'ssh:b1': '  ' };
  expect((await d.refresh(['s1'])).get('s1')?.host).toBe('build-server-01');
});

describe('press after Orca rotated the terminal handles', () => {
  const setup = (failure: { error: string; code?: string }) => {
    let gen = 1;
    const calls: string[] = [];
    let snapshots = 0;
    const a: OrcaAdapter = {
      health: async () => ({ orcaRunning: true, version: '1.4.0' }),
      snapshot: async () => (
        snapshots++,
        { panes: [pane('a:1', { handle: `g${gen}` })], statuses: [], omittedHostIds: [] }
      ),
      focus: async (p) => {
        calls.push(p.handle);
        return p.handle === 'g2' ? { ok: true } : { ok: false, ...failure };
      },
    };
    const d = new DeckController(a, new MappingStore());
    return {
      d,
      calls,
      snapshots: () => snapshots,
      restart: () => void (gen = 2),
    };
  };

  it('retries once with the fresh handle when Orca says the handle is stale', async () => {
    const t = setup({ error: 'terminal_handle_stale: gone', code: 'terminal_handle_stale' });
    await t.d.refresh(['s1']);
    t.d.configure('s1', { paneKey: 'a:1' });
    await t.d.refresh(['s1']);
    t.restart();
    expect(await t.d.press('s1')).toBe('focused');
    expect(t.calls).toEqual(['g1', 'g2']);
  });

  it('does not re-read the panes for an unrelated failure', async () => {
    const t = setup({ error: 'method_not_found: nope', code: 'method_not_found' });
    await t.d.refresh(['s1']);
    t.d.configure('s1', { paneKey: 'a:1' });
    await t.d.refresh(['s1']);
    const before = t.snapshots();
    t.restart();
    expect(await t.d.press('s1')).toBe('failed');
    expect(t.calls).toEqual(['g1']);
    expect(t.snapshots()).toBe(before);
  });

  it('reads the code from the text on the CLI path, which has no code field', async () => {
    const t = setup({ error: 'Command failed: terminal_not_found' });
    await t.d.refresh(['s1']);
    t.d.configure('s1', { paneKey: 'a:1' });
    await t.d.refresh(['s1']);
    t.restart();
    expect(await t.d.press('s1')).toBe('focused');
  });
});

describe('the pane a panel click means, from the settings view', () => {
  const setup = (focus: () => string | null) => {
    const snap: Snapshot = { panes: [pane('a:1'), pane('b:1')], statuses: [], omittedHostIds: [] };
    const a: OrcaAdapter = {
      health: async () => ({ orcaRunning: true, version: '1.4.0', live: true, fast: true }),
      snapshot: async () => snap,
      focus: async () => ({ ok: true }),
      focusedPaneKey: async () => focus(),
    };
    return new DeckController(a, new MappingStore());
  };

  it('uses the last pane Orca reported focused when it reports none now', async () => {
    let focus: string | null = 'b:1';
    const d = setup(() => focus);
    await d.refresh([]);
    focus = null;
    expect((await d.resolvePane(null))?.paneKey).toBe('b:1');
  });

  it('is null when no pane was ever focused', async () => {
    const d = setup(() => null);
    await d.refresh([]);
    expect(await d.resolvePane(null)).toBeNull();
  });
});

it('a pane whose process crashed counts on the Attention key even though its agent is gone', async () => {
  const snap: Snapshot = {
    panes: [
      pane('a:1', { agentType: null, connected: false, exitCause: 'crash' }),
      pane('b:1', { agentType: null, connected: false, exitCause: 'clean' }),
    ],
    statuses: [],
    omittedHostIds: [],
  };
  const d = new DeckController(fake(snap).a, new MappingStore());
  await d.refresh([]);
  expect(d.overview()).toMatchObject({ urgent: 1, topState: 'error' });
});

describe('clicks in the Orca panel', () => {
  const world = () => {
    const snap: Snapshot = { panes: [pane('a:1'), pane('b:1')], statuses: [], omittedHostIds: [] };
    const { a } = fake(snap);
    a.focusedPaneKey = async () => 'b:1';
    const d = new DeckController(a, new MappingStore());
    const results: AssignResult[] = [];
    return { d, results };
  };

  it('assign puts the focused pane on the key, and says it is mapped', async () => {
    const { d, results } = world();
    await d.refresh(['s1', 's2']);
    results.push(await d.assignPane('s2', false, true));
    expect(results).toEqual([{ ok: true, slot: 's2', action: 'mapped' }]);
    expect((await d.refresh(['s1', 's2'])).get('s2')).toMatchObject({ label: 't-b:1' });
  });

  it('a key that shows a pane needs replace, and the pane stays untouched without it', async () => {
    const { d, results } = world();
    await d.refresh(['s1']);
    results.push(await d.assignPane('s1', false, true));
    results.push(await d.assignPane('s1', false, true));
    expect(results[1]).toEqual({ ok: false, reason: 'occupied' });
    d.configure('s1', { paneKey: 'a:1' });
    results.push(await d.assignPane('s1', true, true));
    expect(results[2]).toMatchObject({ ok: true, slot: 's1' });
    expect((await d.refresh(['s1'])).get('s1')).toMatchObject({ label: 't-b:1' });
  });

  it('answers a key that does not exist, a deck that is offline and no focused pane', async () => {
    const { d, results } = world();
    await d.refresh(['s1']);
    results.push(await d.assignPane(null, false, true));
    results.push(await d.assignPane('s1', false, false));
    results.push(d.unmapSlot(null));
    expect(results).toEqual([
      { ok: false, reason: 'noSuchKey' },
      { ok: false, reason: 'deckOffline' },
      { ok: false, reason: 'noSuchKey' },
    ]);
    const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
    const { a } = fake(snap);
    a.focusedPaneKey = async () => null;
    const none = new DeckController(a, new MappingStore());
    const got: AssignResult[] = [];
    got.push(await none.assignPane('s1', false, true));
    expect(got).toEqual([{ ok: false, reason: 'noFocusedPane' }]);
  });

  it('a pane already on another key moves: the old key empties', async () => {
    const { d, results } = world();
    await d.refresh(['s1', 's2']);
    results.push(await d.assignPane('s1', false, true));
    results.push(await d.assignPane('s2', false, true));
    expect(results[1]).toEqual({ ok: true, slot: 's2', action: 'moved' });
    const v = await d.refresh(['s1', 's2']);
    expect(v.get('s2')).toMatchObject({ label: 't-b:1' });
    expect(v.get('s1')?.state).toBe('unmapped');
  });

  it('assign puts the pane the panel chose on the key, not the focused one', async () => {
    const { d, results } = world();
    await d.refresh(['s1', 's2']);
    results.push(await d.assignPane('s2', false, true, 'a:1'));
    expect(results).toEqual([{ ok: true, slot: 's2', action: 'mapped' }]);
    expect((await d.refresh(['s1', 's2'])).get('s2')).toMatchObject({ label: 't-a:1' });
  });

  it('a chosen pane that is on another key moves, and one that is gone is refused', async () => {
    const { d, results } = world();
    await d.refresh(['s1', 's2']);
    results.push(await d.assignPane('s1', false, true, 'a:1'));
    results.push(await d.assignPane('s2', false, true, 'a:1'));
    results.push(await d.assignPane('s1', false, true, 'zz:9'));
    expect(results[1]).toEqual({ ok: true, slot: 's2', action: 'moved' });
    expect(results[2]).toEqual({ ok: false, reason: 'noSuchPane' });
    const v = await d.refresh(['s1', 's2']);
    expect(v.get('s1')?.state).toBe('unmapped');
    expect(v.get('s2')).toMatchObject({ label: 't-a:1' });
  });

  it('lists the panes for the panel: the focused one first, with the key each is on', async () => {
    const { d } = world();
    await d.refresh(['s1', 's2']);
    await d.assignPane('s2', false, true, 'a:1');
    await d.resolvePane(null); // reads the focus: b:1
    const keyOf = (slot: string) => (slot === 's2' ? 2 : null);
    const panes = d.panelPanes(keyOf);
    expect(panes.map((p) => [p.paneKey, p.focused, p.onKey])).toEqual([
      ['b:1', true, undefined],
      ['a:1', false, 2],
    ]);
  });

  it('the key settings picker carries the key a pane is on when it can tell', async () => {
    const { d } = world();
    await d.refresh(['s1', 's2']);
    await d.assignPane('s2', false, true, 'a:1');
    const keyOf = (slot: string) => (slot === 's2' ? 2 : null);
    expect(d.listPanes(keyOf).map((p) => [p.paneKey, p.onKey])).toEqual([
      ['a:1', 2],
      ['b:1', undefined],
    ]);
    expect(d.listPanes().every((p) => p.onKey === undefined)).toBe(true);
  });

  it('unmap empties the key', async () => {
    const { d, results } = world();
    await d.refresh(['s1']);
    results.push(await d.assignPane('s1', false, true));
    results.push(d.unmapSlot('s1'));
    expect(results[1]).toEqual({ ok: true, slot: 's1', action: 'unmapped' });
    expect((await d.refresh(['s1'])).get('s1')?.state).toBe('unmapped');
  });
});

describe('focus on a remote host', () => {
  const remote = (key: string) => pane(key, { hostId: 'ssh:box', hostName: 'box' });
  type Focus = { key: string | null; host: string | null };
  function world(panes: PaneInfo[], focus: { current: Focus }) {
    const { a } = fake({ panes, statuses: [], omittedHostIds: [] });
    a.health = async () => ({ orcaRunning: true, version: '1.4.0', fast: true });
    a.focusedPaneKey = async () => focus.current.key;
    Object.defineProperty(a, 'focusHostId', { get: () => focus.current.host });
    return new DeckController(a, new MappingStore());
  }

  it('the panel marks the focused pane of the focused host only', async () => {
    const focus = { current: { key: 't:1', host: 'ssh:box' } };
    const d = world([pane('t:1'), remote('t:1')], focus);
    await d.refresh([]);
    const marked = d.panelPanes(() => null).filter((p) => p.focused);
    expect(marked.map((p) => p.remote)).toEqual([true]);
  });

  it('a remote host shown with no readable pane drops the last local focus', async () => {
    const focus = { current: { key: 'a:1' as string | null, host: 'local' as string | null } };
    const d = world([pane('a:1'), remote('r:1')], focus);
    await d.refresh([]);
    expect(d.panelPanes(() => null).find((p) => p.focused)?.paneKey).toBe('a:1');
    focus.current = { key: null, host: 'ssh:box' };
    await d.refresh([], { force: true });
    expect(d.currentFocusKey()).toBeNull();
    expect(d.panelPanes(() => null).some((p) => p.focused)).toBe(false);
    // "Use the focused pane" has nothing to fall back on: it must not take the local pane.
    expect(await d.resolvePane(null)).toBeNull();
  });

  it('with no worktree shown (settings open) the last focus is still the one meant', async () => {
    const focus = { current: { key: 'a:1' as string | null, host: 'local' as string | null } };
    const d = world([pane('a:1')], focus);
    await d.refresh([]);
    focus.current = { key: null, host: null };
    await d.refresh([], { force: true });
    expect((await d.resolvePane(null))?.paneKey).toBe('a:1');
  });

  it('with no worktree shown and paired-server panes around, the last local focus is dropped', async () => {
    const focus = { current: { key: 'a:1' as string | null, host: 'local' as string | null } };
    const paired = pane('e:1', { hostId: 'env:srv', hostName: 'srv', environment: 'srv' });
    const d = world([pane('a:1'), paired], focus);
    await d.refresh([]);
    focus.current = { key: null, host: null };
    Object.assign(d['adapter'], { focusNote: 'worktrees=1 active=0 layouts=1 no-active-worktree' });
    await d.refresh([], { force: true });
    expect(d.currentFocusKey()).toBeNull();
    expect(d.panelPanes(() => null).some((p) => p.focused)).toBe(false);
    expect(await d.resolvePane(null)).toBeNull();
  });

  it('on a paired server the pane last opened from the deck is offered, never taken by the deck itself', async () => {
    const focus = { current: { key: 'a:1' as string | null, host: 'local' as string | null } };
    const paired = (key: string) =>
      pane(key, { hostId: 'env:srv', hostName: 'srv', environment: 'srv' });
    const d = world([pane('a:1'), paired('e:1'), paired('e:2')], focus);
    await d.refresh(['s1']);
    d.configure('s1', { paneKey: 'e:2', hostId: 'env:srv' });
    focus.current = { key: null, host: null };
    Object.assign(d['adapter'], { focusNote: 'worktrees=1 active=0 layouts=1 no-active-worktree' });
    expect(await d.press('s1')).toBe('focused');
    await d.refresh(['s1'], { force: true });
    const panes = d.panelPanes(() => null);
    expect(panes[0]).toMatchObject({ paneKey: 'e:2', focused: false, lastPressed: true });
    expect(panes.filter((p) => p.lastPressed)).toHaveLength(1);
    expect(await d.resolvePane(null)).toBeNull();
    // Back on a local pane Orca reports: no guess.
    focus.current = { key: 'a:1', host: 'local' };
    Object.assign(d['adapter'], { focusNote: 'worktrees=1 active=1 layouts=1' });
    await d.refresh(['s1'], { force: true });
    expect(d.panelPanes(() => null).some((p) => p.lastPressed)).toBe(false);
  });

  it('a pane the panel names with its host is the one mapped, when ids repeat across hosts', async () => {
    const focus = { current: { key: null as string | null, host: null as string | null } };
    const d = world(
      [pane('t:1', { title: 'local' }), { ...remote('t:1'), title: 'remote' }],
      focus,
    );
    const results: AssignResult[] = [];
    await d.refresh(['s1', 's2']);
    results.push(await d.assignPane('s1', false, true, 't:1', 'ssh:box'));
    results.push(await d.assignPane('s2', false, true, 't:1', 'local'));
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    const v = await d.refresh(['s1', 's2']);
    expect(v.get('s1')).toMatchObject({ label: 'remote' });
    expect(d.slotHost('s1')).toBe('ssh:box');
    expect(v.get('s2')).toMatchObject({ label: 'local' });
  });

  it('the panel row carries the name parts and the host apart', async () => {
    const focus = { current: { key: null as string | null, host: null as string | null } };
    const d = world(
      [{ ...remote('t:1'), title: 'build', repo: 'r', branch: 'main', tabTitle: 'Tab 1' }],
      focus,
    );
    await d.refresh([]);
    expect(d.panelPanes(() => null)[0]).toMatchObject({
      hostId: 'ssh:box',
      repo: 'r',
      branch: 'main',
      tab: 'Tab 1',
      name: 'Tab 1 · build',
      host: 'box',
      remote: true,
    });
  });
});

describe('an Orca reply that does not parse', () => {
  const snap: Snapshot = { panes: [pane('a:1')], statuses: [], omittedHostIds: [] };
  const unparsable = (err: Error) => {
    let fail = false;
    const a: OrcaAdapter = {
      ...fake(snap).a,
      snapshot: async () => {
        if (fail) throw err;
        return snap;
      },
    };
    return { a, breakIt: () => (fail = true), fix: () => (fail = false) };
  };
  const zodError = () =>
    Object.assign(new Error('[{"secret":"x"}]'), {
      name: 'ZodError',
      issues: [{ path: ['terminals', 0, 'title'], code: 'invalid_type' }],
    });

  it('is not "down" while health answers: the last good snapshot stays, and the paths are logged once', async () => {
    const { a, breakIt, fix } = unparsable(zodError());
    const d = new DeckController(a, new MappingStore());
    const logs: string[] = [];
    d.diag = (m) => logs.push(m);
    expect((await refreshPinned(d, ['s1'])).get('s1')?.state).toBe('idle');
    breakIt();
    const v = await d.refresh(['s1']);
    await d.refresh(['s1']);
    expect(v.get('s1')?.state).toBe('idle');
    expect(d.overview()).toMatchObject({ mode: 'degraded', badResponse: true });
    expect(logs.filter((m) => m.includes('did not parse'))).toEqual([
      'orca answered, but the response did not parse: terminals.0.title invalid_type',
    ]);
    fix();
    await d.refresh(['s1']);
    expect(d.overview().badResponse).toBe(false);
  });

  it('still reports "down" when the snapshot fails for another reason', async () => {
    const { a, breakIt } = unparsable(new Error('timeout'));
    const d = new DeckController(a, new MappingStore());
    await d.refresh(['s1']);
    breakIt();
    await d.refresh(['s1']);
    expect(d.overview()).toMatchObject({ mode: 'down', badResponse: false });
  });
});

describe('pane names', () => {
  const split = (key: string, over: Partial<PaneInfo> = {}) =>
    pane(key, { title: '', tabTitle: 'Terminal', repo: 'repo', branch: 'main', ...over });
  async function names(panes: PaneInfo[], slots: string[] = []) {
    const { a } = fake({ panes, statuses: [], omittedHostIds: [] });
    const d = new DeckController(a, new MappingStore());
    await d.refresh([]);
    // The keys show the panes in order (no agent here, so pinned by hand).
    slots.forEach((s, i) => d.configure(s, { paneKey: panes[i]!.paneKey }));
    const views = await d.refresh(slots, { force: true });
    return { list: d.listPanes(), panel: d.panelPanes(() => null), views };
  }

  it('two untitled panes of one tab get their position in the tab, everywhere', async () => {
    const { list, panel, views } = await names([split('t:1'), split('t:2')], ['s1', 's2']);
    expect(list.map((p) => p.name)).toEqual(['Terminal · pane 1', 'Terminal · pane 2']);
    expect(panel.map((p) => p.name)).toEqual(['Terminal · pane 1', 'Terminal · pane 2']);
    expect([...views.values()].map((v) => v.label)).toEqual([
      'Terminal · pane 1',
      'Terminal · pane 2',
    ]);
    expect(panel[0]).toMatchObject({ repo: 'repo', branch: 'main', tab: 'Terminal' });
  });

  it('panes titled alike are told apart, a pane with its own title is not touched', async () => {
    const { list } = await names([
      split('t:1', { title: 'vim' }),
      split('t:2', { title: 'vim' }),
      split('t:3', { title: 'logs' }),
    ]);
    expect(list.map((p) => p.name)).toEqual([
      'Terminal · vim · pane 1',
      'Terminal · vim · pane 2',
      'Terminal · logs',
    ]);
  });

  it('a pane alone in its tab gets no suffix and an untitled one reads as its tab', async () => {
    const { list, views } = await names(
      [split('t:1'), split('u:1', { tabTitle: 'Other' })],
      ['s1'],
    );
    expect(list.map((p) => p.name)).toEqual(['Terminal', 'Other']);
    expect(views.get('s1')?.label).toBe('Terminal');
  });

  it('the same tab id on another host is another tab', async () => {
    const { list } = await names([split('t:1'), split('t:2', { hostId: 'ssh:box' })]);
    expect(list.map((p) => p.name)).toEqual(['Terminal', 'Terminal']);
  });
});

it('a refresh that hangs gives up at its deadline: keys keep their last view, the next poll starts fresh', async () => {
  const snap: Snapshot = {
    panes: [pane('a:1')],
    statuses: [{ paneKey: 'a:1', state: 'working', stateStartedAt: 0 }],
    omittedHostIds: [],
  };
  let hang = false;
  let release = () => {};
  const late: Snapshot = { panes: [], statuses: [], omittedHostIds: [] };
  const a: OrcaAdapter = {
    ...fake(snap).a,
    snapshot: async () => (hang ? new Promise<Snapshot>((r) => (release = () => r(late))) : snap),
  };
  const logged: string[] = [];
  const store = new MappingStore();
  const d = new DeckController(a, store);
  d.diag = (m) => logged.push(m);
  d.refreshDeadlineMs = 50;
  store.set('s1', {
    pane: {
      paneKey: 'a:1',
      worktreeId: 'w',
      tabId: 'a',
      leafId: '1',
      executionHostId: 'local',
      lastKnown: {},
    },
  });
  expect((await refreshPinned(d, ['s1'])).get('s1')?.state).toBe('working');
  hang = true;
  expect((await refreshPinned(d, ['s1'], { force: true })).get('s1')?.state).toBe('working');
  expect(logged).toContain('refresh gave up after 50ms: keys keep their last view');
  // The next poll does not queue behind the hung one.
  hang = false;
  expect((await d.refresh(['s1'], { force: true })).get('s1')?.state).toBe('working');
  // The hung read ends late: what it read must not overwrite the newer snapshot.
  release();
  await new Promise((r) => setTimeout(r, 0));
  expect((d as unknown as { snapshot: Snapshot }).snapshot.panes).toHaveLength(1);
  expect(store.get('s1')?.pane?.paneKey).toBe('a:1');
});

describe('Attention key tiers', () => {
  function world() {
    const snap: Snapshot = {
      panes: [pane('a:1'), pane('b:1'), pane('t:1', { agentType: null, lastOutputAt: 50 })],
      statuses: [
        { paneKey: 'a:1', state: 'working', stateStartedAt: 10 },
        { paneKey: 'b:1', state: 'working', stateStartedAt: 20 },
      ],
      omittedHostIds: [],
    };
    const focused: string[] = [];
    const a: OrcaAdapter = {
      health: async () => ({ orcaRunning: true, version: '1.4.0' }),
      snapshot: async () => snap,
      focus: async (p) => (focused.push(p.paneKey), { ok: true }),
    };
    return { snap, a, focused };
  }
  const set = (snap: Snapshot, paneKey: string, s: Partial<Snapshot['statuses'][number]>) => {
    snap.statuses = snap.statuses.map((x) => (x.paneKey === paneKey ? { ...x, ...s } : x));
  };

  it('completions found when the deck first sees Orca count as read', async () => {
    const { a, snap } = world();
    set(snap, 'a:1', { state: 'done', outcome: 'success', stateStartedAt: 5 });
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    expect(d.overview()).toMatchObject({ attentionTier: 3, finished: 0 });
  });

  it('walks tier 2 earliest first, reads each pane it shows, then falls back to recent panes', async () => {
    const { a, snap, focused } = world();
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    set(snap, 'b:1', { state: 'done', outcome: 'success', stateStartedAt: 30 });
    await d.refresh([], { force: true });
    await new Promise((r) => setTimeout(r, 5)); // a:1 is seen finishing later
    set(snap, 'a:1', { state: 'done', outcome: 'success', stateStartedAt: 40 });
    await d.refresh([], { force: true });
    expect(d.overview()).toMatchObject({ attentionTier: 2, finished: 2, finishedOffDeck: 2 });
    await d.pressAttention();
    await d.refresh([], { force: true });
    expect(d.overview()).toMatchObject({ attentionTier: 2, finished: 1 });
    await d.pressAttention();
    await d.refresh([], { force: true });
    expect(d.overview()).toMatchObject({ attentionTier: 3, finished: 0 });
    expect(focused).toEqual(['b:1', 'a:1']);
  });

  it('tier 3 walks every live pane by activity, plain terminals included', async () => {
    const { a, focused } = world();
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    for (let i = 0; i < 4; i++) await d.pressAttention();
    expect(focused).toEqual(['t:1', 'b:1', 'a:1', 't:1']);
  });

  it('tier 3 keeps its order while a pane keeps printing: two panes alternate', async () => {
    const { a, snap, focused } = world();
    snap.panes = [pane('a:1', { lastOutputAt: 100 }), pane('b:1', { lastOutputAt: 50 })];
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    for (let i = 1; i <= 3; i++) {
      await d.pressAttention();
      // a:1 prints between presses and stays the most recent pane.
      snap.panes = [
        pane('a:1', { lastOutputAt: 100 + i * 100 }),
        pane('b:1', { lastOutputAt: 50 }),
      ];
      await d.refresh([], { force: true });
    }
    expect(focused).toEqual(['a:1', 'b:1', 'a:1']);
  });

  it('tier 3 walks the order of its first press although another pane becomes the most recent', async () => {
    const { a, snap, focused } = world();
    const at = (c: number) => [
      pane('a:1', { lastOutputAt: 300 }),
      pane('b:1', { lastOutputAt: 200 }),
      pane('c:1', { lastOutputAt: c }),
    ];
    snap.panes = at(100);
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    await d.pressAttention();
    snap.panes = at(400); // c:1 starts printing
    await d.refresh([], { force: true });
    await d.pressAttention();
    snap.panes = at(500);
    await d.refresh([], { force: true });
    await d.pressAttention();
    expect(focused).toEqual(['a:1', 'b:1', 'c:1']);
  });

  it('tier 3 skips a pane that has gone, and starts a new walk after 10 s without a press', async () => {
    const { a, snap, focused } = world();
    snap.panes = [
      pane('a:1', { lastOutputAt: 300 }),
      pane('b:1', { lastOutputAt: 200 }),
      pane('c:1', { lastOutputAt: 100 }),
    ];
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const d = new DeckController(a, new MappingStore());
      await d.refresh([], { force: true });
      await d.pressAttention(); // a:1
      snap.panes = snap.panes.filter((p) => p.paneKey !== 'b:1');
      await d.refresh([], { force: true });
      await d.pressAttention(); // b:1 is gone: c:1
      now += 11_000;
      snap.panes = [pane('c:1', { lastOutputAt: 900 }), pane('a:1', { lastOutputAt: 300 })];
      await d.refresh([], { force: true });
      await d.pressAttention(); // a new walk from the most recent: c:1
      await d.pressAttention();
      expect(focused).toEqual(['a:1', 'c:1', 'c:1', 'a:1']);
    } finally {
      clock.mockRestore();
    }
  });

  it('tier 2 is ordered by when the deck saw each pane finish', async () => {
    const { a, snap, focused } = world();
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const d = new DeckController(a, new MappingStore());
      await d.refresh([], { force: true });
      // a:1 finishes first, but reports a later stateStartedAt (another host's clock).
      set(snap, 'a:1', { state: 'done', outcome: 'success', stateStartedAt: 9_000_000 });
      await d.refresh([], { force: true });
      now += 1000;
      set(snap, 'b:1', { state: 'done', outcome: 'success', stateStartedAt: 5 });
      await d.refresh([], { force: true });
      await d.pressAttention();
      expect(focused).toEqual(['a:1']);
    } finally {
      clock.mockRestore();
    }
  });

  it('a new event at the top of a tier starts the walk again', async () => {
    const { a, snap, focused } = world();
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    set(snap, 'a:1', { state: 'waiting', toolName: 'Bash', stateStartedAt: 100 });
    set(snap, 'b:1', { state: 'waiting', toolName: 'Bash', stateStartedAt: 200 });
    await d.refresh([], { force: true });
    await d.pressAttention(); // a:1, waiting longest
    set(snap, 'b:1', { state: 'error' as never, stateStartedAt: 300 });
    snap.panes = snap.panes.map((p) => (p.paneKey === 'b:1' ? { ...p, exitCause: 'crash' } : p));
    snap.statuses = snap.statuses.filter((s) => s.paneKey !== 'b:1');
    await d.refresh([], { force: true });
    await d.pressAttention(); // the crash comes first and the walk restarts on it
    await d.pressAttention();
    expect(focused).toEqual(['a:1', 'b:1', 'a:1']);
  });

  it('an error comes before a permission prompt on the Attention key only', async () => {
    const { a, snap, focused } = world();
    set(snap, 'a:1', { state: 'waiting', toolName: 'Bash', stateStartedAt: 1 });
    snap.panes = snap.panes.map((p) => (p.paneKey === 'b:1' ? { ...p, exitCause: 'crash' } : p));
    snap.statuses = snap.statuses.filter((s) => s.paneKey !== 'b:1');
    const d = new DeckController(a, new MappingStore());
    await d.refresh([], { force: true });
    expect(d.overview()).toMatchObject({ urgent: 2, topState: 'needs_input', attentionTier: 1 });
    await d.pressAttention();
    expect(focused).toEqual(['b:1']);
  });
});

describe('pane list in Orca sidebar order', () => {
  it('listPanes follows the sidebar rank; a pane without one comes last in Orca order', async () => {
    const panes = [
      pane('c:1', { repo: 'b', sidebarRank: [0, 1, 1, -5, 0, 0] }),
      pane('x:1', { repo: 'z' }),
      pane('a:1', { repo: 'a', sidebarRank: [0, 0, 1, 0, 1, 0] }),
      pane('d:1', { repo: 'b', sidebarRank: [0, 1, 0, 0, 2, 0] }),
      pane('b:2', { repo: 'b', sidebarRank: [0, 1, 1, -5, 0, 1] }),
      pane('r:1', {
        repo: 'a',
        hostId: 'ssh:box',
        hostName: 'box',
        sidebarRank: [1, 0, 1, 0, 3, 0],
      }),
    ];
    const d = new DeckController(
      fake({ panes, statuses: [], omittedHostIds: [] }).a,
      new MappingStore(),
    );
    await d.refresh([]);
    expect(d.listPanes().map((p) => p.paneKey)).toEqual(['a:1', 'd:1', 'c:1', 'b:2', 'r:1', 'x:1']);
  });

  it('the panel puts the focused pane on top and the rest of its group right after it', async () => {
    const panes = [
      pane('a:1', { repo: 'a', branch: 'main', sidebarRank: [0, 0, 1, 0, 0, 0] }),
      pane('b:1', { repo: 'b', branch: 'main', sidebarRank: [0, 1, 1, 0, 1, 0] }),
      pane('b:2', { repo: 'b', branch: 'main', sidebarRank: [0, 1, 1, 0, 1, 1] }),
    ];
    const { a } = fake({ panes, statuses: [], omittedHostIds: [] });
    a.health = async () => ({ orcaRunning: true, version: '1.4.0', fast: true });
    a.focusedPaneKey = async () => 'b:2';
    const d = new DeckController(a, new MappingStore());
    await d.refresh([]);
    expect(d.panelPanes(() => null).map((p) => p.paneKey)).toEqual(['b:2', 'a:1', 'b:1']);
  });
});

describe('remote tmux hint on a key', () => {
  const R = 'ssh:r';
  const out = Date.now() - 500;
  const snap = (): Snapshot => ({
    panes: [
      pane('r:1', { hostId: R, title: 'tmux', agentType: null, lastOutputAt: out }),
      pane('r:2', { hostId: R, title: 'tmux', agentType: null, lastOutputAt: out }),
      pane('r:3', { hostId: R }),
      pane('l:1', { title: 'tmux', agentType: null, lastOutputAt: out }),
      pane('l:2'),
    ],
    statuses: [],
    omittedHostIds: [],
  });

  it('is given for a silent tmux pane on a key, and for no other key', async () => {
    const d = new DeckController(fake(snap()).a, new MappingStore(new MemoryStorage()));
    await d.refresh(['s1', 's2', 's3', 's4']);
    d.configure('s1', { paneKey: 'r:1', hostId: R });
    d.configure('s3', { paneKey: 'r:3', hostId: R });
    d.configure('s4', { paneKey: 'l:1', hostId: 'local' });
    await d.refresh(['s1', 's2', 's3', 's4'], { force: true });
    const hint = d.tmuxHintFor('s1');
    expect(hint).toContain('update-environment');
    expect(hint).toContain('outside Orca');
    expect(d.tmuxHintFor('s2')).toBeNull(); // empty key
    expect(d.tmuxHintFor('s3')).toBeNull(); // the sibling with state
    expect(d.tmuxHintFor('s4')).toBeNull(); // this machine, local tmux not checked
    // Local tmux checked and fine: a silent local tmux pane (an ssh hop) is hinted, with the ssh text.
    expect(d.tmuxHintFor('s4', true)).toContain('over ssh');
    expect(d.silentTmuxHosts(true).map((h) => h.name)).toContain('this machine');
  });

  it('is not given for a pane of a down host or while Orca is down', async () => {
    const s = snap();
    s.omittedHostIds = [R];
    const d = new DeckController(fake(s).a, new MappingStore(new MemoryStorage()));
    await d.refresh(['s1']);
    d.configure('s1', { paneKey: 'r:1', hostId: R });
    await d.refresh(['s1'], { force: true });
    expect(d.tmuxHintFor('s1')).toBeNull();
  });
});
