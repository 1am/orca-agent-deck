// Vitest globalSetup for the unit and integration suites: the run gets a temp home, so nothing a test does can reach
// the real Agent Deck for Orca data dir (`~/.orca-deck`, `%APPDATA%\orca-deck`). Plugin A once wrote its log there
// from a test that restored HOME before A's queued writes ran.
// Tests that need a data dir point HOME/APPDATA at their own temp dir. Anything that lands in this run's home instead
// means a test wrote outside its own dir (or after it restored the env), and fails the run.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEYS = ['HOME', 'USERPROFILE', 'APPDATA'] as const;

export default function setup(): () => void {
  const home = mkdtempSync(join(tmpdir(), 'vitest-home-'));
  const appData = join(home, 'AppData', 'Roaming');
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  process.env['HOME'] = home;
  process.env['USERPROFILE'] = home;
  process.env['APPDATA'] = appData;
  return () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    const leaked = [join(home, '.orca-deck'), join(appData, 'orca-deck')].filter((d) =>
      existsSync(d),
    );
    const listing = leaked.map((d) => `${d}: ${readdirSync(d).join(', ') || '(empty)'}`);
    rmSync(home, { recursive: true, force: true });
    if (leaked.length > 0)
      throw new Error(
        `a test wrote to the default Agent Deck for Orca data dir instead of its own temp dir:\n${listing.join('\n')}`,
      );
  };
}
