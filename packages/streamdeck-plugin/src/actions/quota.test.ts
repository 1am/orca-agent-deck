import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ChromeProfiles } from '../chrome-profiles.ts';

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

const load = async () => await import('./quota.ts');
const { KEPT_MS } = await import('./info-key.ts');
const { SWITCH_ASK_MS, SWITCH_MARK_MS, SWITCH_WHEN_POLICY_UNKNOWN } = await load();
const { SWITCH_UNCONFIRMED_MARK } = await load();
const { RuntimeError, selectClaudeAccount } = await import('@orca-agent-deck/adapter-runtime');
type RunningSessionsPolicyRead =
  import('@orca-agent-deck/adapter-runtime').RunningSessionsPolicyRead;

// Shape of `orca account list --json`; made-up values. The e-mail must never show up anywhere.
const T = Date.UTC(2026, 10, 28, 12, 0);
const win = (usedPercent: number, resetsAt: number | null = T + 3_600_000) => ({
  usedPercent,
  resetsAt,
});
/** `activeId`: the account Orca uses now; `flags`: what Orca says of account 1 (sign-in, identity). */
const accountList = (status = 'ok', activeId = 'id-2', flags: Record<string, unknown> = {}) =>
  JSON.stringify({
    result: {
      claude: {
        activeAccountId: activeId,
        accounts: [
          { id: 'id-1', email: 'secret@example.test', ...flags },
          { id: 'id-2' },
          { id: 'id-3' },
          { id: 'id-4' },
        ],
      },
      rateLimits: {
        claude: { status, session: win(10), weekly: win(96), fableWeekly: win(30), updatedAt: T },
        codex: {
          status: 'ok',
          session: null,
          weekly: win(42, T + 3 * 86_400_000),
          monthly: null,
          updatedAt: T,
        },
        grok: {
          status: 'error',
          error: 'sign-in expired',
          session: null,
          weekly: null,
          updatedAt: T,
        },
        inactiveClaudeAccounts: [
          {
            accountId: 'id-1',
            rateLimits: {
              status: 'ok',
              session: win(10),
              weekly: win(50),
              fableWeekly: null,
              updatedAt: T,
            },
          },
        ],
      },
    },
  });

/** A key event; `payload.settings` is what the SDK delivers with willAppear / didReceiveSettings. */
const ev = (id: string, payload: unknown = {}, settings: unknown = {}) => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the SDK hands the image back
  const setImage = vi.fn(async (_img: string) => {});
  return {
    setImage,
    event: {
      action: {
        id,
        isKey: () => true,
        setImage,
        setTitle: vi.fn(async () => {}),
        setSettings: vi.fn(async () => {}),
        showOk: vi.fn(async () => {}),
        showAlert: vi.fn(async () => {}),
      },
      payload: { settings, ...(payload as object) },
    } as never,
  };
};
/** The profile write of an event's action. */
const saved = (e: ReturnType<typeof ev>) =>
  (e.event as { action: { setSettings: Mock } }).action.setSettings;
/** The SVG of the last image sent for an event. */
const lastSvg = (e: ReturnType<typeof ev>) => decodeURIComponent(e.setImage.mock.calls.at(-1)![0]);
/** The action's setImage (what a mark goes through; `e.setImage` is only the handler's copy). */
const setImageOf = (e: ReturnType<typeof ev>) =>
  (e.event as { action: { setImage: Mock } }).action.setImage;

