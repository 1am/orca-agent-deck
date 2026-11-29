import { beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('@elgato/streamdeck', () => ({
  default: { ui: {}, logger: log, devices: [] },
  action: () => (target: unknown) => target,
  SingletonAction: class {},
}));

const { InfoKey, NOTHING_MS, KEPT_MS } = await import('./info-key.ts');
type PressResult = 'ok' | 'failed' | 'nothing' | 'kept';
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

  /** A Status key (the smallest info key) whose controller refresh answers as `refresh` says (a fresh read). */
  const status = async (refresh: () => Promise<void>) =>
    new StatusKey(async () => ({ refresh, readOutcome: () => 'ok' }) as never);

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

  it('the result is one of ok / failed / nothing / kept', async () => {
    const r: PressResult[] = ['ok', 'failed', 'nothing', 'kept'];
    expect(r).toHaveLength(4);
    expect(NOTHING_MS).toBeGreaterThan(0);
    expect(KEPT_MS).toBeGreaterThanOrEqual(1000);
    expect(KEPT_MS).toBeLessThanOrEqual(1500);
    // The type is the implementation's: every value it names is one the implementation compares with.
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('./info-key.ts', import.meta.url), 'utf8');
    expect(src).toContain("export type PressResult = 'ok' | 'failed' | 'nothing' | 'kept';");
  });

  it('a kept press (nothing new read): the key shows its kept mark for KEPT_MS, no OK, no alert, the key without a mark shows nothing', async () => {
    class Keeping extends InfoKey {
      protected readonly kind = 'Quota';
      readonly keptMarks = vi.fn((id: string) => (id ? '<svg>kept mark</svg>' : ''));
      protected override model() {
        return { tone: 'idle' as const, value: '-', caption: '' };
      }
      protected async press(): Promise<PressResult> {
        return 'kept';
      }
      protected override keptMark(id: string): string | undefined {
        return this.keptMarks(id);
      }
    }
    const k = key('K1');
    const keeping = new Keeping(async () => ({ refresh: async () => {} }) as never);
    await keeping.onWillAppear({ action: k, payload: {} } as never);
    k.setImage.mockClear();
    log.info.mockClear();
    await keeping.onKeyDown({ action: k } as never);
    expect(keeping.keptMarks).toHaveBeenCalledWith('K1');
    expect(k.showOk).not.toHaveBeenCalled();
    expect(k.showAlert).not.toHaveBeenCalled();
    expect(k.setImage).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(String(k.setImage.mock.calls[0]![0]))).toContain('kept mark');
    expect(lines()[1]).toMatch(/^press Quota key=K1 -> kept \d+ms$/); // the log line is unchanged
    // The key's own image comes back after KEPT_MS, not before.
    await vi.advanceTimersByTimeAsync(KEPT_MS - 100);
    expect(k.setImage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(k.setImage).toHaveBeenCalledTimes(2);
    expect(decodeURIComponent(String(k.setImage.mock.calls[1]![0]))).not.toContain('kept mark');
    // A key that gives no kept mark keeps its image (nothing is sent).
    class Bare extends Keeping {}
    const b = key('K2');
    const bare = new Bare(async () => ({ refresh: async () => {} }) as never);
    await bare.onKeyDown({ action: b } as never);
    expect(b.setImage).not.toHaveBeenCalled();
    expect(b.showOk).not.toHaveBeenCalled();
    expect(b.showAlert).not.toHaveBeenCalled();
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

  it('the read that `DeckController.refresh` does not throw for (0.3.11): Orca down, a reply that did not parse, a read that gave up, or no fresh read are the alert, never OK', async () => {
    // `refresh` keeps the keys' last view and does not throw when Orca is down, answers something
    // that does not parse, or hangs past its deadline; 0.3.10 said OK for all of these.
    for (const read of ['failed', 'timeout', 'reused'] as const) {
      log.info.mockClear();
      const k = key('K1');
      const refresh = vi.fn(async () => {});
      const s = new StatusKey(async () => ({ refresh, readOutcome: () => read }) as never);
      await s.onKeyDown({ action: k } as never);
      expect(refresh).toHaveBeenCalledWith([], { force: true });
      expect(k.showAlert).toHaveBeenCalledTimes(1);
      expect(k.showOk).not.toHaveBeenCalled();
      expect(lines()[1]).toMatch(/^press Status key=K1 -> failed \d+ms$/);
    }
  });

  it('a fresh listing: the OK mark', async () => {
    const k = key('K1');
    const s = new StatusKey(
      async () => ({ refresh: async () => {}, readOutcome: () => 'ok' }) as never,
    );
    await s.onKeyDown({ action: k } as never);
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(k.showAlert).not.toHaveBeenCalled();
  });
});

