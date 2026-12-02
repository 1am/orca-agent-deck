// The link to plugin B: finds it through its discovery file, proves the shared token, says hello, forwards agent
// status and replays it after a reconnect. The protocol version, the data dir and the handshake MACs are the ones
// adapter-bridge uses, so A and B cannot drift apart. Never log the token.
import net from 'node:net';
import { lstat, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  NONCE,
  authMac,
  macMatches,
  newNonce,
  proofMac,
} from '../../packages/adapter-bridge/src/handshake.ts';
import { defaultDiscoveryPath, isPrivateFile } from '../../packages/adapter-bridge/src/paths.ts';
import { PROTOCOL_VERSION } from '../../packages/adapter-bridge/src/version.ts';
import { PIPE_PREFIX, encodeLine, lineSplitter } from '../../packages/adapter-bridge/src/wire.ts';
import { PLUGIN_VERSION } from './version.mjs';

/** Time B has to prove itself; a silent peer on the socket must not hold the connection slot. */
export const HANDSHAKE_MS = 5000;

/**
 * One JSON message per line over B's unix socket (named pipe on Windows), with the line splitter B uses. Anything
 * that can open the socket can talk to it before auth, so a line over the cap closes the connection.
 */
export function openLineSocket(path, { onMessage, onClose, onError }) {
  const sock = net.connect(path);
  sock.on(
    'data',
    lineSplitter(onMessage, () => sock.destroy()),
  );
  sock.on('error', (e) => onError?.(e));
  sock.on('close', () => onClose());
  return {
    send: (msg) => !sock.destroyed && sock.write(encodeLine(msg)),
    close: () => sock.destroy(),
  };
}

/** Whether `disc.socket` is where a B of this release listens: a socket next to the discovery file, or our pipe. */
async function trustedSocket(socket, discoveryPath) {
  if (typeof socket !== 'string') return false;
  if (process.platform === 'win32') return socket.startsWith(PIPE_PREFIX);
  if (dirname(socket) !== dirname(discoveryPath)) return false;
  try {
    return (await lstat(socket)).isSocket();
  } catch {
    return false;
  }
}

/**
 * Keeps one connection to B. Safe to call `ensure()` repeatedly (every activate, every command):
 * a live connection is kept, a dead one is replaced, and the discovery file is re-read each time
 * because B rotates its token on every start.
 */
