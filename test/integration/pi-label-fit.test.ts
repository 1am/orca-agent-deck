import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The Pane inspector's list in a real browser (0.3.12, 低-1 of the 0.3.11 review). The native list
// draws a group label in bold and cuts it at its right edge with no sign, which no DOM assertion can
// see; scripts/pi-label-fit.mjs renders the page in headless Chrome at the width of a Stream Deck +
// settings pane and asks the browser how wide each label is as the list draws it, and how much room
// the list has for it. Skipped where Chrome is not installed.
const root = fileURLToPath(new URL('../..', import.meta.url));
const plugin = join(root, 'packages/streamdeck-plugin/pl.1am.orca-agent-deck.sdPlugin');
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

describe('the Pane inspector list, drawn (headless Chrome)', () => {
  it.skipIf(!existsSync(chrome))(
    'every group label fits the room the real list has, and a long branch name keeps its end',
    () => {
      const png = join(mkdtempSync(join(tmpdir(), 'pi-label-fit-')), 'pane-labels.png');
      const r = spawnSync('node', [join(root, 'scripts/pi-label-fit.mjs'), plugin, '--out', png], {
        encoding: 'utf8',
        timeout: 120_000,
      });
      const report = JSON.parse(r.stdout ?? '{}') as {
        clientWidth: number;
        room: number;
        font: string;
        png?: boolean;
        labels: { label: string; width: number; fits: boolean }[];
      };
      expect(report.labels?.length).toBeGreaterThan(0);
      // Measured as the list draws it: the list's own font, bold; a 260 px pane's list is 242 px inside.
      expect(report.font).toMatch(/^bold \d+px /);
      expect(report.clientWidth).toBeGreaterThanOrEqual(240);
      expect(report.room).toBe(report.clientWidth - 8);
      for (const l of report.labels) expect(l.width, l.label).toBeLessThanOrEqual(report.room);
      // The long host > repo > branch paths: cut in the middle, the branch's end whole, the host's start kept.
      const long = report.labels.filter((l) => l.label.includes('…'));
      expect(long).toHaveLength(2);
      for (const l of long) {
        expect(l.label.endsWith('wip/20261128-agent-deck-v034')).toBe(true);
        expect(l.label.startsWith('local')).toBe(true);
      }
      // A label that fits is left alone.
      expect(report.labels.map((l) => l.label)).toContain('local > stablyai-orca > main');
      expect(r.status).toBe(0);
      expect(report.png).toBe(true);
    },
    120_000,
  );
});
