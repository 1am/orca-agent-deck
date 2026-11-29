import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { isPrivateFile } from './paths.ts';
import { PROTOCOL_VERSION } from './version.ts';

export const discoveryFile = z.object({
  v: z.literal(PROTOCOL_VERSION),
  /** The unix socket (a named pipe on Windows) B listens on. */
  socket: z.string().min(1),
  token: z.string().min(1),
  pid: z.number().int(),
});
export type Discovery = z.infer<typeof discoveryFile>;

export async function writeDiscovery(path: string, d: Discovery): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // mkdir applies the umask and keeps the mode of an existing dir: fix it on every start
  if (process.platform !== 'win32') await chmod(dir, 0o700);
  // Write a fresh file and rename it over the target: writing in place would follow a symlink
  // planted at `path`, rename replaces the link itself.
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(d), { mode: 0o600 });
  // writeFile keeps the mode of a pre-existing file
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

/** Returns null when the file is missing, malformed or not private (see isPrivateFile). */
export async function readDiscovery(path: string): Promise<Discovery | null> {
  try {
    if (!(await isPrivateFile(path))) return null;
    return discoveryFile.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

export async function removeDiscovery(path: string): Promise<void> {
  await rm(path, { force: true });
}
