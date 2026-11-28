// Shared with plugin A (orca-plugin/src), which bundles it: no zod, no ws, only node built-ins and Node 20 APIs.
// The bridge's transport: one JSON message per line over a unix socket (a named pipe on Windows).
import { userInfo } from 'node:os';
import { posix } from 'node:path';
import { deckDataDir, hostDirs, type HostDirs } from './paths.ts';

/** Longest line either side accepts (a message is well under 1 KiB); a longer one closes the connection. */
export const MAX_LINE = 256 * 1024;

/** macOS takes 104 bytes for a socket path, Linux 108: anything longer is refused before the OS truncates it. */
export const SOCKET_PATH_MAX = 100;

/** Every Agent Deck for Orca pipe name starts so; the user name follows. */
export const PIPE_PREFIX = '\\\\.\\pipe\\orca-deck-';
/** The Windows pipe of this user: `\\.\pipe\orca-deck-<user>`, the user name kept to `[A-Za-z0-9_-]`. */
export const pipeName = (user: string): string =>
  `${PIPE_PREFIX}${user.replace(/[^A-Za-z0-9_-]/g, '_') || 'user'}`;

/** Where B listens: `bridge.sock` in the per-user data dir, or this user's named pipe on Windows. */
export function defaultSocketPath(
  h: HostDirs = hostDirs(),
  user = (): string => userInfo().username,
): string {
  if (h.platform === 'win32') return pipeName(user());
  const path = posix.join(deckDataDir(h), 'bridge.sock');
  if (Buffer.byteLength(path) > SOCKET_PATH_MAX)
    throw new Error(
      `bridge socket path is ${Buffer.byteLength(path)} bytes, over the ${SOCKET_PATH_MAX} a socket can have: ${path}`,
    );
  return path;
}

/** One message as it goes on the wire. */
export const encodeLine = (msg: unknown): string => `${JSON.stringify(msg)}\n`;

/**
 * Splits a byte stream into lines (UTF-8, without the `\n`). A line, or a tail without one yet, over `max` bytes calls
 * `onOverflow` once and nothing more is read: the caller destroys the connection.
 */
export function lineSplitter(
  onLine: (line: string) => void,
  onOverflow: () => void,
  max = MAX_LINE,
): (chunk: Buffer) => void {
  let buf: Buffer = Buffer.alloc(0);
  let over = false;
  return (chunk) => {
    if (over) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (let nl = buf.indexOf(0x0a); nl >= 0 && !over; nl = buf.indexOf(0x0a)) {
      if (nl > max) break;
      const line = buf.subarray(0, nl).toString('utf8');
      buf = buf.subarray(nl + 1);
      if (line) onLine(line);
    }
    const nl = buf.indexOf(0x0a);
    if (!over && (nl > max || (nl < 0 && buf.length > max))) {
      over = true;
      buf = Buffer.alloc(0);
      onOverflow();
    }
  };
}
