import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDiscovery, writeDiscovery } from './discovery.ts';
import { authMac, proofMac } from './handshake.ts';
import { isPrivateFile } from './paths.ts';
import { PROTOCOL_VERSION } from './protocol.ts';
import {
  BridgeLog,
  BridgeServer,
  DISCONNECT_LOG_GRACE_MS,
  MAX_PAYLOAD,
  MAX_PENDING,
} from './server.ts';
import { lineSplitter } from './wire.ts';
import { isWindows, testSocketPath } from './test-socket.ts';

// Plugin A is plain JS that ships inside Orca, so it is loaded by path to stay untyped: its sources, which the bundle
// orca-plugin/main.mjs is built from (scripts/build-orca-plugin.test.ts keeps the two equal).
const pluginPath = new URL('../../../orca-plugin/src/main.mjs', import.meta.url);
const plugin = (await import(pluginPath.href)) as {
  PLUGIN_VERSION: string;
  logWritten: () => Promise<void>;
  createBridge: (o: Record<string, unknown>) => {
    ensure: () => Promise<void>;
    status: () => { state: string; deck: unknown };
    stop: () => void;
    send: (m: object) => boolean;
  };
  createForwarder: (b: { send: (m: object) => boolean }) => {
    onStatus: (ev: object) => boolean;
    replay: () => number;
    size: () => number;
  };
  toAgentStatus: (ev: object, now?: number) => Record<string, unknown> | null;
  statusBarItem: (
    s: Record<string, unknown>,
  ) => { text: string; tone: string; tooltip: string; icon: string } | null;
  createPanelApi: (
    bridge: object,
    opts?: {
      onKeyPicked?: (key: number) => void;
      onHold?: (key: number) => Promise<'hidden' | 'show'>;
      deckWaitMs?: number;
      log?: (m: string) => void;
    },
  ) => {
    get: () => Promise<Record<string, unknown>>;
    select: (on: boolean) => { ok: true };
    theme: (input: { keyTheme?: unknown }) => { ok: boolean; reason?: string };
    view: (on: boolean) => { ok: true };
    inView: () => boolean;
    viewAge: () => number | null;
    hidden: () => void;
    panelLog: (event: unknown) => { ok: true };
    resync: () => void;
    onMessage: (msg: object) => void;
  };
  hideRightSidebar: (orca: unknown, log?: (m: string) => void) => Promise<boolean>;
  default: (orca: unknown) => Promise<void>;
};

// Wraps lstat so a test can fake what Windows reports (real symlinks need extra rights there).
vi.mock('node:fs/promises', async (orig) => {
  const actual = await orig<typeof import('node:fs/promises')>();
  return { ...actual, lstat: vi.fn(actual.lstat) };
});

let dir: string;
let discoveryPath: string;
let socketPath: string;
/** What the default server logged: a socket has no close codes, so why B closed a connection is here. */
let serverLog: string[];
let server: BridgeServer;

/** Points the plugin's default discovery path at the test dir on every platform. afterEach undoes it. */
function fakeUserDirs(): void {
  vi.stubEnv('HOME', dir);
  vi.stubEnv('APPDATA', join(dir, 'AppData', 'Roaming'));
}

