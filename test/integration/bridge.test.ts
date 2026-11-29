import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeckController, MappingStore } from '../../packages/core/src/index.ts';
import { CliAdapter, type Exec } from '../../packages/adapter-cli/src/index.ts';
import {
  BridgeServer,
  BridgeStatusFeed,
  BridgedAdapter,
  WorkspaceOpener,
} from '../../packages/adapter-bridge/src/index.ts';
import { showBotChat } from '../../packages/adapter-runtime/src/bot-chat.ts';
import {
  BridgeSimulator,
  addPane,
  advance,
  hostList,
  newState,
  setAgent,
  status,
  terminalList,
  worktreePs,
  type SimState,
} from '../../packages/fake-orca/src/index.ts';

let dir: string;
let discoveryPath: string;
let server: BridgeServer;
let feed: BridgeStatusFeed;
let a: BridgeSimulator;
let s: SimState;
/** The CLI answers from this state; tests can freeze it to model polling lag. */
let polled: SimState;
let cliCalls = 0;

const execFor =
  (get: () => SimState): Exec =>
  async (args) => {
    cliCalls++;
    const st = get();
    const [x, y] = args;
    if (x === 'terminal' && y === 'list') return JSON.stringify(terminalList(st));
    if (x === 'worktree' && y === 'ps') return JSON.stringify(worktreePs(st));
    if (x === 'host' && y === 'list') return JSON.stringify(hostList(st));
    if (x === 'status') return JSON.stringify(status(st));
    throw new Error(`unsupported ${args.join(' ')}`);
  };

// Conditions are waited for, never slept past: a loaded machine only makes them take longer.
const until = async (fn: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};

