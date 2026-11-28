import { expect, it } from 'vitest';
import { deckPusher } from './deck-push.ts';

it('pushes the deck when it changed, a count change included, and again when forced', async () => {
  let urgent = 0;
  const sent: number[] = [];
  let connected = true;
  const push = deckPusher(
    async () => ({ keys: [], attention: { urgent } }),
    (s) => (connected ? (sent.push(s.attention.urgent), true) : false),
  );
  await push();
  await push();
  expect(sent, 'unchanged: sent once').toEqual([0]);
  urgent = 2;
  await push();
  expect(sent, 'the count changed: sent').toEqual([0, 2]);
  await push(true);
  expect(sent, 'forced').toEqual([0, 2, 2]);
  connected = false;
  urgent = 1;
  await push();
  connected = true;
  await push();
  expect(sent, 'not sent while no A was there: sent on the next push').toEqual([0, 2, 2, 1]);
});
