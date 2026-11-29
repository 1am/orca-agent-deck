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
  botDefinition,
  mergeBotReads,
  parseBotList,
  parseBotWorktrees,
  renderBotKey,
  type BotFetchOutcome,
  type BotKeyId,
  type BotView,
  type DeckController,
} from '@orca-agent-deck/core';
import type { BotChatShow, BotChatTrace } from '@orca-agent-deck/adapter-runtime';
import { InfoKey, type PressResult } from './info-key.ts';
import { log, shortId } from '../log.ts';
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

/** What a press does about the Bot's Home Chat (`showBotChat`); absent: a press only raises Orca. */
export type BotChatShower = (matchName: string, trace: BotChatTrace) => Promise<BotChatShow>;

/** How long a key shows what a press did (`NOT_OPEN_MS`, Stream Deck shows the image). */
export const NOT_OPEN_MS = 2500;
const MARK_MS = NOT_OPEN_MS;

/**
 * The key's own image with one or two short lines over its middle, for a press that did less than
 * switch to the chat: what happened (`lines[0]`) and, where useful, why (`lines[1]`).
 */
export function renderBotMark(
  view: BotView,
  picture: KeyPicture = null,
  lines: [string] | [string, string] = ['開いていません'],
): string {
  const svg = renderBotKey(view, { size: 144, picture });
  const [first, second] = lines;
  const strip =
    (second
      ? '<rect x="8" y="46" width="128" height="48" rx="9" fill="#1c1b22" opacity=".94"/>'
      : '') +
    `<rect x="8" y="${second ? 46 : 52}" width="128" height="${second ? 48 : 34}" rx="9" fill="#1c1b22" opacity=".94"/>` +
    `<text x="72" y="${second ? 66 : 75}"${fit(first, second ? 15 : 13)} fill="#ffffff" text-anchor="middle">${first}</text>` +
    (second
      ? `<text x="72" y="84"${fit(second, 11)} fill="#c9ced6" text-anchor="middle">${second}</text>`
      : '');
  return svg.replace('</svg>', strip + '</svg>');
}

/** The strip is 128 wide; a line wider than 124 is squeezed to that (CJK is a full em, the rest ~.6). */
function fit(text: string, size: number): string {
  const width = [...text].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? size : size * 0.6), 0);
  return width > 124 ? ' textLength="124" lengthAdjust="spacingAndGlyphs"' : '';
}

/**
 * What a press says on the key for each outcome: only what happened, never a possibility. `switched` shows
 * the OK mark and no strip (Orca accepted the switch and the tab selection); everything else is the alert
 * and a strip with a reason.
 */
export const BOT_PRESS_MARK = {
  /**
   * Orca accepted both the workspace open and the tab selection (the OK mark, no strip). Not a
   * confirmation that the window showed them: `workspace.open` answers ok even when it activated
   * nothing (a folder id known on two hosts), and the tab selection reaches the window without an ack.
   */
  switched: null,
  'not-open': ['開いていません', '切り替えず'] as [string, string],
  'no-chat': ['Home Chat なし', '切り替えず'] as [string, string],
  /** The Bot was renamed: no Bot of that name. */
  missing: ['Bot が見つからない'] as [string],
  /** Nothing could be read: Orca came forward, that is all the key did. */
  failed: ['Orca を読めない', '切り替えず'] as [string, string],
  'a-unavailable': ['切り替えず', 'Orca 側の更新待ち'] as [string, string],
  'a-outdated': ['切り替えず', 'Orca 側の更新待ち'] as [string, string],
  'a-timeout': ['切り替えず', 'Orca が答えない'] as [string, string],
  'open-failed': ['切り替えず', '作業場所を開けない'] as [string, string],
  /** Orca shows the Bot's workspace now, but did not select the chat's tab. */
  'activate-failed': ['Chat を選べない', '作業場所は切り替え'] as [string, string],
  /** No runtime route: Orca came forward, that is all (the OK mark: that is what the press is for then). */
  raised: ['Orca を前に出した'] as [string],
} satisfies Record<BotChatShow | 'raised', [string, string] | [string] | null>;

