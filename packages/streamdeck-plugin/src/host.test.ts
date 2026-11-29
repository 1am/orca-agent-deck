import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { SDK_CALLS } from './host.ts';

it('the sources call only SDK members listed in the allowlist', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) files.push(join(d, e.name));
    }
  };
  walk(dir);
  const used = new Set<string>();
  for (const f of files)
    for (const m of readFileSync(f, 'utf8').matchAll(/\bstreamDeck\.([a-zA-Z]+(?:\.[a-zA-Z]+)?)/g))
      used.add(m[1]!);
  const listed = new Set(Object.keys(SDK_CALLS));
  const unlisted = [...used].filter((u) => !listed.has(u) && !listed.has(u.split('.')[0]!));
  expect(unlisted, 'add these to SDK_CALLS in host.ts after checking both hosts').toEqual([]);
});