const KEY_A = 'tab-1:leaf-a';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bridge-int-'));
  discoveryPath = join(dir, 'bridge.json');
  server = new BridgeServer({ discoveryPath, ports: [0] });
  feed = new BridgeStatusFeed(server);
  await server.start();
  a = new BridgeSimulator(discoveryPath);
  s = newState();
  addPane(s, 'a');
  addPane(s, 'b');
  addPane(s, 'p', { agent: 'pi', title: 'Pi' });
  polled = s;
  cliCalls = 0;
});
afterEach(async () => {
  a.close();
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

const adapter = () => new BridgedAdapter(new CliAdapter(execFor(() => polled)), feed);
const stateOf = async (k: string) =>
  (await adapter().snapshot()).statuses.find((x) => x.paneKey === k)?.state;

describe('bridge status over the real server', () => {
  it('delivers a pushed status faster than the CLI poll would, within 500 ms', async () => {
    await a.connect();
    polled = structuredClone(s); // CLI still shows the old world
    advance(s, 1000);
    setAgent(s, 'a', 'working');
    const t0 = Date.now();
    a.sendStatus(s, 'a');
    await until(() => feed.status(KEY_A)?.state === 'working');
    expect(Date.now() - t0).toBeLessThan(500);
    expect(await stateOf(KEY_A)).toBe('working');
  });

  it('matches the CLI-only result after every step of a scenario', async () => {
    await a.connect();
    const steps: Array<[string, 'working' | 'waiting' | 'done']> = [
      ['a', 'working'],
      ['b', 'working'],
      ['b', 'waiting'],
      ['a', 'done'],
      ['b', 'done'],
    ];
    for (const [k, st] of steps) {
      advance(s, 700);
      setAgent(s, k, st);
      a.sendStatus(s, k);
      await until(() => feed.status(`tab-1:leaf-${k}`)?.stateStartedAt === s.now);
      polled = s;
      const viaBridge = await adapter().snapshot();
      const viaCli = await new CliAdapter(execFor(() => s)).snapshot();
      const norm = (x: typeof viaCli) =>
        Object.fromEntries(x.statuses.map((e) => [e.paneKey, e.state]));
      expect(norm(viaBridge)).toEqual(norm(viaCli));
    }
  });

  it('gives Pi a status the CLI poll does not have', async () => {
    await a.connect();
    advance(s, 500);
    // Pi is absent from worktree ps agents[] in real Orca; model that by not setting an agent in the CLI view
    a.send({
      v: 1,
      type: 'agentStatus',
      paneKey: 'tab-1:leaf-p',
      workspaceId: 'ws1',
      state: 'waiting',
      outcome: null,
      stateStartedAt: s.now,
      receivedAt: s.now,
    });
    await until(() => feed.status('tab-1:leaf-p') !== undefined);
    expect(await stateOf('tab-1:leaf-p')).toBe('waiting');
  });

  it('never lets an older push overwrite a newer polled state', async () => {
    await a.connect();
    advance(s, 1000);
    setAgent(s, 'a', 'working');
    a.sendStatus(s, 'a');
    await until(() => feed.status(KEY_A)?.state === 'working');
    advance(s, 1000);
    setAgent(s, 'a', 'done'); // only the CLI knows this yet
    polled = s;
    expect(await stateOf(KEY_A)).toBe('done');
  });

  it('ignores a replayed older message after a newer one (reconnect replay)', async () => {
    await a.connect();
    advance(s, 1000);
    setAgent(s, 'a', 'working');
    a.sendStatus(s, 'a');
    const older = structuredClone(s);
    advance(s, 1000);
    setAgent(s, 'a', 'done');
    a.sendStatus(s, 'a');
    await until(() => feed.status(KEY_A)?.state === 'done');
    a.sendStatus(older, 'a');
    // Frames on one socket arrive in order: once a later frame for another pane is in, the
    // replayed older one has been handled too.
    advance(s, 1000);
    setAgent(s, 'b', 'working');
    a.sendStatus(s, 'b');
    await until(() => feed.status('tab-1:leaf-b')?.state === 'working');
    expect(feed.status(KEY_A)?.state).toBe('done');
  });

  it('drops the status of a pane that no longer exists', async () => {
    await a.connect();
    advance(s, 100);
    setAgent(s, 'b', 'working');
    a.sendStatus(s, 'b');
    await until(() => feed.status('tab-1:leaf-b') !== undefined);
    s.panes = s.panes.filter((p) => p.leafId !== 'leaf-b');
    polled = s;
    const snap = await adapter().snapshot();
    expect(snap.statuses.find((x) => x.paneKey === 'tab-1:leaf-b')).toBeUndefined();
  });

  it('ignores unknown states instead of breaking the feed', async () => {
    await a.connect();
    a.send({
      v: 1,
      type: 'agentStatus',
      paneKey: KEY_A,
      workspaceId: 'w',
      state: 'exploding',
      stateStartedAt: 5,
      receivedAt: 5,
    });
    advance(s, 10);
    setAgent(s, 'a', 'working');
    a.sendStatus(s, 'a');
    await until(() => feed.status(KEY_A)?.state === 'working');
  });
});

describe('connection lifecycle', () => {
  it('is degraded before A ever connected, live after, and stays live while A sleeps', async () => {
    const d = new DeckController(adapter(), new MappingStore());
    await d.refresh([]);
    expect(d.overview().mode).toBe('degraded');
    await a.connect();
    await until(() => feed.connected);
    // A refresh with slots is not throttled like the info refresh, so it looks right away.
    await d.refresh(['k1']);
    expect(d.overview().mode).toBe('live');
    a.drop(); // worker idled out
    await until(() => !feed.connected);
    await d.refresh(['k1']);
    expect(d.overview().mode).toBe('live');
  }, 30_000);

  it('keeps the last pushed state while A is asleep and takes the replay on wake', async () => {
    await a.connect();
    advance(s, 1000);
    setAgent(s, 'a', 'waiting');
    a.sendStatus(s, 'a');
    await until(() => feed.status(KEY_A)?.state === 'waiting');
    a.drop();
    await until(() => !feed.connected);
    expect(feed.hasBridge).toBe(true);
    expect(feed.status(KEY_A)?.state).toBe('waiting');
    // CLI view is stale (still no agent state) but the pushed state stays
    polled = newState();
    addPane(polled, 'a');
    expect(await stateOf(KEY_A)).toBe('waiting');
    // wake: new connection replays the current world
    advance(s, 3000);
    setAgent(s, 'a', 'done');
    await a.connect();
    a.replay(s);
    await until(() => feed.status(KEY_A)?.state === 'done');
  });

  it('rejects a wrong token and an unsupported protocol version without affecting the feed', async () => {
    const bad = new BridgeSimulator(discoveryPath);
    await expect(bad.connect({ token: 'nope' })).rejects.toThrow();
    const old = new BridgeSimulator(discoveryPath);
    await expect(old.connect({ v: 9 })).rejects.toThrow();
    expect(feed.hasBridge).toBe(false);
    expect(server.connection).toBeNull();
  });

  it('notifies listeners on every status change so keys can refresh at once', async () => {
    let n = 0;
    feed.onChange(() => n++);
    await a.connect();
    const afterHello = n;
    advance(s, 10);
    setAgent(s, 'a', 'working');
    a.sendStatus(s, 'a');
    await until(() => n > afterHello);
  });

  it('does not need the CLI for status once connected (CLI calls only list panes)', async () => {
    await a.connect();
    advance(s, 10);
    setAgent(s, 'a', 'working');
    a.sendStatus(s, 'a');
    await until(() => feed.status(KEY_A) !== undefined);
    cliCalls = 0;
    expect(feed.status(KEY_A)?.state).toBe('working'); // reading the feed spawns nothing
    expect(cliCalls).toBe(0);
  });
});

describe('a Bot key press asks A to show the Bot workspace (bridge minor 6, over the real socket)', () => {
  const BOT = {
    bots: [{ id: 'b1', name: 'Orca Bots', chatSessionId: 'sess-1', folderWorkspaceId: 'fw-1' }],
  };
  const OPEN = {
    tabs: [{ type: 'agent-session', id: 'x', sessionId: 'sess-1', title: 'Home' }],
  };
  /** A runtime that answers from fixed results and records every call. */
  const runtime = (results: Record<string, unknown>) => {
    const calls: { method: string; params: unknown }[] = [];
    return {
      calls,
      client: {
        call: async (method: string, params: Record<string, unknown> = {}) => {
          calls.push({ method, params });
          const r = results[method];
          if (r instanceof Error) throw r;
          return r ?? {};
        },
      },
    };
  };
  /** What A (the simulator) got besides the handshake, and a way to answer the one openWorkspace. */
  const asked = () => a.received.find((m) => m['type'] === 'openWorkspace');
  const answer = (r: object) => {
    const m = asked();
    if (!m) throw new Error('no openWorkspace arrived');
    a.send({ v: 1, type: 'openWorkspaceResult', requestId: m['requestId'], ...r });
  };

  it('A of minor 6: openWorkspace(folder:<id>) crosses the socket, and the ok answer lets the tab be selected', async () => {
    await a.connect({ minor: 6 });
    const opener = new WorkspaceOpener(server);
    const r = runtime({ 'bots.list': BOT, 'session.tabs.list': OPEN });
    const press = showBotChat(r.client, 'Orca Bots', (id) => opener.open(id));
    await until(() => asked() !== undefined);
    const m = asked()!;
    expect(m).toEqual({
      v: 1,
      type: 'openWorkspace',
      requestId: expect.stringMatching(/^[0-9a-f]{16}$/),
      workspaceId: 'folder:fw-1',
    });
    expect(r.calls.map((c) => c.method)).toEqual(['bots.list', 'session.tabs.list']); // not yet
    answer({ ok: true });
    expect(await press).toBe('switched');
    expect(r.calls.map((c) => c.method)).toEqual([
      'bots.list',
      'session.tabs.list',
      'session.tabs.activate',
    ]);
    expect(r.calls[2]!.params).toEqual({
      worktree: 'id:folder:fw-1',
      tabId: 'agent-session:sess-1',
      navigation: 'host',
    });
  });

  it('A answers refused: open-failed, and the tab is not selected', async () => {
    await a.connect({ minor: 6 });
    const opener = new WorkspaceOpener(server);
    const r = runtime({ 'bots.list': BOT, 'session.tabs.list': OPEN });
    const press = showBotChat(r.client, 'Orca Bots', (id) => opener.open(id));
    await until(() => asked() !== undefined);
    answer({ ok: false, reason: 'refused' });
    expect(await press).toBe('open-failed');
    expect(r.calls.map((c) => c.method)).toEqual(['bots.list', 'session.tabs.list']);
  });

  it('A of minor 5: never asked, a-outdated', async () => {
    await a.connect({ minor: 5 });
    const opener = new WorkspaceOpener(server);
    const r = runtime({ 'bots.list': BOT, 'session.tabs.list': OPEN });
    expect(await showBotChat(r.client, 'Orca Bots', (id) => opener.open(id))).toBe('a-outdated');
    expect(asked()).toBeUndefined();
    expect(r.calls.map((c) => c.method)).toEqual(['bots.list', 'session.tabs.list']);
  });

  it('no A connected: a-unavailable', async () => {
    const opener = new WorkspaceOpener(server, 100);
    const r = runtime({ 'bots.list': BOT, 'session.tabs.list': OPEN });
    expect(await showBotChat(r.client, 'Orca Bots', (id) => opener.open(id))).toBe('a-unavailable');
    expect(r.calls.map((c) => c.method)).toEqual(['bots.list', 'session.tabs.list']);
  });

  it('A connected but silent: a-timeout after the wait', async () => {
    await a.connect({ minor: 6 });
    const opener = new WorkspaceOpener(server, 150);
    const r = runtime({ 'bots.list': BOT, 'session.tabs.list': OPEN });
    const t0 = Date.now();
    expect(await showBotChat(r.client, 'Orca Bots', (id) => opener.open(id))).toBe('a-timeout');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100);
    expect(r.calls.map((c) => c.method)).toEqual(['bots.list', 'session.tabs.list']);
  });

  it('A goes away while asked: a-unavailable, the tab is not selected', async () => {
    await a.connect({ minor: 6 });
    const opener = new WorkspaceOpener(server);
    const r = runtime({ 'bots.list': BOT, 'session.tabs.list': OPEN });
    const press = showBotChat(r.client, 'Orca Bots', (id) => opener.open(id));
    await until(() => asked() !== undefined);
    a.close();
    expect(await press).toBe('a-unavailable');
    expect(r.calls.map((c) => c.method)).toEqual(['bots.list', 'session.tabs.list']);
  });

  it('the workspace is shown first, then the tab selected: an activate failure after ok is activate-failed', async () => {
    await a.connect({ minor: 6 });
    const opener = new WorkspaceOpener(server);
    const r = runtime({
      'bots.list': BOT,
      'session.tabs.list': OPEN,
      'session.tabs.activate': new Error('tab_not_found'),
    });
    const press = showBotChat(r.client, 'Orca Bots', (id) => opener.open(id));
    await until(() => asked() !== undefined);
    answer({ ok: true });
    expect(await press).toBe('activate-failed');
    expect(r.calls.map((c) => c.method)).toEqual([
      'bots.list',
      'session.tabs.list',
      'session.tabs.activate',
    ]);
  });
});
