import { describe, expect, it, vi } from 'vitest';
import { makeGlobalSettings } from './global-settings.ts';

/**
 * The Stream Deck app as the SDK shows it: the global settings are one object, and the app answers a
 * read with what it holds. Reads take a tick, as a round trip to the app does, so two writes that start
 * together would read the same old value before either is stored.
 */
function fakeApp(initial: Record<string, unknown>, readMs = 10) {
  const held = { ...initial };
  const writes: Array<Record<string, unknown>> = [];
  const sd = {
    getGlobalSettings: vi.fn(async () => {
      // The app answers what it holds when asked; the answer takes a round trip to arrive.
      const answer = { ...held };
      await new Promise((r) => setTimeout(r, readMs));
      return answer;
    }),
    setGlobalSettings: vi.fn(async (s: never) => {
      const next = s as Record<string, unknown>;
      writes.push(next);
      for (const k of Object.keys(held)) delete held[k];
      Object.assign(held, next);
    }),
  };
  return { sd, held, writes };
}

describe('global settings (plugin.ts): read → merge → write, one write at a time', () => {
  it('two writes at once (the slot cache and the confirmation) keep both keys', async () => {
    // The slot cache is saved while a PI ticks the confirmation: the same moment, as far as the plugin
    // knows (both are answers to something the user did). Without the line the second write would read
    // the old object and store it without the first write's key.
    const app = fakeApp({ slots: { a: 1 }, hostAliases: { h: 'x' } });
    const settings = makeGlobalSettings(app.sd);
    await Promise.all([
      settings.set({ slots: { a: 1, b: 2 } }),
      settings.set({ quotaSwitchConfirmed: true }),
    ]);
    expect(app.held).toEqual({
      slots: { a: 1, b: 2 },
      hostAliases: { h: 'x' },
      quotaSwitchConfirmed: true,
    });
    // Each write read after the one before it was stored: the second read saw the first write.
    // The second write's content is the first write's result plus its own key: it read after the first
    // write was stored, which is the line's doing (the reads' count is nothing; their order is all).
    expect(app.writes).toHaveLength(2);
    expect(app.writes[1]).toEqual(app.held);
    expect(app.writes[1]!['slots']).toEqual({ a: 1, b: 2 });
  });

  it('many writes at once keep every key (the line is not a pair)', async () => {
    const app = fakeApp({ kept: true });
    const settings = makeGlobalSettings(app.sd);
    await Promise.all(Array.from({ length: 8 }, (_, i) => settings.set({ [`k${i}`]: i })));
    expect(app.held).toEqual(
      Object.fromEntries([['kept', true], ...Array.from({ length: 8 }, (_, i) => [`k${i}`, i])]),
    );
    expect(app.sd.setGlobalSettings).toHaveBeenCalledTimes(8);
  });

  it('a write that fails does not stop the line: the next one still merges what is stored', async () => {
    const app = fakeApp({ kept: true });
    const settings = makeGlobalSettings(app.sd);
    app.sd.setGlobalSettings.mockRejectedValueOnce(new Error('not connected'));
    await expect(settings.set({ lost: 1 })).rejects.toThrow('not connected');
    await settings.set({ after: 2 });
    expect(app.held).toEqual({ kept: true, after: 2 });
    expect(app.writes.at(-1)).toEqual({ kept: true, after: 2 });
  });

  it('without the line the same two writes lose a key (what the line is for)', async () => {
    // The merge alone, as 0.3.15's first builds had it: each write reads, then writes, with no order
    // between them. Both reads see the old object; the last write stores the old object + its own key.
    const app = fakeApp({ slots: { a: 1 }, hostAliases: { h: 'x' } });
    const naive = async (patch: Record<string, unknown>) => {
      const current = await app.sd.getGlobalSettings();
      await app.sd.setGlobalSettings({ ...current, ...patch } as never);
    };
    await Promise.all([naive({ slots: { a: 1, b: 2 } }), naive({ quotaSwitchConfirmed: true })]);
    // One of the two writes is lost: either the confirmation is gone, or the slot cache is the old one.
    const confirmationKept = app.held['quotaSwitchConfirmed'] === true;
    const slotsKept = JSON.stringify(app.held['slots']) === JSON.stringify({ a: 1, b: 2 });
    expect(confirmationKept && slotsKept).toBe(false);
    expect(app.held['hostAliases']).toEqual({ h: 'x' });
  });

  it('get answers what the app holds', async () => {
    const app = fakeApp({ a: 1 });
    const settings = makeGlobalSettings(app.sd);
    expect(await settings.get()).toEqual({ a: 1 });
  });
});
