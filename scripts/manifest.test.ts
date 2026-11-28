import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (file: string) =>
  JSON.parse(readFileSync(join(root, file), 'utf8')) as {
    contributes: {
      commands: { id: string; when?: string }[];
      keybindings: { command: string; key: string; when?: string }[];
      panels: { entry: string }[];
    };
  };

it('every shortcut belongs to a command the plugin contributes, once per chord', () => {
  const { commands, keybindings } = read('orca-plugin/orca-plugin.json').contributes;
  const ids = new Set(commands.map((c) => c.id));
  for (const k of keybindings) {
    expect(ids.has(k.command), k.command).toBe(true);
    // A shortcut may only restate its command's `when`.
    expect(k.when ?? commands.find((c) => c.id === k.command)?.when).toBe(
      commands.find((c) => c.id === k.command)?.when,
    );
  }
  const chords = keybindings.map((k) => k.key.toLowerCase());
  expect(new Set(chords).size).toBe(chords.length);
});

it('the repository-root manifest carries the same contributions, with panel files under orca-plugin/', () => {
  const plugin = read('orca-plugin/orca-plugin.json').contributes;
  expect(read('orca-plugin.json').contributes).toEqual({
    ...plugin,
    panels: plugin.panels.map((p) => ({
      ...p,
      entry: `orca-plugin/${p.entry}`,
    })),
  });
});

it('the version the Orca plugin reports in its bridge hello is the release version', async () => {
  // `A connected: Orca <api>, plugin <version>` in the Stream Deck log prints what plugin A sent in
  // its hello: PLUGIN_VERSION, read from the orca-plugin.json that ships beside main.mjs. Every
  // manifest of the release must carry the same number, so an installed A of this release logs it.
  const main = '../orca-plugin/main.mjs'; // plain JS, no types
  const { PLUGIN_VERSION } = (await import(/* @vite-ignore */ main)) as { PLUGIN_VERSION: string };
  const version = (
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  ).version;
  expect(PLUGIN_VERSION).toBe(version);
  for (const file of [
    'orca-plugin.json',
    'orca-plugin/orca-plugin.json',
    'packages/streamdeck-plugin/package.json',
  ])
    expect(
      (JSON.parse(readFileSync(join(root, file), 'utf8')) as { version: string }).version,
      file,
    ).toBe(version);
  const sd = JSON.parse(
    readFileSync(
      join(root, 'packages/streamdeck-plugin/pl.1am.orca-agent-deck.sdPlugin/manifest.json'),
      'utf8',
    ),
  ) as { Version: string };
  expect(sd.Version).toBe(`${version}.0`);
  expect(PLUGIN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});
