import { beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('@elgato/streamdeck', () => ({
  default: { ui: {}, logger: log, devices: [] },
  action: () => (target: unknown) => target,
  SingletonAction: class {},
}));

const { InfoKey, NOTHING_MS } = await import('./info-key.ts');
type PressResult = 'ok' | 'failed' | 'nothing';
const { AttentionKey } = await import('./attention.ts');
const { StatusKey } = await import('./status.ts');

/** A key as the SDK hands it; `id` is the Stream Deck context (long, so a log line must cut it). */
const key = (id: string) => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the SDK hands the image back
  const setImage = vi.fn(async (_img: string) => {});
  return {
    id,
    isKey: () => true,
    setImage,
    setTitle: vi.fn(async () => {}),
    showOk: vi.fn(async () => {}),
    showAlert: vi.fn(async () => {}),
  };
};
const lines = () => log.info.mock.calls.map((c) => String(c[0]));

describe('an info key answers every press on the key and in the log (0.3.10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    log.info.mockClear();
  });

  /** A Status key (the smallest info key) whose controller refresh answers as `refresh` says. */
  const status = async (refresh: () => Promise<void>) =>
    new StatusKey(async () => ({ refresh }) as never);

  it('a press that works: showOk, and one line before and one after it', async () => {
    const k = key('AB6415F0-1234-4abc-9def-0123456789ab');
    await (await status(async () => {})).onKeyDown({ action: k } as never);
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(k.showAlert).not.toHaveBeenCalled();
    expect(k.setImage).not.toHaveBeenCalled(); // the key's image stays as it is
    expect(lines()[0]).toBe('press Status key=AB6415');
    expect(lines()[1]).toMatch(/^press Status key=AB6415 -> ok \d+ms$/);
    expect(lines()).toHaveLength(2);
    // The whole context never reaches the log.
    expect(lines().join('\n')).not.toContain('0123456789');
  });

  it('a press whose result is failed (no throw): showAlert, and the result line says failed', async () => {
    // A Quota-like key whose press answers failed.
    class Failing extends InfoKey {
      protected readonly kind = 'Quota';
      protected override model() {
        return { tone: 'idle' as const, value: '-', caption: '' };
      }
      protected async press(): Promise<PressResult> {
        return 'failed';
      }
    }
    const k = key('K1');
    await new Failing(async () => ({}) as never).onKeyDown({ action: k } as never);
    expect(k.showAlert).toHaveBeenCalledTimes(1);
    expect(k.showOk).not.toHaveBeenCalled();
    expect(lines()).toHaveLength(2);
    expect(lines()[1]).toMatch(/^press Quota key=K1 -> failed \d+ms$/);
  });

  it('a press that throws: the alert, and only the error name is logged (its message may carry runtime text)', async () => {
    class Boom extends Error {
      name = 'RuntimeUnavailableError';
    }
    const k = key('K1');
    await (
      await status(async () => {
        throw new Boom('secret@example.test token=abc');
      })
    ).onKeyDown({ action: k } as never);
    expect(k.showAlert).toHaveBeenCalledTimes(1);
    expect(k.showOk).not.toHaveBeenCalled();
    expect(lines()).toHaveLength(3);
    expect(lines()[1]).toBe('press Status key=K1 error=RuntimeUnavailableError');
    expect(lines()[2]).toMatch(/^press Status key=K1 -> failed \d+ms$/);
    expect(lines().join('\n')).not.toContain('example');
    expect(lines().join('\n')).not.toContain('token');
  });

  it('the result is one of ok / failed / nothing', () => {
    const r: PressResult[] = ['ok', 'failed', 'nothing'];
    expect(r).toHaveLength(3);
    expect(NOTHING_MS).toBeGreaterThan(0);
  });

  it('a key that cannot take the alert (gone, host asleep) still has its log line', async () => {
    const k = key('K1');
    k.showAlert.mockRejectedValueOnce(new Error('key gone'));
    await (
      await status(async () => {
        throw new Error('x');
      })
    ).onKeyDown({ action: k } as never);
    expect(lines()).toHaveLength(3);
    expect(lines()[1]).toBe('press Status key=K1 error=Error');
    expect(lines()[2]).toMatch(/^press Status key=K1 -> failed \d+ms$/);
  });
});