describe('quota key', () => {
  beforeEach(() => {
    // Start the fake clock at the fixture's T: the reset texts (あと3日 …) are counted from "now".
    vi.useFakeTimers();
    vi.setSystemTime(T);
    vi.resetModules();
    ui.sendToPropertyInspector.mockClear();
    ui.action = { id: 'K1' };
  });

  it('settings: account 1..4 (else 1) and an optional name', async () => {
    const { quotaSettings } = await load();
    expect(quotaSettings({})).toEqual({
      provider: 'claude',
      account: 1,
      accountId: null,
      name: null,
      switchOn: true,
      chromeOn: false,
      chromeProfile: null,
    });
    // The switch flag (0.3.15): on unless the inspector set `switch: false`.
    expect(quotaSettings({ switch: false }).switchOn).toBe(false);
    expect(quotaSettings({ switch: true, switchX: 1 }).switchOn).toBe(true);
    expect(quotaSettings({ account: 3, name: ' 仕事 ' })).toEqual({
      provider: 'claude',
      account: 3,
      accountId: null,
      name: '仕事',
      switchOn: true,
      chromeOn: false,
      chromeProfile: null,
    });
    expect(quotaSettings({ account: 9 })).toEqual({
      provider: 'claude',
      account: 4,
      accountId: null,
      name: null,
      switchOn: true,
      chromeOn: false,
      chromeProfile: null,
    });
    expect(quotaSettings({ account: 0 })).toEqual({
      provider: 'claude',
      account: 1,
      accountId: null,
      name: null,
      switchOn: true,
      chromeOn: false,
      chromeProfile: null,
    });
    expect(quotaSettings({ account: '2', name: 7 })).toEqual({
      provider: 'claude',
      account: 2,
      accountId: null,
      name: null,
      switchOn: true,
      chromeOn: false,
      chromeProfile: null,
    });
    // A Codex or Grok key ignores every Claude field, whatever an existing profile holds.
    expect(quotaSettings({ provider: 'codex', account: 4, name: 'x', switch: true })).toEqual({
      provider: 'codex',
      account: 1,
      accountId: null,
      name: null,
      switchOn: false,
      chromeOn: false,
      chromeProfile: null,
    });
    expect(quotaSettings({ provider: 'grok' }).provider).toBe('grok');
    expect(quotaSettings({ provider: 'other' }).provider).toBe('claude');
  });

  it('source: reads `account list --json` only, and parses it', async () => {
    const { accountListSource } = await load();
    const calls: string[][] = [];
    const exec = async (args: string[]) => {
      calls.push(args);
      return accountList();
    };
    const read = await accountListSource(exec)();
    expect(calls).toEqual([['account', 'list', '--json']]);
    expect(read?.accounts.map((a) => a.active)).toEqual([false, true, false, false]);
    expect(JSON.stringify(read)).not.toContain('example');
  });

  it('the cache is shared: one read for the four keys, and the exec runs once', async () => {
    const exec = vi.fn(async () => accountList());
    const { QuotaKey, accountListSource, quotaCache } = await load();
    const source = accountListSource(exec);
    const key = new QuotaKey(async () => ({}) as never, source);
    expect(quotaCache(source)).toBe(quotaCache(source));
    const images: string[] = [];
    for (const id of ['K1', 'K2', 'K3', 'K4']) {
      const e = ev(id, {}, { account: Number(id[1]) });
      await key.onWillAppear(e.event);
      images.push(lastSvg(e));
    }
    expect(exec).toHaveBeenCalledTimes(1);
    expect(key.view('K1')).toMatchObject({
      index: 1,
      name: 'secret',
      active: false,
      level: 'normal',
    });
    expect(key.view('K2')).toMatchObject({
      index: 2,
      name: 'A2',
      active: true,
      level: 'critical',
      expression: 'surprised',
    });
    expect(key.view('K3')).toMatchObject({ index: 3, level: 'unknown', expression: 'sleepy' });
    // Every key shows its own account: the images differ and each carries its number and name.
    expect(new Set(images).size).toBe(4);
    expect(images[1]).toContain('data-number="2"');
    expect(images[1]).toContain('data-active="true"');
    expect(images[1]).toContain('data-expression="surprised"');
    expect(images[0]).toContain('data-active="false"');
    for (const img of images) expect(img).not.toContain('example');
  });

  it('an e-mail-like name from the settings falls back to the safe local part, never the address', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    const e = ev('K1', {}, { account: 1, name: 'who@example.test' });
    await key.onWillAppear(e.event);
    const img = lastSvg(e);
    expect(img).toContain('data-label="secret"');
    expect(img).not.toContain('example');
    await key.onSendToPlugin(ev('K1', { type: 'load' }).event);
    const reply = ui.sendToPropertyInspector.mock.calls[0]![0] as { name: string };
    expect(reply.name).toBe('secret');
    expect(JSON.stringify(reply)).not.toContain('example');
    expect(JSON.stringify(reply)).not.toContain('accountId-id-');
  });

  it('the PI reply carries numbers, times and flags only', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    await key.onWillAppear(ev('K1', {}, { account: 2 }).event);
    await key.onSendToPlugin(ev('K1', { type: 'load' }).event);
    expect(ui.sendToPropertyInspector).toHaveBeenCalledOnce();
    const m = ui.sendToPropertyInspector.mock.calls[0]![0] as Record<string, unknown>;
    expect(m['type']).toBe('quota');
    expect(m['context']).toBe('K1');
    expect(m['account']).toBe(2);
    expect(m['windows']).toEqual({
      S: { remaining: 90, resetsAt: T + 3_600_000 },
      W: { remaining: 4, resetsAt: T + 3_600_000 },
      F: { remaining: 70, resetsAt: T + 3_600_000 },
      M: null,
    });
    expect(m['accounts']).toEqual([
      { id: 'id-1', label: 'secret', index: 1 },
      { id: 'id-2', label: 'A2', index: 2 },
      { id: 'id-3', label: 'A3', index: 3 },
      { id: 'id-4', label: 'A4', index: 4 },
    ]);
    for (const k of Object.keys(m)) expect(k).not.toMatch(/mail|token|key/i);
  });

  it('`configure` from the PI sets the account and name of that key only', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    await key.onWillAppear(ev('K1').event);
    await key.onWillAppear(ev('K2').event);
    await key.onSendToPlugin(
      ev('K2', { type: 'configure', settings: { provider: 'claude', account: 3, name: '仕事' } })
        .event,
    );
    expect(key.setting('K1')).toMatchObject({ provider: 'claude', account: 1, name: null });
    expect(key.setting('K2')).toMatchObject({
      provider: 'claude',
      account: 3,
      accountId: null,
      name: '仕事',
    });
    expect(key.view('K2').name).toBe('仕事');
    expect(key.view('K2').index).toBe(3);
  });

  it('a Codex or Grok key stores the AI only, and an existing such profile is never rewritten', async () => {
    const { QuotaKey, accountListSource, quotaSettings, quotaSettingsToStore } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    // Every negative below asserts on the very action that ran: one event object per key.
    await key.onWillAppear(
      ev('K3', {}, { provider: 'claude', account: 2, accountId: 'id-2', name: 'masa' }).event,
    );
    // What the PI sends when the AI select changes: the Claude fields are still in its form.
    const switched = ev('K3', {
      type: 'configure',
      settings: { provider: 'grok', account: 2, accountId: 'id-2', name: 'masa' },
    });
    await key.onSendToPlugin(switched.event);
    expect(key.setting('K3')).toMatchObject({ provider: 'grok', account: 1 });
    expect(key.view('K3')).toMatchObject({ provider: 'grok', name: 'Grok' });
    expect(saved(switched)).toHaveBeenCalledTimes(1);
    expect(saved(switched)).toHaveBeenCalledWith({ provider: 'grok' });
    // A Codex or Grok key that holds the AI only is left alone: nothing is written to the profile.
    const clean = ev('K4', { type: 'configure', settings: { provider: 'codex' } });
    await key.onSendToPlugin(clean.event);
    expect(key.setting('K4')).toMatchObject({ provider: 'codex', account: 1 });
    expect(saved(clean)).not.toHaveBeenCalled();
    // A 0.3.5 Codex profile still carries the Claude account number: one configure trims it.
    const numbered = ev('K7', {
      type: 'configure',
      settings: { provider: 'codex', account: 3 },
    });
    await key.onSendToPlugin(numbered.event);
    expect(saved(numbered)).toHaveBeenCalledTimes(1);
    expect(saved(numbered)).toHaveBeenCalledWith({ provider: 'codex' });
    // A Claude key keeps its account and name.
    const claude = ev('K5', {
      type: 'configure',
      settings: { provider: 'claude', accountId: 'id-2', name: 'masa' },
    });
    await key.onSendToPlugin(claude.event);
    expect(saved(claude)).not.toHaveBeenCalled();
    expect(key.setting('K5')).toMatchObject({ accountId: 'id-2', name: 'masa' });
    // Existing Codex / Grok profiles are read as they are: the stored Claude fields (number, id,
    // name) never reach the key's view, and willAppear / didReceiveSettings write nothing.
    const old = ev('K6', {}, { provider: 'codex', account: 3, accountId: 'id-2', name: 'masa' });
    await key.onWillAppear(old.event);
    expect(key.setting('K6')).toEqual({
      provider: 'codex',
      account: 1,
      accountId: null,
      name: null,
      switchOn: false,
      chromeOn: false,
      chromeProfile: null,
    });
    expect(key.view('K6')).toMatchObject({ provider: 'codex', name: 'Codex' });
    const resized = ev('K6', {}, { provider: 'grok', account: 4, accountId: 'id-2', name: 'masa' });
    await key.onDidReceiveSettings(resized.event);
    expect(saved(old)).not.toHaveBeenCalled();
    expect(saved(resized)).not.toHaveBeenCalled();
    expect(key.view('K6')).toMatchObject({ provider: 'grok', name: 'Grok' });
    expect(quotaSettings({ provider: 'grok', account: 4, accountId: 'id-2', name: 'x' })).toEqual({
      provider: 'grok',
      account: 1,
      accountId: null,
      name: null,
      switchOn: false,
      chromeOn: false,
      chromeProfile: null,
    });
    expect(
      quotaSettingsToStore({ provider: 'codex', account: 2, accountId: 'id-2', name: 'x' }),
    ).toEqual({ provider: 'codex' });
    expect(
      quotaSettingsToStore({ provider: 'claude', account: 2, accountId: 'id-2', name: 'x' }),
    ).toEqual({ provider: 'claude', account: 2, accountId: 'id-2', name: 'x' });
  });

  it('migrates number-only keys by their unique short names and keeps the id stable', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    await key.onWillAppear(ev('F', {}, { account: 4, name: 'secret' }).event);
    expect(key.setting('F')).toMatchObject({ account: 4, accountId: 'id-1', name: 'secret' });
    expect(key.view('F')).toMatchObject({ index: 1, name: 'secret', weekly: { remaining: 50 } });
  });

  it('an id whose account disappeared shows the missing-account state instead of another account', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    const e = ev('G', {}, { accountId: 'gone-id', name: 'flux' });
    await key.onWillAppear(e.event);
    expect(key.view('G')).toMatchObject({ accountMissing: true, level: 'unknown', name: 'flux' });
    expect(lastSvg(e)).toContain('アカウント');
  });

  it('Codex uses the provider-wide weekly value and the fixed Codex name, not the account setting', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    const e = ev('K1', {}, { provider: 'codex', account: 4, name: '仕事' });
    await key.onWillAppear(e.event);
    expect(key.view('K1')).toMatchObject({
      provider: 'codex',
      name: 'Codex',
      weekly: { remaining: 58, resetsAt: T + 3 * 86_400_000 },
      footer: { kind: 'reset', text: 'あと3日', letter: '週' },
    });
    const img = lastSvg(e);
    expect(img).toContain('data-provider="codex"');
    expect(img).toContain('data-line2="58%"');
    expect(img).not.toContain('data-number=');
  });

  it('Grok sign-in expiry is drawn as short Japanese instead of digits', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    const e = ev('K1', {}, { provider: 'grok' });
    await key.onWillAppear(e.event);
    expect(key.view('K1')).toMatchObject({
      provider: 'grok',
      name: 'Grok',
      providerError: 'signin',
    });
    const img = lastSvg(e);
    expect(img).toContain('サインイン');
    expect(img).toContain('data-provider-error="signin"');
    expect(img).not.toContain('data-line2="%');
    expect(img).not.toContain('sign-in expired');
  });

  it('press with the switch off: within the shared interval nothing is read, so neither OK nor alert, but the key says「前の値」for a moment (kept, 0.3.12); after it a fresh read is OK; the log has no address', async () => {
    const exec = vi.fn(async () => accountList());
    const { QuotaKey, accountListSource } = await load();
    const { default: sd } = await import('@elgato/streamdeck');
    const key = new QuotaKey(async () => ({}) as never, accountListSource(exec));
    // The key as the deck knows it (willAppear): a mark goes to this action, not to a press event's copy.
    const shown = ev('K1', {}, { accountId: 'id-1', switch: false });
    await key.onWillAppear(shown.event);
    expect(exec).toHaveBeenCalledTimes(1);
    vi.mocked(sd.logger.info).mockClear(); // the appear line is not the press's
    setImageOf(shown).mockClear(); // nor the image the key drew when it appeared
    const e = ev('K1');
    const marks = (e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
    await key.onKeyDown(e.event);
    expect(exec).toHaveBeenCalledTimes(1); // not before the interval
    // Nothing new was read, so nothing can be vouched for: no OK mark (0.3.10 showed one), no alert.
    expect(marks.showOk).not.toHaveBeenCalled();
    expect(marks.showAlert).not.toHaveBeenCalled();
    // 0.3.12: the press is still seen. The key's own image with a neutral band over its middle for
    // KEPT_MS: 「前の値」and how long a new read waits (never the OK or the alert).
    expect(setImageOf(shown)).toHaveBeenCalledTimes(1);
    const mark = decodeURIComponent(setImageOf(shown).mock.calls[0]![0]);
    expect(mark).toContain('data-kept="band"');
    expect(mark).toContain('>前の値<');
    expect(mark).toContain('>あと2分<');
    expect(mark).toContain('data-label="secret"'); // the key's own image stays around the band
    expect(mark).not.toContain('example');
    expect(mark).not.toContain('id-');
    const before = setImageOf(shown).mock.calls.length;
    await vi.advanceTimersByTimeAsync(KEPT_MS + 10);
    // After the mark the key's own image is back (no band), and nothing else was sent in between.
    const sent = setImageOf(shown).mock.calls.map((c) => decodeURIComponent(String(c[0])));
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)).not.toContain('data-kept');
    expect(sent.at(-1)).toContain('data-label="secret"');
    // A second press 30 s later: the same neutral mark, with what is left of the wait.
    vi.mocked(sd.logger.info).mockClear();
    setImageOf(shown).mockClear();
    vi.advanceTimersByTime(30_000);
    await key.onKeyDown(e.event);
    expect(exec).toHaveBeenCalledTimes(1);
    const mark2 = decodeURIComponent(setImageOf(shown).mock.calls[0]![0]);
    expect(mark2).toContain('>あと2分<'); // 90 s left is still「あと2分」rounded up
    const lines = vi.mocked(sd.logger.info).mock.calls.map((c) => String(c[0]));
    expect(lines[0]).toBe('press Quota key=K1');
    expect(lines[1]).toMatch(/^press Quota key=K1 -> kept \d+ms$/);
    expect(lines.join('\n')).not.toContain('example');
    expect(lines.join('\n')).not.toContain('id-');
    vi.advanceTimersByTime(90_000);
    await key.onKeyDown(e.event);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(marks.showOk).toHaveBeenCalledTimes(1);
    expect(
      vi
        .mocked(sd.logger.info)
        .mock.calls.map((c) => String(c[0]))
        .at(-1),
    ).toMatch(/^press Quota key=K1 -> ok \d+ms$/);
  });

  it('press: a read that fails is the alert, not OK (0.3.10 said OK while the key showed the last good values)', async () => {
    let fail = false;
    const exec = vi.fn(async () => {
      if (fail) throw new Error('orca down');
      return accountList();
    });
    const { QuotaKey, accountListSource } = await load();
    const { default: sd } = await import('@elgato/streamdeck');
    const key = new QuotaKey(async () => ({}) as never, accountListSource(exec));
    await key.onWillAppear(ev('K1').event);
    vi.mocked(sd.logger.info).mockClear();
    const e = ev('K1');
    const marks = (e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
    fail = true;
    await pastPace(120_000, false); // no tick before the press: the press itself reads, due, and fails
    await key.onKeyDown(e.event);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(marks.showOk).not.toHaveBeenCalled();
    expect(marks.showAlert).toHaveBeenCalledTimes(1);
    const lines = vi.mocked(sd.logger.info).mock.calls.map((c) => String(c[0]));
    expect(lines.at(-2)).toBe('press Quota key=K1 switch: not (account list unreadable)');
    expect(lines.at(-1)).toMatch(/^press Quota key=K1 -> failed \d+ms$/);
    expect(lines.join('\n')).not.toContain('orca down'); // only the result, never the error text
  });

  it('settings from the app (copied key, profile restore) change the key', async () => {
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(async () => accountList()),
    );
    const e = ev('K1');
    await key.onWillAppear(e.event);
    await key.onDidReceiveSettings(ev('K1', {}, { account: 4, name: 'D' }).event);
    expect(key.view('K1')).toMatchObject({ index: 4, name: 'D' });
    const img = lastSvg(e);
    expect(img).toContain('data-number="4"');
  });

  it('no visible key: nothing is read', async () => {
    const exec = vi.fn(async () => accountList());
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(async () => ({}) as never, accountListSource(exec));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(exec).not.toHaveBeenCalled();
    key.onWillDisappear(ev('K1').event);
    expect(key.view('K1')).toMatchObject({ index: 1, level: 'unknown' });
  });
});

