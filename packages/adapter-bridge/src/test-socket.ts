// Tests only (not exported from the package): where a test bridge listens on this platform.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { PIPE_PREFIX } from './wire.ts';

export const isWindows = process.platform === 'win32';

/**
 * A socket path for a test server: `name` in `dir` (a temp dir) on macOS and Linux, a fresh named pipe with our
 * prefix on Windows, where a socket cannot live in a folder (production listens on `pipeName`, see `defaultSocketPath`).
 */
export const testSocketPath = (dir: string, name = 'bridge.sock'): string =>
  isWindows ? `${PIPE_PREFIX}test-${randomBytes(6).toString('hex')}` : join(dir, name);
