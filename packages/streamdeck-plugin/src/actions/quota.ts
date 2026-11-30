import {
  action,
  type DidReceiveSettingsEvent,
  type SendToPluginEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import {
  QuotaCache,
  QUOTA_PROVIDER_LABEL,
  parseAccountList,
  quotaAccountChoices,
  renderQuotaKey,
  renderQuotaKeptMark,
  renderQuotaMark,
  repointQuotaAccount,
  resolveLegacyAccountId,
  formatClock,
  type DeckController,
  type QuotaAccount,
  type QuotaProvider,
  type QuotaRead,
  type QuotaView,
} from '@orca-agent-deck/core';
import {
  readClaudeRunningSessionsPolicy,
  runningSessionsPolicyFileReader,
  selectClaudeAccount,
  type AccountSwitchTrace,
  type RunningSessionsPolicyRead,
} from '@orca-agent-deck/adapter-runtime';
import { InfoKey, type PressResult } from './info-key.ts';
import { isCurrentPi, replyToPi } from './pi.ts';
import { log, shortId } from '../log.ts';
import { isProfileDirectory, type ChromeProfiles } from '../chrome-profiles.ts';

/**
 * Settings of one key: the AI (`provider`, Claude by default); for Claude its `accountId` (0.3.5), the
 * 0.3.4 number `account` (1..4), an optional short `name`, and `switch` (0.3.15: whether a second press
 * switches Orca's Claude account to this key's; missing = on). A Codex or Grok key stores `provider`
 * only: Claude's account, id, name and switch are not read and never rewritten in an existing profile.
 */
export type QuotaSettings = {
  provider?: QuotaProvider;
  account?: number;
  accountId?: string;
  name?: string;
  switch?: boolean;
  chromeOn?: boolean;
  chromeProfile?: string;
  /** The SDK's settings are JSON objects. */
  [key: string]: unknown;
};

/** How long a first press asks「切替?」: a second press within this time switches (0.3.15). */
export const SWITCH_ASK_MS = 5000;
/** How long a key says what a switch came to (使用中・切替済・ずれ・要ログイン …). */
export const SWITCH_MARK_MS = 2500;
/**
 * Whether a key switches when Orca's running-sessions policy is not known (not published over the
 * runtime socket, or `settings.get` failed) AND the user has not confirmed in the inspector that Orca's
 * setting is "Never restart". False (0.3.15, verify-cd): the key says ✗「Orca設定を確認」instead —
 * Orca's default `ask` turns a switch made elsewhere into a restart of the previous account's terminals.
 * True would switch with `runningSessions: 'keep'` and trust the desktop window's own setting.
 */
export const SWITCH_WHEN_POLICY_UNKNOWN = false;

/**
 * What the key says when the policy is neither 'keep' nor confirmed: ✗ with a short word in the band's
 * first line and where to look in the second (the band takes 124 px of ink at 18 px, so the one
 * sentence「Orca設定を確認」of the docs is split over its two lines).
 */
export const SWITCH_UNCONFIRMED_MARK = '✗ 設定を確認';
export const SWITCH_UNCONFIRMED_NOTE = 'Orca の設定';
/**
 * The same ✗ for a key whose account was found by its name because its id is not in Orca's list
 * (0.3.15): the numbers shown are that account's, but only the PI's choice binds a key to an account.
 */
export const SWITCH_BY_NAME_NOTE = 'PI で選び直す';

/**
 * Where the inspector's confirmation「Orca の設定を Never restart にした」lives: the Stream Deck
 * global settings, one value for all four keys. `get` answers what is stored (anything but `true` is
 * off); `set` writes the one key next to what else is stored there.
 */
export type SwitchConfirmStore = {
  get(): Promise<unknown>;
  set(confirmed: boolean): Promise<void>;
};

/** The two runtime calls a switch makes; the real ones are made from the runtime client (`accountSwitcher`). */
export type AccountSwitcher = {
  /** The running-sessions policy: from `settings.get`, else from Orca's settings file (0.3.16); `policy` null = not known. */
  policy: (trace: AccountSwitchTrace) => Promise<RunningSessionsPolicyRead>;
  select: (
    accountId: string,
    trace: AccountSwitchTrace,
  ) => Promise<{ ok: true; activeAccountId: string | null } | { ok: false; error: string }>;
};

/**
 * The switch calls through a runtime client (the socket B already reads through; no plugin A
 * needed). The policy is read from `settings.get` first; when the runtime does not publish the key
 * (it does not, today) it is read from Orca's settings file with `/usr/bin/sqlite3` — read only,
 * no shell, 2 s — and logged with where it came from (`rpc` / `file` / `none`).
 */
export const accountSwitcher = (
  client: {
    call(method: string, params: Record<string, unknown>): Promise<unknown>;
  },
  /** The file reader; the real one unless a test hands its own. */
  fileReader: () => Promise<RunningSessionsPolicyRead> = runningSessionsPolicyFileReader(),
): AccountSwitcher => ({
  policy: (trace) => readClaudeRunningSessionsPolicy(client, trace, fileReader),
  select: (accountId, trace) => selectClaudeAccount(client, accountId, trace),
});

/** What one key is set to. */
export type QuotaKeySetting = {
  provider: QuotaProvider;
  account: number;
  accountId: string | null;
  name: string | null;
  /** Whether a second press switches to this key's account (0.3.15; a Claude key only). */
  switchOn: boolean;
  chromeOn: boolean;
  chromeProfile: string | null;
};

/** One read of all accounts (the adapter's route: runtime socket, else the CLI); null when unreadable. */
export type QuotaSource = () => Promise<QuotaRead | null>;

/** The read from the CLI exec the adapter uses: `orca account list --json`, parsed to numbers and times. */
export const accountListSource =
  (exec: (args: string[]) => Promise<string>): QuotaSource =>
  async () =>
    parseAccountList(await exec(['account', 'list', '--json']));

/** The accounts a key can show. */
export const QUOTA_ACCOUNTS = [1, 2, 3, 4] as const;

/**
 * Reads `provider` (missing or unknown = Claude), `account` (1..4, else 1), `name` and `switch`
 * (only an explicit `false` is off). A Codex or Grok key ignores every Claude field: an existing profile
 * may still hold them (0.3.5 kept the number).
 */
export function quotaSettings(raw: unknown): QuotaKeySetting {
  const o = (raw ?? {}) as Record<string, unknown>;
  const rawProvider = o['provider'];
  const provider: QuotaProvider =
    rawProvider === 'codex' || rawProvider === 'grok' ? rawProvider : 'claude';
  const account = Math.min(4, Math.max(1, Number(o['account']) || 1));
  const accountId =
    typeof o['accountId'] === 'string' && o['accountId'].trim() ? o['accountId'].trim() : null;
  const name = typeof o['name'] === 'string' && o['name'].trim() ? o['name'].trim() : null;
  if (provider !== 'claude')
    return {
      provider,
      account: 1,
      accountId: null,
      name: null,
      switchOn: false,
      chromeOn: false,
      chromeProfile: null,
    };
  const chromeProfile =
    typeof o['chromeProfile'] === 'string' && isProfileDirectory(o['chromeProfile'])
      ? o['chromeProfile']
      : null;
  return {
    provider,
    account,
    accountId,
    name,
    switchOn: o['switch'] !== false,
    chromeOn: o['chromeOn'] === true,
    chromeProfile,
  };
}

const DEFAULT_QUOTA_SETTING = quotaSettings({});

/**
 * What a Codex or Grok key keeps in the profile: the AI only. Claude's `account`, `accountId` and
 * `name` are not that key's to hold (the PI copies them from a Claude key when a new key is switched
 * over), so they are dropped the moment the key is configured as another AI. Existing profiles are
 * read as they are (`quotaSettings` ignores the number); nothing is rewritten until the PI configures
 * the key. A Claude key keeps everything.
 */
export function quotaSettingsToStore(settings: QuotaSettings): QuotaSettings {
  const { provider } = quotaSettings(settings);
  if (provider === 'claude') return { ...settings };
  return { provider };
}

/** Whether a Codex or Grok profile still carries Claude fields the PI's next configure would drop. */
export const quotaSettingsNeedRewrite = (raw: unknown): boolean => {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (quotaSettings(o).provider === 'claude') return false;
  return (
    'account' in o || 'accountId' in o || 'name' in o || 'chromeOn' in o || 'chromeProfile' in o
  );
};

/** The one cache every quota key of the plugin reads; built once with the source the first key got. */
let shared: QuotaCache | undefined;
export function quotaCache(source?: QuotaSource): QuotaCache {
  return (shared ??= new QuotaCache(source ?? (() => Promise.resolve(null))));
}

/**
 * "AI の残り": one Claude account per key, or the provider-wide Codex/Grok read. All keys share
 * one read (at most one per interval); press = read again now, within that pace. A Claude account key
 * also switches (0.3.15, unless its `switch` is off): a first press says「切替?」for 5 s, a second
 * press within them calls `accounts.selectClaude` by id with `runningSessions: 'keep'`, reads the
 * accounts again and says「切替済」when the account is active. Codex and Grok keys only read.
 */
@action({ UUID: 'pl.1am.orca-agent-deck.quota' })
export class QuotaKey extends InfoKey<QuotaView> {
  protected readonly kind = 'Quota';
  private readonly settings = new Map<string, QuotaKeySetting>();
  /** Each key's settings as the app holds them (0.3.16: a repoint rewrites the id inside them). */
  private readonly raw = new Map<string, Record<string, unknown>>();
  /** Keys whose last press asked「切替?」, and until when a second press switches. */
  private readonly armed = new Map<string, number>();
  /** The per-account status lines of the last read (logged again only when they change). */
  private lastStatusLines = '';
  private readonly switcher: AccountSwitcher | undefined;
  private readonly confirmStore: SwitchConfirmStore | undefined;
  private readonly chrome: ChromeProfiles | undefined;
  /** The inspector's confirmation, read from the global settings; off until the store says `true`. */
  private switchConfirmed = false;
  constructor(
    create: () => Promise<DeckController>,
    source?: QuotaSource,
    switcher?: AccountSwitcher,
    confirmStore?: SwitchConfirmStore,
    chrome?: ChromeProfiles,
  ) {
    super(create);
    this.switcher = switcher;
    this.confirmStore = confirmStore;
    this.chrome = chrome;
    quotaCache(source).onRead = (read) => this.logStatus(read);
    // The confirmation is not read here: the global settings answer only once the plugin is connected
    // (awaiting them earlier never settles), so it is read on willAppear, from the PI and before a switch.
  }

  /** Whether a policy Orca did not tell may be switched under: the inspector's mark, else the constant. */
  private switchConfirmedOrUnknown(): boolean {
    return this.switchConfirmed || SWITCH_WHEN_POLICY_UNKNOWN;
  }

  /** The confirmation is read before a switch needs it; a store that cannot be read leaves it off. */
  private async readConfirmation(): Promise<boolean> {
    if (!this.confirmStore) return false;
    try {
      const stored = await this.confirmStore.get();
      const o = (stored ?? {}) as Record<string, unknown>;
      this.switchConfirmed = o['quotaSwitchConfirmed'] === true;
    } catch (e) {
      this.switchConfirmed = false;
      log(`switch confirm: not readable (${e instanceof Error ? e.name : 'error'})`);
    }
    return this.switchConfirmed;
  }

  /**
   * The inspector's checkbox「Orca の設定を Never restart にした」(0.3.15): one value in the Stream
   * Deck global settings, so it counts for every Claude account key whichever key's inspector set it.
   * The PI of the key that asked is told the value that is stored after the write.
   */
  private async setConfirmation(id: string, on: boolean): Promise<void> {
    if (!this.confirmStore) {
      log('switch confirm: not stored (no settings route)');
      return;
    }
    try {
      await this.confirmStore.set(on);
    } catch (e) {
      log(`switch confirm: not stored (${e instanceof Error ? e.name : 'error'})`);
    }
    await this.readConfirmation();
    log(`switch confirm: ${this.switchConfirmed ? 'on' : 'off'}`);
  }

  /** Account, name and switch flag of a key; an account outside 1..4 (or none yet) shows the first. */
  setting(id: string): QuotaKeySetting {
    return this.settings.get(id) ?? DEFAULT_QUOTA_SETTING;
  }

  /**
   * One line per Claude account after a read that got new numbers (0.3.15, quota-fail-ca §6 A):
   * position, status, error kind and retry clock. Never a value, an id or an e-mail; repeated only
   * when some account's line changed.
   */
  private logStatus(read: QuotaRead): void {
    const lines = read.accounts.map(
      (a: QuotaAccount) =>
        `claude quota: account ${a.index} status=${a.status} errorKind=${a.errorKind ?? 'none'} retry=${a.retryAt !== null ? formatClock(a.retryAt) : '-'}`,
    );
    const all = lines.join('\n');
    if (all === this.lastStatusLines) return;
    this.lastStatusLines = all;
    for (const line of lines) log(line);
  }

  /** What one key shows (its account, from the shared read). */
  view(id: string): QuotaView {
    const { provider, account, accountId, name } = this.setting(id);
    if (provider !== 'claude') return quotaCache().providerView(provider);
    if (accountId) return quotaCache().viewById(accountId, name);
    // Unmigrated 0.3.4 keys keep the old number interpretation until the first successful read
    // can bind them to an id. They never fall onto another account after that.
    const names = [null, null, null, null].map((_, i) => (i + 1 === account ? name : null));
    return quotaCache().views(names)[account - 1]!;
  }

  /** Reads no panes: the quota comes from the shared cache, at its own pace. */
  protected override async read(): Promise<DeckController> {
    await this.readAccounts();
    return this.create();
  }

  /** One shared read at its pace, then — only when it got a fresh list — the keys are pointed again. */
  private async readAccounts(): Promise<'ok' | 'failed' | 'reused'> {
    await quotaCache().refresh();
    const o = quotaCache().outcome;
    if (o === 'ok') await this.repointKeys();
    return o;
  }

  /**
   * A key that appears while the latest list already says it is to be pointed again does not wait
   * for the next due read (up to two minutes): one fresh read now. Inside the interval otherwise
   * nothing would be read, and nothing is written without a fresh list.
   */
  private async readForRepoint(id: string): Promise<void> {
    const s = this.setting(id);
    if (s.provider !== 'claude' || s.accountId === null) return;
    if (!repointQuotaAccount(quotaCache().current, { accountId: s.accountId, name: s.name }))
      return;
    await quotaCache().refresh(true);
    if (quotaCache().outcome === 'ok') await this.repointKeys();
  }

  /**
   * Points each Claude key at the account its saved name names (0.3.16), from a fresh successful list
   * only: after a failed read, or inside the interval (nothing read), nothing is written. A key is
   * pointed again when its saved id is not in the list (`missing`) or its name points at another
   * account than its id (`mismatch`): `repointQuotaAccount` finds the one account by the name —
   * exact, or the beginning of a longer local part when the name is 6 characters or fewer — else the
   * key stays as it is (and its stops stay). Written with the SDK's `setSettings`: the id and the
   * account number, the name as it was; the app keeps that with the profile. Not a switch: Orca is
   * not called, the switch conditions are not touched. One line per key.
   */
  private async repointKeys(): Promise<void> {
    const read = quotaCache().current;
    if (!read || quotaCache().outcome !== 'ok') return;
    for (const [id, s] of [...this.settings]) {
      if (s.provider !== 'claude') continue;
      const r = repointQuotaAccount(read, { accountId: s.accountId, name: s.name });
      if (!r) continue;
      this.settings.set(id, { ...s, accountId: r.accountId, account: r.account });
      this.armed.delete(id);
      const raw = this.raw.get(id) ?? {};
      const stored = {
        ...raw,
        accountId: r.accountId,
        ...('account' in raw ? { account: r.account } : {}),
      };
      const line = `quota repoint key=${shortId(id)} id=${s.accountId ? shortId(s.accountId) : 'none'} -> ${shortId(r.accountId)} (${r.reason}, ${r.how})`;
      try {
        const wrote = await this.persistSettings(id, stored);
        this.raw.set(id, stored);
        log(wrote ? line : `${line} not stored (key not on the deck)`);
      } catch (e) {
        log(`${line} not stored (${e instanceof Error ? e.name : 'error'})`);
      }
    }
  }

  protected model(_c: DeckController, id: string): QuotaView {
    return this.view(id);
  }

  protected override draw(_id: string, model: QuotaView): string {
    return renderQuotaKey(model, { size: 144 });
  }

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    this.settings.set(ev.action.id, quotaSettings(ev.payload.settings));
    this.raw.set(ev.action.id, { ...(ev.payload.settings as Record<string, unknown>) });
    // The key is on the deck first (the base class notes it and draws it): a repoint writes through it.
    await super.onWillAppear(ev);
    await this.readConfirmation();
    const before = this.setting(ev.action.id);
    await this.migrateLegacySetting(
      ev.action.id,
      ev.payload.settings,
      ev.action as unknown as { setSettings?: (settings: QuotaSettings) => Promise<void> },
    );
    await this.readForRepoint(ev.action.id);
    // What the key is bound to changed after it was drawn: draw it again now, not at the next tick.
    if (this.setting(ev.action.id) !== before) await this.repaint();
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    super.onWillDisappear(ev);
    this.settings.delete(ev.action.id);
    this.raw.delete(ev.action.id);
    this.armed.delete(ev.action.id);
  }

  /** Settings changed in the Stream Deck app (copied key, profile restore). */
  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent): Promise<void> {
    this.settings.set(ev.action.id, quotaSettings(ev.payload.settings));
    this.raw.set(ev.action.id, { ...(ev.payload.settings as Record<string, unknown>) });
    await this.repaint();
    await this.replyState(ev.action.id);
  }

  /**
   * The PI asks for its state (`load`), saves the account / name (`configure`), or sets the one
   * confirmation「Orca の設定を Never restart にした」(`confirm`, 0.3.15: global settings, all keys).
   */
  override async onSendToPlugin(ev: SendToPluginEvent<never, never>): Promise<void> {
    const id = ev.action.id;
    const m = ev.payload as { type?: string; settings?: QuotaSettings; on?: unknown };
    if (m.type === 'configure' && m.settings) {
      const parsed = quotaSettings(m.settings);
      this.settings.set(id, parsed);
      this.raw.set(id, { ...(m.settings as Record<string, unknown>) });
      if (quotaSettingsNeedRewrite(m.settings)) {
        // The app keeps the settings with the profile: take Claude's account, id and name out of it.
        await (
          ev.action as unknown as { setSettings?: (settings: QuotaSettings) => Promise<void> }
        ).setSettings?.(quotaSettingsToStore(m.settings));
      }
      await this.repaint();
    }
    if (m.type === 'confirm') await this.setConfirmation(id, m.on === true);
    await this.replyState(id);
  }

  override async onPropertyInspectorDidAppear(ev: { action: { id: string } }): Promise<void> {
    await this.replyState(ev.action.id);
  }

  /**
   * The one write on willAppear: binds a 0.3.4 number-only *Claude* key to the stable account id once,
   * then saves that id in the profile. A Codex or Grok profile (whatever it holds) is never written here.
   */
  private async migrateLegacySetting(
    id: string,
    rawSettings: unknown,
    action: { setSettings?: (settings: QuotaSettings) => Promise<void> },
  ): Promise<void> {
    const current = this.setting(id);
    if (current.provider !== 'claude' || current.accountId) return;
    await quotaCache().refresh();
    const accountId = resolveLegacyAccountId(quotaCache().current, current.account, current.name);
    if (!accountId) return;
    const next = { ...current, accountId };
    this.settings.set(id, next);
    const persisted = { ...((rawSettings ?? {}) as Record<string, unknown>), accountId };
    await action.setSettings?.(persisted as QuotaSettings);
  }

  /** Tells the PI what the key shows: numbers, times and local account choices only (no e-mail or token). */
  private async replyState(id: string): Promise<void> {
    if (!isCurrentPi(id)) return;
    await this.readConfirmation();
    await this.readAccounts();
    const s = this.setting(id);
    const chromeProfiles = s.provider === 'claude' ? await this.chrome?.list() : undefined;
    if (s !== this.setting(id)) return; // A newer settings event replies with its own selection.
    const v = this.view(id);
    await replyToPi(id, {
      type: 'quota',
      provider: s.provider,
      providerName: QUOTA_PROVIDER_LABEL[s.provider],
      account: s.account,
      accountId: s.accountId,
      accountMissing: v.accountMissing ?? false,
      matchedByName: v.matchedByName ?? false,
      nameMismatch: v.nameMismatch ?? false,
      needsSignIn: v.needsSignIn ?? false,
      identityMismatch: v.identityMismatch ?? false,
      switchOn: s.switchOn,
      switchConfirmed: this.switchConfirmed,
      chromeOn: s.chromeOn,
      chromeProfile: s.chromeProfile,
      chromeProfiles: chromeProfiles ?? [],
      name: v.name,
      active: v.active,
      level: v.level,
      expression: v.expression,
      stale: v.stale,
      waiting: v.waiting,
      footer: v.footer,
      windows: { S: v.session, W: v.weekly, F: v.fable, M: v.monthly ?? null },
      providerError: v.providerError ?? null,
      accounts: quotaAccountChoices(quotaCache().current),
    });
  }

  /**
   * Press: read again now, bounded by the shared interval (a tap cannot hammer Orca). The key says
   * what came of it (0.3.10 said OK whatever happened): a read that got new numbers is OK; a read that
   * failed (the key keeps its last good values) is the alert; within the interval nothing is read (the
   * first press of a Claude account key inside the 2 minutes shows「前の値」's numbers, not new ones), so
   * nothing new can be vouched for: neither OK nor alert (`kept`), and since 0.3.12 the key says so
   * for a moment (`keptMark`): its own image with「前の値」and how long a new read waits.
   */
  /** The key's image with「前の値 · あとN秒」over its middle: the neutral answer to a press inside the interval. */
  protected override keptMark(id: string): string {
    return renderQuotaKeptMark(this.view(id), quotaCache().nextReadInMs);
  }

  protected async press(_c: DeckController, id: string): Promise<PressResult> {
    const o = await this.readAccounts();
    const s = this.setting(id);
    // Codex and Grok keys, and a key whose switch is off, read only: as before 0.3.15.
    if (s.provider !== 'claude' || !s.switchOn)
      return o === 'ok' ? 'ok' : o === 'failed' ? 'failed' : 'kept';
    const v = this.view(id);
    const trace: AccountSwitchTrace = (step, detail) =>
      log(`press Quota key=${shortId(id)} ${detail ? `${step} ${detail}` : step}`);
    const say = (what: string, note = '') =>
      this.flash(id, renderQuotaMark(v, what, note), SWITCH_MARK_MS);
    if (o === 'failed') {
      // The read failed: the alert, as before (nothing is switched on an unknown account list).
      trace('switch: not (account list unreadable)');
      return 'failed';
    }
    // What cannot be switched to is said at once, without asking first (Orca refuses these too).
    const accountId = s.accountId;
    if (v.matchedByName) {
      // 0.3.15: the id is not in Orca's list; the numbers are another account's, found by name. Never switched.
      trace('switch: not (account read by name, id not in the list)');
      await say(SWITCH_UNCONFIRMED_MARK, SWITCH_BY_NAME_NOTE);
      return 'failed';
    }
    if (!accountId || v.accountMissing) {
      trace('switch: not (no account id)');
      await say('✗ 切り替えず', 'アカウントなし');
      return 'failed';
    }
    if (v.identityMismatch || v.nameMismatch) {
      trace(`switch: not (name and account differ${v.identityMismatch ? ', Orca says so' : ''})`);
      await say('✗ ずれ', '名前と中身が違う');
      return 'failed';
    }
    if (v.needsSignIn) {
      trace('switch: not (sign-in needed)');
      await say('✗ 要ログイン', 'Orca でサインイン');
      return 'failed';
    }
    if (quotaCache().degraded) {
      // 0.3.16: the latest read failed and no new list came since (the keys show the last good values,
      // the press inside the interval reads nothing). Nothing is vouched for: no arming, no call. The
      // key says it in two lines, as the other refusals do; the four stops above are judged on the last good list.
      trace('switch: not (account list not re-read since the failure)');
      await say('✗ 切り替えず', '一覧を読めず');
      return 'failed';
    }
    if (v.active) {
      trace('switch: already active');
      return this.finishConfirmedPress(id, s, trace, say, 'nothing');
    }
    const until = this.armed.get(id);
    if (until !== undefined && Date.now() <= until)
      return this.switchAccount(id, accountId, s, trace, say);
    this.armed.set(id, Date.now() + SWITCH_ASK_MS);
    trace(`switch: armed (${SWITCH_ASK_MS / 1000}s)`);
    await this.flash(id, renderQuotaMark(v, '切替?', 'もう一度押す'), SWITCH_ASK_MS);
    return 'nothing';
  }

  /**
   * The second press: the policy read, the switch by id, one fresh read of the accounts, the answer.
   * The switch goes on only when (a) the policy is 'keep', or (b) it is not known and the user
   * confirmed in the inspector that Orca's setting is "Never restart" (and the policy is not known
   * to be ask / restart: what Orca says wins over the confirmation). Anything else — not known
   * without the confirmation, ask, restart — is ✗「Orca設定を確認」and no call.
   *
   * Right before the call, everything the press judged is read again (verify-0316b #2): the account
   * list is not degraded, the key's settings still say the same id, name and switch, the policy
   * still allows the switch, and the account is still one that can be switched to. The policy read
   * waits (a socket call, else up to 2 s of sqlite3), and a read of the list that fails meanwhile,
   * or a setting the app delivers meanwhile, must not end in a call to the old destination. One of
   * them changed: no call, one log line with the reason.
   */
  private async switchAccount(
    id: string,
    accountId: string,
    atPress: QuotaKeySetting,
    trace: AccountSwitchTrace,
    say: (what: string, note?: string) => Promise<void>,
  ): Promise<PressResult> {
    this.armed.delete(id);
    if (!this.switcher) {
      trace('switch: not (no runtime route)');
      await say('✗ 切り替えず', 'Orca が答えない');
      return 'failed';
    }
    // What the press judged: the key's settings as they were when it read the list.
    const sameSettings = (): boolean => {
      const s = this.setting(id);
      return (
        s.provider === 'claude' &&
        s.switchOn &&
        s.accountId === accountId &&
        s.name === atPress.name &&
        s.account === atPress.account
      );
    };
    const notAnymore = async (
      reason: 'degraded' | 'changed',
      what: string,
      note: string,
    ): Promise<PressResult> => {
      trace(`switch: not (${reason})`);
      await say(what, note);
      return 'failed';
    };
    await this.readConfirmation();
    // The real calls never throw; a route that does is read as "not known" / "refused". This is the
    // last wait before the call: what is checked after it is checked as close to the call as can be.
    const read: RunningSessionsPolicyRead = await this.switcher.policy(trace).catch(() => ({
      policy: null,
      source: 'none',
    }));
    const policy = read.policy;
    // One line: the value and where it came from (rpc / file / none), with the file's reason word when it is none.
    trace(
      `switch: running sessions=${policy ?? 'not known'} source=${read.source}${read.reason ? ` (${read.reason})` : ''}`,
    );
    // (1) The list the destination was chosen from is still the good one read for this press.
    if (quotaCache().degraded) return notAnymore('degraded', '✗ 切り替えず', '一覧を読めず');
    // (2) The key still is what it was: same id, name, number, switch on, Claude.
    if (!sameSettings()) return notAnymore('changed', '✗ 切り替えず', '設定が変わった');
    // (3) The account is still one to switch to, on the list as it is now.
    const now = this.view(id);
    if (now.accountMissing || now.matchedByName || now.identityMismatch || now.nameMismatch)
      return notAnymore('changed', '✗ ずれ', '名前と中身が違う');
    if (now.needsSignIn) return notAnymore('changed', '✗ 要ログイン', 'Orca でサインイン');
    if (now.active) {
      trace('switch: already active');
      return this.finishConfirmedPress(id, atPress, trace, say, 'nothing');
    }
    // (4) The policy still allows it (the value read above, the confirmation as read now).
    const allowed = policy === 'keep' || (policy === null && this.switchConfirmedOrUnknown());
    if (!allowed) {
      const why =
        policy === null
          ? 'running-sessions policy not known, no confirmation'
          : `Orca ${policy}s running sessions${this.switchConfirmed ? ', confirmation ignored' : ''}`;
      trace(`switch: not (${why})`);
      await say(SWITCH_UNCONFIRMED_MARK, SWITCH_UNCONFIRMED_NOTE);
      return 'failed';
    }
    if (policy === null)
      trace(
        `switch: policy not known, inspector confirmation=${this.switchConfirmed ? 'on' : 'off'}, SWITCH_WHEN_POLICY_UNKNOWN=${SWITCH_WHEN_POLICY_UNKNOWN}`,
      );
    const r = await this.switcher
      .select(accountId, trace)
      .catch((): { ok: false; error: string } => ({ ok: false, error: 'Error' }));
    if (!r.ok) {
      trace('switch: not (Orca refused)');
      await say('✗ 切り替えず', 'Orca が受け付けない');
      return 'failed';
    }
    // A fresh read past the shared pace: what is active now decides, not Orca's reply alone.
    await quotaCache().refresh(true);
    const accountRead = quotaCache().current;
    const activeId = accountRead?.accounts.find((a) => a.active)?.id ?? null;
    const outcome = quotaCache().outcome;
    const switched = outcome === 'ok' && activeId === accountId;
    trace(
      `account list: ${outcome}${activeId ? ` active=${shortId(activeId)}` : ' active=none'} (${switched ? 'switched' : 'unchanged'})`,
    );
    if (switched) return this.finishConfirmedPress(id, atPress, trace, say, 'ok');
    await say('✗ 切り替えず', outcome === 'ok' ? '使用中が変わらず' : '読み直せず');
    return 'failed';
  }

  private async finishConfirmedPress(
    id: string,
    atPress: QuotaKeySetting,
    trace: AccountSwitchTrace,
    say: (what: string, note?: string) => Promise<void>,
    result: 'ok' | 'nothing',
  ): Promise<PressResult> {
    const mark = result === 'ok' ? '✓ 切替済' : '使用中';
    const stillCurrent = () => {
      const s = this.settings.get(id);
      if (
        !s ||
        s.provider !== 'claude' ||
        !s.switchOn ||
        !s.chromeOn ||
        s.chromeProfile !== atPress.chromeProfile ||
        s.accountId !== atPress.accountId ||
        s.name !== atPress.name ||
        quotaCache().degraded
      )
        return false;
      const v = this.view(id);
      return (
        v.active && !v.accountMissing && !v.nameMismatch && !v.identityMismatch && !v.needsSignIn
      );
    };
    if (!atPress.chromeOn || !this.chrome || !stillCurrent()) {
      await say(mark);
      return result;
    }
    const opened = atPress.chromeProfile
      ? await this.chrome.open(atPress.chromeProfile, stillCurrent)
      : 'missing';
    trace(`chrome: ${opened}`);
    await say(
      mark,
      opened === 'failed' ? 'Chrome 開けず' : opened === 'missing' ? 'Chrome 要設定' : '',
    );
    return result;
  }
}