describe('quota key: a Claude key is pointed at the account its name names (0.3.16)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T);
    vi.resetModules();
    ui.sendToPropertyInspector.mockClear();
    ui.action = { id: 'K1' };
    vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
  });

  /**
   * Today's list as Orca gives it (local parts only; ids cut to 6 characters): renota2021, flux,
   * dev, masa.stage1 — and with `mark`, mark in flux's place (another local part beginning with「ma」).
   */
  const todaysList = (o: { activeId?: string; mark?: boolean } = {}) => {
    const parsed = JSON.parse(accountList('ok', o.activeId ?? 'bbbb02')) as {
      result: { claude: { activeAccountId: string; accounts: Record<string, unknown>[] } };
    };
    // Orca's list is read four accounts deep (the deck has four keys), so `mark` takes flux's place.
    parsed.result.claude.accounts = o.mark
      ? [
          { id: 'aaaa01', email: 'renota2021@example.test' },
          { id: 'eeee05', email: 'mark@example.test' },
          { id: 'cccc03', email: 'dev@example.test' },
          { id: 'dddd04', email: 'masa.stage1@example.test' },
        ]
      : [
          { id: 'aaaa01', email: 'renota2021@example.test' },
          { id: 'bbbb02', email: 'flux@example.test' },
          { id: 'cccc03', email: 'dev@example.test' },
          { id: 'dddd04', email: 'masa.stage1@example.test' },
        ];
    return JSON.stringify(parsed);
  };

  /** The keys of today's deck, with the settings their profiles hold (ids shortened; not Orca's). */
  const TODAY = [
    {
      id: 'K-renota',
      settings: {
        provider: 'claude',
        account: 1,
        accountId: 'ffff99',
        name: 'renota',
        switch: true,
      },
    },
    {
      id: 'K-flux',
      settings: { provider: 'claude', account: 2, accountId: 'aaaa01', name: 'flux', switch: true },
    },
    {
      id: 'K-dev',
      settings: { provider: 'claude', account: 3, accountId: 'bbbb02', name: 'dev', switch: true },
    },
    {
      id: 'K-masa',
      settings: { provider: 'claude', account: 4, accountId: 'dddd04', name: 'masa', switch: true },
    },
  ];

  /** A key set over a fake list (the real adapter over a fake runtime); the reads fail while `failing` is set. */
  async function pointedDeck(
    keys: { id: string; settings: Record<string, unknown> }[],
    o: { mark?: boolean; activeId?: string; policy?: 'keep'; throwOnWrite?: boolean } = {},
  ) {
    let failing = false;
    const exec = vi.fn(async () => {
      if (failing) throw new Error('orca down');
      return todaysList({ mark: o.mark, activeId: o.activeId });
    });
    const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'settings.get')
        return {
          settings:
            o.policy === undefined
              ? { defaultTuiAgent: 'claude' }
              : { claudeAccountSwitchRunningSessions: o.policy },
        };
      if (method === 'accounts.selectClaude')
        return { accounts: [], activeAccountId: String(params['accountId']) };
      throw new Error(`unexpected ${method}`);
    });
    const { QuotaKey, accountListSource, accountSwitcher } = await load();
    // No Orca settings file in these tests: the fake reader says so (nothing real is spawned).
    const fileReader = vi.fn(async () => ({
      policy: null,
      source: 'none' as const,
      reason: 'no_file' as const,
    }));
    const key = new QuotaKey(
      async () => ({}) as never,
      accountListSource(exec),
      accountSwitcher({ call }, fileReader),
    );
    const shown = new Map<string, ReturnType<typeof ev>>();
    for (const k of keys) {
      const e = ev(k.id, {}, k.settings);
      if (o.throwOnWrite)
        (e.event as { action: { setSettings: Mock } }).action.setSettings.mockRejectedValue(
          new Error('closed'),
        );
      await key.onWillAppear(e.event);
      shown.set(k.id, e);
    }
    for (const e of shown.values()) setImageOf(e).mockClear();
    return { key, shown, exec, call, setFailing: (v: boolean) => (failing = v) };
  }
  const writes = (e: ReturnType<typeof ev>) =>
    (e.event as { action: { setSettings: Mock } }).action.setSettings.mock.calls.map((c) => c[0]);
  const repointLines = async () => (await logLines()).filter((l) => l.includes('quota repoint'));
  const stored = (id: string) => TODAY.find((k) => k.id === id)!.settings['name'];

  it("today's four keys: renota → renota2021 (missing, prefix), flux → flux (mismatch, exact), dev → dev (mismatch, exact), masa stays and is no longer「ずれ」; one line each; not a switch", async () => {
    const d = await pointedDeck(TODAY);
    const expectKey = (id: string, accountId: string, account: number, name: string) => {
      expect(d.key.setting(id)).toMatchObject({
        provider: 'claude',
        accountId,
        account,
        name,
        switchOn: true,
      });
    };
    expectKey('K-renota', 'aaaa01', 1, 'renota');
    expectKey('K-flux', 'bbbb02', 2, 'flux');
    expectKey('K-dev', 'cccc03', 3, 'dev');
    expectKey('K-masa', 'dddd04', 4, 'masa');
    // What the app is asked to keep: the key's settings with the id and the account number changed, the name as it was.
    for (const [id, accountId, account] of [
      ['K-renota', 'aaaa01', 1],
      ['K-flux', 'bbbb02', 2],
      ['K-dev', 'cccc03', 3],
    ] as const) {
      const w = writes(d.shown.get(id)!);
      expect(w).toHaveLength(1);
      expect(w[0]).toEqual({
        provider: 'claude',
        account,
        accountId,
        name: stored(id),
        switch: true,
      });
    }
    expect(writes(d.shown.get('K-masa')!)).toHaveLength(0);
    // The key shows the account it was pointed at, with no missing or mismatch mark.
    expect(d.key.view('K-renota')).toMatchObject({ index: 1, name: 'renota', nameMismatch: false });
    expect(d.key.view('K-renota').accountMissing).toBeUndefined();
    expect(d.key.view('K-renota').matchedByName).toBeUndefined();
    expect(d.key.view('K-flux')).toMatchObject({ index: 2, name: 'flux', nameMismatch: false });
    expect(d.key.view('K-masa')).toMatchObject({ index: 4, name: 'masa', nameMismatch: false });
    // One line per pointed key: key (6), from id (6), to id (6), reason, rule. Never a name or an address.
    const lines = await repointLines();
    expect(lines).toEqual([
      'quota repoint key=K-reno id=ffff99 -> aaaa01 (missing, prefix)',
      'quota repoint key=K-flux id=aaaa01 -> bbbb02 (mismatch, exact)',
      'quota repoint key=K-dev id=bbbb02 -> cccc03 (mismatch, exact)',
    ]);
    expect(lines.join('\n')).not.toContain('@');
    // Not a switch: the repoint called nothing on Orca.
    expect(d.call).not.toHaveBeenCalled();
    // A later read (due again) writes nothing more: every key already is where its name points.
    await pastPace();
    await d.key.onKeyDown(ev('K-masa').event);
    expect(writes(d.shown.get('K-renota')!)).toHaveLength(1);
    expect(await repointLines()).toHaveLength(3);
  });

  it('Codex and Grok keys are not touched, whatever id or name their profile holds', async () => {
    const d = await pointedDeck([
      {
        id: 'K-codex',
        settings: { provider: 'codex', accountId: 'ffff99', name: 'renota', switch: true },
      },
      {
        id: 'K-grok',
        settings: { provider: 'grok', account: 2, accountId: 'aaaa01', name: 'flux' },
      },
    ]);
    expect(d.key.setting('K-codex')).toMatchObject({
      provider: 'codex',
      accountId: null,
      name: null,
    });
    expect(writes(d.shown.get('K-codex')!)).toHaveLength(0);
    expect(writes(d.shown.get('K-grok')!)).toHaveLength(0);
    expect(await repointLines()).toHaveLength(0);
  });

  it('a name that begins two local parts (ma → masa.stage1, mark) points at no one account: nothing written, the press says「ずれ」; masa itself (one beginning) still fits', async () => {
    const d = await pointedDeck(
      [
        {
          id: 'K-ma',
          settings: {
            provider: 'claude',
            account: 1,
            accountId: 'aaaa01',
            name: 'ma',
            switch: true,
          },
        },
        {
          id: 'K-masa',
          settings: {
            provider: 'claude',
            account: 4,
            accountId: 'dddd04',
            name: 'masa',
            switch: true,
          },
        },
      ],
      { mark: true, policy: 'keep' },
    );
    expect(d.key.setting('K-ma')).toMatchObject({ accountId: 'aaaa01', name: 'ma' });
    expect(d.key.view('K-ma')).toMatchObject({ nameMismatch: true });
    expect(writes(d.shown.get('K-ma')!)).toHaveLength(0);
    expect(writes(d.shown.get('K-masa')!)).toHaveLength(0);
    expect(await repointLines()).toHaveLength(0);
    const e = ev('K-ma');
    await d.key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await d.key.onKeyDown(e.event);
    expect(sentImages(d.shown.get('K-ma')!).at(-1)).toContain('✗ ずれ');
    expect(d.call).not.toHaveBeenCalled();
    expect((await logLines()).some((l) => l.includes('switch: armed'))).toBe(false);
    // masa: its id is masa.stage1's, and masa begins that local part alone → no「ずれ」.
    expect(d.key.view('K-masa')).toMatchObject({ nameMismatch: false });
  });

  it('masa: the press arms (no「ずれ」); the second press switches by its id as before — policy keep read, selectClaude with dddd04 and keep', async () => {
    const d = await pointedDeck([TODAY[3]!], { policy: 'keep' });
    const e = ev('K-masa');
    await d.key.onKeyDown(e.event);
    expect(sentImages(d.shown.get('K-masa')!).at(-1)).toContain('切替?');
    expect(d.call).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    await d.key.onKeyDown(e.event);
    expect(d.call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
    expect(d.call.mock.calls[1]![1]).toEqual({ accountId: 'dddd04', runningSessions: 'keep' });
    expect(writes(d.shown.get('K-masa')!)).toHaveLength(0);
  });

  it('a pointed key without the policy and without the confirmation does not switch (the conditions are not loosened)', async () => {
    const d = await pointedDeck([TODAY[0]!]); // renota → aaaa01 on appear
    const e = ev('K-renota');
    await d.key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await d.key.onKeyDown(e.event);
    expect(d.call.mock.calls.map((c) => c[0])).toEqual(['settings.get']);
    expect(sentImages(d.shown.get('K-renota')!).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
  });

  it('nothing is written while the read fails or inside the interval; the first read that succeeds writes once', async () => {
    const d = await pointedDeck([TODAY[0]!]);
    expect(writes(d.shown.get('K-renota')!)).toHaveLength(1); // the appear read succeeded: already pointed
    d.setFailing(true);
    await pastPace();
    // The app brings the old id back (profile restore) while the list cannot be read.
    await d.key.onDidReceiveSettings(ev('K-renota', {}, TODAY[0]!.settings).event as never);
    expect(d.key.setting('K-renota').accountId).toBe('ffff99');
    await d.key.onKeyDown(ev('K-renota').event); // due: fails
    await d.key.onKeyDown(ev('K-renota').event); // inside the interval: reused, nothing read
    expect(d.key.setting('K-renota').accountId).toBe('ffff99');
    expect(writes(d.shown.get('K-renota')!)).toHaveLength(1);
    expect(await repointLines()).toEqual([
      'quota repoint key=K-reno id=ffff99 -> aaaa01 (missing, prefix)', // the appear read's
    ]);
    // Inside the interval, Orca readable again but not re-read: still nothing.
    d.setFailing(false);
    await d.key.onKeyDown(ev('K-renota').event);
    expect(d.key.setting('K-renota').accountId).toBe('ffff99');
    // The due read succeeds: pointed again, once.
    await pastPace();
    await d.key.onKeyDown(ev('K-renota').event);
    expect(d.key.setting('K-renota').accountId).toBe('aaaa01');
    expect(writes(d.shown.get('K-renota')!)).toHaveLength(2);
    expect(await repointLines()).toEqual([
      'quota repoint key=K-reno id=ffff99 -> aaaa01 (missing, prefix)',
      'quota repoint key=K-reno id=ffff99 -> aaaa01 (missing, prefix)',
    ]);
  });

  it('a write the app refuses: the key is pointed for now (the press asks, no「ずれ」), the log says not stored with the error name only', async () => {
    const d = await pointedDeck([TODAY[1]!], {
      throwOnWrite: true,
      policy: 'keep',
      activeId: 'cccc03',
    });
    expect(d.key.setting('K-flux')).toMatchObject({ accountId: 'bbbb02', name: 'flux' });
    expect(d.key.view('K-flux')).toMatchObject({ nameMismatch: false });
    expect(await repointLines()).toEqual([
      'quota repoint key=K-flux id=aaaa01 -> bbbb02 (mismatch, exact) not stored (Error)',
    ]);
    await d.key.onKeyDown(ev('K-flux').event);
    expect(sentImages(d.shown.get('K-flux')!).at(-1)).toContain('切替?');
    expect(d.call).not.toHaveBeenCalled();
  });

  it('a key armed under an old id is no longer armed once it is pointed again (the next press asks first)', async () => {
    const d = await pointedDeck([TODAY[3]!], { policy: 'keep' });
    const e = ev('K-masa');
    await d.key.onKeyDown(e.event);
    expect((await logLines()).some((l) => l.includes('switch: armed'))).toBe(true);
    // The app brings an old id back; the next fresh read points the key again.
    await d.key.onDidReceiveSettings(
      ev('K-masa', {}, { ...TODAY[3]!.settings, accountId: 'aaaa01' }).event as never,
    );
    await pastPace();
    await d.key.onKeyDown(e.event);
    expect(d.key.setting('K-masa').accountId).toBe('dddd04');
    expect(d.call).not.toHaveBeenCalled();
    expect(sentImages(d.shown.get('K-masa')!).at(-1)).toContain('切替?'); // asked again, not switched
    expect((await logLines()).filter((l) => l.includes('switch: armed'))).toHaveLength(2);
  });
});

