import { expect, it } from 'vitest';
import type { PaneInfo } from './adapter.ts';
import { paneKey } from './pane-key.ts';
import { paneSuffix } from './picker.ts';
import { bindingOf } from './reconciler.ts';

// A pane of a folder workspace (Orca 1.4.280): its tab and leaf ids contain `:` themselves.
const folder = (hash: string, tabHash = hash): PaneInfo => {
  const tabId = `pty:01c08ce0-a871-4445-bfbf-21f58f29dc96::/Users/me/folder@@${tabHash}`;
  const leafId = `pty:01c08ce0-a871-4445-bfbf-21f58f29dc96::/Users/me/folder@@${hash}`;
  return {
    paneKey: paneKey(tabId, leafId),
    tabId,
    leafId,
    hostId: 'local',
    handle: `h-${hash}`,
    worktreeId: '01c08ce0-a871-4445-bfbf-21f58f29dc96::/Users/me/folder',
    title: 'zsh',
    connected: true,
    agentType: null,
  };
};

it('a binding keeps the tab and leaf ids Orca listed, not parts of the pane key', () => {
  const p = folder('a3639353');
  const b = bindingOf(p);
  expect(b.paneKey).toBe(p.paneKey);
  expect(b.tabId).toBe(p.tabId);
  expect(b.leafId).toBe(p.leafId);
});

it('"pane N" counts the panes of the same folder workspace tab only', () => {
  const one = folder('aaaa0001', 'tab00001');
  const two = folder('aaaa0002', 'tab00001');
  const other = folder('bbbb0001', 'tab00002');
  const panes = [one, two, other];
  expect(paneSuffix(one, panes)).toBe('pane 1');
  expect(paneSuffix(two, panes)).toBe('pane 2');
  expect(paneSuffix(other, panes)).toBe('');
});