// Fresh copies of plugin A loaded by a test: afterEach waits for their log writes before it restores HOME.
const loadedA: (typeof plugin)[] = [];
async function freshA(tag: string): Promise<typeof plugin> {
  const a = (await import(`${pluginPath.href}?${tag}=${Math.random()}`)) as typeof plugin;
  loadedA.push(a);
  return a;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bridge-'));
  // Where B puts them under a home of `dir` (fakeUserDirs), so plugin A's own default finds the same files.
  await mkdir(join(dir, '.orca-deck'), { recursive: true, mode: 0o700 });
  discoveryPath = join(dir, '.orca-deck', 'bridge.json');
  socketPath = testSocketPath(join(dir, '.orca-deck'));
  serverLog = [];
  server = new BridgeServer({
    discoveryPath,
    socketPath,
    log: (m) => serverLog.push(m),
    deck: () => ({ connected: true, devices: [{ model: 'Mobile', keys: 15 }] }),
  });
});
afterEach(async () => {
  await server.stop();
  // Plugin A logs under the home it was activated with: let those writes land before the temp home goes.
  await Promise.all(loadedA.splice(0).map((a) => a.logWritten()));
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/**
 * Where a newer B listens while the old one still runs: the same socket file on macOS and Linux (it takes the file
 * over), its own pipe on Windows, where the name stays busy until the old B lets go (see the pipe takeover test).
 */
const takeoverPath = () => (isWindows ? testSocketPath(dir) : socketPath);

const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

const hello = (extra: object = {}) =>
  JSON.stringify({
    v: PROTOCOL_VERSION,
    type: 'hello',
    orcaVersion: '1.4.245',
    pluginVersion: '0.1.0',
    ...extra,
  });
const NA = 'a'.repeat(32);
const authMsg = (nonce: string, m: string) =>
  JSON.stringify({ v: PROTOCOL_VERSION, type: 'auth', nonce, mac: m });

/** Why B closed the last connection it closed (its log line), '' while none. */
const lastClose = () =>
  serverLog
    .filter((l) => l.startsWith('bridge connection closed: '))
    .at(-1)
    ?.slice('bridge connection closed: '.length) ?? '';

/** What plugin A does: answer the challenge, check nothing, then say hello. */
async function login(c: ReturnType<typeof rawClient>, token: string, extra: object = {}) {
  await until(() => c.nonce() !== '');
  c.ws.send(authMsg(NA, authMac(token, c.nonce(), NA)));
  await until(() => c.messages.length > 0 || c.closed());
  if (!c.closed()) c.ws.send(hello(extra));
}

/** A raw client on B's socket: one JSON message per line, like A. */
function rawClient(path: string) {
  const sock = connect(path);
  const messages: unknown[] = [];
  let closed = false;
  let challenge = '';
  sock.on(
    'data',
    lineSplitter(
      (line) => {
        const m = JSON.parse(line);
        if (m.type === 'challenge') challenge = m.nonce;
        else messages.push(m);
      },
      () => sock.destroy(),
    ),
  );
  sock.on('close', () => (closed = true));
  sock.on('error', () => {});
  return {
    ws: { send: (text: string) => sock.write(`${text}\n`), close: () => sock.end() },
    messages,
    nonce: () => challenge,
    closed: () => closed,
    open: () => new Promise((r) => sock.once('connect', r)),
  };
}

/** A peer of our own on the bridge socket, named in the discovery file like B would. */
async function fakeB(onSocket: (sock: Socket) => void, token = 't'): Promise<Server> {
  const srv = createServer(onSocket);
  await new Promise<void>((r) => srv.listen(socketPath, r));
  await writeFile(
    discoveryPath,
    JSON.stringify({ v: PROTOCOL_VERSION, socket: socketPath, token, pid: 1 }),
    { mode: 0o600 },
  );
  return srv;
}

describe('discovery file', () => {
  it('is written with mode 0600 and holds port, token and pid', async () => {
    const d = await server.start();
    expect(await readDiscovery(discoveryPath)).toEqual(d);
    expect(d.pid).toBe(process.pid);
    expect(d.token).toHaveLength(64);
    if (process.platform !== 'win32') {
      expect((await stat(discoveryPath)).mode & 0o777).toBe(0o600);
    }
  });

  it('is removed on stop and the token rotates on every start', async () => {
    const first = await server.start();
    await server.stop();
    await expect(readFile(discoveryPath)).rejects.toThrow();
    const second = new BridgeServer({ discoveryPath, socketPath });
    const d = await second.start();
    await second.stop();
    expect(d.token).not.toBe(first.token);
  });

  it('leaves a discovery file a newer B took over', async () => {
    await server.start();
    const newer = new BridgeServer({ discoveryPath, socketPath: takeoverPath() });
    await newer.start();
    await server.stop();
    expect((await readFile(discoveryPath, 'utf8')).length).toBeGreaterThan(0);
    await newer.stop();
    await expect(readFile(discoveryPath)).rejects.toThrow();
  });

  it('listens on a 0600 socket next to the discovery file and names it there', async () => {
    const d = await server.start();
    expect(d.socket).toBe(socketPath);
    expect(serverLog).toContain(`bridge listening on ${socketPath}`);
    // A pipe has no file, mode or folder.
    if (isWindows) return;
    const st = await lstat(socketPath);
    expect(st.isSocket()).toBe(true);
    expect(st.mode & 0o777).toBe(0o600);
  });

  // A pipe leaves no file behind when its B crashes.
  it.skipIf(isWindows)('replaces a stale socket file a crashed B left behind', async () => {
    const crashed = createServer(() => {});
    await new Promise<void>((r) => crashed.listen(socketPath, r));
    // Keep the file, lose the listener: what a crash leaves.
    await link(socketPath, `${socketPath}.keep`);
    await new Promise<void>((r) => crashed.close(() => r()));
    await rename(`${socketPath}.keep`, socketPath);
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await login(c, token);
    await until(() => server.connection !== null);
  });

  // A pipe name cannot be taken over while its B holds it: the Windows counterpart is the pipe takeover test below.
  it.skipIf(isWindows)(
    'a newer B takes the socket over while the old one still has A connected, and the old one leaves it alone',
    async () => {
      const { socket, token } = await server.start();
      const old = rawClient(socket);
      await old.open();
      await login(old, token);
      await until(() => server.connection !== null);
      const newer = new BridgeServer({ discoveryPath, socketPath });
      const d = await newer.start();
      const fresh = rawClient(d.socket);
      await fresh.open();
      await login(fresh, d.token);
      await until(() => newer.connection !== null);
      // The old B's connection is a separate handle: it lives on until that B stops.
      expect(old.closed()).toBe(false);
      const ours = await lstat(socketPath);
      await server.stop();
      const after = await lstat(socketPath);
      expect([after.dev, after.ino]).toEqual([ours.dev, ours.ino]);
      const third = rawClient(socketPath);
      await third.open();
      await until(() => third.nonce() !== '');
      third.ws.close();
      await newer.stop();
      await expect(lstat(socketPath)).rejects.toThrow();
    },
  );

  it.runIf(isWindows)(
    'a newer B waits for the pipe name while the old B holds it, then takes it over',
    async () => {
      const { socket, token } = await server.start();
      const old = rawClient(socket);
      await old.open();
      await login(old, token);
      await until(() => server.connection !== null);
      const newerLog: string[] = [];
      const newer = new BridgeServer({ discoveryPath, socketPath, log: (m) => newerLog.push(m) });
      const started = newer.start();
      await until(() => newerLog.some((m) => m.includes('bridge socket busy')), 3000);
      await server.stop();
      const d = await started;
      expect(d.socket).toBe(socketPath);
      const fresh = rawClient(d.socket);
      await fresh.open();
      await login(fresh, d.token);
      await until(() => newer.connection !== null);
      await newer.stop();
    },
    15_000,
  );

  it('refuses a socket path too long for the OS with a clear error', async () => {
    const { defaultSocketPath, pipeName, SOCKET_PATH_MAX } = await import('./wire.ts');
    const home = `/Users/${'a'.repeat(SOCKET_PATH_MAX)}`;
    expect(() => defaultSocketPath({ platform: 'darwin', env: {}, homedir: home })).toThrow(
      /over the 100 a socket can have/,
    );
    expect(defaultSocketPath({ platform: 'linux', env: {}, homedir: '/home/ann' })).toBe(
      '/home/ann/.orca-deck/bridge.sock',
    );
    expect(
      defaultSocketPath({ platform: 'win32', env: {}, homedir: 'C:\\U' }, () => 'Ann Smith.x'),
    ).toBe('\\\\.\\pipe\\orca-deck-Ann_Smith_x');
    expect(pipeName('')).toBe('\\\\.\\pipe\\orca-deck-user');
  });

  // Folder modes mean nothing on Windows (the profile ACL protects the data dir).
  it.skipIf(isWindows)(
    'creates the discovery dir as 0700 and fixes a looser existing one',
    async () => {
      const sub = join(dir, 'deck');
      const s1 = new BridgeServer({ discoveryPath: join(sub, 'bridge.json'), socketPath });
      await s1.start();
      expect((await stat(sub)).mode & 0o777).toBe(0o700);
      await s1.stop();
      await chmod(sub, 0o755);
      await s1.start();
      expect((await stat(sub)).mode & 0o777).toBe(0o700);
      await s1.stop();
    },
  );

  // File modes mean nothing on Windows; its counterpart is the win32 regular-file test below.
  it.skipIf(isWindows)(
    'readDiscovery refuses a symlink and a group or world readable file',
    async () => {
      const d = await server.start();
      const link = join(dir, 'link.json');
      await symlink(discoveryPath, link);
      expect(await readDiscovery(link)).toBeNull();
      const loose = join(dir, 'loose.json');
      await writeFile(loose, JSON.stringify(d), { mode: 0o644 });
      await chmod(loose, 0o644);
      expect(await readDiscovery(loose)).toBeNull();
      expect(await isPrivateFile(loose)).toBe(false);
      expect(await isPrivateFile(discoveryPath)).toBe(true);
    },
  );

  it('on win32 only the regular-file check applies, so a symlink is still refused', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const faked = (isFile: boolean) =>
        vi
          .mocked(lstat)
          .mockResolvedValueOnce({ isFile: () => isFile, uid: -1, mode: 0o644 } as Stats);
      faked(false);
      expect(await isPrivateFile(join(dir, 'link.json'))).toBe(false);
      // no uid or mode bits on Windows: a regular file passes whatever they say
      faked(true);
      expect(await isPrivateFile(join(dir, 'file.json'))).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  // Symlinks need extra rights on Windows.
  it.skipIf(isWindows)(
    'writeDiscovery replaces a symlink at the target instead of following it',
    async () => {
      const d = await server.start();
      const victim = join(dir, 'victim.txt');
      await writeFile(victim, 'keep');
      const target = join(dir, 'planted.json');
      await symlink(victim, target);
      await writeDiscovery(target, d);
      expect(await readFile(victim, 'utf8')).toBe('keep');
      expect((await lstat(target)).isFile()).toBe(true);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
    },
  );

  // File modes mean nothing on Windows.
  it.skipIf(isWindows)(
    'plugin A will not use a discovery file that is world readable',
    async () => {
      await server.start();
      await chmod(discoveryPath, 0o644);
      const a = plugin.createBridge({ orcaVersion: 'x', discoveryPath, retryMs: 60_000 });
      await a.ensure();
      expect(a.status().state).toBe('b-not-running');
      a.stop();
    },
  );

  it('plugin A moves to a newer B that took over the discovery file, though the old B still lives', async () => {
    await server.start();
    const first = vi.fn();
    server.on('hello', first);
    const a = plugin.createBridge({
      orcaVersion: 'x',
      discoveryPath,
      retryMs: 20,
      followMs: 20,
    });
    await a.ensure();
    await until(() => first.mock.calls.length === 1);
    const newer = new BridgeServer({ discoveryPath, socketPath: takeoverPath() });
    const second = vi.fn();
    newer.on('hello', second);
    await newer.start();
    await until(() => second.mock.calls.length === 1, 3000);
    a.stop();
    await newer.stop();
  });

  it('plugin A finds a new B within seconds after the old one is gone for a while (Elgato quit, OpenDeck started)', async () => {
    await server.start();
    const first = vi.fn();
    server.on('hello', first);
    const a = plugin.createBridge({
      orcaVersion: 'x',
      discoveryPath,
      retryMs: 20,
      maxRetryMs: 60_000,
      pollMs: 50,
    });
    await a.ensure();
    await until(() => first.mock.calls.length === 1);
    await server.stop();
    await rm(discoveryPath, { force: true });
    await until(() => a.status().state === 'b-not-running');
    // Long enough for the backoff to have grown past pollMs several times over.
    await new Promise((r) => setTimeout(r, 600));
    const newer = new BridgeServer({ discoveryPath, socketPath });
    const second = vi.fn();
    newer.on('hello', second);
    await newer.start();
    await until(() => second.mock.calls.length === 1, 500);
    a.stop();
    await newer.stop();
    server = new BridgeServer({ discoveryPath, socketPath });
  });

  it('readDiscovery returns null for a missing or garbled file', async () => {
    expect(await readDiscovery(join(dir, 'nope.json'))).toBeNull();
  });
});

describe('server handshake', () => {
  it('acks a valid hello with the deck state and reports the connection', async () => {
    const { socket, token } = await server.start();
    const onHello = vi.fn();
    server.on('hello', onHello);
    const c = rawClient(socket);
    await c.open();
    await login(c, token);
    await until(() => c.messages.length > 1);
    expect(c.messages[1]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'helloAck',
      deck: { connected: true, devices: [{ model: 'Mobile', keys: 15 }] },
    });
    const info = { orcaVersion: '1.4.245', pluginVersion: '0.1.0' };
    expect(onHello).toHaveBeenCalledWith(info);
    expect(server.connection).toEqual(info);
  });

  it('closes a hello without a proof, even one carrying the token, as unauthorized', async () => {
    const { socket, token } = await server.start();
    expect(server.outdatedPeerAt).toBeNull();
    const c = rawClient(socket);
    await c.open();
    c.ws.send(hello({ token }));
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
    expect(server.connection).toBeNull();
    expect(server.outdatedPeerAt).not.toBeNull();
  });

  it('does not call A outdated for a bridge version sent without the token', async () => {
    const { socket } = await server.start();
    const c = rawClient(socket);
    await c.open();
    c.ws.send(JSON.stringify({ v: 9, type: 'auth', nonce: NA, mac: 'f'.repeat(64) }));
    await until(() => c.closed());
    expect(server.outdatedPeerAt).toBeNull();
  });

  it('calls A outdated for another bridge version once it proved the token', async () => {
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await until(() => c.nonce() !== '');
    c.ws.send(
      JSON.stringify({ v: 9, type: 'auth', nonce: NA, mac: authMac(token, c.nonce(), NA) }),
    );
    await until(() => c.closed());
    expect(server.outdatedPeerAt).not.toBeNull();
  });

  it('silent connections cannot lock A out: a new one evicts the oldest pending one', async () => {
    const { socket, token } = await server.start();
    const squatters = Array.from({ length: MAX_PENDING }, () => rawClient(socket));
    await Promise.all(squatters.map((q) => q.open()));
    const c = rawClient(socket);
    await c.open();
    await until(() => squatters[0]!.closed());
    expect(serverLog).toContain('bridge connection closed: evicted');
    await login(c, token);
    await until(() => server.connection !== null);
    for (const q of squatters) q.ws.close();
  });

  it('compares MACs of equal and different length without accepting a prefix', async () => {
    const { socket, token } = await server.start();
    for (const bad of [(m: string) => m.slice(0, -1), (m: string) => `${m}0`, () => '']) {
      const c = rawClient(socket);
      await c.open();
      await until(() => c.nonce() !== '');
      c.ws.send(authMsg(NA, bad(authMac(token, c.nonce(), NA))));
      await until(() => c.closed());
      expect(lastClose()).toBe('unauthorized');
    }
  });

  it('refuses an A nonce that is not 32 hex characters (no splicing into the MAC input)', async () => {
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await until(() => c.nonce() !== '');
    c.ws.send(authMsg(`${NA}00`, authMac(token, c.nonce(), `${NA}00`)));
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
  });

  it('closes a client that sends a line over the size cap, before any newline', async () => {
    const { socket } = await server.start();
    const c = rawClient(socket);
    await c.open();
    c.ws.send('x'.repeat(MAX_PAYLOAD + 1));
    await until(() => c.closed());
    expect(lastClose()).toBe('line over the size cap');
    expect(server.connection).toBeNull();
  });

  it('closes a client whose first line is not JSON', async () => {
    const { socket } = await server.start();
    const c = rawClient(socket);
    await c.open();
    c.ws.send('not json');
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
  });

  it('closes a client whose first message is not hello', async () => {
    const { socket } = await server.start();
    const c = rawClient(socket);
    await c.open();
    c.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'requestDeck' }));
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
  });

  it('closes an unsupported protocol version', async () => {
    const { socket } = await server.start();
    const c = rawClient(socket);
    await c.open();
    // A 0.3.x Orca plugin speaks bridge 1.
    c.ws.send(hello({ v: 1 }));
    await until(() => c.closed());
    expect(lastClose()).toBe('unsupported protocol version');
  });

  it('ignores garbage without dropping a connected A', async () => {
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await login(c, token);
    await until(() => server.connection !== null);
    c.ws.send('not json');
    c.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'agentStatus' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(server.connection).not.toBeNull();
  });

  it('keeps last state info only while connected and a new A replaces the old one', async () => {
    const { socket, token } = await server.start();
    const onDisconnect = vi.fn();
    server.on('disconnect', onDisconnect);
    const first = rawClient(socket);
    await first.open();
    await login(first, token);
    await until(() => server.connection !== null);
    const second = rawClient(socket);
    await second.open();
    await login(second, token, { pluginVersion: '0.2.0' });
    await until(() => first.closed());
    expect(serverLog).toContain('bridge connection closed: replaced');
    expect(server.connection?.pluginVersion).toBe('0.2.0');
    // the replaced socket closing must not look like a disconnect of the live one
    expect(onDisconnect).not.toHaveBeenCalled();
    second.ws.close();
    await until(() => onDisconnect.mock.calls.length === 1);
    expect(server.connection).toBeNull();
  });

  it('forwards authenticated messages to listeners and send() reaches A', async () => {
    const { socket, token } = await server.start();
    const onMessage = vi.fn();
    server.on('message', onMessage);
    const c = rawClient(socket);
    await c.open();
    expect(server.send({ v: PROTOCOL_VERSION, type: 'keyPicked', key: 1 })).toBe(false);
    await login(c, token);
    await until(() => server.connection !== null);
    c.ws.send(
      JSON.stringify({ v: PROTOCOL_VERSION, type: 'openPanel', requestId: 'r1', panelId: 'deck' }),
    );
    await until(() => onMessage.mock.calls.length === 1);
    expect(onMessage.mock.calls[0]?.[0]).toMatchObject({
      type: 'openPanel',
      requestId: 'r1',
      panelId: 'deck',
    });
    expect(server.send({ v: PROTOCOL_VERSION, type: 'keyPicked', key: 1 })).toBe(true);
    await until(() => c.messages.length === 3);
    expect(c.messages[2]).toEqual({ v: PROTOCOL_VERSION, type: 'keyPicked', key: 1 });
  });
});