describe('the Attention key with nothing waiting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    log.info.mockClear();
  });

  const attention = (r: 'focused' | 'failed' | 'unmapped') =>
    new AttentionKey(
      async () =>
        ({
          pressAttention: async () => r,
          refresh: async () => {},
          overview: () => ({ mode: 'live' }),
        }) as never,
    );

  it('says "nothing" (not a failure): the key shows a green OK over 待ちなし for a moment, no alert, no ok mark', async () => {
    const k = key('K1');
    const a = attention('unmapped');
    // The key is on the deck (its image was drawn once); only the mark may be sent for a press.
    await a.onWillAppear({ action: k, payload: {} } as never);
    k.setImage.mockClear();
    log.info.mockClear(); // the appear line is not the press's
    await a.onKeyDown({ action: k } as never);
    expect(k.showAlert).not.toHaveBeenCalled();
    expect(k.showOk).not.toHaveBeenCalled();
    expect(k.setImage).toHaveBeenCalledTimes(1);
    const svg = decodeURIComponent(String(k.setImage.mock.calls[0]![0]));
    expect(svg).toContain('data-state="completed" data-label="待ちなし" data-line2="OK"');
    expect(svg).toContain('待ちなし');
    expect(lines()[1]).toMatch(/^press Attention key=K1 -> nothing \d+ms$/);
  });

  it('a pane that needed you: ok, showOk, nothing drawn over the key', async () => {
    const k = key('K1');
    await attention('focused').onKeyDown({ action: k } as never);
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(k.setImage).not.toHaveBeenCalled();
    expect(lines()[1]).toMatch(/-> ok/);
  });

  it('a focus that failed: the alert', async () => {
    const k = key('K1');
    await attention('failed').onKeyDown({ action: k } as never);
    expect(k.showAlert).toHaveBeenCalledTimes(1);
    expect(lines()[1]).toMatch(/-> failed/);
  });
});

describe('InfoKey.base', () => {
  it('is the class the Status, Attention, Quota and Bot keys extend', async () => {
    const { QuotaKey } = await import('./quota.ts');
    const { BotKey } = await import('./bot.ts');
    for (const K of [StatusKey, AttentionKey, QuotaKey, BotKey])
      expect(Object.getPrototypeOf(K.prototype)).toBe(InfoKey.prototype);
  });
});

describe('the Attention key says when the Pane keys are not in view (0.3.10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    log.info.mockClear();
  });

  const attention = () =>
    new AttentionKey(
      async () =>
        ({
          pressAttention: async () => 'unmapped',
          refresh: async () => {},
          overview: () => ({ mode: 'live' }),
        }) as never,
    );

  it('no Pane key disappeared: the key is as before', async () => {
    const { presence } = await import('../presence.ts');
    presence.paneKeys = 0;
    presence.paneKeysGoneAt = 0;
    const svg = ((await attention()) as never as { draw(id: string, m: unknown): string }).draw(
      'K1',
      { tone: 'unmapped', value: '0', caption: '待ちなし' },
    );
    expect(svg).not.toContain('Pane キー不在');
  });

  it('every Pane key gone less than a minute ago: a note over the top of the key, for a minute', async () => {
    const { presence, paneKeysNotInView, PANE_KEYS_GONE_MS } = await import('../presence.ts');
    presence.paneKeys = 0;
    presence.paneKeysGoneAt = Date.now();
    expect(paneKeysNotInView()).toBe(true);
    const key = attention() as never as { draw(id: string, m: unknown): string };
    const svg = key.draw('K1', { tone: 'unmapped', value: '0', caption: '待ちなし' });
    expect(svg).toContain('Pane キー不在');
    expect(svg).toContain('待ちなし'); // the count stays readable below the note
    expect(svg.match(/<svg /g)).toHaveLength(1);
    // each line fits the 136 px strip (CJK is a full em, the rest ~.6)
    for (const [, line = ''] of svg.matchAll(/<text x="72" y="(?:17|30)"[^>]*>([^<]*)<\/text>/g)) {
      const width = [...line].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 11 : 6.6), 0);
      expect(width).toBeLessThanOrEqual(124);
    }
    vi.advanceTimersByTime(PANE_KEYS_GONE_MS + 1);
    expect(paneKeysNotInView()).toBe(false);
    expect(key.draw('K1', { tone: 'unmapped', value: '0', caption: '待ちなし' })).not.toContain(
      'Pane キー不在',
    );
  });

  it('a Pane key in view: no note, whatever went before', async () => {
    const { presence, paneKeysNotInView } = await import('../presence.ts');
    presence.paneKeys = 2;
    presence.paneKeysGoneAt = Date.now();
    expect(paneKeysNotInView()).toBe(false);
  });
});
