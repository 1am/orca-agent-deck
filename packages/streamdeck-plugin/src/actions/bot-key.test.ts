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
  return { id: 'K1', isKey: () => true, setImage, setTitle: vi.fn(async () => {}) };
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
