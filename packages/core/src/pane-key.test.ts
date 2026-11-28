import { expect, it } from 'vitest';
import { paneKey } from './pane-key.ts';

it('joins tab and leaf id without changing them', () => {
  expect(paneKey('tab1', 'leaf1')).toBe('tab1:leaf1');
  const folder = 'pty:01c08ce0-a871-4445-bfbf-21f58f29dc96::/Users/me/folder@@a3639353';
  expect(paneKey(folder, folder)).toBe(`${folder}:${folder}`);
});
