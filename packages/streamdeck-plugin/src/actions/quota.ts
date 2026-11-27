import {
  action,
  type DidReceiveSettingsEvent,
  type SendToPluginEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import {
  QuotaCache,
  parseAccountList,
  renderQuotaKey,
  type DeckController,
  type QuotaRead,
  type QuotaView,
} from '@orca-agent-deck/core';
import { InfoKey } from './info-key.ts';
import { isCurrentPi, replyToPi } from './pi.ts';

/** Settings of one key: `account` (1..4, by Orca's list order) and an optional short `name`. */
export type QuotaSettings = {
  account?: number;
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

/** Reads `account` (1..4, else 1) and `name` out of the settings the SDK delivers. */
export function quotaSettings(raw: unknown): { account: number; name: string | null } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const account = Math.min(4, Math.max(1, Number(o['account']) || 1));
  const name = typeof o['name'] === 'string' && o['name'].trim() ? o['name'].trim() : null;
  return { account, name };
}

/** The one cache every quota key of the plugin reads; built once with the source the first key got. */
let shared: QuotaCache | undefined;
export function quotaCache(source?: QuotaSource): QuotaCache {
  return (shared ??= new QuotaCache(source ?? (() => Promise.resolve(null))));
}

/**
 * "Claude の残り": one key per account. All keys share one read (at most one per interval);
 * press = read again now, within that pace. Nothing here switches accounts: it only shows them.
 */
@action({ UUID: 'pl.1am.orca-agent-deck.quota' })
export class QuotaKey extends InfoKey<QuotaView> {
  private readonly settings = new Map<string, { account: number; name: string | null }>();
  constructor(create: () => Promise<DeckController>, source?: QuotaSource) {
    super(create);
    quotaCache(source);
  }

  /** Account and name of a key; an account outside 1..4 (or none yet) shows the first. */
  setting(id: string): { account: number; name: string | null } {
    return this.settings.get(id) ?? { account: 1, name: null };
  }

  /** What one key shows (its account, from the shared read). */
  view(id: string): QuotaView {
    const { account, name } = this.setting(id);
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

  protected override draw(model: QuotaView): string {
    return renderQuotaKey(model, { size: 144 });
  }

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    this.settings.set(ev.action.id, quotaSettings(ev.payload.settings));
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
      this.settings.set(id, quotaSettings(m.settings));
      await this.repaint();
    }
    await this.replyState(id);
  }

  override async onPropertyInspectorDidAppear(ev: { action: { id: string } }): Promise<void> {
    await this.replyState(ev.action.id);
  }

  /** Tells the PI what the key shows: numbers and times only (no e-mail, id or token). */
  private async replyState(id: string): Promise<void> {
    if (!isCurrentPi(id)) return;
    await quotaCache().refresh();
    const v = this.view(id);
    await replyToPi(id, {
      type: 'quota',
      account: this.setting(id).account,
      name: v.name,
      active: v.active,
      level: v.level,
      expression: v.expression,
      stale: v.stale,
      waiting: v.waiting,
      footer: v.footer,
      windows: { S: v.session, W: v.weekly, F: v.fable },
      accounts: QUOTA_ACCOUNTS,
    });
  }

  /** Press: read again now (bounded by the shared interval, so a tap cannot hammer Orca). */
  protected async press(): Promise<'ok' | 'failed'> {
    await quotaCache().refresh();
    return 'ok';
  }
}
