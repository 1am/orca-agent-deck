import { beforeEach, describe, expect, it, vi } from 'vitest';

const rename = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', async (real) => ({
  ...(await real<typeof import('node:fs/promises')>()),
  rename,
}));

const { renameRetrying } = await import('./discovery.ts');

const busy = (code: string) => Object.assign(new Error(code), { code });
const fast = { delaysMs: [0, 0, 0] };

describe('renameRetrying', () => {
  // A block body: a function returned from beforeEach runs as its teardown, and mockReset returns the mock.
  beforeEach(() => {
    rename.mockReset();
  });

  it('retries on Windows while another process holds the target open', async () => {
    rename
      .mockRejectedValueOnce(busy('EPERM'))
      .mockRejectedValueOnce(busy('EBUSY'))
      .mockResolvedValueOnce(undefined);
    await renameRetrying('a.tmp', 'a', { platform: 'win32', ...fast });
    expect(rename).toHaveBeenCalledTimes(3);
  });

  it('gives up on Windows after the last delay and throws the error', async () => {
    rename.mockImplementation(async () => {
      throw busy('EACCES');
    });
    await expect(renameRetrying('a.tmp', 'a', { platform: 'win32', ...fast })).rejects.toThrow(
      'EACCES',
    );
    expect(rename).toHaveBeenCalledTimes(4);
  });

  it('does not retry elsewhere, nor on other errors', async () => {
    rename.mockImplementation(async () => {
      throw busy('EPERM');
    });
    await expect(renameRetrying('a.tmp', 'a', { platform: 'linux', ...fast })).rejects.toThrow();
    rename.mockReset().mockImplementation(async () => {
      throw busy('ENOENT');
    });
    await expect(renameRetrying('a.tmp', 'a', { platform: 'win32', ...fast })).rejects.toThrow();
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
