import { expect, it } from 'vitest';
import type { PaneInfo } from './adapter.ts';
import { PaneRegistry } from './registry.ts';

const pane = (o: Partial<PaneInfo> & { paneKey: string }): PaneInfo => ({
  hostId: 'local',
  tabId: o.paneKey.split(':')[0] ?? '',
  leafId: o.paneKey.split(':')[1] ?? '',
  handle: 'h-' + o.paneKey,
  worktreeId: 'w',
  title: 'T',
  connected: true,
  agentType: 'claude',
  worktreePath: '/repo',
  ...o,
});

it('finds a pane by paneKey and follows rotated handles', () => {
  const r = new PaneRegistry();
  r.update([pane({ paneKey: 'a:b', handle: 'old' })]);
  expect(r.get('a:b')?.handle).toBe('old');
  r.update([pane({ paneKey: 'a:b', handle: 'new' })]);
  expect(r.get('a:b')?.handle).toBe('new');
  r.update([]);
  expect(r.get('a:b')).toBeUndefined();
});

it('prefers the pane of the named host when ids repeat across hosts', () => {
  const r = new PaneRegistry();
  r.update([
    pane({ paneKey: 't:1', handle: 'local' }),
    pane({ paneKey: 't:1', hostId: 'ssh:box', handle: 'remote' }),
  ]);
  expect(r.get('t:1', 'ssh:box')?.handle).toBe('remote');
  expect(r.get('t:1', 'local')?.handle).toBe('local');
});
