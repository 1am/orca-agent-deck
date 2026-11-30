import { describe, expect, it, vi } from 'vitest';
import { chromeProfiles } from './chrome-profiles.ts';

function profiles(infoCache: Record<string, unknown> = {}) {
  const read = vi.fn(async () =>
    JSON.stringify({
      profile: { info_cache: infoCache },
      unmapped: { name: 'ignored' },
    }),
  );
  const launch = vi.fn<(command: string, args: string[]) => Promise<void>>(async () => {});
  const isDirectory = vi.fn<(path: string) => Promise<boolean>>(async () => true);
  return {
    read,
    launch,
    isDirectory,
    chrome: chromeProfiles({ platform: 'darwin', home: '/fixture', read, launch, isDirectory }),
  };
}

describe('regular Chrome profiles', () => {
  it('uses the regular Chrome Local State and exports only folder and display names', async () => {
    const { chrome, read, launch } = profiles({
      Default: { name: '個人', user_name: 'user@example.test', gaia_name: 'other' },
      'Profile 2': { name: 'user@example.test' },
      'user@example.test': { name: 'Ignored' },
    });
    expect(await chrome.list()).toEqual([
      { directory: 'Default', name: '個人' },
      { directory: 'Profile 2', name: 'Profile 2' },
    ]);
    expect(read.mock.calls).toEqual([
      ['/fixture/Library/Application Support/Google/Chrome/Local State'],
    ]);
    expect(launch).not.toHaveBeenCalled();
  });

  it('has no route to a Canary profile or a different browser', async () => {
    const { chrome, read, launch } = profiles({ Default: { name: 'Regular' } });
    expect(await chrome.open('../Chrome Canary/Default', () => true)).toBe('missing');
    expect(read).not.toHaveBeenCalled();
    expect(await chrome.open('Canary-only profile', () => true)).toBe('missing');
    expect(read).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
  });

  it('passes shell punctuation in the directory as a single argument to the fixed application', async () => {
    const directory = `Profile '" $(printf x); -n`;
    const { chrome, launch } = profiles({ [directory]: { name: '<Profile & test>' } });
    expect(await chrome.open(directory, () => true)).toBe('requested');
    expect(launch.mock.calls).toEqual([
      ['/usr/bin/open', ['-na', 'Google Chrome', '--args', `--profile-directory=${directory}`]],
    ]);
  });

  it('does not open a removed profile or accept an unreadable list', async () => {
    const { chrome, read, launch, isDirectory } = profiles({ Default: { name: 'Regular' } });
    expect(await chrome.list()).toHaveLength(1);
    isDirectory.mockRejectedValueOnce(new Error('not a directory'));
    expect(await chrome.open('Default', () => true)).toBe('missing');
    expect(isDirectory.mock.calls).toEqual([
      ['/fixture/Library/Application Support/Google/Chrome/Default'],
    ]);
    read.mockResolvedValueOnce('{"profile":{"info_cache":{}}}');
    expect(await chrome.open('Default', () => true)).toBe('missing');
    read.mockRejectedValueOnce(new Error('unreadable'));
    expect(await chrome.open('Default', () => true)).toBe('missing');
    expect(launch).not.toHaveBeenCalled();
  });

  it('checks the key after the read and reports a launch failure without a fallback', async () => {
    const { chrome, launch } = profiles({ Default: { name: 'Regular' } });
    expect(await chrome.open('Default', () => false)).toBe('skipped');
    expect(launch).not.toHaveBeenCalled();
    launch.mockRejectedValueOnce(new Error('not installed'));
    expect(await chrome.open('Default', () => true)).toBe('failed');
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('does not read or launch on another platform', async () => {
    const { read, launch } = profiles({ Default: { name: 'Regular' } });
    const chrome = chromeProfiles({ platform: 'win32', home: '/fixture', read, launch });
    expect(await chrome.open('Default', () => true)).toBe('missing');
    expect(read).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });
});