export function createBridge({
  orcaVersion,
  discoveryPath = defaultDiscoveryPath(),
  log = () => {},
  retryMs = 1000,
  maxRetryMs = 30_000,
  handshakeMs = HANDSHAKE_MS,
  followMs = 5000,
  /** While there is no B to talk to, look at the discovery file at least this often (a new B must be found in seconds). */
  pollMs = 2000,
  onAck = () => {},
  onMessage: onBridgeMessage = () => {},
  onChange = () => {},
}) {
  let ws = null;
  let state = 'disconnected';
  let timer = null;
  let deck = null;
  /** Which connection it is: bumped on every `helloAck`. */
  let session = 0;
  /** Set while B speaks another bridge major: A must not use its messages and says so. */
  let versionNote = null;
  let stopped = false;
  let delay = retryMs;
  /** The discovery file the open connection was made from, to notice a newer B (see `follow`). */
  let connectedTo = null;
  const sameB = (a, b) => a.pid === b.pid && a.token === b.token;
  /**
   * Every B writes a new bridge.json, but an open socket never looks at it: after the Stream Deck app is swapped
   * (Elgato <-> OpenDeck) A would stay on the old B for good. Drop the socket when the file names another B.
   */
  const follow = setInterval(async () => {
    if (stopped || state !== 'connected' || !ws || !connectedTo) return;
    const socket = ws;
    try {
      const now = JSON.parse(await readFile(discoveryPath, 'utf8'));
      if (ws !== socket || sameB(connectedTo, now)) return;
      log(
        `bridge: a newer Stream Deck plugin (pid ${now.pid}) owns the discovery file, reconnecting`,
      );
      delay = retryMs;
      socket.close();
    } catch {
      // No file (or half written): keep the connection, the next tick looks again.
    }
  }, followMs);
  follow.unref?.();

  const setState = (s) => {
    if (s === state) return;
    log(`bridge: ${state} -> ${s}`);
    state = s;
    onChange();
  };
  const schedule = () => {
    if (stopped || timer) return;
    const wait = delay;
    delay = Math.min(delay * 2, maxRetryMs);
    timer = setTimeout(() => {
      timer = null;
      void ensure();
    }, wait);
    timer.unref?.();
  };

  async function ensure() {
    if (stopped || ws) return;
    let disc;
    try {
      if (!(await isPrivateFile(discoveryPath))) throw new Error('discovery file not private');
      disc = JSON.parse(await readFile(discoveryPath, 'utf8'));
    } catch {
      setState('b-not-running');
      log('bridge file not found, Stream Deck plugin not running');
      delay = Math.min(delay, pollMs);
      return schedule();
    }
    if (stopped || ws) return;
    if (!(await trustedSocket(disc?.socket, discoveryPath))) {
      // A 0.3.x Stream Deck plugin names a port: it speaks another bridge major.
      if (disc?.v !== PROTOCOL_VERSION && typeof disc?.port === 'number') {
        if (!versionNote) {
          versionNote = `B speaks bridge ${String(disc.v)}, this plugin ${PROTOCOL_VERSION}`;
          onChange();
          log(
            `bridge: ${versionNote}: update Agent Deck for Orca (both plugins from the same release)`,
          );
        }
      } else
        log(
          'bridge: the discovery file names no socket of this user, Stream Deck plugin not running',
        );
      setState('b-not-running');
      delay = Math.min(delay, pollMs);
      return schedule();
    }
    if (stopped || ws) return;
    connectedTo = disc;
    setState('connecting');
    // Challenge-response: the token itself never goes over the wire, and nothing is sent
    // (no hello, no statuses) until B has proven it knows the token.
    const nonce = newNonce();
    let challenge = null;
    let proven = false;
    const socket = openLineSocket(disc.socket, {
      onMessage: (text) => {
        let msg;
        try {
          msg = JSON.parse(text);
        } catch {
          return;
        }
        // Every message of B carries its bridge major; another one means one of the two plugins is outdated. Only
        // after B proved it knows the token: anything else on the socket can say anything, and is ignored below.
        if (proven && msg && typeof msg === 'object' && msg.v !== PROTOCOL_VERSION) {
          versionNote = `B speaks bridge ${String(msg.v)}, this plugin ${PROTOCOL_VERSION}`;
          onChange();
          log(
            `bridge: ${versionNote}: update Agent Deck for Orca (both plugins from the same release)`,
          );
          return socket.close();
        }
        if (msg?.type === 'challenge' && !challenge && NONCE.test(String(msg.nonce))) {
          challenge = msg.nonce;
          socket.send({
            v: PROTOCOL_VERSION,
            type: 'auth',
            nonce,
            mac: authMac(disc.token, challenge, nonce),
          });
        } else if (msg?.type === 'proof' && challenge && !proven) {
          if (!macMatches(String(msg.mac), proofMac(disc.token, nonce, challenge))) {
            log('bridge: peer on the bridge socket failed the token proof, closing');
            return socket.close();
          }
          proven = true;
          clearTimeout(deadline);
          socket.send({
            v: PROTOCOL_VERSION,
            type: 'hello',
            orcaVersion,
            pluginVersion: PLUGIN_VERSION,
          });
        } else if (!proven) {
          return;
        } else if (msg?.type === 'helloAck') {
          setState('connected');
          versionNote = null;
          delay = retryMs;
          deck = msg.deck ?? null;
          session++;
          log('connected to Agent Deck for Orca');
          onChange();
          onAck(msg);
        } else if (msg?.type) {
          onBridgeMessage(msg);
        }
      },
      onError: (e) => log(`bridge: socket error ${e?.code ?? e?.message ?? 'unknown'}`),
      onClose: () => {
        clearTimeout(deadline);
        if (ws === socket) ws = null;
        deck = null;
        if (state !== 'b-not-running') setState('disconnected');
        // A B that never answered (a stale file, a B that is starting) is looked for again soon, as a missing one.
        if (!proven) delay = Math.min(delay, pollMs);
        schedule();
      },
    });
    // An older Stream Deck plugin never sends a challenge; anything else on the socket may say nothing.
    const deadline = setTimeout(() => {
      if (proven) return;
      log(
        challenge
          ? 'bridge: the peer on the bridge socket sent no proof, closing'
          : 'bridge: no challenge on the bridge socket (not Agent Deck for Orca), closing',
      );
      socket.close();
    }, handshakeMs);
    deadline.unref?.();
    ws = socket;
  }

  return {
    ensure,
    /** True when handed to a live, acknowledged connection. */
    send: (msg) => {
      if (state !== 'connected' || !ws) return false;
      ws.send(msg);
      return true;
    },
    status: () => ({ state, deck, versionNote, session }),
    /** Where the discovery file is read from, for the status report. */
    discoveryPath,
    stop() {
      stopped = true;
      clearInterval(follow);
      clearTimeout(timer);
      ws?.close();
      ws = null;
    },
  };
}

