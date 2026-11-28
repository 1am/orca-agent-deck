import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
  action: undefined as { id: string } | undefined,
  sendToPropertyInspector: vi.fn<(payload: unknown) => Promise<void>>(async () => {}),
}));
vi.mock('./pi-send.ts', () => ({ sendToInspectorOf: vi.fn(async () => {}) }));
vi.mock('@elgato/streamdeck', () => ({
  default: { ui, logger: { info: vi.fn() } },
  action: () => (target: unknown) => target,
  SingletonAction: class {},
}));

const load = async () => await import('./bot.ts');

/** A key (the SDK's action object; the key keeps the one it appeared with). */
const act = () => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the SDK hands the image back
  const setImage = vi.fn(async (_img: string) => {});
  return {
    id: 'K1',
    isKey: () => true,
    setImage,
    setTitle: vi.fn(async () => {}),
    showOk: vi.fn(async () => {}),
    showAlert: vi.fn(async () => {}),
  };
};
/** An event for that key; `payload` holds `settings` (willAppear / didReceiveSettings) or a PI message. */
const evt = (action: ReturnType<typeof act>, payload: unknown) => ({ action, payload }) as never;
/** A `didReceiveSettings` / `willAppear` event. */
const withSettings = (action: ReturnType<typeof act>, settings: unknown) =>
  evt(action, { settings });
/** The SVG of the last image sent for a key. */
const lastSvg = (action: ReturnType<typeof act>) =>
  decodeURIComponent(action.setImage.mock.calls.at(-1)![0]);

const PICTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