describe('challenge-response handshake', () => {
  it('proves both sides, then accepts a hello without any token', async () => {
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await until(() => c.nonce() !== '');
    c.ws.send(authMsg(NA, authMac(token, c.nonce(), NA)));
    await until(() => c.messages.length === 1);
    expect(c.messages[0]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'proof',
      mac: proofMac(token, NA, c.nonce()),
    });
    expect(server.connection).toBeNull();
    c.ws.send(hello());
    await until(() => server.connection !== null);
    await until(() => c.messages.length === 2);
    expect(c.messages[1]).toMatchObject({ type: 'helloAck' });
  });

  it('closes a wrong HMAC as unauthorized and gives no proof', async () => {
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await until(() => c.nonce() !== '');
    c.ws.send(authMsg(NA, authMac(`${token}x`, c.nonce(), NA)));
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
    expect(c.messages).toEqual([]);
  });

  it('rejects the answer recorded from an earlier connection (fresh nonce each time)', async () => {
    const { socket, token } = await server.start();
    const first = rawClient(socket);
    await first.open();
    await until(() => first.nonce() !== '');
    const recorded = authMsg(NA, authMac(token, first.nonce(), NA));
    first.ws.close();
    const second = rawClient(socket);
    await second.open();
    await until(() => second.nonce() !== '');
    expect(second.nonce()).not.toBe(first.nonce());
    second.ws.send(recorded);
    await until(() => second.closed());
    expect(lastClose()).toBe('unauthorized');
  });

  it('does not let a proven connection skip hello or send a second auth', async () => {
    const { socket, token } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await until(() => c.nonce() !== '');
    c.ws.send(authMsg(NA, authMac(token, c.nonce(), NA)));
    await until(() => c.messages.length === 1);
    c.ws.send(authMsg('b'.repeat(32), authMac(token, c.nonce(), 'b'.repeat(32))));
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
  });

  it('plugin A closes on a bad proof and never sends hello or the token to an impostor', async () => {
    const seen: string[] = [];
    const impostor = await fakeB((sock) => {
      sock.on('data', (d) => {
        seen.push(String(d));
        sock.write(
          `${JSON.stringify({ v: PROTOCOL_VERSION, type: 'proof', mac: 'f'.repeat(64) })}\n`,
        );
      });
      sock.write(
        `${JSON.stringify({ v: PROTOCOL_VERSION, type: 'challenge', nonce: 'c'.repeat(32) })}\n`,
      );
    }, 'secret-token');
    const a = plugin.createBridge({ orcaVersion: 'x', discoveryPath, retryMs: 60_000 });
    await a.ensure();
    await until(() => seen.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0] ?? '{}').type).toBe('auth');
    expect(seen.join('')).not.toContain('secret-token');
    expect(a.status().state).not.toBe('connected');
    a.stop();
    await new Promise((r) => impostor.close(r));
  });

  it('plugin A never sends the token or a hello to a server that cannot prove it knows it', async () => {
    const received: string[] = [];
    const fake = await fakeB((sock) => {
      sock.on('data', (d) => received.push(d.toString('latin1')));
      sock.write(
        `${JSON.stringify({ v: PROTOCOL_VERSION, type: 'challenge', nonce: 'c'.repeat(32) })}\n`,
      );
    }, 'secret-token');
    const a = plugin.createBridge({ orcaVersion: 'x', discoveryPath, retryMs: 60_000 });
    await a.ensure();
    await until(() => received.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    // Only the auth came in. The fake never proved itself, so no token, no hello.
    expect(received.join('')).not.toContain('secret-token');
    expect(received.join('')).not.toContain('hello');
    expect(a.send({ v: PROTOCOL_VERSION, type: 'agentStatus' })).toBe(false);
    a.stop();
    fake.close();
  });
});

