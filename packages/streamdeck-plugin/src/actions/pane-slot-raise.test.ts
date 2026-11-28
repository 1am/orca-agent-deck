import { beforeEach, describe, expect, it, vi } from 'vitest';

const sd = vi.hoisted(() => ({
  ui: {},
  logger: { info: vi.fn() },
  devices: [] as unknown[],
}));
vi.mock('@elgato/streamdeck', () => ({
  default: sd,
  action: () => (target: unknown) => target,
  // The SDK's action list, as `keyOfSlot` reads it: no keys here, so the Orca panel picks nothing.
  SingletonAction: class {
    actions = { find: () => undefined, some: () => false };
  },
}));

const { PaneSlot } = await import('./pane-slot.ts');
const lines = () => sd.logger.info.mock.calls.map((c) => String(c[0]));

describe('deck gestures that change the Orca panel bring Orca to the front', () => {
  const make = (picker: { selecting: boolean; pick: boolean; open: boolean | 'hidden' }) => {
    const c = { press: vi.fn(async () => 'focused'), slotHost: () => null, refresh: vi.fn() };
    const raise = vi.fn(async () => {});
    const slot = new PaneSlot(
      async () => c as never,
      {
        selecting: () => picker.selecting,
        pick: () => picker.pick,
        open: async () => picker.open,
      },
      raise,
    );
    vi.spyOn(slot, 'keyOfSlot').mockReturnValue(3);
    const tap = async () => {
      const a = { action: { id: 'slot-1', showAlert: vi.fn() } } as never;
      slot.onKeyDown(a);
      await slot.onKeyUp(a);
    };
    return { c, raise, slot, tap };
  };

  it('a tap that selects a key in the panel raises Orca once and focuses nothing', async () => {
    const { c, raise, tap } = make({ selecting: true, pick: true, open: false });
    await tap();
    expect(raise).toHaveBeenCalledOnce();
    expect(c.press).not.toHaveBeenCalled();
  });

  it('a hold that opens the panel raises Orca once', async () => {
    const { raise, slot } = make({ selecting: false, pick: false, open: true });
    await (slot as never as { onHold(s: string): Promise<void> }).onHold('slot-1');
    expect(raise).toHaveBeenCalledOnce();
  });

  it('a hold that hid the sidebar (panel already in view) does not raise Orca', async () => {
    const { raise, slot } = make({ selecting: false, pick: false, open: 'hidden' });
    await (slot as never as { onHold(s: string): Promise<void> }).onHold('slot-1');
    expect(raise).not.toHaveBeenCalled();
  });

  it('a hold that could not open the panel does not raise', async () => {
    const { raise, slot } = make({ selecting: false, pick: false, open: false });
    await (slot as never as { onHold(s: string): Promise<void> }).onHold('slot-1');
    expect(raise).not.toHaveBeenCalled();
  });

  it('a plain focus press is left to the controller (it raises itself)', async () => {
    const { c, raise, tap } = make({ selecting: false, pick: false, open: false });
    await tap();
    expect(c.press).toHaveBeenCalledOnce();
    expect(raise).not.toHaveBeenCalled();
  });
});

describe('a pane key answers a press on the key and in the log (0.3.10)', () => {
  beforeEach(() => sd.logger.info.mockClear());

  /** A slot whose controller's press answers `r`; the key's context is long, as Stream Deck's are. */
  const make = (r: 'focused' | 'failed' | 'unmapped') => {
    const c = { press: vi.fn(async () => r), slotHost: () => null, refresh: vi.fn() };
    const slot = new PaneSlot(async () => c as never);
    const showAlert = vi.fn();
    const a = { action: { id: '5D2027AB-1234-4abc-9def-0123456789ab', showAlert } } as never;
    const tap = async () => {
      slot.onKeyDown(a);
      await slot.onKeyUp(a);
    };
    return { c, slot, a, tap, showAlert };
  };

  it.each(['focused', 'failed', 'unmapped'] as const)(
    'press -> %s: one line before, one with the result; the context is cut to 6 characters',
    async (r) => {
      const { tap } = make(r);
      await tap();
      expect(lines()[0]).toBe('press slot=5D2027');
      expect(lines()[1]).toMatch(new RegExp(`^press slot=5D2027 -> ${r} \\d+ms$`));
      expect(lines().join('\n')).not.toContain('0123456789');
    },
  );

  it('a failed press shows the alert', async () => {
    const { tap, showAlert } = make('failed');
    await tap();
    expect(showAlert).toHaveBeenCalledTimes(1);
  });

  it('a key with no pane (unmapped) no longer keeps silent: the alert', async () => {
    const { tap, showAlert } = make('unmapped');
    await tap();
    expect(showAlert).toHaveBeenCalledTimes(1);
  });

  it('a key with no pane also says why on the key: 「割り当てなし」for the hint time, then its own image', async () => {
    const { slot, tap } = make('unmapped');
    await tap();
    expect(
      (slot as never as { hints: Map<string, { text: string }> }).hints.get(
        '5D2027AB-1234-4abc-9def-0123456789ab',
      )?.text,
    ).toBe('割り当てなし');
  });

  it('a focused press shows nothing over the key', async () => {
    const { tap, showAlert } = make('focused');
    await tap();
    expect(showAlert).not.toHaveBeenCalled();
  });

  it('a keyUp with no keyDown before it is taken as a tap and logged as such (0.3.10: the host dropped the keyDown)', async () => {
    const { c, slot, a, showAlert } = make('unmapped');
    await slot.onKeyUp(a);
    expect(c.press).toHaveBeenCalledOnce();
    expect(showAlert).toHaveBeenCalledTimes(1);
    expect(lines()).toHaveLength(3);
    expect(lines()[0]).toBe('keyUp without keyDown slot=5D2027: taken as a tap');
    expect(lines()[1]).toBe('press slot=5D2027');
    expect(lines()[2]).toMatch(/^press slot=5D2027 -> unmapped \d+ms$/);
  });

  it('a keyUp after a hold fired is not "without keyDown" and not a press', async () => {
    const { c, slot, a } = make('focused');
    vi.useFakeTimers();
    try {
      slot.onKeyDown(a);
      await vi.advanceTimersByTimeAsync(1100); // the hold fires (the panel is not opened: nothing to log but the hold line)
      await slot.onKeyUp(a);
    } finally {
      vi.useRealTimers();
    }
    expect(lines().some((l) => l.startsWith('keyUp without keyDown'))).toBe(false);
    expect(lines().some((l) => l.startsWith('hold slot=5D2027 -> '))).toBe(true);
    expect(c.press).not.toHaveBeenCalled();
  });
});