/** A switch flow with a fake exec (the account list) and the real adapter over a fake runtime client; the key is shown as K1 on account 1. */
async function switchKey(
  o: {
    activeId?: string;
    flags?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    /** What `settings.get` says of the running sessions (undefined: the key is not published). */
    policy?: 'keep' | 'ask' | 'restart';
    /** `settings.get` throws (the call fails) instead of answering. */
    policyFails?: boolean;
    /**
     * 0.3.16: what Orca's settings file says (the runtime does not publish the key). `undefined`
     * = the file is not there (no spawn: the default of the tests, so nothing real is touched);
     * an object = the fake file reader's answer.
     */
    file?: {
      policy: 'keep' | 'ask' | 'restart' | null;
      reason?: 'spawn_failed' | 'exit' | 'timeout' | 'bad_value' | 'no_file' | 'no_profile';
    };
    /** The Stream Deck global settings, as the app holds them (the confirmation lives there). */
    globals?: Record<string, unknown>;
    /** 0.3.16: from `failRead` on, every read of the list throws (the key keeps its last good values). */
    failRead?: () => boolean;
    select?: 'refused' | 'unchanged';
    chrome?: ChromeProfiles;
  } = {},
) {
  let activeId = o.activeId ?? 'id-2';
  const exec = vi.fn(async () => {
    if (o.failRead?.()) throw new Error('orca down');
    return accountList('ok', activeId, o.flags);
  });
  // The global settings the app answers; every write is recorded and merged (as the app does).
  const globals = { ...(o.globals ?? {}) };
  const setGlobal = vi.fn(async (patch: Record<string, unknown>) => {
    Object.assign(globals, patch);
  });
  const confirmStore = {
    get: async () => ({ ...globals }),
    set: (confirmed: boolean) => setGlobal({ quotaSwitchConfirmed: confirmed }),
  };
  // The runtime socket, as Orca would answer it: every call is recorded (method and params).
  const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'settings.get') {
      if (o.policyFails) throw new Error('socket closed');
      return {
        settings:
          o.policy === undefined
            ? { defaultTuiAgent: 'claude' }
            : { claudeAccountSwitchRunningSessions: o.policy, machineName: 'not logged' },
      };
    }
    if (method === 'accounts.selectClaude') {
      if (o.select === 'refused') throw new Error('refused');
      const requestedId = String(params['accountId']);
      if (o.select !== 'unchanged') activeId = requestedId;
      return { accounts: [], activeAccountId: requestedId };
    }
    throw new Error(`unexpected ${method}`);
  });
  const { QuotaKey, accountListSource, accountSwitcher } = await load();
  const fileReader = vi.fn(async (): Promise<RunningSessionsPolicyRead> =>
    o.file === undefined
      ? { policy: null, source: 'none', reason: 'no_file' }
      : {
          policy: o.file.policy,
          source: o.file.policy === null ? 'none' : 'file',
          reason: o.file.reason,
        },
  );
  const switcher = accountSwitcher({ call }, fileReader);
  const key = new QuotaKey(
    async () => ({}) as never,
    accountListSource(exec),
    switcher,
    confirmStore,
    o.chrome,
  );
  const shown = ev('K1', {}, { accountId: 'id-1', name: 'secret', ...(o.settings ?? {}) });
  await key.onWillAppear(shown.event);
  // The appear line and the status lines of the first read are not a press's.
  vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
  return {
    key,
    shown,
    exec,
    call,
    switcher,
    fileReader,
    globals,
    setGlobal,
    setActive: (id: string) => (activeId = id),
  };
}

/** Two presses on `key` (the second inside the 5 s): what a switch comes to. */
async function twoPresses(key: { onKeyDown(e: never): Promise<void> }, ms = 1000) {
  const e = ev('K1');
  await key.onKeyDown(e.event);
  vi.advanceTimersByTime(ms);
  await key.onKeyDown(e.event);
  return e;
}
const logLines = async () => {
  const { default: sd } = await import('@elgato/streamdeck');
  return vi.mocked(sd.logger.info).mock.calls.map((c) => String(c[0]));
};
/**
 * Moves the clock past the two-minute pace without running the 1 s repaint tick 120 times (each
 * tick redraws every key; that made this file four times slower than 0.3.15's). The clock is set
 * forward, then one tick runs (so a read that is due happens, as it does on the deck).
 */