describe('the Attention key with nothing waiting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    log.info.mockClear();
  });

  /** An Attention key whose Orca reads `read` (how the last refresh ended) and whose press answers `r`. */
  const attention = (
    r: 'focused' | 'failed' | 'unmapped',
    read: 'ok' | 'failed' | 'reused' | 'timeout' = 'ok',
  ) =>
    new AttentionKey(
      async () =>
        ({
          pressAttention: async () => r,
          refresh: async () => {},
          readOutcome: () => read,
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

  it('Orca did not answer (0.3.11: not「待ちなし」): the alert, no OK over 待ちなし, logged failed', async () => {
    // 0.3.10 mapped `unmapped` to `nothing` whether or not Orca had been read: an unreadable Orca
    // lists no urgent panes, so「待ちなし」was shown for a failure.
    for (const read of ['failed', 'timeout', 'reused'] as const) {
      log.info.mockClear();
      const k = key('K1');
      await attention('unmapped', read).onKeyDown({ action: k } as never);
      expect(k.showAlert).toHaveBeenCalledTimes(1);
      expect(k.showOk).not.toHaveBeenCalled();
      expect(k.setImage).not.toHaveBeenCalled();
      expect(lines()[0]).toBe('press Attention key=K1');
      expect(lines()[1]).toMatch(/^press Attention key=K1 -> failed \d+ms$/);
    }
  });

  it('Orca answered but nothing is urgent: 待ちなし, read from a listing that is fresh (refresh is forced)', async () => {
    const refresh = vi.fn(async () => {});
    const k = key('K1');
    const a = new AttentionKey(
      async () =>
        ({
          pressAttention: async () => 'unmapped',
          refresh,
          readOutcome: () => 'ok',
          overview: () => ({ mode: 'live' }),
        }) as never,
    );
    await a.onKeyDown({ action: k } as never);
    expect(refresh).toHaveBeenCalledWith([], { force: true });
    expect(k.showAlert).not.toHaveBeenCalled();
    expect(lines()[1]).toMatch(/-> nothing/);
  });
});

describe('a release whose press never reached the plugin is a tap, on every info key (0.3.11)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    log.info.mockClear();
  });

  it('Status: keyUp with no keyDown before it reads again, is answered and logged as such', async () => {
    const k = key('K1');
    const refresh = vi.fn(async () => {});
    const s = new StatusKey(async () => ({ refresh, readOutcome: () => 'ok' }) as never);
    await s.onKeyUp({ action: k } as never);
    expect(lines()[0]).toBe('keyUp without keyDown Status key=K1: taken as a tap');
    expect(lines()[1]).toBe('press Status key=K1');
    expect(lines()[2]).toMatch(/^press Status key=K1 -> ok \d+ms$/);
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith([], { force: true });
  });

  it('Attention: a dropped keyDown is a tap too, and its result is the key mark the press would give', async () => {
    const k = key('K1');
    const a = new AttentionKey(
      async () =>
        ({
          pressAttention: async () => 'unmapped',
          refresh: async () => {},
          readOutcome: () => 'ok',
          overview: () => ({ mode: 'live' }),
        }) as never,
    );
    // The key is on the deck (a mark is only sent to a key that is); its image was drawn once.
    await a.onWillAppear({ action: k, payload: {} } as never);
    k.setImage.mockClear();
    log.info.mockClear();
    await a.onKeyUp({ action: k } as never);
    expect(lines()[0]).toBe('keyUp without keyDown Attention key=K1: taken as a tap');
    expect(lines()[2]).toMatch(/^press Attention key=K1 -> nothing \d+ms$/);
    expect(k.setImage).toHaveBeenCalledTimes(1); // OK over 待ちなし
  });

  it('Quota: a dropped keyDown is a tap too (a read is asked for, within the shared interval)', async () => {
    const { QuotaKey } = await import('./quota.ts');
    const k = key('K9');
    const q = new QuotaKey(
      async () => ({}) as never,
      async () => null,
    );
    await q.onKeyUp({ action: k } as never);
    expect(lines()[0]).toBe('keyUp without keyDown Quota key=K9: taken as a tap');
    expect(lines()[1]).toBe('press Quota key=K9');
    // No read possible (the source answers null): the alert, not an OK (0.3.15 says why in between).
    expect(lines()[2]).toBe('press Quota key=K9 switch: not (account list unreadable)');
    expect(lines()[3]).toMatch(/^press Quota key=K9 -> failed \d+ms$/);
    expect(k.showAlert).toHaveBeenCalledTimes(1);
  });

  it('Bot: a dropped keyDown is a tap too', async () => {
    const { BotKey } = await import('./bot.ts');
    const k = key('K1');
    const b = new BotKey(async () => ({}) as never);
    await b.onKeyUp({ action: k } as never);
    expect(lines()[0]).toBe('keyUp without keyDown Bot key=K1: taken as a tap');
    expect(lines().some((l) => /^press Bot key=K1 -> (ok|nothing) \d+ms$/.test(l))).toBe(true);
  });

  it('the release after a press that was seen is not a second press (no double run)', async () => {
    const k = key('K1');
    const refresh = vi.fn(async () => {});
    const s = new StatusKey(async () => ({ refresh, readOutcome: () => 'ok' }) as never);
    await s.onKeyDown({ action: k } as never);
    await s.onKeyUp({ action: k } as never);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(lines().filter((l) => l.startsWith('keyUp without'))).toHaveLength(0);
  });

  it('a key that left the deck forgets its press: its release (if any) cannot be told from a dropped one', async () => {
    const k = key('K1');
    const s = new StatusKey(
      async () => ({ refresh: async () => {}, readOutcome: () => 'ok' }) as never,
    );
    await s.onKeyDown({ action: k } as never);
    s.onWillDisappear({ action: k } as never);
    await s.onKeyUp({ action: k } as never);
    expect(lines().filter((l) => l.startsWith('keyUp without'))).toHaveLength(1);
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
