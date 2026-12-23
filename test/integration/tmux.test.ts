import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testSocketPath } from '../../packages/adapter-bridge/src/test-socket.ts';
import { DeckController, MappingStore } from '../../packages/core/src/index.ts';
import { CliAdapter } from '../../packages/adapter-cli/src/index.ts';
import {
  BridgeServer,
  BridgeStatusFeed,
  BridgedAdapter,
  PROTOCOL_VERSION,
} from '../../packages/adapter-bridge/src/index.ts';
import {
  BridgeSimulator,
  addPane,
  advance,
  execFor,
  newState,
  type SimState,
} from '../../packages/fake-orca/src/index.ts';

// The tmux scenarios (test/replay/tmux-*.ndjson, played against the built plugin by replay-b) on the real bridge
// server: a pane that reads tmux gets its state only from hook pushes, per pane key.
// Synthetic until the WP1 captures replace them.

let dir: string;
let server: BridgeServer;
let feed: BridgeStatusFeed;
let a: BridgeSimulator;
let s: SimState;

const until = async (fn: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tmux-int-'));
  const discoveryPath = join(dir, 'bridge.json');
  server = new BridgeServer({ discoveryPath, socketPath: testSocketPath(dir) });
  feed = new BridgeStatusFeed(server);
  await server.start();
  a = new BridgeSimulator(discoveryPath);
  s = newState();
  await a.connect();
});
afterEach(async () => {
  a.close();
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

/** A deck with the given panes pinned to slots s1..sN, reading Orca through the CLI plus the bridge feed. */
async function deck(panes: Array<{ key: string; host?: string }>) {
  const d = new DeckController(
    new BridgedAdapter(new CliAdapter(execFor(() => s)), feed),
    new MappingStore(),
  );
  const slots = panes.map((_, i) => `s${i + 1}`);
  await d.refresh(slots);
  panes.forEach((p, i) => d.configure(slots[i]!, { paneKey: p.key, hostId: p.host }));
  return { d, slots, read: async () => d.refresh(slots, { force: true }) };
}

/** A hook push as plugin A forwards it for `pane`'s key. Orca itself has no agent row for a tmux pane. */
async function push(pane: string, state: 'working' | 'done') {
  advance(s, 100);
  a.send({
    v: PROTOCOL_VERSION,
    type: 'agentStatus',
    paneKey: `tab-1:leaf-${pane}`,
    state,
    outcome: state === 'done' ? 'success' : null,
    agentType: 'claude',
    stateStartedAt: s.now,
  });
  await until(() => feed.status(`tab-1:leaf-${pane}`)?.stateStartedAt === s.now);
}

const tmuxPane = (id: string, host?: string) =>
  addPane(s, id, { agent: null, title: 'tmux', host });

it('tmux-local: reads tmux and idle, then follows the pushed states', async () => {
  tmuxPane('a');
  const { read, slots } = await deck([{ key: 'tab-1:leaf-a' }]);
  const idle = (await read()).get(slots[0]!)!;
  expect(idle.state).toBe('idle');
  expect(idle.agent).toBe('tmux');
  await push('a', 'working');
  expect((await read()).get(slots[0]!)!.state).toBe('working');
  await push('a', 'done');
  expect((await read()).get(slots[0]!)!.state).toBe('completed');
});

it('tmux-ssh-worktree: the remote pane follows its push and the local pane stays idle', async () => {
  s.hosts.push({ id: 'ssh-1', kind: 'ssh', name: 'remote', connected: true });
  tmuxPane('r', 'ssh-1');
  tmuxPane('a');
  const { read, slots } = await deck([
    { key: 'tab-1:leaf-r', host: 'ssh-1' },
    { key: 'tab-1:leaf-a' },
  ]);
  await push('r', 'working');
  let m = await read();
  expect(m.get(slots[0]!)!.state).toBe('working');
  expect(m.get(slots[1]!)!.state).toBe('idle');
  await push('r', 'done');
  m = await read();
  expect(m.get(slots[0]!)!.state).toBe('completed');
  expect(m.get(slots[1]!)!.state).toBe('idle');
});

it('tmux-paired-server: a pane of a paired server follows its push like a local one', async () => {
  s.hosts.push({ id: 'runtime:peer', kind: 'runtime', name: 'peer', connected: true });
  tmuxPane('p', 'runtime:peer');
  const { read, slots } = await deck([{ key: 'tab-1:leaf-p', host: 'runtime:peer' }]);
  await push('p', 'working');
  expect((await read()).get(slots[0]!)!.state).toBe('working');
  await push('p', 'done');
  expect((await read()).get(slots[0]!)!.state).toBe('completed');
});

it('tmux-shared-key: two sessions on one pane key, the last hook wins and the other pane stays idle', async () => {
  tmuxPane('a');
  tmuxPane('b');
  const { read, slots } = await deck([{ key: 'tab-1:leaf-a' }, { key: 'tab-1:leaf-b' }]);
  await push('a', 'working');
  let m = await read();
  expect(m.get(slots[0]!)!.state).toBe('working');
  expect(m.get(slots[1]!)!.state).toBe('idle');
  await push('a', 'done');
  m = await read();
  expect(m.get(slots[0]!)!.state).toBe('completed');
  expect(m.get(slots[1]!)!.state).toBe('idle');
});
