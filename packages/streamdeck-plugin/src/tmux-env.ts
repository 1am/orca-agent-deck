import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmuxMissingVars } from '@orca-agent-deck/core';

// Stream Deck starts plugins with a minimal PATH, so look where tmux is usually installed.
const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) =>
  existsSync(p),
);
const TMUX_TTL_MS = 60_000;
let tmux: { missing: string[] | null; at: number } = { missing: null, at: 0 };

/** Re-reads tmux's update-environment; no tmux or no server running = not checked (null). */
export function readTmux(): Promise<void> {
  if (!TMUX) return Promise.resolve();
  return new Promise((done) =>
    execFile(TMUX, ['show-options', '-g', 'update-environment'], { timeout: 2000 }, (err, out) => {
      tmux = { missing: err ? null : tmuxMissingVars(out), at: Date.now() };
      done();
    }),
  );
}

/** Hook variables this machine's tmux does not pass on; null when not checked. Starts a re-read when stale. */
export function tmuxMissing(): string[] | null {
  if (Date.now() - tmux.at > TMUX_TTL_MS) {
    tmux.at = Date.now();
    void readTmux();
  }
  return tmux.missing;
}

/** This machine's tmux was checked and passes the hook variables on (what the hint needs to look past it). */
export const tmuxLocalEnvOk = (): boolean => tmuxMissing()?.length === 0;
