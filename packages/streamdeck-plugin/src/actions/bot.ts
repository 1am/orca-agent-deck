import {
  action,
  type DidReceiveSettingsEvent,
  type SendToPluginEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import {
  BotCache,
  BOT_DEFINITIONS,
  mergeBotReads,
  parseBotList,
  parseBotWorktrees,
  renderBotKey,
  type BotFetchOutcome,
  type BotKeyId,
  type BotView,
  type DeckController,
} from '@orca-agent-deck/core';
import { InfoKey } from './info-key.ts';
import { isCurrentPi, replyToPi } from './pi.ts';
import { type KeyPicture, KeyPictures, pictureSetting } from '../key-picture.ts';

export type BotSettings = {
  bot?: BotKeyId;
  /** Path of the user's own picture (PNG or JPEG) for the key; empty for the key's own mark. */
  image?: string;
  [key: string]: unknown;
};

/** `image` is the picture path as typed; the plugin checks it when it reads the file. */

const validBot = (v: unknown): BotKeyId =>
  BOT_DEFINITIONS.some((b) => b.key === v) ? (v as BotKeyId) : 'orca';

export function botSettings(raw: unknown): { bot: BotKeyId; image: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  return { bot: validBot(o['bot']), image: pictureSetting(o['image']) };
}

/**
 * Reads the Bot list and the worktree activity through the adapter's exec route (runtime socket,
 * else CLI). `bot list` is a runtime-only pseudo command; the worktree read is the CLI fallback.
 */
export const botReadSource =
  (exec: (args: string[]) => Promise<string>) => async (): Promise<BotFetchOutcome> => {
    const [list, ps] = await Promise.allSettled([
      exec(['bot', 'list', '--json']),
      exec(['worktree', 'ps', '--limit', '500', '--json']),
    ]);
    const exact = list.status === 'fulfilled' ? parseBotList(list.value) : null;
    const activity = ps.status === 'fulfilled' ? parseBotWorktrees(ps.value) : null;
    if (!exact && !activity) {
      return list.status === 'rejected' && ps.status === 'rejected'
        ? { kind: 'offline' }
        : { kind: 'unreadable' };
    }
    return { kind: 'ok', read: mergeBotReads(exact, activity) };
  };

let shared: BotCache | undefined;
export function botCache(source?: () => Promise<BotFetchOutcome>): BotCache {
  return (shared ??= new BotCache(source ?? (() => Promise.resolve({ kind: 'unreadable' }))));
}

/**
 * One Bot key. A press only brings Orca forward: it opens no chat. Orca's own path to a Bot's Home
 * Chat is the runtime method `bots.chat.open` (fe6bd53a `src/main/runtime/rpc/methods/bots-kickoff.ts`),
 * and that is not a view: under the Chat's lock it creates the Home Chat when the bot has none that
 * runs its agent (`bot-chat-session.ts` `open` -> `replace`: closes the old chat, creates one, moves
 * queued mail, drops unread mail), renames replaced Home Chats (`releaseReplacedHomes`), and may
 * *send* the bot its first kickoff again when the first one ended silent (`retryBotKickoff`, while the
 * bot is still `firstRun`). The other show-a-chat method, `agentSession.reveal`, marks the thread
 * seen. Neither is "no send, no state change", so the key does not call either.
 */
@action({ UUID: 'pl.1am.orca-agent-deck.bot' })
export class BotKey extends InfoKey<BotView> {
  private readonly settings = new Map<string, { bot: BotKeyId; image: string }>();
  /** The picture each key shows now (a data URL, or null: no picture or the file was unusable). */
  private readonly pictures = new Map<string, KeyPicture>();
  private readonly raiseWindow: (() => Promise<unknown>) | undefined;
  private readonly images: KeyPictures;

  constructor(
    create: () => Promise<DeckController>,
    source?: () => Promise<BotFetchOutcome>,
    raiseWindow?: () => Promise<unknown>,
    images = new KeyPictures(),
  ) {
    super(create);
    botCache(source);
    this.raiseWindow = raiseWindow;
    this.images = images;
  }

  setting(id: string): { bot: BotKeyId; image: string } {
    return this.settings.get(id) ?? { bot: 'orca', image: '' };
  }

  /** Reads the key's picture when its path changed (or at start); a file that cannot be used gives the key's own mark. */
  private async setSettings(id: string, s: { bot: BotKeyId; image: string }): Promise<void> {
    const before = this.settings.get(id)?.image;
    this.settings.set(id, s);
    if (before === s.image && this.pictures.has(id)) return;
    this.pictures.set(id, await this.images.get(s.image));
  }

  view(id: string): BotView {
    return botCache().view(this.setting(id).bot);
  }

  protected override async read(): Promise<DeckController> {
    await botCache().refresh();
    return this.create();
  }

  protected model(_c: DeckController, id: string): BotView {
    return this.view(id);
  }

  protected override draw(id: string, model: BotView): string {
    return renderBotKey(model, { size: 144, picture: this.pictures.get(id) ?? null });
  }

  /** Whether the key's picture was read (told to the inspector so a bad path is not silent). */
  private pictureState(id: string): 'none' | 'ok' | 'failed' {
    const path = this.setting(id).image;
    return !path ? 'none' : this.pictures.get(id) ? 'ok' : 'failed';
  }

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    await this.setSettings(ev.action.id, botSettings(ev.payload.settings));
    await super.onWillAppear(ev);
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    super.onWillDisappear(ev);
    this.settings.delete(ev.action.id);
    this.pictures.delete(ev.action.id);
  }

  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent): Promise<void> {
    await this.setSettings(ev.action.id, botSettings(ev.payload.settings));
    await this.repaint();
    await this.replyState(ev.action.id);
  }

  override async onSendToPlugin(ev: SendToPluginEvent<never, never>): Promise<void> {
    const id = ev.action.id;
    const m = ev.payload as { type?: string; settings?: BotSettings };
    if (m.type === 'configure' && m.settings) {
      await this.setSettings(id, botSettings(m.settings));
      await this.repaint();
    }
    await this.replyState(id);
  }

  override async onPropertyInspectorDidAppear(ev: { action: { id: string } }): Promise<void> {
    await this.replyState(ev.action.id);
  }

  private async replyState(id: string): Promise<void> {
    if (!isCurrentPi(id)) return;
    await botCache().refresh();
    const v = this.view(id);
    await replyToPi(id, {
      type: 'bot',
      bot: this.setting(id).bot,
      state: v.state,
      needs: v.needs,
      stale: v.stale,
      image: this.setting(id).image,
      imageState: this.pictureState(id),
      bots: BOT_DEFINITIONS.map((b) => ({ key: b.key, name: b.displayName })),
    });
  }

  protected async press(): Promise<'ok' | 'failed'> {
    await botCache().refresh(true);
    await this.raiseWindow?.();
    return 'ok';
  }
}
