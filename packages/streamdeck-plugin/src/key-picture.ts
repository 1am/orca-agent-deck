import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

/** A larger file is not read: the key image travels to the deck on every change. */
export const KEY_PICTURE_MAX_BYTES = 5 * 1024 * 1024;

/** A data URL of a PNG or JPEG, or null when the file cannot be used (the key keeps its own mark). */
export type KeyPicture = string | null;

const sniff = (buf: Buffer): 'png' | 'jpeg' | null => {
  if (
    buf.length >= 33 &&
    buf.readUInt32BE(0) === 0x89504e47 &&
    buf.toString('latin1', 12, 16) === 'IHDR' &&
    buf.readUInt32BE(buf.length - 12) === 0 &&
    buf.toString('latin1', buf.length - 8, buf.length - 4) === 'IEND'
  )
    return 'png';
  // A JPEG starts with SOI + a marker and ends with EOI; anything else (truncated, another format) is refused.
  // A PNG ends with its IEND chunk (length 0, type, crc).
  if (
    buf.length >= 4 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff &&
    buf.at(-2) === 0xff &&
    buf.at(-1) === 0xd9
  )
    return 'jpeg';
  return null;
};

/**
 * Reads one file the user chose (the setting is a path; nothing else is read). The file must be a
 * regular PNG or JPEG of at most KEY_PICTURE_MAX_BYTES; anything else resolves null, it never throws.
 */
export async function loadKeyPicture(path: string): Promise<KeyPicture> {
  if (!isAbsolute(path)) return null;
  let kind: 'png' | 'jpeg' | null;
  try {
    const st = await stat(path);
    if (!st.isFile() || st.size > KEY_PICTURE_MAX_BYTES || st.size === 0) return null;
    const buf = await readFile(path);
    kind = sniff(buf);
    if (!kind) return null;
    return `data:image/${kind};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Pictures by path. A picture that was read is kept for the life of the plugin (it is never read
 * again, even if the file changes); a path that gave nothing is not kept, so the next time the key's
 * settings come (inspector opened, path sent again) the file is read again and may be found.
 */
export class KeyPictures {
  private readonly cache = new Map<string, Promise<KeyPicture>>();
  private readonly read: (path: string) => Promise<KeyPicture>;

  constructor(read: (path: string) => Promise<KeyPicture> = loadKeyPicture) {
    this.read = read;
  }

  get(path: unknown): Promise<KeyPicture> {
    const p = typeof path === 'string' ? path.trim() : '';
    if (!p) return Promise.resolve(null);
    let hit = this.cache.get(p);
    if (!hit) {
      hit = this.read(p).then((picture) => {
        if (!picture) this.cache.delete(p);
        return picture;
      });
      this.cache.set(p, hit);
    }
    return hit;
  }
}

/** The setting: the picture path, or empty for the key's own mark. */
export function pictureSetting(raw: unknown): string {
  return typeof raw === 'string' && raw.length <= 4096 ? raw.trim() : '';
}
