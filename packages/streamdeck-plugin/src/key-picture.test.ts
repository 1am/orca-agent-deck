import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KEY_PICTURE_MAX_BYTES,
  KeyPictures,
  loadKeyPicture,
  pictureSetting,
} from './key-picture.ts';

// Small synthetic files made here (no real image, no logo): a 1 x 1 PNG, a JPEG with only its
// start and end markers, and files that must be refused.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from([0xff, 0xd9]),
]);

let dir: string;
const file = async (name: string, data: Buffer | string) => {
  const p = join(dir, name);
  await writeFile(p, data);
  return p;
};

describe('loadKeyPicture', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'key-picture-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads a PNG or JPEG the user chose into a data URL', async () => {
    expect(await loadKeyPicture(await file('a.png', PNG))).toBe(
      `data:image/png;base64,${PNG.toString('base64')}`,
    );
    expect(await loadKeyPicture(await file('b.jpg', JPEG))).toBe(
      `data:image/jpeg;base64,${JPEG.toString('base64')}`,
    );
  });

  it('answers null (never throws) for a missing, empty, broken or foreign file, a folder or a relative path', async () => {
    expect(await loadKeyPicture(join(dir, 'nope.png'))).toBeNull();
    expect(await loadKeyPicture(await file('empty.png', ''))).toBeNull();
    expect(
      await loadKeyPicture(await file('cut.png', PNG.subarray(0, PNG.length - 12))),
    ).toBeNull();
    expect(
      await loadKeyPicture(await file('cut.jpg', JPEG.subarray(0, JPEG.length - 2))),
    ).toBeNull();
    expect(await loadKeyPicture(await file('gif.png', 'GIF89a....'))).toBeNull();
    expect(await loadKeyPicture(await file('text.jpg', 'not an image at all'))).toBeNull();
    expect(await loadKeyPicture(dir)).toBeNull();
    expect(await loadKeyPicture('relative/a.png')).toBeNull();
    expect(await loadKeyPicture('')).toBeNull();
  });

  it('does not read a file over 5 MB', async () => {
    const big = await file('big.png', Buffer.alloc(KEY_PICTURE_MAX_BYTES + 1));
    expect(await loadKeyPicture(big)).toBeNull();
  });

  it('reads only the one file named (a path with traversal or a sibling is not followed)', async () => {
    await file('mark.png', PNG);
    const other = await loadKeyPicture(join(dir, 'mark.png'));
    expect(other).toContain('image/png');
    expect(await loadKeyPicture(join(dir, '..', 'mark.png'))).toBeNull();
  });
});

describe('KeyPictures', () => {
  it('reads a path once and keeps it; an empty path is null without a read', async () => {
    const read = vi.fn(async (p: string) =>
      p.endsWith('.png') ? `data:image/png;base64,${p}` : null,
    );
    const pics = new KeyPictures(read);
    const one = await pics.get('/a.png');
    expect(await pics.get('/a.png')).toBe(one);
    expect(await pics.get(' /a.png ')).toBe(one);
    expect(await pics.get('')).toBeNull();
    expect(await pics.get(undefined)).toBeNull();
    expect(await pics.get(7)).toBeNull();
    expect(await pics.get('/gone.txt')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a failed read is tried again next time (the file may have appeared or been fixed)', async () => {
    let ok = false;
    const read = vi.fn(async () => (ok ? 'data:image/png;base64,AA==' : null));
    const pics = new KeyPictures(read);
    expect(await pics.get('/p.png')).toBeNull();
    expect(await pics.get('/p.png')).toBeNull();
    ok = true;
    expect(await pics.get('/p.png')).toBe('data:image/png;base64,AA==');
    expect(await pics.get('/p.png')).toBe('data:image/png;base64,AA=='); // kept once read
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('pictureSetting', () => {
  it('is the trimmed path, or empty for anything else', () => {
    expect(pictureSetting(' /a/b.png ')).toBe('/a/b.png');
    expect(pictureSetting('   ')).toBe('');
    expect(pictureSetting(undefined)).toBe('');
    expect(pictureSetting(12)).toBe('');
    expect(pictureSetting('x'.repeat(4097))).toBe('');
  });
});