const pastPace = async (ms = 120_000, tick = true) => {
  vi.setSystemTime(Date.now() + ms);
  if (tick) await vi.advanceTimersByTimeAsync(1000);
};
const sentImages = (e: ReturnType<typeof ev>) =>
  setImageOf(e).mock.calls.map((c) => decodeURIComponent(String(c[0])));

describe('Chrome window on a Claude account key', () => {
  const enabled = { chromeOn: true, chromeProfile: 'Profile 2' };
  const chromeMock = () => ({
    list: vi.fn<ChromeProfiles['list']>(async () => [{ directory: 'Profile 2', name: '仕事' }]),
    open: vi.fn<ChromeProfiles['open']>(async () => 'requested'),
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T);
    vi.resetModules();
    ui.action = { id: 'K1' };
    ui.sendToPropertyInspector.mockClear();
  });

  it.each([undefined, false, 'true'])('does not open Chrome with chromeOn=%s', async (chromeOn) => {
    const chrome = chromeMock();
    const { key } = await switchKey({ policy: 'keep', chrome, settings: { ...enabled, chromeOn } });
    await twoPresses(key);
    expect(key.view('K1').active).toBe(true);
    expect(chrome.open).not.toHaveBeenCalled();
  });

  it('opens only after the second press and the fresh read confirms selection', async () => {
    const chrome = chromeMock();
    chrome.open.mockImplementationOnce(async (_directory, stillCurrent) => {
      expect(stillCurrent()).toBe(true);
      return 'requested';
    });
    const { key, exec, shown } = await switchKey({ policy: 'keep', chrome, settings: enabled });
    await key.onKeyDown(ev('K1').event);
    expect(chrome.open).not.toHaveBeenCalled();
    await key.onKeyDown(ev('K1').event);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(chrome.open).toHaveBeenCalledTimes(1);
    expect(chrome.open).toHaveBeenCalledWith('Profile 2', expect.any(Function));
    expect(chrome.open.mock.invocationCallOrder[0]).toBeGreaterThan(
      exec.mock.invocationCallOrder[1]!,
    );
    expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
  });

  it.each(['refused', 'unchanged'] as const)(
    'does not open when selection is %s',
    async (select) => {
      const chrome = chromeMock();
      const { key, call } = await switchKey({ policy: 'keep', select, chrome, settings: enabled });
      await twoPresses(key);
      expect(call.mock.calls.map(([method]) => method)).toContain('accounts.selectClaude');
      expect(chrome.open).not.toHaveBeenCalled();
    },
  );

  it('does not open when policy refuses the switch', async () => {
    const chrome = chromeMock();
    const { key, call } = await switchKey({ policy: 'ask', chrome, settings: enabled });
    await twoPresses(key);
    expect(call.mock.calls.map(([method]) => method)).toEqual(['settings.get']);
    expect(chrome.open).not.toHaveBeenCalled();
  });

  it('does not open when the post-switch re-read fails', async () => {
    const chrome = chromeMock();
    let fail = false;
    const { key, shown } = await switchKey({
      policy: 'keep',
      chrome,
      settings: enabled,
      failRead: () => fail,
    });
    await key.onKeyDown(ev('K1').event);
    fail = true;
    await key.onKeyDown(ev('K1').event);
    expect(chrome.open).not.toHaveBeenCalled();
    expect(sentImages(shown).at(-1)).toContain('読み直せず');
  });

  it('opens on one press for the active account without sending a selection RPC', async () => {
    const chrome = chromeMock();
    const { key, call, shown } = await switchKey({ activeId: 'id-1', chrome, settings: enabled });
    await key.onKeyDown(ev('K1').event);
    expect(chrome.open).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
    expect(sentImages(shown).at(-1)).toContain('使用中');
  });

  it.each([{ switch: false }, { provider: 'codex' }])('is disabled for %j', async (setting) => {
    const chrome = chromeMock();
    const { key, call } = await switchKey({
      activeId: 'id-1',
      chrome,
      settings: { ...enabled, ...setting },
    });
    await twoPresses(key);
    expect(call).not.toHaveBeenCalled();
    expect(chrome.open).not.toHaveBeenCalled();
  });

  it('shows a missing selection without calling the opener', async () => {
    const chrome = chromeMock();
    const { key, shown } = await switchKey({
      policy: 'keep',
      chrome,
      settings: { chromeOn: true },
    });
    await twoPresses(key);
    expect(chrome.open).not.toHaveBeenCalled();
    expect(sentImages(shown).at(-1)).toContain('Chrome 要設定');
  });

  it('shows the Chrome failure alongside the confirmed Orca switch', async () => {
    const chrome = chromeMock();
    chrome.open.mockResolvedValueOnce('failed');
    const { key, shown } = await switchKey({ policy: 'keep', chrome, settings: enabled });
    await twoPresses(key);
    expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
    expect(sentImages(shown).at(-1)).toContain('Chrome 開けず');
  });

  it('rechecks the Chrome selection if settings change while its profiles are read', async () => {
    const chrome = chromeMock();
    const { key } = await switchKey({ activeId: 'id-1', chrome, settings: enabled });
    chrome.open.mockImplementationOnce(async (_directory, stillCurrent) => {
      await key.onDidReceiveSettings(
        ev('K1', {}, { accountId: 'id-1', ...enabled, chromeOn: false }).event,
      );
      expect(stillCurrent()).toBe(false);
      return 'skipped';
    });
    await key.onKeyDown(ev('K1').event);
    expect(chrome.open).toHaveBeenCalledTimes(1);
  });

  it('returns only the current key selection and sanitized list to the inspector', async () => {
    const chrome = chromeMock();
    const { key } = await switchKey({ chrome, settings: enabled });
    await key.onPropertyInspectorDidAppear({ action: { id: 'K1' } });
    expect(ui.sendToPropertyInspector).toHaveBeenLastCalledWith(
      expect.objectContaining({
        chromeOn: true,
        chromeProfile: 'Profile 2',
        chromeProfiles: [{ directory: 'Profile 2', name: '仕事' }],
      }),
    );
  });
});

