import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import { NONCE, authMac, macMatches, newNonce, proofMac } from './handshake.ts';
import { defaultDiscoveryPath } from './paths.ts';
import { readDiscovery, removeDiscovery, writeDiscovery, type Discovery } from './discovery.ts';
import {
  PROTOCOL_VERSION,
  UnsupportedVersionError,
  parseFromA,
  type MessageFromA,
  type MessageFromB,
} from './protocol.ts';
import { MAX_LINE, defaultSocketPath, encodeLine, lineSplitter } from './wire.ts';

export type DeckInfo = Extract<MessageFromB, { type: 'helloAck' }>['deck'];

export interface BridgeServerOptions {
  discoveryPath?: string;
  /** Where to listen: a unix socket path, or a named pipe on Windows. Default: `defaultSocketPath()`. */
  socketPath?: string;
  /** Reported to A in `helloAck`. */
  deck?: () => DeckInfo;
  /** Metadata only. Never pass terminal content or tokens to the log. */
  log?: (msg: string) => void;
  /** How long A may be away before the log says it left. Default: `DISCONNECT_LOG_GRACE_MS`. */
  disconnectLogGraceMs?: number;
}

/** What A said in `hello`. */
export type ConnectionInfo = { orcaVersion: string; pluginVersion: string };

type Listener = {
  hello: (info: ConnectionInfo) => void;
  message: (msg: MessageFromA) => void;
  disconnect: () => void;
};

const isWindows = process.platform === 'win32';

/** How long A may be away before B logs that it left: a worker that restarts or wakes up again within it is not news. */
export const DISCONNECT_LOG_GRACE_MS = 5000;

/** The log lines about A coming and going; they are logged when the state changes, not on every reconnect. */
export const BridgeLog = {
  ConnectedPrefix: 'A connected: ',
  Connected: (orcaVersion: string, pluginVersion: string) =>
    `${BridgeLog.ConnectedPrefix}Orca ${orcaVersion}, plugin ${pluginVersion}`,
  Disconnected: 'A disconnected (idle or restarted), keeping last known state',
} as const;

/**
 * Plugin B side of the bridge. Long-lived server on a private unix socket (a named pipe on Windows), one JSON
 * message per line. A (inside Orca) is a client that may come and go: the worker idles out and reconnects on
 * wake, so a disconnect is normal and keeps the last known state.
 */
export class BridgeServer {
  readonly token = randomBytes(32).toString('hex');
  private server: Server | null = null;
  /** The socket file this server created (POSIX), to never remove a newer B's. */
  private owned: { dev: number; ino: number } | null = null;
  private readonly conns = new Set<Socket>();
  private socket: Socket | null = null;
  private info: ConnectionInfo | null = null;
  /** The A the log last called connected (null once the log said it left), so a quick reconnect logs nothing. */
  private loggedAs: string | null = null;
  private disconnectLog: NodeJS.Timeout | null = null;
  private readonly listeners: { [K in keyof Listener]: Listener[K][] } = {
    hello: [],
    message: [],
    disconnect: [],
  };
  private discoveryPath: string;
  readonly socketPath: string;

  private readonly opts: BridgeServerOptions;

  constructor(opts: BridgeServerOptions = {}) {
    this.opts = opts;
    this.discoveryPath = opts.discoveryPath ?? defaultDiscoveryPath();
    this.socketPath = opts.socketPath ?? defaultSocketPath();
  }

  /** Last A that said hello, or null while none is connected. */
  get connection(): ConnectionInfo | null {
    return this.socket ? this.info : null;
  }

  on<K extends keyof Listener>(event: K, fn: Listener[K]): () => void {
    (this.listeners[event] as Listener[K][]).push(fn);
    return () => {
      const l = this.listeners[event] as Listener[K][];
      l.splice(l.indexOf(fn), 1);
    };
  }

  /** Sends to the connected A. Returns false when none is connected. */
  send(msg: MessageFromB): boolean {
    if (!this.socket || this.socket.destroyed) return false;
    this.socket.write(encodeLine(msg));
    return true;
  }

