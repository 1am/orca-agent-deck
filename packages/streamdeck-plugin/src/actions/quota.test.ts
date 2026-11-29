import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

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
const { RuntimeError, selectClaudeAccount } = await import('@orca-agent-deck/adapter-runtime');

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
    });
    expect(quotaSettings({ account: 9 })).toEqual({
      provider: 'claude',
      account: 4,
      accountId: null,
      name: null,
      switchOn: true,
    });
    expect(quotaSettings({ account: 0 })).toEqual({
      provider: 'claude',
      account: 1,
      accountId: null,
      name: null,
      switchOn: true,
    });
    expect(quotaSettings({ account: '2', name: 7 })).toEqual({
      provider: 'claude',
      account: 2,
      accountId: null,
      name: null,
      switchOn: true,
    });
    // A Codex or Grok key ignores every Claude field, whatever an existing profile holds.
    expect(quotaSettings({ provider: 'codex', account: 4, name: 'x', switch: true })).toEqual({
      provider: 'codex',
      account: 1,
      accountId: null,
      name: null,
      switchOn: false,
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
    vi.advanceTimersByTime(120_000);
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

/** A switch flow with a fake exec (the account list) and the real adapter over a fake runtime client; the key is shown as K1 on account 1. */
async function switchKey(
  o: {
    activeId?: string;
    flags?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    /** What `settings.get` says of the running sessions (undefined: the key is not published). */
    policy?: 'keep' | 'ask' | 'restart';
  } = {},
) {
  let activeId = o.activeId ?? 'id-2';
  const exec = vi.fn(async () => accountList('ok', activeId, o.flags));
  // The runtime socket, as Orca would answer it: every call is recorded (method and params).
  const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'settings.get')
      return {
        settings:
          o.policy === undefined
            ? { defaultTuiAgent: 'claude' }
            : { claudeAccountSwitchRunningSessions: o.policy, machineName: 'not logged' },
      };
    if (method === 'accounts.selectClaude') {
      activeId = String(params['accountId']);
      return { accounts: [], activeAccountId: activeId };
    }
    throw new Error(`unexpected ${method}`);
  });
  const { QuotaKey, accountListSource, accountSwitcher } = await load();
  const switcher = accountSwitcher({ call });
  const key = new QuotaKey(async () => ({}) as never, accountListSource(exec), switcher);
  const shown = ev('K1', {}, { accountId: 'id-1', name: 'secret', ...(o.settings ?? {}) });
  await key.onWillAppear(shown.event);
  // The appear line and the status lines of the first read are not a press's.
  vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
  return { key, shown, exec, call, switcher, setActive: (id: string) => (activeId = id) };
}
const logLines = async () => {
  const { default: sd } = await import('@elgato/streamdeck');
  return vi.mocked(sd.logger.info).mock.calls.map((c) => String(c[0]));
};
const sentImages = (e: ReturnType<typeof ev>) =>
  setImageOf(e).mock.calls.map((c) => decodeURIComponent(String(c[0])));

describe('quota key: a Claude account key switches (0.3.15)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T);
    vi.resetModules();
    ui.sendToPropertyInspector.mockClear();
    ui.action = { id: 'K1' };
    vi.mocked((await import('@elgato/streamdeck')).default.logger.info).mockClear();
  });

  it('one press: reads again and asks「切替?」for 5 s; nothing is called, neither OK nor alert', async () => {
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
    const { key, shown, call } = await switchKey({ settings: { accountId: 'id-2' } });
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
      policy: async () => 'keep',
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

  it('Orca publishes ask or restart: ✗「設定待ち」, the account is not switched', async () => {
    for (const p of ['ask', 'restart'] as const) {
      const { key, shown, call } = await switchKey({ policy: p });
      setImageOf(shown).mockClear();
      const e = ev('K1');
      await key.onKeyDown(e.event);
      vi.advanceTimersByTime(1000);
      await key.onKeyDown(e.event);
      expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get']); // read, then no switch
      expect(sentImages(shown).at(-1)).toContain('✗ 設定待ち');
      expect((e.event as { action: { showAlert: Mock } }).action.showAlert).toHaveBeenCalledTimes(
        1,
      );
      expect((await logLines()).some((l) => l.includes(`(Orca ${p}s running sessions)`))).toBe(
        true,
      );
      await vi.advanceTimersByTimeAsync(SWITCH_ASK_MS);
    }
  });

  it('Orca does not publish the policy: SWITCH_WHEN_POLICY_UNKNOWN decides (true: the switch goes through)', async () => {
    expect(SWITCH_WHEN_POLICY_UNKNOWN).toBe(true);
    const { key, shown, call } = await switchKey(); // settings.get carries no such key
    setImageOf(shown).mockClear();
    const e = ev('K1');
    await key.onKeyDown(e.event);
    vi.advanceTimersByTime(1000);
    await key.onKeyDown(e.event);
    expect(call.mock.calls.map((c) => c[0])).toEqual(['settings.get', 'accounts.selectClaude']);
    expect((await logLines()).some((l) => l.includes('running sessions=not published'))).toBe(true);
    expect(sentImages(shown).at(-1)).toContain('✓ 切替済');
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

  it('the inspector is told the switch flag and the sign-in / identity marks', async () => {
    const { key } = await switchKey({ flags: { needsSignIn: true } });
    await key.onSendToPlugin(ev('K1', { type: 'load' }).event);
    const m = ui.sendToPropertyInspector.mock.calls[0]![0] as Record<string, unknown>;
    expect(m['switchOn']).toBe(true);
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
    vi.advanceTimersByTime(120_000);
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
    vi.advanceTimersByTime(120_000);
    await key.onWillAppear(ev('K3', {}, { accountId: 'id-1' }).event);
    expect(
      (await logLines()).filter((l) => l.includes('account 1 status=error errorKind=rateLimited')),
    ).toHaveLength(1);
  });
});