describe('Bot key with a user picture', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    ui.action = undefined;
    ui.sendToPropertyInspector.mockClear();
  });

  /** A key whose picture reader knows one good path and fails every other. */
  const makeKey = async () => {
    const { BotKey } = await load();
    const read = vi.fn(async (p: string) => (p === '/good.png' ? PICTURE : null));
    const { KeyPictures } = await import('../key-picture.ts');
    const source = vi.fn(async () => ({ kind: 'unreadable' as const }));
    const key = new BotKey(async () => ({}) as never, source, undefined, new KeyPictures(read));
    return { key, read, source };
  };

  it('settings: bot and the picture path (trimmed), empty by default', async () => {
    const { botSettings } = await load();
    expect(botSettings(undefined)).toEqual({ bot: 'orca', image: '' });
    expect(botSettings({ bot: 'kyorin' })).toEqual({ bot: 'kyorin', image: '' });
    expect(botSettings({ bot: 'cursorvers', image: ' /a/mark.png ' })).toEqual({
      bot: 'cursorvers',
      image: '/a/mark.png',
    });
    expect(botSettings({ bot: 'nope', image: 3 })).toEqual({ bot: 'orca', image: '' });
  });

  it('reads the picture once at willAppear and draws it; the periodic redraw does not read again', async () => {
    const { key, read } = await makeKey();
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/good.png' }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('/good.png');
    const svg = lastSvg(k);
    expect(svg).toContain(`href="${PICTURE}"`);
    expect(svg).toContain('data-label="Cursorvers"');
    k.setImage.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(k.setImage).not.toHaveBeenCalled(); // the picture is not resent every second
  });

  it('a key without a picture path draws the usual mark and reads no file', async () => {
    const { key, read } = await makeKey();
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'orca' }));
    expect(read).not.toHaveBeenCalled();
    expect(lastSvg(k)).not.toContain('<image');
    expect(lastSvg(k)).toContain('data-label="Orca Bots"');
  });

  it('an unreadable file falls back to the mark, keeps the key working, and is told to the inspector', async () => {
    const { key, source } = await makeKey();
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/gone.png' }));
    expect(lastSvg(k)).not.toContain('<image');
    expect(lastSvg(k)).toContain('data-state=');
    // The periodic redraw still works for this key.
    k.setImage.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(k.setImage).not.toHaveBeenCalled(); // nothing changed: the key is not resent
    // The inspector hears that the picture failed.
    ui.action = { id: 'K1' };
    await key.onSendToPlugin(evt(k, { type: 'load' }));
    expect(source).toHaveBeenCalled();
    const reply = ui.sendToPropertyInspector.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(reply).toMatchObject({
      type: 'bot',
      bot: 'cursorvers',
      image: '/gone.png',
      imageState: 'failed',
    });
    expect(reply['imageState']).not.toBe('ok');
  });

  it('a changed path (didReceiveSettings or configure) reads the new file; the same path does not', async () => {
    const { key, read } = await makeKey();
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/good.png' }));
    await key.onDidReceiveSettings(withSettings(k, { bot: 'cursorvers', image: '/good.png' }));
    expect(read).toHaveBeenCalledTimes(1);
    await key.onDidReceiveSettings(withSettings(k, { bot: 'cursorvers', image: '/other.png' }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(lastSvg(k)).not.toContain('<image');
    // The old path is still remembered: going back to it reads nothing.
    await key.onSendToPlugin(
      evt(k, { type: 'configure', settings: { bot: 'cursorvers', image: '/good.png' } }),
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(lastSvg(k)).toContain(`href="${PICTURE}"`);
    await key.onSendToPlugin(evt(k, { type: 'configure', settings: { bot: 'orca' } }));
    expect(lastSvg(k)).not.toContain('<image');
    expect(lastSvg(k)).toContain('data-label="Orca Bots"');
    expect(key.setting('K1')).toEqual({ bot: 'orca', image: '' });
    // Leaving the key forgets it; appearing again with the same path reads nothing new (same path).
    key.onWillDisappear(evt(k, {}));
    expect(key.setting('K1')).toEqual({ bot: 'orca', image: '' });
  });

  it('the picture shows with every state (the ring, badge and dimming stay)', async () => {
    const { key } = await makeKey();
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/good.png' }));
    const svg = lastSvg(k);
    // The source is unreadable: the Bot is missing, the key is dimmed with its ? badge, picture inside.
    expect(svg).toContain('<image');
    expect(svg).toMatch(/<g opacity="\.55"><circle[^>]+\/><image /);
    expect(svg).toContain('data-state="missing"');
    expect(svg).toContain('?</text>');
  });
});

describe('Bot key picture: a late file and quick path changes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    ui.action = undefined;
  });

  /** A key whose picture reader knows one good path and fails every other. */
  const makeKey = async () => {
    const { BotKey } = await load();
    const read = vi.fn(async (p: string) => (p === '/good.png' ? PICTURE : null));
    const { KeyPictures } = await import('../key-picture.ts');
    const source = vi.fn(async () => ({ kind: 'unreadable' as const }));
    const key = new BotKey(async () => ({}) as never, source, undefined, new KeyPictures(read));
    return { key, read, source };
  };

  it('a path that could not be read is read again when the settings come again; a read one is not', async () => {
    const { key, read } = await makeKey();
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/late.png' }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(lastSvg(k)).not.toContain('<image');
    // The same path again (inspector opened, settings sent): read again, and now the file is there.
    (read as ReturnType<typeof vi.fn>).mockImplementation(async (p: string) =>
      p === '/late.png' ? PICTURE : null,
    );
    await key.onDidReceiveSettings(withSettings(k, { bot: 'cursorvers', image: '/late.png' }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(lastSvg(k)).toContain(`href="${PICTURE}"`);
    await key.onDidReceiveSettings(withSettings(k, { bot: 'cursorvers', image: '/late.png' }));
    expect(read).toHaveBeenCalledTimes(2); // read once: kept
  });

  it('two quick path changes that read out of order: the latest path wins', async () => {
    const { KeyPictures } = await import('../key-picture.ts');
    const pending = new Map<string, (p: string | null) => void>();
    /** A reader with a picture only for `/fast.png`; `/slow.png` and `/x.png` are answered by the test later. */
    const slow = new KeyPictures((p) => {
      if (p === '/fast.png') return Promise.resolve(PICTURE);
      return p === '/slow.png' || p === '/x.png'
        ? new Promise((resolve) => pending.set(p, resolve))
        : Promise.resolve(null);
    });
    const { BotKey } = await load();
    const k = act();
    const key = new BotKey(
      async () => ({}) as never,
      async () => ({ kind: 'unreadable' as const }),
      undefined,
      slow,
    );
    await key.onWillAppear(withSettings(k, { image: '/none.png' })); // the key is on the deck
    const first = key.onDidReceiveSettings(withSettings(k, { image: '/slow.png' }));
    // Not awaited: the second change comes while the first read is still running.
    await key.onDidReceiveSettings(withSettings(k, { image: '/fast.png' }));
    pending.get('/slow.png')!(null);
    await first;
    expect(lastSvg(k)).toContain(`href="${PICTURE}"`); // the latest path's picture, not the slow read's nothing
    expect(key.setting('K1')).toEqual({ bot: 'orca', image: '/fast.png' });
    // A key that leaves while its read runs: the late picture is not kept for it (no throw, nothing set).
    const gone = act();
    gone.id = 'K2';
    const third = key.onWillAppear(withSettings(gone, { image: '/x.png' }));
    key.onWillDisappear(evt(gone, {}));
    pending.get('/x.png')!(PICTURE);
    await third;
    expect(key.setting('K1')).toEqual({ bot: 'orca', image: '/fast.png' });
    expect(key.setting('K2')).toEqual({ bot: 'orca', image: '' });
  });
});