describe('plugin A against a hostile peer on the bridge socket', () => {
  const connectTo = async (srv: Promise<Server>, handshakeMs = 60_000) => {
    const server = await srv;
    const logs: string[] = [];
    const a = plugin.createBridge({
      orcaVersion: 'x',
      discoveryPath,
      retryMs: 60_000,
      handshakeMs,
      log: (m: string) => logs.push(m),
    });
    await a.ensure();
    return { a, logs, server };
  };

  it('drops a peer that never starts the handshake, so it cannot hold A forever', async () => {
    let closed = false;
    const {
      a,
      logs,
      server: srv,
    } = await connectTo(
      fakeB((sock) => sock.resume().on('close', () => (closed = true))),
      100,
    );
    await until(() => closed);
    expect(logs.join('\n')).toContain('no challenge on the bridge socket');
    a.stop();
    srv.close();
  });

  it('ignores another bridge version from a peer that has not proven the token', async () => {
    const {
      a,
      logs,
      server: srv,
    } = await connectTo(
      fakeB((sock) => sock.write(`${JSON.stringify({ v: 9, type: 'challenge', nonce: 'x' })}\n`)),
    );
    await new Promise((r) => setTimeout(r, 150));
    expect(logs.join('\n')).not.toContain('update Agent Deck');
    expect((a.status() as { versionNote?: string | null }).versionNote ?? null).toBeNull();
    a.stop();
    srv.close();
  });

  it('closes on a line larger than the cap before it ends', async () => {
    let closed = false;
    const { a, server: srv } = await connectTo(
      fakeB((sock) => {
        sock.on('close', () => (closed = true));
        sock.on('error', () => {});
        sock.write('x'.repeat(256 * 1024 + 10));
      }),
    );
    await until(() => closed);
    a.stop();
    srv.close();
  });

  // Socket files only; the Windows counterpart is the foreign pipe test below.
  it.skipIf(isWindows)(
    'will not connect to a socket outside the data dir, or to a file that is not a socket',
    async () => {
      const logs: string[] = [];
      const a = plugin.createBridge({
        orcaVersion: 'x',
        discoveryPath,
        retryMs: 60_000,
        log: (m: string) => logs.push(m),
      });
      const elsewhere = await mkdtemp(join(tmpdir(), 'other-'));
      const outside = createServer(() => {});
      await new Promise<void>((r) => outside.listen(join(elsewhere, 'bridge.sock'), r));
      for (const socket of [join(elsewhere, 'bridge.sock'), discoveryPath]) {
        await writeFile(
          discoveryPath,
          JSON.stringify({ v: PROTOCOL_VERSION, socket, token: 't', pid: 1 }),
          {
            mode: 0o600,
          },
        );
        await a.ensure();
        expect(a.status().state).toBe('b-not-running');
      }
      expect(logs.join('\n')).toContain('names no socket of this user');
      a.stop();
      outside.close();
      await rm(elsewhere, { recursive: true, force: true });
    },
  );

  it.runIf(isWindows)('will not connect to a pipe that is not ours', async () => {
    const logs: string[] = [];
    const a = plugin.createBridge({
      orcaVersion: 'x',
      discoveryPath,
      retryMs: 60_000,
      log: (m: string) => logs.push(m),
    });
    const foreign = '\\\\.\\pipe\\someone-else';
    const outside = createServer(() => {});
    await new Promise<void>((r) => outside.listen(foreign, r));
    await writeFile(
      discoveryPath,
      JSON.stringify({ v: PROTOCOL_VERSION, socket: foreign, token: 't', pid: 1 }),
      { mode: 0o600 },
    );
    await a.ensure();
    expect(a.status().state).toBe('b-not-running');
    expect(logs.join('\n')).toContain('names no socket of this user');
    a.stop();
    outside.close();
  });

  it('says to update when the discovery file names a port (a 0.3.x Stream Deck plugin)', async () => {
    const logs: string[] = [];
    await writeFile(discoveryPath, JSON.stringify({ v: 1, port: 40000, token: 't', pid: 1 }), {
      mode: 0o600,
    });
    const a = plugin.createBridge({
      orcaVersion: 'x',
      discoveryPath,
      retryMs: 60_000,
      log: (m: string) => logs.push(m),
    });
    await a.ensure();
    expect(a.status()).toMatchObject({
      state: 'b-not-running',
      versionNote: `B speaks bridge 1, this plugin ${PROTOCOL_VERSION}`,
    });
    expect(logs.join('\n')).toContain('update Agent Deck for Orca');
    a.stop();
  });
});

describe('plugin A client against the real server', () => {
  it('a proven B of another bridge major (a 0.3.x Stream Deck plugin) makes A say to update', async () => {
    await server.start();
    const logs: string[] = [];
    const a = plugin.createBridge({
      orcaVersion: '1.4.245',
      discoveryPath,
      retryMs: 60_000,
      log: (m: string) => logs.push(m),
    });
    await a.ensure();
    await until(() => a.status().state === 'connected');
    // A 0.3.x B sends frames of bridge 1.
    server.send({ v: 1, type: 'keyPicked', key: 1 } as never);
    await until(() => a.status().state !== 'connected');
    const { versionNote } = a.status() as { state: string; versionNote?: string | null };
    expect(versionNote).toBe(`B speaks bridge 1, this plugin ${PROTOCOL_VERSION}`);
    expect(logs.join('\n')).toContain('B speaks bridge 1');
    expect(logs.join('\n')).toContain('update Agent Deck for Orca');
    expect(plugin.statusBarItem({ ...a.status(), deck: null })?.text).toBe('Update Agent Deck');
    a.stop();
  });

  it('reads the discovery file, says hello and gets the ack', async () => {
    await server.start();
    const onAck = vi.fn();
    const a = plugin.createBridge({ orcaVersion: '1.4.245', discoveryPath, onAck });
    await a.ensure();
    await until(() => a.status().state === 'connected');
    expect(server.connection).toEqual({
      orcaVersion: '1.4.245',
      pluginVersion: plugin.PLUGIN_VERSION,
    });
    expect(onAck).toHaveBeenCalledOnce();
    expect(a.status().deck).toEqual({ connected: true, devices: [{ model: 'Mobile', keys: 15 }] });
    a.stop();
  });

  it('reports b-not-running while B is down, then connects once B starts', async () => {
    const a = plugin.createBridge({ orcaVersion: '1.4.245', discoveryPath, retryMs: 30 });
    await a.ensure();
    expect(a.status().state).toBe('b-not-running');
    await server.start();
    await until(() => a.status().state === 'connected');
    a.stop();
  });

  it('is a no-op to ensure() while connected (one connection only)', async () => {
    await server.start();
    const a = plugin.createBridge({ orcaVersion: '1.4.245', discoveryPath });
    await a.ensure();
    await until(() => a.status().state === 'connected');
    const onHello = vi.fn();
    server.on('hello', onHello);
    await a.ensure();
    await a.ensure();
    await new Promise((r) => setTimeout(r, 50));
    expect(onHello).not.toHaveBeenCalled();
    a.stop();
  });

  it('reconnects with the new token after B restarts', async () => {
    const first = await server.start();
    const a = plugin.createBridge({ orcaVersion: '1.4.245', discoveryPath, retryMs: 30 });
    await a.ensure();
    await until(() => a.status().state === 'connected');
    await server.stop();
    await until(() => a.status().state !== 'connected');
    server = new BridgeServer({ discoveryPath, socketPath });
    const second = await server.start();
    expect(second.token).not.toBe(first.token);
    await until(() => a.status().state === 'connected');
    expect(server.connection).not.toBeNull();
    a.stop();
  });

  it('a stale token is rejected, a client that re-reads the file gets in', async () => {
    const { socket } = await server.start();
    const c = rawClient(socket);
    await c.open();
    await login(c, 'stale-token');
    await until(() => c.closed());
    expect(lastClose()).toBe('unauthorized');
    const a = plugin.createBridge({ orcaVersion: '1.4.245', discoveryPath });
    await a.ensure();
    await until(() => a.status().state === 'connected');
    a.stop();
  });

  it('sends a message larger than 64 KiB to B in one line', async () => {
    await server.start();
    const a = plugin.createBridge({ orcaVersion: '1.4.245', discoveryPath });
    await a.ensure();
    await until(() => a.status().state === 'connected');
    // Larger than one read of the socket: the splitter joins the chunks.
    const onMessage = vi.fn();
    server.on('message', onMessage);
    const big = 'x'.repeat(70_000);
    (a as unknown as { send: (m: object) => void }).send({
      v: PROTOCOL_VERSION,
      type: 'openPanel',
      requestId: big,
      panelId: 'deck',
    });
    await until(() => onMessage.mock.calls.length === 1);
    expect(onMessage.mock.calls[0]?.[0]).toMatchObject({ type: 'openPanel', requestId: big });
    a.stop();
  });
});

