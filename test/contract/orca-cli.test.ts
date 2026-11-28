// Runs against a real Orca. Skipped unless ORCA_CONTRACT=1. Run after every Orca update.
import { describe, expect, it } from 'vitest';
import { CliAdapter } from '../../packages/adapter-cli/src/index.ts';

describe.skipIf(process.env['ORCA_CONTRACT'] !== '1')('orca CLI contract', () => {
  const a = new CliAdapter();
  it('status is healthy and supported', async () => {
    const h = await a.health();
    expect(h.orcaRunning).toBe(true);
    expect(h.unsupported).toBe(false);
  });
  it('terminal list + worktree ps match our schemas', async () => {
    const s = await a.snapshot();
    expect(s.panes.length).toBeGreaterThan(0);
    for (const p of s.panes) {
      // The ids come from the listing and may contain `:` (a folder workspace): never split the key.
      expect(p.tabId).not.toBe('');
      expect(p.leafId).not.toBe('');
      expect(p.paneKey).toBe(`${p.tabId}:${p.leafId}`);
    }
  });
  it('the listed tab and leaf ids are the ones Orca reports for each terminal', async () => {
    const { execFileSync } = await import('node:child_process');
    const { resolveOrcaBinCached } = await import('../../packages/adapter-cli/src/resolve-bin.ts');
    const { bin } = await resolveOrcaBinCached();
    const raw = JSON.parse(
      execFileSync(bin, ['terminal', 'list', '--json'], { encoding: 'utf8' }),
    ) as { result: { terminals: { handle: string; tabId: string; leafId: string }[] } };
    const byHandle = new Map(raw.result.terminals.map((t) => [t.handle, t]));
    const s = await a.snapshot();
    for (const p of s.panes.filter((q) => !q.environment)) {
      const t = byHandle.get(p.handle);
      if (!t) continue;
      expect([p.tabId, p.leafId]).toEqual([t.tabId, t.leafId]);
    }
  });
  it('host list has the local host', async () => {
    expect((await a.listHosts()).some((h) => h.kind === 'local')).toBe(true);
  });
});
