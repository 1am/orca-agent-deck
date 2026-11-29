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

describe('Bot key press (0.3.14: show the Bot, else the alert with the reason)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    ui.action = undefined;
    ui.sendToPropertyInspector.mockClear();
  });

  const down = (action: ReturnType<typeof act>) => ({ action }) as never;

  /** Every outcome `showBotChat` can answer, plus `throws` (the show itself) and `none` (no runtime route). */
  type Outcome =
    | 'switched'
    | 'not-open'
    | 'no-chat'
    | 'missing'
    | 'failed'
    | 'a-unavailable'
    | 'a-outdated'
    | 'a-timeout'
    | 'open-failed'
    | 'activate-failed'
    | 'throws'
    | 'none';

  /** What the key says for each outcome that did not switch (`switched` shows no strip). */
  const MARK: Record<
    Exclude<Outcome, 'switched' | 'throws' | 'none'>,
    [string, string] | [string]
  > = {
    'not-open': ['開いていません', '切り替えず'],
    'no-chat': ['Home Chat なし', '切り替えず'],
    missing: ['Bot が見つからない'],
    failed: ['Orca を読めない', '切り替えず'],
    'a-unavailable': ['切り替えず', 'Orca 側の更新待ち'],
    'a-outdated': ['切り替えず', 'Orca 側の更新待ち'],
    'a-timeout': ['切り替えず', 'Orca が答えない'],
    'open-failed': ['切り替えず', '作業場所を開けない'],
    'activate-failed': ['Chat を選べない', '作業場所は切り替え'],
  };

  /** A key with a Bot picture on it, shown once; `show` answers `outcome` and traces two steps. */
  const makeKey = async (outcome: Outcome) => {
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
        : vi.fn(async (_name: string, trace: (s: string, d?: string) => void) => {
            sawRaise = raisedFirst;
            trace('bots.list');
            if (outcome === 'throws') throw new Error('boom');
            trace('tab: Home Chat open');
            return outcome;
          });
    const key = new BotKey(async () => ({}) as never, source, raise, new KeyPictures(read), show);
    const k = act();
    await key.onWillAppear(withSettings(k, { bot: 'cursorvers', image: '/good.png' }));
    const own = lastSvg(k); // the key's image as shown before the press
    k.setImage.mockClear();
    return { key, k, raise, show, source, sawRaise: () => sawRaise, own };
  };

  it('switched: raises Orca first, shows the OK mark, no strip, and one log line per step', async () => {
    const { key, k, raise, show, sawRaise, source } = await makeKey('switched');
    source.mockClear();
    const { default: sd } = await import('@elgato/streamdeck');
    const info = vi.mocked(sd.logger.info);
    info.mockClear();
    await key.onKeyDown(down(k));
    expect(show).toHaveBeenCalledTimes(1);
    expect(show!.mock.calls[0]![0]).toBe('Cursorvers Bot');
    expect(raise).toHaveBeenCalledTimes(1);
    // Orca is raised before the state is read again, however slow that read is.
    expect(source.mock.invocationCallOrder[0]).toBeGreaterThan(raise.mock.invocationCallOrder[0]!);
    expect(sawRaise()).toBe(true);
    // Switched: the OK mark and nothing over the key's own image.
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(k.showAlert).not.toHaveBeenCalled();
    expect(k.setImage).not.toHaveBeenCalled();
    // press, each step of the show, the outcome, the answer: one line each, the key by its first 6 characters.
    const lines = info.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([
      'press Bot key=K1',
      'press Bot key=K1 bots.list',
      'press Bot key=K1 tab: Home Chat open',
      'press Bot key=K1 bot=cursorvers -> switched',
      expect.stringMatching(/^press Bot key=K1 -> ok \d+ms$/),
    ]);
  });

  it.each([
    'not-open',
    'no-chat',
    'missing',
    'failed',
    'a-unavailable',
    'a-outdated',
    'a-timeout',
    'open-failed',
    'activate-failed',
  ] as const)(
    '%s: the alert, the strip says what happened and why, no OK mark',
    async (outcome) => {
      const { key, k, raise, own } = await makeKey(outcome);
      await key.onKeyDown(down(k));
      expect(raise).toHaveBeenCalledTimes(1);
      expect(k.setImage).toHaveBeenCalledTimes(1);
      const [first, second] = MARK[outcome];
      expect(lastSvg(k)).toContain(first);
      if (second) expect(lastSvg(k)).toContain(second);
      expect(lastSvg(k)).toContain(`href="${PICTURE}"`); // the key keeps its own image under the mark
      expect(k.showOk).not.toHaveBeenCalled();
      expect(k.showAlert).toHaveBeenCalledTimes(1);
      // The mark ends with the key's own image (2.5 s).
      await vi.advanceTimersByTimeAsync(2600);
      expect(lastSvg(k)).toBe(own);
    },
  );

  it.each(Object.keys(MARK) as (keyof typeof MARK)[])(
    '%s: the log has one line per step, the outcome line and the answer line (failed)',
    async (outcome) => {
      const { key, k } = await makeKey(outcome);
      const { default: sd } = await import('@elgato/streamdeck');
      const info = vi.mocked(sd.logger.info);
      info.mockClear();
      await key.onKeyDown(down(k));
      const lines = info.mock.calls.map((c) => String(c[0]));
      expect(lines).toEqual([
        'press Bot key=K1',
        'press Bot key=K1 bots.list',
        'press Bot key=K1 tab: Home Chat open',
        `press Bot key=K1 bot=cursorvers -> ${outcome}`,
        expect.stringMatching(/^press Bot key=K1 -> failed \d+ms$/),
      ]);
    },
  );

  it('no possibility on the key any more: no mark speaks of what might happen elsewhere', async () => {
    const { BOT_PRESS_MARK } = await load();
    const all = Object.values(BOT_PRESS_MARK).flatMap((m) => m ?? []);
    expect(all.length).toBeGreaterThan(0);
    for (const line of all) expect(line).not.toMatch(/なら|かもしれ|前だけ/);
    expect(all).not.toContain('Chat を選択');
    expect(BOT_PRESS_MARK.switched).toBeNull();
  });

  it('a second press inside the mark keeps the mark for its own full time (the first timer ends nothing)', async () => {
    const { key, k, own } = await makeKey('not-open');
    await key.onKeyDown(down(k));
    await vi.advanceTimersByTimeAsync(2000);
    await key.onKeyDown(down(k)); // 0.5 s before the first mark would end
    expect(k.setImage).toHaveBeenCalledTimes(2); // the mark again; the key's image not yet
    await vi.advanceTimersByTimeAsync(600); // 2.6 s after the first press: the first timer fires
    expect(k.setImage).toHaveBeenCalledTimes(2);
    expect(lastSvg(k)).toContain('開いていません');
    await vi.advanceTimersByTimeAsync(2000); // 2.5 s after the second press
    expect(k.setImage).toHaveBeenCalledTimes(3);
    expect(lastSvg(k)).toBe(own);
  });

  it('a key that takes no image keeps working: the mark ends and the answer is still the alert', async () => {
    const { key, k } = await makeKey('not-open');
    k.setImage.mockRejectedValueOnce(new Error('key gone'));
    await key.onKeyDown(down(k));
    await vi.advanceTimersByTimeAsync(2600);
    expect(k.setImage).toHaveBeenCalledTimes(2);
    expect(k.showAlert).toHaveBeenCalledTimes(1);
  });

  it('a press with no runtime route (raised only): the key says「Orca を前に出した」and shows OK', async () => {
    const { key, k, raise } = await makeKey('none');
    const { default: sd } = await import('@elgato/streamdeck');
    const info = vi.mocked(sd.logger.info);
    info.mockClear();
    await key.onKeyDown(down(k));
    expect(raise).toHaveBeenCalledTimes(1);
    expect(lastSvg(k)).toContain('Orca を前に出した');
    expect(k.showOk).toHaveBeenCalledTimes(1);
    expect(info.mock.calls.map((c) => String(c[0]))[1]).toBe(
      'press Bot key=K1 bot=cursorvers -> raised only',
    );
  });

  it('a show that throws: Orca is raised, the alert with its strip, and only the error name is logged', async () => {
    const { key, k, raise } = await makeKey('throws');
    const { default: sd } = await import('@elgato/streamdeck');
    const info = vi.mocked(sd.logger.info);
    info.mockClear();
    await key.onKeyDown(down(k));
    expect(raise).toHaveBeenCalledTimes(1);
    expect(k.setImage).toHaveBeenCalledTimes(1);
    expect(lastSvg(k)).toContain('Orca を読めない');
    expect(k.showOk).not.toHaveBeenCalled();
    expect(k.showAlert).toHaveBeenCalledTimes(1);
    // The key's own catch turns the throw into `failed`; the runtime text never reaches the log.
    const lines = info.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([
      'press Bot key=K1',
      'press Bot key=K1 bots.list',
      'press Bot key=K1 bot=cursorvers -> failed',
      expect.stringMatching(/^press Bot key=K1 -> failed \d+ms$/),
    ]);
    expect(lines.join('\n')).not.toContain('boom');
  });

  it('the mark names the Bot, carries the reason, and leaves the ring alone', async () => {
    const { renderBotMark: renderBotMark2 } = await load();
    const svg = renderBotMark2(
      {
        key: 'kyorin',
        name: '杏林 救急',
        color: '#c2306a',
        state: 'needs',
        needs: 3,
        stale: false,
      },
      null,
      ['切り替えず', 'Orca 側の更新待ち'],
    );
    expect(svg).toContain('data-state="needs"');
    expect(svg).toContain('切り替えず</text>');
    expect(svg).toContain('Orca 側の更新待ち</text></svg>');
    expect(svg.match(/<svg /g)).toHaveLength(1);
  });
});