describe('plugin A activate() and the Show status command', () => {
  it('connects on activate and logs "Orca plugin connected" and never raises a notification', async () => {
    await server.start();
    const commands = new Map<string, () => Promise<void>>();
    const logged: string[] = [];
    const orca = {
      version: '1.4.245',
      log: (m: string) => logged.push(m),
      commands: { register: (id: string, fn: () => Promise<void>) => commands.set(id, fn) },
      events: { on: () => {} },
      notifications: {
        show: async () => {
          throw new Error('must not be called');
        },
      },
    };
    // activate() uses the default discovery path, so point HOME and APPDATA at a fake one
    fakeUserDirs();
    const { writeDiscovery } = await import('./discovery.ts');
    const { defaultDiscoveryPath } = await import('./paths.ts');
    const d = await readDiscovery(discoveryPath);
    await writeDiscovery(defaultDiscoveryPath(), d!);
    vi.resetModules();
    const fresh = await freshA('fresh');
    await fresh.default(orca);
    await commands.get('deck.status')!();
    expect(logged).toContain('status: Orca plugin connected');
    expect(commands.has('deck.status')).toBe(true);
  });

  it.each([
    [false, 'Stream Deck not connected', []],
    [true, 'Agent Deck panel', ['openPanel']],
  ])('Open panel with the deck connected=%s', async (deckUp, toast, sent) => {
    const connected = { value: deckUp };
    server = new BridgeServer({
      discoveryPath,
      socketPath,
      deck: () => ({ connected: connected.value, devices: [] }),
    });
    await server.start();
    const received: { type: string; pane?: unknown }[] = [];
    // B opens the panel in Orca and says so.
    server.on('message', (m) => {
      received.push(m);
      if (m.type === 'openPanel')
        server.send({
          v: PROTOCOL_VERSION,
          type: 'openPanelResult',
          requestId: m.requestId,
          ok: true,
        });
    });
    const commands = new Map<string, () => Promise<string | void>>();
    const panelHandlers = new Map<string, (input?: unknown) => unknown>();
    const orca = {
      version: '1.4.245',
      log: () => {},
      commands: {
        register: (id: string, fn: () => Promise<string | void>) => commands.set(id, fn),
      },
      events: { on: () => {} },
      // The real panel says it is in view once Orca shows it.
      panels: {
        handle: (id: string, fn: (input?: unknown) => unknown) => panelHandlers.set(id, fn),
        post: (id: string) => {
          if (id === 'panel.opened') panelHandlers.get('deck.panelView')?.({ on: true });
        },
      },
    };
    fakeUserDirs();
    const { writeDiscovery } = await import('./discovery.ts');
    const { defaultDiscoveryPath } = await import('./paths.ts');
    const d = await readDiscovery(discoveryPath);
    await writeDiscovery(defaultDiscoveryPath(), d!);
    vi.resetModules();
    const fresh = await freshA('fresh');
    await fresh.default(orca);
    expect(commands.has('deck.map')).toBe(true);
    expect(commands.has('deck.unmap'), 'no pane unmap command: the panel does it').toBe(false);
    expect(await commands.get('deck.map')!()).toBe(toast);
    await new Promise((r) => setTimeout(r, 100));
    expect(received.map((m) => m.type)).toEqual(sent);
  });
});