describe('quota key: a Claude account key switches (0.3.15)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T);
    vi.resetModules();
    ui.sendToPropertyInspector.mockClear();
    ui.action = { id: 'K1' };
    vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
  });

  it('one press inside the two-minute pace shows the numbers it has (no new read) and asks「切替?」', async () => {
    const { key, shown, exec } = await switchKey();
    expect(exec).toHaveBeenCalledTimes(1); // willAppear's read
    setImageOf(shown).mockClear();
    await key.onKeyDown(ev('K1').event);
    expect(exec).toHaveBeenCalledTimes(1); // inside the interval: the first press reads nothing new
    expect(sentImages(shown).at(-1)).toContain('>切替?<');
    expect(sentImages(shown).at(-1)).toContain('data-label="secret"'); // the numbers it already had
  });

  it('one press: asks「切替?」for 5 s (a read at the shared pace, none inside it); nothing is called, neither OK nor alert', async () => {
    const { key, shown, call, exec } = await switchKey();
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
    const marks = (e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
    expect(marks.showOk).not.toHaveBeenCalled();
    expect(marks.showAlert).not.toHaveBeenCalled();
    const img = sentImages(shown).at(-1)!;
    expect(img).toContain('data-kept="band"');
    expect(img).toContain('>切替?<');
    expect(img).toContain('data-label="secret"'); // the key's own image around the band
    expect(img).not.toContain('example');
    expect(img).not.toContain('id-');
    // The band stays for 5 s (the periodic redraw leaves a mark alone), then the key's image is back.
    vi.advanceTimersByTime(3000);
    await vi.advanceTimersByTimeAsync(10);
    expect(sentImages(shown).at(-1)).toContain('切替?');
    await vi.advanceTimersByTimeAsync(SWITCH_ASK_MS);
    expect(sentImages(shown).at(-1)).not.toContain('切替?');
    const lines = await logLines();
    expect(lines[0]).toBe('press Quota key=K1');
    expect(lines[1]).toBe('press Quota key=K1 switch: armed (5s)');
    expect(lines[2]).toMatch(/^press Quota key=K1 -> nothing \d+ms$/);
    expect(lines.join('\n')).not.toContain('example');
    expect(lines.join('\n')).not.toContain('id-');
  });

  it('a second press within 5 s: policy keep, accounts.selectClaude by id, a fresh read: ✓「切替済」', async () => {
    const { key, shown, call, exec } = await switchKey({ policy: 'keep' });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear(); // the first press's lines are not this test's
    vi.advanceTimersByTime(2000);
    await key.onKeyDown(e.event);
    // The two RPCs, by name and params: one key read, the switch by id with keep.
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
    expect(call.mock.calls[1]![1]).toEqual({ accountId: 'id-1', runningSessions: 'keep' });
    expect(call.mock.calls[0]![1]).toEqual({});
    // The re-read is past the two-minute pace (forced): two reads in all.
    expect(exec).toHaveBeenCalledTimes(2);
    expect(key.view('K1')).toMatchObject({ active: true });
    const marks = (e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
    expect(marks.showOk).toHaveBeenCalledTimes(1);
    expect(marks.showAlert).not.toHaveBeenCalled();
    expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
    const lines = await logLines();
    expect(lines.filter((l) => l.startsWith('press'))).toEqual([
      'press Quota key=K1',
      'press Quota key=K1 settings.get: running sessions=keep',
      'press Quota key=K1 switch: running sessions=keep source=rpc',
      'press Quota key=K1 accounts.selectClaude: ok active=id-1',
      'press Quota key=K1 account list: ok active=id-1 (switched)',
      expect.stringMatching(/^press Quota key=K1 -> ok \d+ms$/),
    ]);
    expect(lines.join('\n')).not.toContain('not logged'); // the rest of the settings reply stays out
    // The key is not armed any more: the next press asks again.
    await vi.advanceTimersByTimeAsync(SWITCH_MARK_MS);
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('使用中'); // it is active now
    expect(call.mock.calls.filter((c) => c[0] === 'accounts.selectClaude')).toHaveLength(1);
  });

  it('a second press after the 5 s asks again (nothing is called)', async () => {
    const { key, call } = await switchKey();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.advanceTimersByTime(SWITCH_ASK_MS + 1);
    await key.onKeyDown(e.event);
    expect(call).not.toHaveBeenCalled();
    expect((await logLines()).filter((l) => l.includes('armed'))).toHaveLength(2);
  });

  it('the account already in use:「使用中」, nothing is called, the key is not armed', async () => {
    // (id-1's row is the one with an e-mail address in this fixture; a row without one is「ずれ」.)
    const { key, shown, call } = await switchKey({
      settings: { accountId: 'id-1' },
      activeId: 'id-1',
    });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('>使用中<');
    expect(call).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(call).not.toHaveBeenCalled();
    expect((await logLines()).filter((l) => l.includes('already active'))).toHaveLength(2);
    const marks = (e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
    expect(marks.showOk).not.toHaveBeenCalled();
    expect(marks.showAlert).not.toHaveBeenCalled();
  });

  it('the id is not in the list and the name points at one account (0.3.16): pointed again at once — setSettings with that id, the name as it was; the key then arms as before, nothing called', async () => {
    const { key, shown, call } = await switchKey({
      settings: { accountId: 'old-copy', name: 'secret' },
    });
    expect(key.setting('K1')).toMatchObject({ accountId: 'id-1', name: 'secret', account: 1 });
    // The app's copy: the id and the account number inside the settings the key had; nothing else changed.
    expect(saved(shown)).toHaveBeenCalledTimes(1);
    expect(saved(shown).mock.calls[0]![0]).toEqual({ accountId: 'id-1', name: 'secret' });
    expect(key.view('K1')).toMatchObject({ weekly: { remaining: 50 } });
    expect(key.view('K1').matchedByName).toBeUndefined();
    expect(key.view('K1').accountMissing).toBeUndefined();
    // The PI is told the new id, not the missing mark.
    ui.sendToPropertyInspector.mockClear();
    await key.onPropertyInspectorDidAppear({ action: { id: 'K1' } });
    expect(ui.sendToPropertyInspector.mock.calls.at(-1)![0]).toMatchObject({
      accountId: 'id-1',
      accountMissing: false,
      matchedByName: false,
    });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('切替?');
    expect((await logLines()).some((l) => l.includes('switch: armed'))).toBe(true);
    expect(call).not.toHaveBeenCalled();
  });

  it('an old id the app delivers while the list cannot be read: shown by name (the last good list), ✗「設定を確認 / PI で選び直す」on both presses, pointed again only after a fresh read', async () => {
    let failing = false;
    const { key, shown, call } = await switchKey({
      settings: { accountId: 'id-1', name: 'secret' },
      failRead: () => failing,
    });
    failing = true;
    await pastPace();
    // The app restores the profile's old id (copied key, profile restore) after the read failed.
    await key.onDidReceiveSettings(
      ev('K1', {}, { accountId: 'old-copy', name: 'secret' }).event as never,
    );
    expect(key.view('K1')).toMatchObject({
      accountMissing: true,
      matchedByName: true,
      stale: true,
    });
    expect(saved(shown)).not.toHaveBeenCalled(); // nothing is written without a fresh list
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
    expect(sentImages(shown).at(-1)).toContain('PI で選び直す');
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('PI で選び直す');
    expect(call).not.toHaveBeenCalled();
    expect(saved(shown)).not.toHaveBeenCalled();
    expect((await logLines()).some((l) => l.includes('switch: armed'))).toBe(false);
    // A fresh read that succeeds points the key again.
    failing = false;
    await pastPace();
    await key.onKeyDown(e.event);
    expect(key.setting('K1').accountId).toBe('id-1');
    expect(saved(shown)).toHaveBeenCalledTimes(1);
    expect(
      (await logLines()).some((l) =>
        l.includes('quota repoint key=K1 id=old-co -> id-1 (missing, exact)'),
      ),
    ).toBe(true);
  });

  it('the id is not in the list and no account has the saved name: 「アカウントなし」as before, never switched', async () => {
    const { key, shown, call } = await switchKey({
      settings: { accountId: 'old-copy', name: 'nobody' },
    });
    expect(key.view('K1')).toMatchObject({ accountMissing: true });
    expect(key.view('K1').matchedByName).toBeUndefined();
    expect(lastSvg(shown)).toContain('アカウント不在');
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('アカウントなし');
    expect(call).not.toHaveBeenCalled();
  });

  it('name and account differ (the 0.3.5 mark): ✗「ずれ」, never switched', async () => {
    const { key, shown, call } = await switchKey({ settings: { name: 'flux' } });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('✗ ずれ');
    expect(call).not.toHaveBeenCalled();
    const marks = (e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
    expect(marks.showAlert).toHaveBeenCalledTimes(1);
    expect(
      (await logLines()).some((l) => l.includes('switch: not (name and account differ)')),
    ).toBe(true);
  });

  it('Orca says the folder holds another login: ✗「ずれ」, never switched', async () => {
    const { key, shown, call } = await switchKey({ flags: { identityMismatch: true } });
    setImageOf(shown).mockClear();
    await key.onKeyDown(ev('K1').event);
    expect(sentImages(shown).at(-1)).toContain('✗ ずれ');
    expect(call).not.toHaveBeenCalled();
    expect((await logLines()).some((l) => l.includes('Orca says so'))).toBe(true);
  });

  it('sign-in needed: ✗「要ログイン」, never switched', async () => {
    const { key, shown, call } = await switchKey({ flags: { needsSignIn: true } });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('✗ 要ログイン');
    expect(call).not.toHaveBeenCalled();
    expect((e.event as { action: { showAlert: Mock } }).action.showAlert).toHaveBeenCalledTimes(1);
    expect((await logLines()).some((l) => l.includes('sign-in needed'))).toBe(true);
  });

  it('the RPC fails: ✗「切り替えず」, the alert, the error name only', async () => {
    const activeId = 'id-2';
    const exec = vi.fn(async () => accountList('ok', activeId));
    // The real adapter over a runtime that answers an error: it never throws, and traces the error's name.
    const { QuotaKey, accountListSource } = await load();
    const select = vi.fn((id: string, trace: (s: string, d?: string) => void) =>
      selectClaudeAccount(
        {
          call: async () => {
            throw new RuntimeError('internal', 'secret text');
          },
        },
        id,
        trace,
      ),
    );
    const key = new QuotaKey(async () => ({}) as never, accountListSource(exec), {
      policy: async () => ({ policy: 'keep', source: 'rpc' }),
      select,
    });
    const shown = ev('K1', {}, { accountId: 'id-1', name: 'secret' });
    await key.onWillAppear(shown.event);
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('✗ 切り替えず');
    expect(
      (e.event as { action: { showAlert: Mock; showOk: Mock } }).action.showAlert,
    ).toHaveBeenCalledTimes(1);
    const lines = await logLines();
    expect(lines.some((l) => l.endsWith('accounts.selectClaude: failed (RuntimeError)'))).toBe(
      true,
    );
    expect(lines.join('\n')).not.toContain('secret text');
    expect(lines.at(-1)).toMatch(/^press Quota key=K1 -> failed \d+ms$/);
    expect(exec).toHaveBeenCalledTimes(1); // no re-read: nothing was switched
  });

  it('Orca accepted but the account list still says another is active: ✗「切り替えず」(unchanged)', async () => {
    // Orca says yes (its reply names the account) but its list still says id-2.
    const { key, shown } = await switchKey({ policy: 'keep' });
    const select = key['switcher']!.select;
    const sayYes = vi.fn(async (id: string, trace: (s: string) => void) => {
      trace(`accounts.selectClaude: ok active=${id.slice(0, 6)}`);
      return { ok: true as const, activeAccountId: id };
    });
    Object.assign(key, { switcher: { policy: key['switcher']!.policy, select: sayYes } });
    expect(select).toBeDefined();
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    // ...but the list still says id-2: nothing is vouched for.
    expect(sentImages(shown).at(-1)).toContain('✗ 切り替えず');
    expect(
      (e.event as { action: { showAlert: Mock; showOk: Mock } }).action.showAlert,
    ).toHaveBeenCalledTimes(1);
    expect((await logLines()).some((l) => l.includes('(unchanged)'))).toBe(true);
  });

  it('the inspector switch off: two presses only read, nothing is called (as before 0.3.15)', async () => {
    const { key, shown, call, exec } = await switchKey({ settings: { switch: false } });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    expect(sentImages(shown).at(-1)).toContain('>前の値<'); // the kept mark, as before
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(call).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(sentImages(shown).at(-1)).toContain('>前の値<');
  });

  it('(a) Orca publishes keep: the switch goes on, with or without the confirmation', async () => {
    expect(SWITCH_WHEN_POLICY_UNKNOWN).toBe(false); // the default is the safe side (verify-cd)
    for (const confirmed of [false, true]) {
      vi.resetModules(); // a fresh module: the shared quota cache of the case before is gone
      const { key, shown, call } = await switchKey({
        policy: 'keep',
        globals: { quotaSwitchConfirmed: confirmed },
      });
      setImageOf(shown).mockClear();
      await twoPresses(key);
      expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
      expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
    }
  });

  it('(b) the policy is not published but the inspector confirmed Never restart: the switch goes on', async () => {
    const { key, shown, call } = await switchKey({ globals: { quotaSwitchConfirmed: true } });
    setImageOf(shown).mockClear();
    await twoPresses(key);
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
    expect(call.mock.calls[1]![1]).toEqual({ accountId: 'id-1', runningSessions: 'keep' });
    expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
    const lines = await logLines();
    expect(lines.some((l) => l.includes('running sessions=not published'))).toBe(true);
    expect(
      lines.some((l) =>
        l.includes(
          'switch: policy not known, inspector confirmation=on, SWITCH_WHEN_POLICY_UNKNOWN=false',
        ),
      ),
    ).toBe(true);
  });

  it('neither (a) nor (b) — the policy not published, no confirmation: ✗「設定を確認 / Orca の設定」, no switch', async () => {
    expect(SWITCH_WHEN_POLICY_UNKNOWN).toBe(false);
    const { key, shown, call, exec } = await switchKey(); // settings.get carries no such key
    setImageOf(shown).mockClear();
    const e = await twoPresses(key);
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get']); // read, then no switch
    expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
    expect((e.event as { action: { showAlert: Mock } }).action.showAlert).toHaveBeenCalledTimes(1);
    const lines = await logLines();
    expect(lines.some((l) => l.includes('running sessions=not published'))).toBe(true);
    expect(
      lines.some((l) => l.includes('(running-sessions policy not known, no confirmation)')),
    ).toBe(true);
    expect(lines.at(-1)).toMatch(/^press Quota key=K1 -> failed \d+ms$/);
    expect(exec).toHaveBeenCalledTimes(1); // no re-read: nothing was switched
  });

  it('only `true` counts as the confirmation (anything else stored, or nothing, is off)', async () => {
    for (const stored of [undefined, false, 'true', 1, null]) {
      vi.resetModules(); // a fresh module: the shared quota cache of the case before is gone
      const { key, shown, call } = await switchKey({
        globals: stored === undefined ? {} : { quotaSwitchConfirmed: stored },
      });
      setImageOf(shown).mockClear();
      await twoPresses(key);
      expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get']);
      expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
    }
  });

  it('settings.get fails: as not known — ✗「設定を確認 / Orca の設定」without the confirmation, on with it', async () => {
    for (const confirmed of [false, true]) {
      vi.resetModules(); // a fresh module: the shared quota cache of the case before is gone
      const { key, shown, call } = await switchKey({
        policyFails: true,
        globals: { quotaSwitchConfirmed: confirmed },
      });
      setImageOf(shown).mockClear();
      await twoPresses(key);
      const lines = await logLines();
      expect(lines.some((l) => l.endsWith('settings.get: failed (Error)'))).toBe(true);
      expect(lines.join('\n')).not.toContain('socket closed'); // the error's name only
      if (confirmed) {
        expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
        expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
      } else {
        expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get']);
        expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
      }
    }
  });

  it('the global settings cannot be read: the confirmation counts as off, ✗「設定を確認 / Orca の設定」', async () => {
    const { key, shown, call } = await switchKey({ globals: { quotaSwitchConfirmed: true } });
    const store = key['confirmStore']!;
    store.get = async () => {
      throw new Error('not connected');
    };
    setImageOf(shown).mockClear();
    await twoPresses(key);
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get']);
    expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
    const lines = await logLines();
    expect(lines.some((l) => l.includes('switch confirm: not readable (Error)'))).toBe(true);
    expect(lines.join('\n')).not.toContain('not connected');
  });

  it('Orca publishes ask or restart: ✗「設定を確認 / Orca の設定」, the account is not switched — the confirmation does not override what Orca says', async () => {
    for (const p of ['ask', 'restart'] as const) {
      vi.resetModules(); // a fresh module: the shared quota cache of the case before is gone
      for (const confirmed of [false, true]) {
        vi.resetModules(); // a fresh module: the shared quota cache of the case before is gone
        const { key, shown, call } = await switchKey({
          policy: p,
          globals: { quotaSwitchConfirmed: confirmed },
        });
        setImageOf(shown).mockClear();
        const e = await twoPresses(key);
        expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get']); // read, then no switch
        expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
        expect((e.event as { action: { showAlert: Mock } }).action.showAlert).toHaveBeenCalledTimes(
          1,
        );
        expect(
          (await logLines()).some(
            (l) =>
              l.includes(`(Orca ${p}s running sessions`) &&
              (confirmed ? l.includes(', confirmation ignored)') : l.endsWith('sessions)')),
          ),
        ).toBe(true);
      }
    }
  });

  it('the PI confirm message: one value in the global settings (other keys kept), told back to every key', async () => {
    const { key, globals, setGlobal, call } = await switchKey({
      globals: { slots: { a: 1 }, hostAliases: { h: 'x' } },
    });
    expect(key.setting('K1').switchOn).toBe(true);
    // The PI of K1 ticks the box: the plugin writes one key next to what else is stored.
    ui.sendToPropertyInspector.mockClear();
    await key.onSendToPlugin(ev('K1', { type: 'confirm', on: true }).event);
    expect(setGlobal).toHaveBeenCalledWith({ quotaSwitchConfirmed: true });
    expect(globals).toEqual({
      slots: { a: 1 },
      hostAliases: { h: 'x' },
      quotaSwitchConfirmed: true,
    });
    const told = ui.sendToPropertyInspector.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(told['switchConfirmed']).toBe(true);
    // Another key's PI (K2, the current one now) is told the same value, and its key stores nothing.
    ui.action = { id: 'K2' };
    const k2 = ev('K2', {}, { accountId: 'id-3', name: 'secret' });
    await key.onWillAppear(k2.event);
    ui.sendToPropertyInspector.mockClear();
    await key.onSendToPlugin(ev('K2', { type: 'load' }).event);
    const m = ui.sendToPropertyInspector.mock.calls[0]![0] as Record<string, unknown>;
    expect(m['switchConfirmed']).toBe(true);
    expect(m['context']).toBe('K2');
    expect(saved(k2)).not.toHaveBeenCalled(); // the confirmation is not a key setting
    expect(call).not.toHaveBeenCalled();
    // The confirmation is read again before a switch, so a value set on another key's PI counts.
    expect(key['switchConfirmed']).toBe(true);
    // Off again from K2's PI: the one value is false for both keys.
    await key.onSendToPlugin(ev('K2', { type: 'confirm', on: false }).event);
    expect(globals['quotaSwitchConfirmed']).toBe(false);
    expect(globals['slots']).toEqual({ a: 1 });
    ui.action = { id: 'K1' };
    await key.onSendToPlugin(ev('K1', { type: 'load' }).event);
    expect(
      (ui.sendToPropertyInspector.mock.calls.at(-1)![0] as Record<string, unknown>)[
        'switchConfirmed'
      ],
    ).toBe(false);
    const lines = await logLines();
    expect(lines.filter((l) => l.startsWith('switch confirm:'))).toEqual([
      'switch confirm: on',
      'switch confirm: off',
    ]);
  });

  it('a confirm message that is not `on: true` is off (a missing or odd value never confirms)', async () => {
    const { key, globals } = await switchKey();
    for (const on of [undefined, false, 'true', 1, null]) {
      await key.onSendToPlugin(ev('K1', { type: 'confirm', on }).event);
      expect(globals['quotaSwitchConfirmed']).toBe(false);
    }
    await key.onSendToPlugin(ev('K1', { type: 'confirm', on: true }).event);
    expect(globals['quotaSwitchConfirmed']).toBe(true);
  });

  it('the confirmation is read before a switch even when the PI set it after the key appeared', async () => {
    const { key, shown, call } = await switchKey();
    await key.onSendToPlugin(ev('K1', { type: 'confirm', on: true }).event);
    setImageOf(shown).mockClear();
    await twoPresses(key);
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
  });

  it('the confirmation set, then taken off: the second press refuses again', async () => {
    const { key, shown, call, setActive } = await switchKey();
    await key.onSendToPlugin(ev('K1', { type: 'confirm', on: true }).event);
    setImageOf(shown).mockClear();
    await twoPresses(key);
    expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
    expect(call.mock.calls.filter((c) => c[0] === 'accounts.selectClaude')).toHaveLength(1);
    // Taken off (on this key's PI or any other's), and Orca is back on id-2 (a switch made in Orca):
    // after the two-minute pace the key sees it, and the next two presses refuse.
    await key.onSendToPlugin(ev('K1', { type: 'confirm', on: false }).event);
    setActive('id-2');
    await pastPace(125_000);
    expect(key.view('K1').active).toBe(false);
    setImageOf(shown).mockClear();
    await twoPresses(key);
    expect(call.mock.calls.filter((c) => c[0] === 'accounts.selectClaude')).toHaveLength(1);
    expect(sentImages(shown).at(-1)).toContain(SWITCH_UNCONFIRMED_MARK);
    expect((await logLines()).filter((l) => l.startsWith('switch confirm:'))).toEqual([
      'switch confirm: on',
      'switch confirm: off',
    ]);
  });

  it('a key with no settings route (no global settings store) treats the confirmation as off', async () => {
    const { key, shown, call } = await switchKey({ policy: 'keep' });
    Object.assign(key, { confirmStore: undefined });
    await key.onSendToPlugin(ev('K1', { type: 'confirm', on: true }).event);
    expect(key['switchConfirmed']).toBe(false);
    expect(
      (await logLines()).some((l) => l.includes('switch confirm: not stored (no settings route)')),
    ).toBe(true);
    // keep still switches: (a) does not need the store.
    setImageOf(shown).mockClear();
    await twoPresses(key);
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
  });

  describe('after the account list could not be re-read (0.3.16: the two minutes of the last good values)', () => {
    /** `switchKey` with a read that starts failing once `failing` is set; the key is then pressed inside the interval. */
    const degradedKey = async (o: Parameters<typeof switchKey>[0] = {}) => {
      let failing = false;
      const r = await switchKey({ ...o, failRead: () => failing });
      const e = ev('K1');
      failing = true;
      // The due read fails: that press is the alert, as before. The next one (inside the interval) reads nothing.
      await pastPace();
      await r.key.onKeyDown(e.event);
      const marks = (e.event as { action: { showAlert: Mock } }).action;
      expect(marks.showAlert).toHaveBeenCalledTimes(1);
      marks.showAlert.mockClear();
      const sd = (await import('@elgato/streamdeck')).default;
      vi.mocked(sd.logger.info).mockClear();
      setImageOf(r.shown).mockClear();
      return { ...r, e, sd };
    };
    /** Two presses inside the interval: the images sent and the lines logged. */
    const pressTwiceInside = async (r: Awaited<ReturnType<typeof degradedKey>>) => {
      await r.key.onKeyDown(r.e.event);
      const first = sentImages(r.shown).at(-1)!;
      vi.advanceTimersByTime(1000);
      await r.key.onKeyDown(r.e.event);
      const lines = vi.mocked(r.sd.logger.info).mock.calls.map((c) => String(c[0]));
      const marks = (r.e.event as { action: { showOk: Mock; showAlert: Mock } }).action;
      return { first, last: sentImages(r.shown).at(-1)!, lines, marks };
    };
    const neverArmedOrCalled = (r: { call: Mock }, lines: string[]) => {
      expect(r.call).not.toHaveBeenCalled();
      expect(lines.some((l) => l.includes('switch: armed'))).toBe(false);
    };

    it('an id that is in the list: ✗「切り替えず / 一覧を読めず」on both presses, not armed, no call; the numbers and the stale mark stay', async () => {
      const r = await degradedKey({ policy: 'keep' });
      expect(r.key.view('K1')).toMatchObject({ stale: true, weekly: { remaining: 50 } });
      expect(r.key.view('K1').accountMissing).toBeUndefined();
      const { first, last, lines, marks } = await pressTwiceInside(r);
      for (const img of [first, last]) {
        expect(img).toContain('✗ 切り替えず');
        expect(img).toContain('一覧を読めず');
        expect(img).not.toContain('切替?');
      }
      neverArmedOrCalled(r, lines);
      expect(
        lines.filter((l) => l.includes('account list not re-read since the failure')),
      ).toHaveLength(2);
      expect(marks.showAlert).toHaveBeenCalledTimes(2);
      expect(marks.showOk).not.toHaveBeenCalled();
    });

    it('a key armed before the failure: the second press inside the 5 s does not switch either (no settings.get, no selectClaude)', async () => {
      let failing = false;
      const r = await switchKey({ policy: 'keep', failRead: () => failing });
      const e = ev('K1');
      await r.key.onKeyDown(e.event); // armed on the good list
      expect((await logLines()).some((l) => l.includes('switch: armed'))).toBe(true);
      failing = true;
      await pastPace();
      await r.key.onKeyDown(e.event); // due: fails, the alert
      vi.advanceTimersByTime(1000);
      setImageOf(r.shown).mockClear();
      await r.key.onKeyDown(e.event); // inside 5 s of the arming, but the list is not vouched for
      expect(sentImages(r.shown).at(-1)).toContain('一覧を読めず');
      expect(r.call).not.toHaveBeenCalled();
    });

    it('an old id the app delivers during the failure (one account has the saved name): ✗「設定を確認 / PI で選び直す」on both presses, never armed, never called, nothing written', async () => {
      const r = await degradedKey({ settings: { accountId: 'id-1', name: 'secret' } });
      await r.key.onDidReceiveSettings(
        ev('K1', {}, { accountId: 'old-copy', name: 'secret' }).event as never,
      );
      // The display: that account's numbers from the last good list, marked as read by name.
      expect(r.key.view('K1')).toMatchObject({
        accountMissing: true,
        matchedByName: true,
        stale: true,
        weekly: { remaining: 50 },
      });
      const { first, last, lines } = await pressTwiceInside(r);
      for (const img of [first, last]) {
        expect(img).toContain(SWITCH_UNCONFIRMED_MARK);
        expect(img).toContain('PI で選び直す');
        expect(img).not.toContain('一覧を読めず');
        expect(img).not.toContain('切替?');
      }
      neverArmedOrCalled(r, lines);
      expect(saved(r.shown)).not.toHaveBeenCalled();
      expect(lines.filter((l) => l.includes('account read by name'))).toHaveLength(2);
    });

    it('the id is not in the list and no account has the saved name: ✗「切り替えず / アカウントなし」, never armed, never called', async () => {
      const r = await degradedKey({ settings: { accountId: 'old-copy', name: 'nobody' } });
      expect(r.key.view('K1')).toMatchObject({ accountMissing: true });
      const { first, last, lines } = await pressTwiceInside(r);
      for (const img of [first, last]) {
        expect(img).toContain('アカウントなし');
        expect(img).not.toContain('一覧を読めず');
      }
      neverArmedOrCalled(r, lines);
    });

    it('name and account differ: ✗「ずれ / 名前と中身…」on both presses (the band cuts the reason as before), never armed, never called', async () => {
      const r = await degradedKey({ settings: { name: 'flux' } });
      expect(r.key.view('K1')).toMatchObject({ nameMismatch: true, stale: true });
      const { first, last, lines } = await pressTwiceInside(r);
      for (const img of [first, last]) {
        expect(img).toContain('✗ ずれ');
        expect(img).toContain('名前と中身');
        expect(img).not.toContain('一覧を読めず');
        expect(img).not.toContain('切替?');
      }
      neverArmedOrCalled(r, lines);
      expect(lines.filter((l) => l.includes('name and account differ'))).toHaveLength(2);
    });

    it('Orca says the folder holds another login: ✗「ずれ」on both presses, never armed, never called', async () => {
      const r = await degradedKey({ flags: { identityMismatch: true } });
      const { first, last, lines } = await pressTwiceInside(r);
      for (const img of [first, last]) expect(img).toContain('✗ ずれ');
      neverArmedOrCalled(r, lines);
      expect(lines.filter((l) => l.includes('Orca says so'))).toHaveLength(2);
    });

    it('a read that succeeds again ends the refusal: the key arms as before', async () => {
      let failing = false;
      const r = await switchKey({ policy: 'keep', failRead: () => failing });
      const e = ev('K1');
      failing = true;
      await pastPace();
      await r.key.onKeyDown(e.event);
      failing = false;
      await pastPace();
      vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
      await r.key.onKeyDown(e.event);
      expect((await logLines()).some((l) => l.includes('switch: armed'))).toBe(true);
      expect(r.call).not.toHaveBeenCalled();
    });
  });

  it('Codex and Grok keys never switch, whatever their settings say', async () => {
    const { key, shown, call } = await switchKey({ settings: { provider: 'codex', switch: true } });
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(call).not.toHaveBeenCalled();
    expect(sentImages(shown).join()).not.toContain('切替');
  });

  it('the inspector is told the switch flag, the confirmation and the sign-in / identity marks', async () => {
    const { key } = await switchKey({ flags: { needsSignIn: true } });
    await key.onSendToPlugin(ev('K1', { type: 'load' }).event);
    const m = ui.sendToPropertyInspector.mock.calls[0]![0] as Record<string, unknown>;
    expect(m['switchOn']).toBe(true);
    expect(m['switchConfirmed']).toBe(false); // off until the PI's box is ticked
    expect(m['needsSignIn']).toBe(true);
    expect(m['identityMismatch']).toBe(false);
  });

  it('the PI configure stores the switch flag of that key only', async () => {
    const { key } = await switchKey();
    await key.onSendToPlugin(
      ev('K1', {
        type: 'configure',
        settings: { provider: 'claude', accountId: 'id-1', name: 'secret', switch: false },
      }).event,
    );
    expect(key.setting('K1').switchOn).toBe(false);
  });

  it('log: one line per Claude account after a read (position, status, error kind, retry clock), again only when changed; no value, id or address', async () => {
    // Keys of earlier tests keep their 1 s repaint timer, so only this test's own read is asserted on:
    // a rate-limited line that no other fixture produces.
    const exec = vi.fn(async () => accountList('ok'));
    const { QuotaKey, accountListSource } = await load();
    const key = new QuotaKey(async () => ({}) as never, accountListSource(exec));
    await key.onWillAppear(ev('K1', {}, { accountId: 'id-1' }).event);
    await vi.advanceTimersByTimeAsync(10_000); // repaints reuse the read: nothing logged again
    expect((await logLines()).filter((l) => l.startsWith('claude quota: account'))).toEqual([
      'claude quota: account 1 status=ok errorKind=none retry=-',
      'claude quota: account 2 status=ok errorKind=none retry=-',
      'claude quota: account 3 status=missing errorKind=none retry=-',
      'claude quota: account 4 status=missing errorKind=none retry=-',
    ]);
    vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
    // A rate-limited read with a retry time: one line per account again (account 1 changed).
    const limited = JSON.parse(accountList('ok')) as {
      result: { rateLimits: Record<string, unknown> };
    };
    limited.result.rateLimits['inactiveClaudeAccounts'] = [
      {
        accountId: 'id-1',
        rateLimits: {
          status: 'error',
          error: 'rate limited',
          usageMetadata: { failureKind: 'rate-limited', retryAtMs: T + 3_600_000 },
          updatedAt: T,
        },
      },
    ];
    exec.mockImplementation(async () => JSON.stringify(limited));
    await pastPace();
    await key.onWillAppear(ev('K2', {}, { accountId: 'id-1' }).event);
    const all = (await logLines()).filter((l) => l.startsWith('claude quota: account'));
    // The read's four lines, from its rate-limited one (earlier tests' keys may log their own before).
    const first = all.findIndex((l) => l.includes('rateLimited'));
    const statusLines = all.slice(first, first + 4);
    expect(statusLines).toEqual([
      'claude quota: account 1 status=error errorKind=rateLimited retry=22:00',
      'claude quota: account 2 status=ok errorKind=none retry=-',
      'claude quota: account 3 status=missing errorKind=none retry=-',
      'claude quota: account 4 status=missing errorKind=none retry=-',
    ]);
    expect(statusLines.join('\n')).not.toContain('id-');
    expect(statusLines.join('\n')).not.toContain('example');
    expect(key.view('K1').footer).toEqual({ kind: 'retry', text: '待機 22:00' }); // the retry clock, not the 21:00 failure
    // The same lines again on the next read: the rate-limited line is not logged twice.
    await pastPace();
    await key.onWillAppear(ev('K3', {}, { accountId: 'id-1' }).event);
    expect(
      (await logLines()).filter((l) => l.includes('account 1 status=error errorKind=rateLimited')),
    ).toHaveLength(1);
  });
});