describe('the Bot press mark (0.3.10, 0.3.14)', () => {
  it('every mark line fits the 128 px strip: a long one is squeezed with textLength', async () => {
    const { renderBotMark, BOT_PRESS_MARK } = await load();
    const view = {
      key: 'orca',
      name: 'Orca Bots',
      color: '#4da3ff',
      state: 'idle',
      needs: null,
      stale: false,
    } as never;
    for (const lines of Object.values(BOT_PRESS_MARK)) {
      if (!lines) continue; // `switched`: the OK mark, no strip
      const svg = renderBotMark(view, null, lines);
      const texts = [...svg.matchAll(/<text x="72" y="(?:66|75|84)"([^>]*)>([^<]*)<\/text>/g)];
      expect(texts.map((m) => m[2])).toEqual(lines);
      for (const [, attrs] of texts) expect(attrs).not.toContain('textLength');
    }
    const wide = renderBotMark(view, null, ['Chat を選べませんでした', 'Orca を前に出しました']);
    expect(wide.match(/textLength="124"/g)).toHaveLength(1);
  });

  it('two lines: what happened and why, one strip over the key', async () => {
    const { renderBotMark } = await load();
    const svg = renderBotMark(
      {
        key: 'orca',
        name: 'Orca Bots',
        color: '#4da3ff',
        state: 'idle',
        needs: null,
        stale: false,
      },
      null,
      ['切り替えず', 'Orca 側の更新待ち'],
    );
    expect(svg).toContain('>切り替えず</text>');
    expect(svg).toContain('Orca 側の更新待ち</text>');
    expect(svg.match(/<svg /g)).toHaveLength(1);
    // One line: the strip is lower and there is no second line.
    const one = renderBotMark(
      {
        key: 'orca',
        name: 'Orca Bots',
        color: '#4da3ff',
        state: 'idle',
        needs: null,
        stale: false,
      },
      null,
      ['Orca を前に出した'],
    );
    expect(one).toContain('>Orca を前に出した</text>');
    expect(one).not.toContain('font-size="11"');
  });
});
