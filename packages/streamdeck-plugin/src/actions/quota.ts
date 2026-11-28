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
  resolveLegacyAccountId,
  type DeckController,
  type QuotaProvider,
  type QuotaRead,
  type QuotaView,
} from '@orca-agent-deck/core';
import { InfoKey, type PressResult } from './info-key.ts';
import { isCurrentPi, replyToPi } from './pi.ts';

/**
 * Settings of one key: the AI (`provider`, Claude by default); for Claude its `accountId` (0.3.5), the
 * 0.3.4 number `account` (1..4) and an optional short `name`. A Codex or Grok key stores `provider` only:
 * Claude's account, id and name are not read and never rewritten in an existing profile.
 */
export type QuotaSettings = {
  provider?: QuotaProvider;
  account?: number;
  accountId?: string;
  name?: string;
  /** The SDK's settings are JSON objects. */
  [key: string]: unknown;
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
 * Reads `provider` (missing or unknown = Claude), `account` (1..4, else 1) and `name`. A Codex or Grok
 * key ignores every Claude field: an existing profile may still hold them (0.3.5 kept the number).
 */
export function quotaSettings(raw: unknown): {
  provider: QuotaProvider;
  account: number;
  accountId: string | null;
  name: string | null;
} {
  const o = (raw ?? {}) as Record<string, unknown>;
  const rawProvider = o['provider'];
  const provider: QuotaProvider =
    rawProvider === 'codex' || rawProvider === 'grok' ? rawProvider : 'claude';
  const account = Math.min(4, Math.max(1, Number(o['account']) || 1));
  const accountId =
    typeof o['accountId'] === 'string' && o['accountId'].trim() ? o['accountId'].trim() : null;
  const name = typeof o['name'] === 'string' && o['name'].trim() ? o['name'].trim() : null;
  if (provider !== 'claude') return { provider, account: 1, accountId: null, name: null };
  return { provider, account, accountId, name };
}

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
  return 'account' in o || 'accountId' in o || 'name' in o;
};

/** The one cache every quota key of the plugin reads; built once with the source the first key got. */
let shared: QuotaCache | undefined;
export function quotaCache(source?: QuotaSource): QuotaCache {
  return (shared ??= new QuotaCache(source ?? (() => Promise.resolve(null))));
}

/**
 * "AI の残り": one Claude account per key, or the provider-wide Codex/Grok read. All keys share
 * one read (at most one per interval); press = read again now, within that pace. Nothing here
 * switches accounts: it only shows them.
 */
@action({ UUID: 'pl.1am.orca-agent-deck.quota' })
export class QuotaKey extends InfoKey<QuotaView> {
  protected readonly kind = 'Quota';
  private readonly settings = new Map<
    string,
    { provider: QuotaProvider; account: number; accountId: string | null; name: string | null }
  >();
  constructor(create: () => Promise<DeckController>, source?: QuotaSource) {
    super(create);
    quotaCache(source);
  }

  /** Account and name of a key; an account outside 1..4 (or none yet) shows the first. */
  setting(id: string): {
    provider: QuotaProvider;
    account: number;
    accountId: string | null;
    name: string | null;
  } {
    return this.settings.get(id) ?? { provider: 'claude', account: 1, accountId: null, name: null };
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
    await quotaCache().refresh();
    return this.create();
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
    await this.migrateLegacySetting(
      ev.action.id,
      ev.payload.settings,
      ev.action as unknown as { setSettings?: (settings: QuotaSettings) => Promise<void> },
    );
    await super.onWillAppear(ev);
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    super.onWillDisappear(ev);
    this.settings.delete(ev.action.id);
  }

  /** Settings changed in the Stream Deck app (copied key, profile restore). */
  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent): Promise<void> {
    this.settings.set(ev.action.id, quotaSettings(ev.payload.settings));
    await this.repaint();
    await this.replyState(ev.action.id);
  }

  /** The PI asks for its state (`load`) or saves the account / name (`configure`). */
  override async onSendToPlugin(ev: SendToPluginEvent<never, never>): Promise<void> {
    const id = ev.action.id;
    const m = ev.payload as { type?: string; settings?: QuotaSettings };
    if (m.type === 'configure' && m.settings) {
      const parsed = quotaSettings(m.settings);
      this.settings.set(id, parsed);
      if (quotaSettingsNeedRewrite(m.settings)) {
        // The app keeps the settings with the profile: take Claude's account, id and name out of it.
        await (
          ev.action as unknown as { setSettings?: (settings: QuotaSettings) => Promise<void> }
        ).setSettings?.(quotaSettingsToStore(m.settings));
      }
      await this.repaint();
    }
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
    await quotaCache().refresh();
    const v = this.view(id);
    await replyToPi(id, {
      type: 'quota',
      provider: this.setting(id).provider,
      providerName: QUOTA_PROVIDER_LABEL[this.setting(id).provider],
      account: this.setting(id).account,
      accountId: this.setting(id).accountId,
      accountMissing: v.accountMissing ?? false,
      nameMismatch: v.nameMismatch ?? false,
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
   * failed (the key keeps its last good values) is the alert; within the interval nothing is read, so
   * nothing new can be vouched for: neither OK nor alert (`kept`), and since 0.3.12 the key says so
   * for a moment (`keptMark`): its own image with「前の値」and how long a new read waits.
   */
  /** The key's image with「前の値 · あとN秒」over its middle: the neutral answer to a press inside the interval. */
  protected override keptMark(id: string): string {
    return renderQuotaKeptMark(this.view(id), quotaCache().nextReadInMs);
  }

  protected async press(): Promise<PressResult> {
    await quotaCache().refresh();
    const o = quotaCache().outcome;
    return o === 'ok' ? 'ok' : o === 'failed' ? 'failed' : 'kept';
  }
}
