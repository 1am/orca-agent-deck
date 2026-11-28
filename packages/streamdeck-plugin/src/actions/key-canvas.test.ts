import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KeyCanvas, RESEND_AFTER_MS } from './key-canvas.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function key() {
  return { setImage: vi.fn(() => Promise.resolve()), setTitle: vi.fn(() => Promise.resolve()) };
}

it('does not send an unchanged image again', async () => {
  const c = new KeyCanvas();
  const k = key();
  c.add('a', k);
  await c.draw('a', k, '<svg/>');
  await c.draw('a', k, '<svg/>');
  expect(k.setImage).toHaveBeenCalledTimes(1);
  await c.draw('a', k, '<svg>2</svg>');
  expect(k.setImage).toHaveBeenCalledTimes(2);
});

it('sends the image of a key that just appeared once more, a moment later', async () => {
  const c = new KeyCanvas();
  const k = key();
  c.add('a', k);
  await c.draw('a', k, '<svg/>');
  vi.advanceTimersByTime(RESEND_AFTER_MS - 1);
  await c.draw('a', k, '<svg/>');
  expect(k.setImage).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await c.draw('a', k, '<svg/>');
  await c.draw('a', k, '<svg/>');
  vi.advanceTimersByTime(RESEND_AFTER_MS * 5);
  await c.draw('a', k, '<svg/>');
  expect(k.setImage).toHaveBeenCalledTimes(2);
});
