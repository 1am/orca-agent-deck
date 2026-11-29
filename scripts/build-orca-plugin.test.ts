import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
// @ts-expect-error plain JS build script, no types
import { ORCA_BUNDLE, buildOrcaPlugin } from './build-orca-plugin.mjs';

// Orca installs plugin A from the committed orca-plugin/main.mjs: it must be what the sources build to.
it('the committed plugin A bundle is a fresh build of orca-plugin/src (run pnpm orca:build)', async () => {
  const fresh = (await buildOrcaPlugin()) as string;
  expect(readFileSync(ORCA_BUNDLE as string, 'utf8') === fresh).toBe(true);
});

it('the bundle needs nothing but node built-ins: no zod, no ws', async () => {
  const code = (await buildOrcaPlugin()) as string;
  const imports = [...code.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  expect(imports.length).toBeGreaterThan(0);
  expect(imports.every((m) => m!.startsWith('node:'))).toBe(true);
  // zod's schemas would come along as code, not as an import.
  expect(code).not.toContain('z.object(');
});