  async start(): Promise<Discovery> {
    // libuv removes the socket path when a listener closes: an old listener of this process closes first.
    if (this.server) await this.stop();
    const path = this.socketPath;
    if (!isWindows) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      // What is left there is a crashed B's socket, or an older B's that this one takes over.
      await rm(path, { force: true });
    }
    const server = createServer((c) => this.accept(c));
    await this.listen(server, path);
    this.server = server;
    if (!isWindows) {
      await chmod(path, 0o600);
      const st = await lstat(path);
      this.owned = { dev: st.dev, ino: st.ino };
    }
    const discovery: Discovery = {
      v: PROTOCOL_VERSION,
      socket: path,
      token: this.token,
      pid: process.pid,
    };
    await writeDiscovery(this.discoveryPath, discovery);
    this.opts.log?.(`bridge listening on ${path}`);
    return discovery;
  }

  /**
   * Windows keeps a pipe name busy while an older B (or its open connections) still holds it; that B exits within
   * seconds of its host quitting, so the bind is retried every 500 ms for up to 10 s.
   */
  private async listen(server: Server, path: string): Promise<void> {
    const end = Date.now() + LISTEN_RETRY_MS;
    for (let attempt = 1; ; attempt++) {
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(path, () => {
            server.off('error', reject);
            resolve();
          });
        });
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= end) throw e;
        this.opts.log?.(`bridge socket busy (an older Stream Deck plugin), retry ${attempt}`);
        await new Promise((r) => setTimeout(r, LISTEN_RETRY_EVERY_MS));
      }
    }
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (this.disconnectLog) clearTimeout(this.disconnectLog);
    this.disconnectLog = null;
    // A newer B may have taken the file over: remove it only while it still names this process.
    const file = await readDiscovery(this.discoveryPath);
    if (file?.pid === process.pid && file.token === this.token)
      await removeDiscovery(this.discoveryPath);
    if (!server) return;
    for (const c of this.conns) c.destroy();
    this.conns.clear();
    // Closing a listener makes libuv remove whatever socket file is at the path now, also a newer B's that took the
    // path over. So a listener whose file is gone or no longer ours is not closed: it is unreachable already and
    // only released, and the process leaves through process.exit, which removes nothing.
    if (isWindows || (await this.ownsPath()))
      await new Promise<void>((r) => server.close(() => r()));
    else server.unref();
    this.owned = null;
  }

  /** Whether the socket file at the path is still the one this server created. */
  private async ownsPath(): Promise<boolean> {
    try {
      const st = await lstat(this.socketPath);
      return !!this.owned && st.dev === this.owned.dev && st.ino === this.owned.ino;
    } catch {
      return false;
    }
  }

  /** When a plugin A last said hello without the challenge handshake (an older release), else null. */
  outdatedPeerAt: number | null = null;

  /** Is this raw frame an `auth` with a valid MAC for our challenge, whatever bridge version it names? */
  private provesToken(data: unknown, nonce: string): boolean {
    try {
      const m = JSON.parse(String(data)) as { type?: unknown; nonce?: unknown; mac?: unknown };
      return (
        m.type === 'auth' &&
        typeof m.nonce === 'string' &&
        typeof m.mac === 'string' &&
        NONCE.test(m.nonce) &&
        macMatches(m.mac, authMac(this.token, nonce, m.nonce))
      );
    } catch {
      return false;
    }
  }

  /** Connections that have not said hello yet, oldest first. */
  private readonly pending: Socket[] = [];

  /** Closes a connection; a socket has no close codes, so the reason goes to the log. */
  private drop(ws: Socket, why: string): void {
    if (ws.destroyed) return;
    this.opts.log?.(`bridge connection closed: ${why}`);
    ws.destroy();
  }

  private accept(ws: Socket): void {
    this.conns.add(ws);
    let authed = false;
    // Set once A answered B's challenge correctly; only then is `hello` accepted.
    let proven = false;
    // Unauthenticated sockets cannot lock A out: the oldest one makes room for a new one.
    this.pending.push(ws);
    if (this.pending.length > MAX_PENDING) {
      const oldest = this.pending.shift();
      if (oldest) this.drop(oldest, 'evicted');
    }
    const settle = () => {
      const i = this.pending.indexOf(ws);
      if (i >= 0) this.pending.splice(i, 1);
    };
    const nonce = newNonce();
    ws.write(encodeLine({ v: PROTOCOL_VERSION, type: 'challenge', nonce }));
    // A silent client must not hold a slot: A answers within milliseconds.
    const helloTimer = setTimeout(() => !authed && this.drop(ws, 'hello timeout'), HELLO_MS);
    const onLine = (data: string) => {
      if (ws.destroyed) return;
      let msg: MessageFromA;
      try {
        msg = parseFromA(JSON.parse(data));
      } catch (e) {
        if (e instanceof UnsupportedVersionError) {
          this.opts.log?.(`unsupported protocol version from A: ${String(e.received)}`);
          // Reported like an A from before the handshake (the Setup doctor says to update), but only when the peer
          // proved it holds the token: any local process can open this socket and say anything.
          if (proven || this.provesToken(data, nonce)) this.outdatedPeerAt = Date.now();
          this.drop(ws, 'unsupported protocol version');
        } else if (!authed) {
          this.drop(ws, 'unauthorized');
        } else {
          this.opts.log?.('malformed message from A ignored');
        }
        return;
      }
      if (!authed) {
        if (msg.type === 'auth' && !proven) {
          if (
            !NONCE.test(msg.nonce) ||
            !macMatches(msg.mac, authMac(this.token, nonce, msg.nonce))
          ) {
            this.drop(ws, 'unauthorized');
            return;
          }
          proven = true;
          ws.write(
            encodeLine({
              v: PROTOCOL_VERSION,
              type: 'proof',
              mac: proofMac(this.token, msg.nonce, nonce),
            }),
          );
          return;
        }
        if (msg.type !== 'hello' || !proven) {
          // An A from before the handshake sends hello at once: tell the user to update it.
          if (msg.type === 'hello') this.outdatedPeerAt = Date.now();
          this.drop(ws, 'unauthorized');
          return;
        }
        authed = true;
        settle();
        clearTimeout(helloTimer);
        // A newer connection replaces the old one (worker restarted).
        if (this.socket && this.socket !== ws) this.drop(this.socket, 'replaced');
        this.socket = ws;
        this.info = {
          orcaVersion: msg.orcaVersion,
          pluginVersion: msg.pluginVersion,
        };
        if (this.disconnectLog) clearTimeout(this.disconnectLog);
        this.disconnectLog = null;
        const line = BridgeLog.Connected(msg.orcaVersion, msg.pluginVersion);
        if (this.loggedAs !== line) this.opts.log?.(line);
        this.loggedAs = line;
        this.send({
          v: PROTOCOL_VERSION,
          type: 'helloAck',
          deck: this.opts.deck?.() ?? { connected: false, devices: [] },
        });
        for (const fn of this.listeners.hello) fn(this.info);
        return;
      }
      for (const fn of this.listeners.message) fn(msg);
    };
    // A line over the cap: before auth the peer is closed like any invalid message, after auth too (A never sends one).
    ws.on(
      'data',
      lineSplitter(onLine, () => this.drop(ws, 'line over the size cap')),
    );
    ws.on('close', () => {
      this.conns.delete(ws);
      clearTimeout(helloTimer);
      settle();
      if (this.socket !== ws) return;
      this.socket = null;
      // Listeners hear it at once; the log waits, so a worker that comes straight back leaves no line.
      if (this.disconnectLog) clearTimeout(this.disconnectLog);
      this.disconnectLog = null;
      // A stopped server logs nothing more: its connections close after stop() cleared the timer.
      if (this.server) this.armDisconnectLog();
      for (const fn of this.listeners.disconnect) fn();
    });
    ws.on('error', () => ws.destroy());
  }

  /** Logs that A left unless it is back (or this server stopped) within the grace period. */
  private armDisconnectLog(): void {
    this.disconnectLog = setTimeout(() => {
      this.disconnectLog = null;
      this.loggedAs = null;
      this.opts.log?.(BridgeLog.Disconnected);
    }, this.opts.disconnectLogGraceMs ?? DISCONNECT_LOG_GRACE_MS);
    this.disconnectLog.unref();
  }
}

/** Largest line accepted from A; status messages are well under 1 KiB. */
export const MAX_PAYLOAD = MAX_LINE;

/** Unauthenticated connections held at once; a new one evicts the oldest. */
export const MAX_PENDING = 2;
/** Time a new connection has to finish the handshake. */
export const HELLO_MS = 2000;
/** How long, and how often, B retries a named pipe an older B still holds. */
const LISTEN_RETRY_MS = 10_000;
const LISTEN_RETRY_EVERY_MS = 500;