describe('the panel is told when the link drops', () => {
  const make = (delayMs = 1000) => {
    let state = 'connected';
    const posts: object[] = [];
    const sent: object[] = [];
    const n = (
      plugin as unknown as {
        createLinkNotifier: (o: object) => {
          change: () => void;
          stop: () => void;
        };
      }
    ).createLinkNotifier({
      bridge: { status: () => ({ state }), send: (m: object) => (sent.push(m), true) },
      post: (p: object) => posts.push(p),
      delayMs,
    });
    return {
      n,
      posts,
      sent,
      set: (s: string) => {
        state = s;
        n.change();
      },
    };
  };

  it('tells offline once after a second down, and again after the next drop', () => {
    vi.useFakeTimers();
    try {
      const t = make();
      t.set('disconnected');
      vi.advanceTimersByTime(900);
      expect(t.posts).toEqual([]);
      vi.advanceTimersByTime(200);
      expect(t.posts).toEqual([{ status: 'offline' }]);
      t.set('b-not-running');
      vi.advanceTimersByTime(5000);
      expect(t.posts, 'once').toHaveLength(1);
      t.set('connected');
      t.set('disconnected');
      vi.advanceTimersByTime(1100);
      expect(t.posts, 'a second drop is told again').toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing when it reconnects within the second (a Stream Deck plugin switch)', () => {
    vi.useFakeTimers();
    try {
      const t = make();
      t.set('connecting');
      vi.advanceTimersByTime(500);
      t.set('connected');
      vi.advanceTimersByTime(5000);
      expect(t.posts).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Open panel when B cannot open it', () => {
  it.each(['refused', 'unavailable'] as const)('says so when B says %s', async (reason) => {
    server = new BridgeServer({
      discoveryPath,
      socketPath,
      deck: () => ({ connected: true, devices: [] }),
    });
    await server.start();
    server.on('message', (m) => {
      if (m.type === 'openPanel')
        server.send({
          v: PROTOCOL_VERSION,
          type: 'openPanelResult',
          requestId: m.requestId,
          ok: false,
          reason,
        });
    });
    const commands = new Map<string, () => Promise<string | void>>();
    fakeUserDirs();
    const { writeDiscovery } = await import('./discovery.ts');
    const { defaultDiscoveryPath } = await import('./paths.ts');
    const d = await readDiscovery(discoveryPath);
    await writeDiscovery(defaultDiscoveryPath(), d!);
    vi.resetModules();
    const fresh = await freshA('fresh');
    await fresh.default({
      version: '1.4.245',
      log: () => {},
      commands: {
        register: (id: string, fn: () => Promise<string | void>) => commands.set(id, fn),
      },
      events: { on: () => {} },
    });
    expect(await commands.get('deck.map')!()).toBe(
      'Could not open the Agent Deck panel: open it from the sidebar',
    );
  });
});

describe('the shortcut leaves one outcome line per press', () => {
  type Handler = (input?: unknown) => unknown;
  /** Plugin A activated against a real B; `deckAtHello` is what helloAck says, `open` how B answers openPanel. */
  async function boot(o: {
    bUp?: boolean;
    deckAtHello?: boolean;
    open?: { ok: true } | { ok: false; reason: 'refused' | 'unavailable' };
    panelReports?: boolean;
  }) {
    server = new BridgeServer({
      discoveryPath,
      socketPath,
      deck: () => ({ connected: o.deckAtHello ?? true, devices: [] }),
    });
    fakeUserDirs();
    if (o.bUp !== false) {
      await server.start();
      server.on('message', (m) => {
        if (m.type === 'openPanel')
          server.send({
            v: PROTOCOL_VERSION,
            type: 'openPanelResult',
            requestId: m.requestId,
            ...(o.open ?? { ok: true }),
          });
      });
      const { writeDiscovery } = await import('./discovery.ts');
      const { defaultDiscoveryPath } = await import('./paths.ts');
      await writeDiscovery(defaultDiscoveryPath(), (await readDiscovery(discoveryPath))!);
    }
    const commands = new Map<string, () => Promise<string | void>>();
    const handlers = new Map<string, Handler>();
    const logged: string[] = [];
    const hostCalls: unknown[] = [];
    vi.resetModules();
    const fresh = await freshA('toggle');
    await fresh.default({
      version: '1.4.245',
      log: (m: string) => logged.push(m),
      commands: {
        register: (id: string, fn: () => Promise<string | void>) => commands.set(id, fn),
      },
      events: { on: () => {} },
      host: { has: () => false, call: async (...a: unknown[]) => void hostCalls.push(a) },
      panels: {
        handle: (id: string, fn: Handler) => handlers.set(id, fn),
        // The real panel says it is in view once Orca shows it.
        post: (id: string) => {
          if (id === 'panel.opened' && o.panelReports !== false)
            setTimeout(() => handlers.get('deck.panelView')?.({ on: true }), 30);
        },
      },
    });
    if (o.bUp !== false) await until(() => server.connection !== null);
    const press = () => commands.get('deck.map')!();
    const outcomes = () =>
      logged.filter(
        (l) =>
          l.startsWith('panel toggle: ') &&
          !l.includes('in view true') &&
          !l.includes('in view false'),
      );
    return { press, outcomes, handlers, hostCalls };
  }

  it('B not running', async () => {
    const a = await boot({ bUp: false });
    expect(await a.press()).toBe('Stream Deck plugin not running');
    expect(a.outcomes()).toEqual(['panel toggle: B not running']);
  });

  it('deck not connected', async () => {
    const a = await boot({ deckAtHello: false });
    expect(await a.press()).toBe('Stream Deck not connected');
    expect(a.outcomes()).toEqual(['panel toggle: deck not connected']);
  });

  it('a deck that connected after the handshake opens the panel: the last deckState wins over helloAck', async () => {
    const a = await boot({ deckAtHello: false });
    server.send({
      v: PROTOCOL_VERSION,
      type: 'deckState',
      connected: true,
      model: '0',
      cols: 5,
      rows: 3,
      keys: [],
      layout: [],
      attention: { urgent: 0 },
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(await a.press()).toBe('Agent Deck panel');
    expect(a.outcomes()[0]).toBe('panel toggle: open ok');
  });

  it.each(['refused', 'unavailable'] as const)('open %s', async (reason) => {
    const a = await boot({ open: { ok: false, reason } });
    expect(await a.press()).toBe('Could not open the Agent Deck panel: open it from the sidebar');
    expect(a.outcomes()).toEqual([`panel toggle: open ${reason}`]);
  });

  it('open ok, then how soon the panel said it is in view', async () => {
    const a = await boot({});
    expect(await a.press()).toBe('Agent Deck panel');
    const [ok, inView, ...rest] = a.outcomes();
    expect(ok).toBe('panel toggle: open ok');
    expect(inView).toMatch(/^panel toggle: in view after \d+ ms$/);
    expect(rest).toEqual([]);
  });

  it('open ok without an in-view report within 1 s: says where to find the panel', async () => {
    const a = await boot({ panelReports: false });
    expect(await a.press()).toBe(
      'Agent Deck panel: if it is not showing, open it from the right sidebar',
    );
    expect(a.outcomes()).toEqual([
      'panel toggle: open ok',
      'panel toggle: no in-view report within 1 s',
    ]);
  });

  it('hidden', async () => {
    const a = await boot({});
    a.handlers.get('deck.panelView')!({ on: true });
    expect(await a.press()).toBe('Agent Deck panel hidden (the right sidebar)');
    expect(a.outcomes()).toEqual(['panel toggle: hidden']);
    expect(a.hostCalls).toEqual([['commands.run', { action: 'sidebar.right.toggle' }]]);
  });
});

describe('status bar button', () => {
  it.each([
    [{ state: 'connected', deck: { connected: true } }, 'Agent Deck'],
    [{ state: 'connected', deck: { connected: false } }, 'No Stream Deck'],
    // The last deckState of this connection wins over what helloAck said.
    [{ state: 'connected', deck: { connected: false }, deckConnected: true }, 'Agent Deck'],
    [{ state: 'b-not-running', deck: null }, 'Deck offline'],
    [{ state: 'disconnected', deck: null }, 'Deck offline'],
    [{ state: 'disconnected', deck: null, versionNote: 'B speaks bridge 1' }, 'Update Agent Deck'],
  ])('%o shows %s', (status, text) => {
    expect(plugin.statusBarItem(status)?.text).toBe(text);
  });

  it('keeps the last text while connecting, so a reconnect does not flicker', () => {
    expect(plugin.statusBarItem({ state: 'connecting', deck: null })).toBeNull();
  });

  it('shows how many panes need you with a bell, and goes back to Agent Deck at 0', () => {
    const up = { state: 'connected', deck: { connected: true } };
    expect(plugin.statusBarItem({ ...up, urgent: 1 })).toMatchObject({
      text: '1 need you',
      icon: 'bell',
      tone: 'warning',
      tooltip: 'Agent Deck: 1 pane needs you. Click to open the panel',
    });
    expect(plugin.statusBarItem({ ...up, urgent: 2 })?.tooltip).toBe(
      'Agent Deck: 2 panes need you. Click to open the panel',
    );
    expect(plugin.statusBarItem({ ...up, urgent: 0 })).toMatchObject({
      text: 'Agent Deck',
      icon: 'link',
      tone: 'neutral',
    });
  });

  it.each([
    [{ state: 'connected', deck: { connected: false } }, 'No Stream Deck'],
    [{ state: 'disconnected', deck: null }, 'Deck offline'],
    [
      { state: 'connected', deck: { connected: true }, versionNote: 'B speaks bridge 1' },
      'Update Agent Deck',
    ],
  ])('%o wins over a count, and puts the link icon back', (status, text) => {
    expect(plugin.statusBarItem({ ...status, urgent: 3 })).toMatchObject({ text, icon: 'link' });
  });

  it('activate() shows the count of the last deckState, also for a deck that connected after the handshake', async () => {
    server = new BridgeServer({
      discoveryPath,
      socketPath,
      deck: () => ({ connected: false, devices: [] }),
    });
    await server.start();
    const updates: { text: string; icon?: string }[] = [];
    fakeUserDirs();
    const { writeDiscovery } = await import('./discovery.ts');
    const { defaultDiscoveryPath } = await import('./paths.ts');
    await writeDiscovery(defaultDiscoveryPath(), (await readDiscovery(discoveryPath))!);
    vi.resetModules();
    const fresh = await freshA('count');
    await fresh.default({
      log: () => {},
      commands: { register: () => {} },
      events: { on: () => {} },
      host: {
        has: (m: string) => m === 'statusBar.update',
        call: async (m: string, p: { text: string; icon?: string }) => {
          if (m === 'statusBar.update') updates.push(p);
          return { ok: true };
        },
      },
    });
    await until(() => server.connection !== null);
    const deckState = (urgent: number) =>
      server.send({
        v: PROTOCOL_VERSION,
        type: 'deckState',
        connected: true,
        model: '0',
        cols: 5,
        rows: 3,
        keys: [],
        layout: [],
        attention: { urgent },
      });
    deckState(2);
    await until(() => updates.at(-1)?.text === '2 need you');
    expect(updates.at(-1)).toMatchObject({ icon: 'bell' });
    deckState(0);
    await until(() => updates.at(-1)?.text === 'Agent Deck');
    expect(updates.at(-1)).toMatchObject({ icon: 'link' });
  });

  it('activate() sets the button from the link, once per change, and skips an Orca without a status bar', async () => {
    await server.start();
    const updates: { id: string; text: string }[] = [];
    const base = {
      log: () => {},
      commands: { register: () => {} },
      events: { on: () => {} },
    };
    fakeUserDirs();
    const { writeDiscovery } = await import('./discovery.ts');
    const { defaultDiscoveryPath } = await import('./paths.ts');
    const d = await readDiscovery(discoveryPath);
    await writeDiscovery(defaultDiscoveryPath(), d!);
    vi.resetModules();
    const fresh = await freshA('fresh');
    await fresh.default({
      ...base,
      host: {
        has: (m: string) => m === 'statusBar.update',
        call: async (m: string, p: { id: string; text: string }) => {
          if (m === 'statusBar.update') updates.push(p);
          return { ok: true };
        },
      },
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(updates.at(-1)).toMatchObject({ id: 'deck', text: 'Agent Deck', tone: 'neutral' });
    expect(new Set(updates.map((u) => u.text)).size).toBe(updates.length);
    // Orca before 1.4.248: no host call at all.
    const calls: string[] = [];
    vi.resetModules();
    const older = await freshA('older');
    await older.default({
      ...base,
      host: { has: () => false, call: async (m: string) => calls.push(m) },
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual([]);
  });
});

const ev = (o: object = {}) => ({
  workspaceId: 'w1::/p',
  paneKey: 't1:l1',
  state: 'working',
  receivedAt: 1000,
  mainAgent: { state: 'working', stateStartedAt: 900 },
  ...o,
});

describe('toAgentStatus', () => {
  it('prefers mainAgent over a stale top-level state', () => {
    const m = plugin.toAgentStatus(
      ev({ state: 'working', mainAgent: { state: 'done', stateStartedAt: 5 } }),
    );
    expect(m).toMatchObject({ type: 'agentStatus', state: 'done', stateStartedAt: 5 });
  });
  it('uses the top-level state for Pi (mainAgent null) and falls back to receivedAt', () => {
    const m = plugin.toAgentStatus(ev({ mainAgent: null, state: 'waiting' }));
    expect(m).toMatchObject({ state: 'waiting', stateStartedAt: 1000, outcome: null });
  });
  it("carries the outcome, and neither the workspace nor Orca's receive time", () => {
    const m = plugin.toAgentStatus(
      ev({ mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 7 } }),
    );
    expect(m).toMatchObject({ outcome: 'failure' });
    expect(m).not.toHaveProperty('workspaceId');
    expect(m).not.toHaveProperty('receivedAt'); // the forwarder stamps A's own delivery time
  });
  it('forwards the agent type when Orca sends one, and leaves it out otherwise', async () => {
    const { parseFromA } = await import('./protocol.ts');
    const m = plugin.toAgentStatus(ev({ agentType: 'claude' }));
    expect(m).toMatchObject({ agentType: 'claude' });
    expect(parseFromA(m)).toMatchObject({ agentType: 'claude' });
    expect(plugin.toAgentStatus(ev({}))).not.toHaveProperty('agentType');
  });
  it('rejects events without a pane or a state', () => {
    expect(plugin.toAgentStatus({ state: 'done' })).toBeNull();
    expect(plugin.toAgentStatus({ paneKey: 'a:b' })).toBeNull();
    expect(plugin.toAgentStatus(null as never)).toBeNull();
  });
  it('produces messages the bridge protocol accepts', async () => {
    const { parseFromA } = await import('./protocol.ts');
    expect(() => parseFromA(plugin.toAgentStatus(ev({ mainAgent: null })))).not.toThrow();
  });
});

describe('forwarder', () => {
  const make = (connected = true) => {
    const sent: Array<Record<string, unknown>> = [];
    let up = connected;
    const f = plugin.createForwarder({
      send: (m) => (up ? (sent.push(m as never), true) : false),
    });
    return { f, sent, setUp: (v: boolean) => (up = v) };
  };

  it('drops duplicates of the same pane, state and stateStartedAt', () => {
    const { f, sent } = make();
    expect(f.onStatus(ev())).toBe(true);
    expect(f.onStatus(ev())).toBe(false);
    expect(f.onStatus(ev({ receivedAt: 1100 }))).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('forwards a new transition and a repeat state with a new stateStartedAt', () => {
    const { f, sent } = make();
    f.onStatus(ev());
    f.onStatus(ev({ mainAgent: { state: 'done', stateStartedAt: 950 } }));
    f.onStatus(ev({ mainAgent: { state: 'done', stateStartedAt: 990 } }));
    expect(sent.map((m) => m['state'])).toEqual(['working', 'done', 'done']);
  });

  it('remembers state while B is down and replays only the latest per pane on connect', () => {
    const { f, sent, setUp } = make(false);
    f.onStatus(ev());
    f.onStatus(ev({ mainAgent: { state: 'waiting', stateStartedAt: 910 } }));
    f.onStatus(ev({ paneKey: 't2:l2', mainAgent: { state: 'done', stateStartedAt: 920 } }));
    expect(sent).toHaveLength(0);
    setUp(true);
    expect(f.replay()).toBe(2);
    expect(sent.map((m) => `${m['paneKey']}:${m['state']}`).sort()).toEqual([
      't1:l1:waiting',
      't2:l2:done',
    ]);
  });

  it('stamps a strictly increasing delivery time, even within one millisecond', () => {
    const sent: Array<Record<string, unknown>> = [];
    const f = (
      plugin.createForwarder as (b: object, o: object) => ReturnType<typeof plugin.createForwarder>
    )({ send: (m: Record<string, unknown>) => (sent.push(m), true) }, { now: () => 5000 });
    f.onStatus(ev());
    f.onStatus(ev({ mainAgent: { state: 'waiting', stateStartedAt: 950 } }));
    f.onStatus(ev()); // back to work in the same turn: the older turn start again
    expect(sent.map((m) => m['receivedAt'])).toEqual([5000, 5001, 5002]);
  });

  it("replays a pane's status with its original delivery time", () => {
    let now = 5000;
    const sent: Array<Record<string, unknown>> = [];
    const f = (
      plugin.createForwarder as (b: object, o: object) => ReturnType<typeof plugin.createForwarder>
    )({ send: (m: Record<string, unknown>) => (sent.push(m), true) }, { now: () => now });
    f.onStatus(ev());
    now = 9000;
    f.onStatus(ev()); // a duplicate keeps the first delivery time
    sent.length = 0;
    f.replay();
    expect(sent).toEqual([expect.objectContaining({ paneKey: 't1:l1', receivedAt: 5000 })]);
  });

  it('keeps at most maxPanes panes, dropping the least recently updated', () => {
    const sent: unknown[] = [];
    const f = (
      plugin.createForwarder as (b: object, o: object) => ReturnType<typeof plugin.createForwarder>
    )({ send: (m: unknown) => (sent.push(m), true) }, { maxPanes: 2 });
    f.onStatus(ev({ paneKey: 'a:1' }));
    f.onStatus(ev({ paneKey: 'b:1' }));
    f.onStatus(ev({ paneKey: 'a:1', mainAgent: { state: 'done', stateStartedAt: 1 } }));
    f.onStatus(ev({ paneKey: 'c:1' }));
    expect(f.size()).toBe(2);
    sent.length = 0;
    f.replay();
    expect((sent as Array<{ paneKey: string }>).map((m) => m.paneKey).sort()).toEqual([
      'a:1',
      'c:1',
    ]);
  });
});

describe('plugin A end to end through activate()', () => {
  async function boot() {
    await server.start();
    fakeUserDirs();
    const { writeDiscovery } = await import('./discovery.ts');
    const { defaultDiscoveryPath } = await import('./paths.ts');
    await writeDiscovery(defaultDiscoveryPath(), (await readDiscovery(discoveryPath))!);
    const handlers = new Map<string, (e: object) => unknown>();
    const orca = {
      version: '1.4.245',
      log: () => {},
      commands: { register: () => {} },
      events: { on: (n: string, fn: (e: object) => unknown) => handlers.set(n, fn) },
    };
    const fresh = await freshA('e2e');
    return {
      handlers,
      run: async () => {
        await fresh.default(orca);
      },
    };
  }

  it('forwards agent events to B, drops duplicates, and wakes with the first event', async () => {
    const got: Array<Record<string, unknown>> = [];
    const { handlers, run } = await boot();
    server.on('message', (m) => got.push(m as never));
    await run();
    await until(() => server.connection !== null);
    await handlers.get('agent.status.changed')!(ev());
    await handlers.get('agent.status.changed')!(ev()); // duplicate
    await until(() => got.length === 1);
    expect(got[0]).toMatchObject({ type: 'agentStatus', paneKey: 't1:l1', state: 'working' });
    expect(
      handlers.has('workspace.created'),
      'no workspace events: the manifest has no capability',
    ).toBe(false);
  });
});

describe('panel api: deck taps select keys in the panel', () => {
  const fakeBridge = () => {
    const sent: { type: string; on?: boolean }[] = [];
    let state = 'connected';
    return {
      sent,
      down: () => (state = 'disconnected'),
      up: () => (state = 'connected'),
      bridge: {
        status: () => ({ state, session: 1 }),
        send: (m: { type: string; on?: boolean }) => (sent.push(m), true),
        ensure: async () => {},
      },
    };
  };

  it('forwards the panel state to B, again after a reconnect, and hands its taps back', () => {
    const b = fakeBridge();
    const picked: number[] = [];
    const api = plugin.createPanelApi(b.bridge, { onKeyPicked: (k: number) => picked.push(k) });
    expect(api.select(true)).toEqual({ ok: true });
    expect(b.sent).toEqual([{ v: PROTOCOL_VERSION, type: 'panelSelect', on: true }]);
    api.onMessage({ type: 'keyPicked', key: 4 });
    expect(picked).toEqual([4]);
    api.onMessage({ type: 'keyPicked', key: 5 });
    expect(picked, 'a hold also asks for a key when no taps were asked for').toEqual([4, 5]);
    // B forgets it with the connection: a new helloAck sends it again.
    api.resync();
    expect(b.sent.at(-1)).toEqual({ v: PROTOCOL_VERSION, type: 'panelSelect', on: true });
    api.select(false);
    api.resync();
    expect(b.sent.map((m) => m.on)).toEqual([true, true, false]);
  });

  it('keeps the last key B asked for until the panel gets its deck, once', async () => {
    const b = fakeBridge();
    const api = plugin.createPanelApi(b.bridge, { deckWaitMs: 50 });
    api.onMessage({ type: 'deckState', connected: true, cols: 3, rows: 2, keys: [] });
    api.onMessage({ type: 'keyPicked', key: 2 });
    api.onMessage({ type: 'keyPicked', key: 3 });
    expect(await api.get()).toMatchObject({ status: 'ok', picked: 3 });
    expect(await api.get(), 'handed over once').not.toHaveProperty('picked');
  });

  it('answers a hold with what the worker decided: hide the sidebar or show the panel', async () => {
    const b = fakeBridge();
    const asked: number[] = [];
    let action: 'hidden' | 'show' = 'hidden';
    const api = plugin.createPanelApi(b.bridge, {
      onHold: async (key) => (asked.push(key), action),
    });
    api.onMessage({ type: 'holdKey', requestId: 'r1', key: 4 });
    await vi.waitFor(() => expect(b.sent).toHaveLength(1));
    expect(b.sent[0]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'holdResult',
      requestId: 'r1',
      action: 'hidden',
    });
    action = 'show';
    api.onMessage({ type: 'holdKey', requestId: 'r2', key: 5 });
    await vi.waitFor(() => expect(b.sent).toHaveLength(2));
    expect(b.sent[1]).toMatchObject({ requestId: 'r2', action: 'show' });
    expect(asked).toEqual([4, 5]);
    const bad = fakeBridge();
    plugin.createPanelApi(bad.bridge).onMessage({ type: 'holdKey', key: 1 });
    expect(bad.sent, 'no request id: nothing to answer').toEqual([]);
  });

  it('sends nothing while disconnected', () => {
    const b = fakeBridge();
    b.down();
    plugin.createPanelApi(b.bridge).select(true);
    expect(b.sent).toEqual([]);
  });

  it('the Theme select reaches B only once B reported its appearance, with a known theme', () => {
    const b = fakeBridge();
    const api = plugin.createPanelApi(b.bridge);
    const deck = {
      v: PROTOCOL_VERSION,
      type: 'deckState',
      connected: true,
      cols: 5,
      rows: 3,
      keys: [],
    };
    // A B without the Theme select reports no appearance: nothing it would not know is sent.
    api.onMessage(deck);
    expect(api.theme({ keyTheme: 'jewel' })).toEqual({ ok: false, reason: 'offline' });
    api.onMessage({ ...deck, appearance: { keyTheme: 'classic', highContrast: false } });
    expect(api.theme({ keyTheme: 'neon' })).toEqual({ ok: false, reason: 'unknownTheme' });
    expect(b.sent).toEqual([]);
    expect(api.theme({ keyTheme: 'jewel' })).toEqual({ ok: true });
    expect(b.sent).toEqual([{ v: PROTOCOL_VERSION, type: 'setAppearance', keyTheme: 'jewel' }]);
    b.down();
    expect(api.theme({ keyTheme: 'graphite' })).toEqual({ ok: false, reason: 'offline' });
    expect(b.sent).toHaveLength(1);
  });
});

describe('panel api: is the panel in view', () => {
  const fakeBridge = () => {
    const sent: { type: string; on?: boolean }[] = [];
    return {
      sent,
      bridge: {
        status: () => ({ state: 'connected', session: 1 }),
        send: (m: { type: string; on?: boolean }) => (sent.push(m), true),
        ensure: async () => {},
      },
    };
  };
  afterEach(() => vi.useRealTimers());

  it('stays in view while the panel goes quiet, until it says it is hidden', () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    const api = plugin.createPanelApi(fakeBridge().bridge, { log: (m) => logged.push(m) });
    expect(api.inView()).toBe(false);
    expect(api.viewAge()).toBeNull();
    api.view(true);
    // The panel's heartbeat can stall while it stays on screen: silence is not a hide.
    vi.advanceTimersByTime(200_000);
    expect(api.inView()).toBe(true);
    expect(api.viewAge()).toBe(200_000);
    expect(logged).toEqual([]);
    api.view(true);
    expect(logged, 'a renew after a long silence is logged').toEqual([
      'panel view: renewed after 200000 ms of silence',
    ]);
    vi.advanceTimersByTime(1000);
    api.view(true);
    expect(logged, 'a timely renew is not').toHaveLength(1);
    api.view(false);
    expect(api.inView()).toBe(false);
    expect(api.viewAge()).toBeNull();
  });

  it('a hide by A forgets the view and gives deck taps back to B at once', () => {
    const b = fakeBridge();
    const api = plugin.createPanelApi(b.bridge);
    api.view(true);
    api.select(true);
    api.hidden();
    expect(api.inView()).toBe(false);
    expect(b.sent).toEqual([
      { v: PROTOCOL_VERSION, type: 'panelSelect', on: true },
      { v: PROTOCOL_VERSION, type: 'panelSelect', on: false },
    ]);
    api.hidden();
    expect(b.sent, 'nothing to give back when not selecting').toHaveLength(2);
  });

  it('logs only the lifecycle events the panel may report', () => {
    const logged: string[] = [];
    const api = plugin.createPanelApi(fakeBridge().bridge, { log: (m) => logged.push(m) });
    api.panelLog('setup');
    api.panelLog('abort');
    api.panelLog('some pane title');
    api.panelLog(undefined);
    expect(logged).toEqual(['panel: setup', 'panel: abort']);
  });
});

describe('hiding the right sidebar', () => {
  it("runs Orca's sidebar.right.toggle through the host API", async () => {
    const calls: unknown[][] = [];
    const orca = { host: { call: async (...a: unknown[]) => void calls.push(a) } };
    expect(await plugin.hideRightSidebar(orca)).toBe(true);
    expect(calls).toEqual([['commands.run', { action: 'sidebar.right.toggle' }]]);
  });

  it('says no and logs once when the Orca has no host API, so the panel is shown', async () => {
    const logged: string[] = [];
    const orca = { commands: { register: () => {} } };
    expect(await plugin.hideRightSidebar(orca, (m) => logged.push(m))).toBe(false);
    expect(await plugin.hideRightSidebar(orca, (m) => logged.push(m))).toBe(false);
    expect(logged).toHaveLength(1);
  });

  it('says no and logs when Orca refuses the call', async () => {
    const logged: string[] = [];
    const orca = {
      host: {
        call: async () => {
          throw new Error('capability_denied');
        },
      },
    };
    expect(await plugin.hideRightSidebar(orca, (m) => logged.push(m))).toBe(false);
    expect(logged[0]).toContain('capability_denied');
  });
});

describe('log lines about A coming and going', () => {
  const GRACE_MS = 150;
  const connectedLine = BridgeLog.Connected('1.4.245', '0.1.0');
  const aLines = () =>
    serverLog.filter(
      (l) => l.startsWith(BridgeLog.ConnectedPrefix) || l === BridgeLog.Disconnected,
    );
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const quickServer = () => {
    server = new BridgeServer({
      discoveryPath,
      socketPath,
      log: (m) => serverLog.push(m),
      disconnectLogGraceMs: GRACE_MS,
    });
    return server.start();
  };
  const connectA = async (socket: string, token: string) => {
    const c = rawClient(socket);
    await c.open();
    await login(c, token);
    await until(() => server.connection !== null);
    return c;
  };

  it('has a grace period of a few seconds by default', () => {
    expect(DISCONNECT_LOG_GRACE_MS).toBeGreaterThanOrEqual(2000);
  });

  it('logs nothing more when A comes straight back', async () => {
    const { socket, token } = await quickServer();
    const first = await connectA(socket, token);
    expect(aLines()).toEqual([connectedLine]);
    first.ws.close();
    await until(() => server.connection === null);
    const second = await connectA(socket, token);
    await wait(GRACE_MS * 2);
    expect(aLines()).toEqual([connectedLine]);
    second.ws.close();
  });

  it('logs that A left once it stays away, and that it came back after that', async () => {
    const { socket, token } = await quickServer();
    const first = await connectA(socket, token);
    first.ws.close();
    await until(() => aLines().includes(BridgeLog.Disconnected));
    await connectA(socket, token);
    expect(aLines()).toEqual([connectedLine, BridgeLog.Disconnected, connectedLine]);
  });

  it('logs a changed A even when it comes straight back', async () => {
    const { socket, token } = await quickServer();
    const first = await connectA(socket, token);
    first.ws.close();
    await until(() => server.connection === null);
    const c = rawClient(socket);
    await c.open();
    await login(c, token, { pluginVersion: '0.2.0' });
    await until(() => server.connection !== null);
    await wait(GRACE_MS * 2);
    expect(aLines()).toEqual([connectedLine, BridgeLog.Connected('1.4.245', '0.2.0')]);
  });

  it('still tells its listeners about a disconnect at once', async () => {
    const { socket, token } = await quickServer();
    let left = 0;
    server.on('disconnect', () => (left += 1));
    const c = await connectA(socket, token);
    c.ws.close();
    await until(() => left === 1);
    expect(aLines()).toEqual([connectedLine]);
  });
});
