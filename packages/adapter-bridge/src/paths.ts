// Shared with plugin A (orca-plugin/src), which bundles it: no zod, no ws, only node built-ins.
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

/** What the data dir depends on; tests pass another platform or home. */
export interface HostDirs {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  homedir: string;
}

/** This process's platform, environment and home dir. */
export const hostDirs = (): HostDirs => ({
  platform: process.platform,
  env: process.env,
  homedir: homedir(),
});

/**
 * Per-user folder of the bridge discovery file, the slot mappings and plugin A's log: `%APPDATA%\orca-deck` on
 * Windows, `~/.orca-deck` elsewhere.
 */
export function deckDataDir({ platform, env, homedir: home }: HostDirs = hostDirs()): string {
  return platform === 'win32'
    ? // A worker can start without APPDATA in its environment: fall back to the same per-user folder.
      win32.join(env['APPDATA'] || win32.join(home, 'AppData', 'Roaming'), 'orca-deck')
    : posix.join(home, '.orca-deck');
}

export function defaultDiscoveryPath(h: HostDirs = hostDirs()): string {
  return (h.platform === 'win32' ? win32 : posix).join(deckDataDir(h), 'bridge.json');
}

/**
 * True when `path` is a regular file (not a symlink) owned by the current user and not readable
 * by group or other. Files in the discovery dir carry the bridge token or the Orca runtime token,
 * so anything else is not trusted. On Windows, where modes and uids mean nothing, only the
 * regular-file check applies and the profile ACL does the rest.
 */
export async function isPrivateFile(path: string): Promise<boolean> {
  try {
    const st = await lstat(path);
    if (process.platform === 'win32') return st.isFile();
    return st.isFile() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0;
  } catch {
    return false;
  }
}