/**
 * One Bot key. A press brings Orca forward and shows the Bot's Home Chat in its window: `showBotChat`
 * (packages/adapter-runtime/src/bot-chat.ts) reads the Bot and its tabs, asks plugin A to show the Bot's
 * folder workspace (`openWorkspace`, bridge minor 6 -> Orca's `workspace.open`, a plugin host API only A
 * can call) and then selects the open Home Chat tab (`session.tabs.activate`, navigation `host`). Orca's
 * window drops a tab selection for a workspace it does not show, so without the first step the screen
 * stays where it was (0.3.13 and before: the key said「別の場所なら前だけ」, a guess). Now every outcome
 * is one that happened: `switched` is the OK mark; no A, an A older than minor 6, a refusal, no open tab
 * or a failed selection is the alert with the reason on the key. It opens no chat and sends nothing: Orca's
 * own path to a Bot's Home Chat is the runtime method `bots.chat.open`, and that is not a view (it creates
 * or replaces the Home Chat and may send the kickoff); `agentSession.reveal` marks the thread seen, and the
 * `orca://bot` link is `bots.chat.open`. So the key calls none of them. A key without a runtime route
 * only raises Orca, as before.
 */
@action({ UUID: 'pl.1am.orca-agent-deck.bot' })
export class BotKey extends InfoKey<BotView> {
  protected readonly kind = 'Bot';
  private readonly settings = new Map<string, { bot: BotKeyId; image: string }>();
  /** The picture each key shows now (a data URL, or null: no picture or the file was unusable). */
  private readonly pictures = new Map<string, KeyPicture>();
  /** The settings read in progress per key; an older read never overwrites a newer one. */
  private readonly reading = new Map<string, object>();
  private readonly raiseWindow: (() => Promise<unknown>) | undefined;
  private readonly images: KeyPictures;
  private readonly show: BotChatShower | undefined;

  constructor(
    create: () => Promise<DeckController>,
    source?: () => Promise<BotFetchOutcome>,
    raiseWindow?: () => Promise<unknown>,
    images = new KeyPictures(),
    show?: BotChatShower,
  ) {
    super(create);
    botCache(source);
    this.raiseWindow = raiseWindow;
    this.images = images;
    this.show = show;
  }

  setting(id: string): { bot: BotKeyId; image: string } {
    return this.settings.get(id) ?? { bot: 'orca', image: '' };
  }

  /**
   * Reads the key's picture when its path changed (or at start, or when the last read found nothing:
   * the file may have appeared since); a file that cannot be used gives the key's own mark. Two
   * quick changes may read out of order: only the latest read sets the picture, and a key that
   * disappeared meanwhile is forgotten.
   */
  private async setSettings(id: string, s: { bot: BotKeyId; image: string }): Promise<void> {
    const before = this.settings.get(id)?.image;
    this.settings.set(id, s);
    if (before === s.image && this.pictures.get(id)) return;
    const ticket = {};
    this.reading.set(id, ticket);
    const picture = await this.images.get(s.image);
    if (this.reading.get(id) !== ticket) return;
    this.reading.delete(id);
    this.pictures.set(id, picture);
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
    this.reading.delete(ev.action.id);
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

  protected async press(_c: DeckController, id: string): Promise<PressResult> {
    const bot = this.setting(id).bot;
    // Orca comes forward first: it does not depend on the runtime reads below, however slow they are.
    const raised = this.raiseWindow?.();
    await botCache().refresh(true);
    // One line per step of the press (what was asked, what came back), then the outcome.
    const outcome = await this.showChat(bot, (step, detail) =>
      log(`press Bot key=${shortId(id)} ${detail ? `${step} ${detail}` : step}`),
    );
    await raised;
    log(`press Bot key=${shortId(id)} bot=${bot} -> ${outcome ?? 'raised only'}`);
    const mark = outcome === undefined ? 'raised' : outcome;
    if (BOT_PRESS_MARK[mark]) {
      await this.flash(
        id,
        renderBotMark(this.view(id), this.pictures.get(id) ?? null, BOT_PRESS_MARK[mark]!),
        MARK_MS,
      );
    }
    // `switched` (Orca accepted both steps) and a key with no runtime route (Orca raised) are the OK mark;
    // every other outcome is a press that did not switch, and says so (the alert).
    return mark === 'switched' || mark === 'raised' ? 'ok' : 'failed';
  }

  private async showChat(bot: BotKeyId, trace: BotChatTrace): Promise<BotChatShow | undefined> {
    if (!this.show) return undefined;
    try {
      return await this.show(botDefinition(bot).matchName, trace);
    } catch {
      return 'failed';
    }
  }
}