describe('Bot key press (0.3.8: select the open Home Chat tab, else only raise Orca)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    ui.action = undefined;
    ui.sendToPropertyInspector.mockClear();
  });

  const down = (action: ReturnType<typeof act>) => ({ action }) as never;

  /** A key with a Bot picture on it, shown once; `show` answers `outcome`. */
  const makeKey = async (
    outcome: 'activated' | 'not-open' | 'no-chat' | 'failed' | 'throws' | 'none',
  ) => {
    const { BotKey } = await load();
    const { KeyPictures } = await import('../key-picture.ts');
    const read = vi.fn(async () => PICTURE);
    const source = vi.fn(async () => ({
      kind: 'ok' as const,
      read: { bots: [], exact: true, at: 0 },
    }));
    let raisedFirst = false;
    const raise = vi.fn(async () => {
      raisedFirst = true;
    });
    let sawRaise: boolean | undefined;
    const show =
      outcome === 'none'
        ? undefined
        : vi.fn(async () => {
            sawRaise = raisedFirst;
            if (outcome === 'throws') throw new Error('boom');
            return outcome;
          });
    const key = new BotKey(async () => ({}) as never, source, raise, new KeyPictures(read), show);
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/good.png' }));
    const own = lastSvg(k); // the key's image as shown before the press
    k.setImage.mockClear();
    return { key, k, raise, show, source, sawRaise: () => sawRaise, own };
  };

  it('an open Home Chat: reads the Bot by its exact name, selects the tab, and raises Orca first', async () => {
    const { key, k, raise, show, sawRaise, source } = await makeKey('activated');
    source.mockClear();
    await key.onKeyDown(down(k));
    expect(show).toHaveBeenCalledWith('Cursorvers Bot');
    expect(raise).toHaveBeenCalledTimes(1);
    // Orca is raised before the state is read again, however slow that read is.
    expect(source.mock.invocationCallOrder[0]).toBeGreaterThan(raise.mock.invocationCallOrder[0]!);
    expect(sawRaise()).toBe(true);
    expect(k.setImage).not.toHaveBeenCalled(); // selected (what the window shows is Orca's): the key looks as before
    expect(k.showAlert).not.toHaveBeenCalled();
  });

  it('no open tab: nothing to activate, Orca is raised, and the key says so for a moment', async () => {
    const { key, k, raise, show, own } = await makeKey('not-open');
    await key.onKeyDown(down(k));
    expect(show).toHaveBeenCalledTimes(1);
    expect(raise).toHaveBeenCalledTimes(1);
    expect(lastSvg(k)).toContain('開いていません');
    expect(lastSvg(k)).toContain(`href="${PICTURE}"`); // the key keeps its own image under the mark
    // A periodic redraw inside the mark leaves it; the mark ends with the key's own image.
    await vi.advanceTimersByTimeAsync(1000);
    expect(k.setImage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(k.setImage).toHaveBeenCalledTimes(2);
    expect(lastSvg(k)).toBe(own);
  });

  it('a second press inside the mark keeps the mark for its own full time (the first timer ends nothing)', async () => {
    const { key, k, own } = await makeKey('not-open');
    await key.onKeyDown(down(k));
    await vi.advanceTimersByTimeAsync(1000);
    await key.onKeyDown(down(k)); // 0.5 s before the first mark would end
    expect(k.setImage).toHaveBeenCalledTimes(2); // the mark again; the key's image not yet
    await vi.advanceTimersByTimeAsync(600); // 1.6 s after the first press: the first timer fires
    expect(k.setImage).toHaveBeenCalledTimes(2);
    expect(lastSvg(k)).toContain('開いていません');
    await vi.advanceTimersByTimeAsync(1000); // 1.5 s after the second press
    expect(k.setImage).toHaveBeenCalledTimes(3);
    expect(lastSvg(k)).toBe(own);
  });

  it('a key that takes no image keeps working: the mark ends and the press is not an alert', async () => {
    const { key, k } = await makeKey('not-open');
    k.setImage.mockRejectedValueOnce(new Error('key gone'));
    await key.onKeyDown(down(k));
    await vi.advanceTimersByTimeAsync(1600);
    expect(k.setImage).toHaveBeenCalledTimes(2);
    expect(k.showAlert).not.toHaveBeenCalled();
  });

  it('no chat session: the same mark, nothing to activate', async () => {
    const { key, k, raise } = await makeKey('no-chat');
    await key.onKeyDown(down(k));
    expect(raise).toHaveBeenCalledTimes(1);
    expect(lastSvg(k)).toContain('開いていません');
  });

  it.each(['activated', 'not-open', 'no-chat', 'none'] as const)(
    'a press that raised Orca (%s) ends with showOk, never the alert, and one log line before and after',
    async (outcome) => {
      const { key, k, raise } = await makeKey(outcome);
      const { default: sd } = await import('@elgato/streamdeck');
      const info = vi.mocked(sd.logger.info);
      info.mockClear();
      await key.onKeyDown(down(k));
      expect(raise).toHaveBeenCalledTimes(1);
      expect(k.showOk).toHaveBeenCalledTimes(1);
      expect(k.showAlert).not.toHaveBeenCalled();
      const lines = info.mock.calls.map((c) => String(c[0]));
      expect(lines[0]).toMatch(/^press Bot key=K1$/);
      // What the press did, by name; no Bot id, no runtime text.
      expect(lines[1]).toMatch(
        outcome === 'activated'
          ? /^press Bot key=K1 bot=cursorvers -> activated$/
          : outcome === 'none'
            ? /^press Bot key=K1 bot=cursorvers -> raised only$/
            : /^press Bot key=K1 bot=cursorvers -> (not-open|no-chat)$/,
      );
    },
  );

  it('a failed tab activation: Orca is raised, no mark, and the key shows the alert (0.3.10)', async () => {
    const { key, k, raise } = await makeKey('failed');
    await key.onKeyDown(down(k));
    expect(raise).toHaveBeenCalledTimes(1);
    expect(k.setImage).not.toHaveBeenCalled();
    expect(k.showOk).not.toHaveBeenCalled();
    expect(k.showAlert).toHaveBeenCalledTimes(1);
  });

  it('a show that throws: Orca is raised, no mark, the alert, and only the error name is logged', async () => {
    const { key, k, raise } = await makeKey('throws');
    const { default: sd } = await import('@elgato/streamdeck');
    const info = vi.mocked(sd.logger.info);
    info.mockClear();
    await key.onKeyDown(down(k));
    expect(raise).toHaveBeenCalledTimes(1);
    expect(k.setImage).not.toHaveBeenCalled();
    expect(k.showAlert).toHaveBeenCalledTimes(1);
    // The key's own catch turns the throw into `failed`; the runtime text never reaches the log.
    const lines = info.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^press Bot key=K1$/);
    expect(lines[1]).toMatch(/^press Bot key=K1 bot=cursorvers -> failed$/);
    expect(lines[2]).toMatch(/^press Bot key=K1 -> failed \d+ms$/);
    expect(lines.join('\n')).not.toContain('boom');
  });

  it('the mark names the Bot and leaves the ring alone', async () => {
    const { renderBotNotOpen } = await load();
    const svg = renderBotNotOpen({
      key: 'kyorin',
      name: '杏林 救急',
      color: '#c2306a',
      state: 'needs',
      needs: 3,
      stale: false,
    });
    expect(svg).toContain('data-state="needs"');
    expect(svg).toContain('開いていません</text></svg>');
    expect(svg.match(/<svg /g)).toHaveLength(1);
  });
});
