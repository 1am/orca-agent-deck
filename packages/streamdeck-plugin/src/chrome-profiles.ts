import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

type ChromeProfile = { directory: string; name: string };
type ChromeOpenResult = 'requested' | 'missing' | 'failed' | 'skipped';

export type ChromeProfiles = {
  list(): Promise<ChromeProfile[]>;
  open(directory: string, stillCurrent: () => boolean): Promise<ChromeOpenResult>;
};

const localState = z.object({ profile: z.object({ info_cache: z.record(z.unknown()) }) });
const profileInfo = z.object({ name: z.string().optional() });
const OPEN_TIMEOUT_MS = 3000;
const run = promisify(execFile);
// Reject path separators, address-like values and control characters before using a folder name.
// eslint-disable-next-line no-control-regex
const INVALID_PROFILE_DIRECTORY_CHARS = /[/\\@\x00-\x1f\x7f]/;

export function isProfileDirectory(directory: string): boolean {
  return (
    directory.length > 0 &&
    directory !== '.' &&
    directory !== '..' &&
    !INVALID_PROFILE_DIRECTORY_CHARS.test(directory)
  );
}

export function chromeProfiles({
  platform = process.platform,
  home = homedir(),
  read = (path: string) => readFile(path, 'utf8'),
  isDirectory = async (path: string) => (await lstat(path)).isDirectory(),
  launch = (command: string, args: string[]) => run(command, args, { timeout: OPEN_TIMEOUT_MS }),
}: {
  platform?: NodeJS.Platform;
  home?: string;
  read?: (path: string) => Promise<string>;
  isDirectory?: (path: string) => Promise<boolean>;
  launch?: (command: string, args: string[]) => Promise<unknown>;
} = {}): ChromeProfiles {
  const dataDirectory = join(home, 'Library', 'Application Support', 'Google', 'Chrome');
  const list = async (): Promise<ChromeProfile[]> => {
    if (platform !== 'darwin') return [];
    try {
      const state = localState.safeParse(
        JSON.parse(await read(join(dataDirectory, 'Local State'))),
      );
      if (!state.success) return [];
      return Object.entries(state.data.profile.info_cache).flatMap(([directory, info]) => {
        if (!isProfileDirectory(directory)) return [];
        const entry = profileInfo.safeParse(info);
        if (!entry.success) return [];
        const name = entry.data.name?.trim();
        return [{ directory, name: name && !name.includes('@') ? name : directory }];
      });
    } catch {
      return [];
    }
  };

  return {
    list,
    async open(directory, stillCurrent) {
      if (!isProfileDirectory(directory)) return 'missing';
      const profiles = await list();
      const exists =
        profiles.some((profile) => profile.directory === directory) &&
        (await isDirectory(join(dataDirectory, directory)).catch(() => false));
      if (!stillCurrent()) return 'skipped';
      if (!exists) return 'missing';
      try {
        await launch('/usr/bin/open', [
          '-na',
          'Google Chrome',
          '--args',
          `--profile-directory=${directory}`,
        ]);
        return 'requested';
      } catch {
        return 'failed';
      }
    },
  };
}