/**
 * Turns an `agent.status.changed` event into a bridge `agentStatus` message, or null when it
 * cannot be used. `mainAgent` wins over the top-level `state`, which can be stale, and Pi
 * reports only the top-level state (`mainAgent: null`).
 */
export function toAgentStatus(ev, now = Date.now()) {
  if (!ev || typeof ev.paneKey !== 'string') return null;
  const state = ev.mainAgent?.state ?? ev.state;
  if (typeof state !== 'string') return null;
  const receivedAt = typeof ev.receivedAt === 'number' ? ev.receivedAt : now;
  return {
    v: PROTOCOL_VERSION,
    type: 'agentStatus',
    paneKey: ev.paneKey,
    state,
    outcome: ev.mainAgent?.outcome ?? null,
    stateStartedAt: ev.mainAgent?.stateStartedAt ?? receivedAt,
    ...(typeof (ev.mainAgent?.agentType ?? ev.agentType) === 'string'
      ? { agentType: ev.mainAgent?.agentType ?? ev.agentType }
      : {}),
  };
}

/**
 * Forwards status events and replays the last known state of every pane after a
 * (re)connect. Orca delivers the same transition 2-3 times, so duplicates
 * (same pane, state and stateStartedAt) are dropped. Each forwarded status gets
 * `receivedAt`, A's delivery time; a replay re-sends it unchanged.
 */
export function createForwarder(bridge, { maxPanes = 500, now = Date.now } = {}) {
  const lastByPane = new Map();
  let lastAt = 0;
  const forward = (msg) => bridge.send(msg);
  return {
    onStatus(ev) {
      const msg = toAgentStatus(ev);
      if (!msg) return false;
      const prev = lastByPane.get(msg.paneKey);
      if (prev && prev.state === msg.state && prev.stateStartedAt === msg.stateStartedAt) {
        return false;
      }
      // A's delivery time orders a pane's statuses in B (stateStartedAt can go back within a turn).
      // Strictly increasing, so two events in the same millisecond still keep their order.
      lastAt = Math.max(now(), lastAt + 1);
      msg.receivedAt = lastAt;
      // Re-insert so the Map keeps the most recently updated panes last.
      lastByPane.delete(msg.paneKey);
      lastByPane.set(msg.paneKey, msg);
      if (lastByPane.size > maxPanes) lastByPane.delete(lastByPane.keys().next().value);
      forward(msg);
      return true;
    },
    replay() {
      for (const msg of lastByPane.values()) forward(msg);
      return lastByPane.size;
    },
    size: () => lastByPane.size,
  };
}
