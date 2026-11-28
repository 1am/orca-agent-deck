// The link to plugin B: finds it through its discovery file, proves the shared token, says hello, forwards agent
// status and replays it after a reconnect. The protocol version, the data dir and the handshake MACs are the ones
// adapter-bridge uses, so A and B cannot drift apart. Never log the token.
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  NONCE,
  authMac,
  macMatches,
  newNonce,
  proofMac,
} from '../../packages/adapter-bridge/src/handshake.ts';
import { defaultDiscoveryPath, isPrivateFile } from '../../packages/adapter-bridge/src/paths.ts';
import { PROTOCOL_VERSION } from '../../packages/adapter-bridge/src/version.ts';
import { PLUGIN_VERSION } from './version.mjs';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Time B has to prove itself; a silent peer on the port must not hold the connection slot. */
export const HANDSHAKE_MS = 5000;

/** Largest HTTP response head and message accepted from B; B's messages are well under 1 KiB. */
export const MAX_HEAD = 8 * 1024;
export const MAX_MESSAGE = 256 * 1024;

/**
 * Minimal RFC 6455 client over node:net: text frames only, enough for the bridge. Anything on the
 * port can talk to it before auth, so sizes are capped and protocol violations close the socket.
 */
export function openWebSocket(host, port, { onOpen, onMessage, onClose, onError }) {
  const key = randomBytes(16).toString('base64');
  const sock = net.connect(port, host);
  let buf = Buffer.alloc(0);
  let upgraded = false;
  let closed = false;
  let frag = [];
  let fragLen = 0;
  let inText = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  const frame = (opcode, payload) => {
    const mask = randomBytes(4);
    const len = payload.length;
    const head =
      len < 126
        ? Buffer.from([0x80 | opcode, 0x80 | len])
        : len < 65536
          ? Buffer.from([0x80 | opcode, 0x80 | 126, len >> 8, len & 255])
          : (() => {
              const h = Buffer.alloc(10);
              h[0] = 0x80 | opcode;
              h[1] = 0x80 | 127;
              h.writeBigUInt64BE(BigInt(len), 2);
              return h;
            })();
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
    return Buffer.concat([head, mask, body]);
  };
  const drain = () => {
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const fin = (buf[0] & 0x80) !== 0;
      // Server frames are never masked and use no extensions (RSV bits).
      if (buf[1] & 0x80 || buf[0] & 0x70) return sock.destroy();
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const control = opcode >= 0x8;
      if (control ? len > 125 || !fin : fragLen + len > MAX_MESSAGE) return sock.destroy();
      if (buf.length < off + len) return;
      const payload = buf.subarray(off, off + len);
      buf = buf.subarray(off + len);
      if (opcode === 0x8) return sock.end(frame(0x8, Buffer.alloc(0)));
      if (opcode === 0x9) sock.write(frame(0xa, payload));
      else if (opcode === 0x1 || opcode === 0x0) {
        // A continuation needs a text message in progress; a new text frame must not interrupt one.
        if ((opcode === 0x0) !== inText) return sock.destroy();
        frag.push(payload);
        fragLen += len;
        inText = !fin;
        if (fin) {
          const text = Buffer.concat(frag).toString('utf8');
          frag = [];
          fragLen = 0;
          onMessage(text);
        }
      } else if (!control) return sock.destroy(); // binary or unknown data frames
    }
  };

  sock.on('connect', () =>
    sock.write(
      `GET / HTTP/1.1\r\nHost: ${host}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    ),
  );
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return buf.length > MAX_HEAD ? sock.destroy() : undefined;
      const head = buf.subarray(0, end).toString('latin1');
      buf = buf.subarray(end + 4);
      const accept = createHash('sha1')
        .update(key + GUID)
        .digest('base64');
      const got = /^sec-websocket-accept:\s*(\S+)\s*$/im.exec(head)?.[1];
      if (!head.startsWith('HTTP/1.1 101') || got !== accept) return sock.destroy();
      upgraded = true;
      onOpen();
    }
    drain();
  });
  sock.on('error', (e) => onError?.(e));
  sock.on('close', finish);
  return {
    send: (text) => upgraded && !closed && sock.write(frame(0x1, Buffer.from(text))),
    close: () => sock.destroy(),
  };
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
  const sameB = (a, b) => a.pid === b.pid && a.port === b.port && a.token === b.token;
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
    connectedTo = disc;
    setState('connecting');
    // Challenge-response: the token itself never goes over the wire, and nothing is sent
    // (no hello, no statuses) until B has proven it knows the token.
    const nonce = newNonce();
    let challenge = null;
    let proven = false;
    const socket = openWebSocket('127.0.0.1', disc.port, {
      onOpen: () => {},
      onMessage: (text) => {
        let msg;
        try {
          msg = JSON.parse(text);
        } catch {
          return;
        }
        // Every message of B carries its bridge major; another one means one of the two plugins is outdated. Only
        // after B proved it knows the token: anything else on the port can say anything, and is ignored below.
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
          socket.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              type: 'auth',
              nonce,
              mac: authMac(disc.token, challenge, nonce),
            }),
          );
        } else if (msg?.type === 'proof' && challenge && !proven) {
          if (!macMatches(String(msg.mac), proofMac(disc.token, nonce, challenge))) {
            log('bridge: peer on the bridge port failed the token proof, closing');
            return socket.close();
          }
          proven = true;
          clearTimeout(deadline);
          socket.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              type: 'hello',
              orcaVersion,
              pluginVersion: PLUGIN_VERSION,
            }),
          );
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
      onError: (e) =>
        log(`bridge: socket error ${e?.code ?? e?.message ?? 'unknown'} on port ${disc.port}`),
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
    // An older Stream Deck plugin never sends a challenge; anything else on the port may say nothing.
    const deadline = setTimeout(() => {
      if (proven) return;
      log(
        challenge
          ? 'bridge: the peer on the bridge port sent no proof, closing'
          : 'bridge: no challenge on the bridge port (Stream Deck plugin older than this one, or not Agent Deck for Orca), closing',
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
      ws.send(JSON.stringify(msg));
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
 * (same pane, state and stateStartedAt) are dropped.
 */
export function createForwarder(bridge, { maxPanes = 500 } = {}) {
  const lastByPane = new Map();
  const forward = (msg) => bridge.send(msg);
  return {
    onStatus(ev) {
      const msg = toAgentStatus(ev);
      if (!msg) return false;
      const prev = lastByPane.get(msg.paneKey);
      if (prev && prev.state === msg.state && prev.stateStartedAt === msg.stateStartedAt) {
        return false;
      }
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
