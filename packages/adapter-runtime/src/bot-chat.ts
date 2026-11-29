/** What a Bot key's press did with the Bot's Home Chat. */
export type BotChatShow =
  /**
   * The Bot's folder workspace is shown in Orca's window and Orca accepted selecting the Home Chat's tab:
   * what Orca's own sidebar click and a tab click do, so the chat is on screen. Both steps answered, in
   * this order (`openWorkspace` through plugin A, then `session.tabs.activate`).
   */
  | 'switched'
  /** The Bot has a chat session but its tab is not open: nothing is switched or opened. */
  | 'not-open'
  /** The Bot has no chat session. */
  | 'no-chat'
  /** No Bot of that exact name (or more than one). */
  | 'missing'
  /** The runtime could not be read (`bots.list`, `session.tabs.list`). */
  | 'failed'
  /** No plugin A is connected (Orca not running the plugin, or it went away): the workspace is not switched. */
  | 'a-unavailable'
  /** Plugin A speaks a bridge minor below 6: the Orca-side plugin needs an update; nothing is switched. */
  | 'a-outdated'
  /** A did not answer in time; whether the workspace was switched is unknown, the tab is not selected. */
  | 'a-timeout'
  /** Orca did not open the Bot's workspace (`workspace.open` refused, or this Orca has no such host API). */
  | 'open-failed'
  /** The workspace was switched, but Orca refused to select the Home Chat's tab. */
  | 'activate-failed';

/** Every step of the press, for the log: one line each (what was asked, what came back). */
export type BotChatTrace = (step: string, detail?: string) => void;

/** Opens the Bot's folder workspace in Orca's window through plugin A (bridge minor 6). */
export type BotWorkspaceOpener = (
  folderWorkspaceId: unknown,
) => Promise<{ ok: true } | { ok: false; reason: string }>;

/** The runtime methods this reads or calls. Nothing else, and never one that opens, sends or marks a chat. */
export const BOT_CHAT_SHOW_METHODS = [
  'bots.list',
  'session.tabs.list',
  'session.tabs.activate',
] as const;

interface BotLike {
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/**
 * Shows the Home Chat of the Bot named `matchName` in Orca's window, in three steps, each only when the one
 * before it held:
 * 1. `bots.list` finds the Bot by that exact name and its `chatSessionId` and `folderWorkspaceId`;
 *    `session.tabs.list` says whether a tab of that chat session is open. Not open: `not-open`, and nothing
 *    is switched (there is no side-effect-free way to open one).
 * 2. `openWorkspace(folderWorkspaceId)` asks plugin A to show the Bot's folder workspace in Orca's window
 *    (`workspace.open`, a plugin host API only A can call). Orca's window drops a tab selection for a
 *    workspace it does not show, so this comes first; without it (no A, an A older than minor 6, a refusal)
 *    the tab is not selected at all: `a-unavailable`, `a-outdated`, `a-timeout`, `open-failed`.
 * 3. `session.tabs.activate` (host navigation only) selects the tab, now in the workspace the window shows.
 * `switched` means Orca accepted both calls, not that the window showed the result: `workspace.open`
 * answers ok without activating when the folder id is known on more than one host, and the tab selection
 * reaches the window without an ack (a window that does not list the tab silently keeps its selection).
 * With a folder workspace that exists once, on this Mac, both do what they say.
 * What this changes is the view: which workspace Orca's window shows, which tab is selected. No message, no
 * chat created or replaced, no thread marked seen by this code (`bots.chat.open`, `agentSession.reveal` and
 * the `orca://bot` link are never called). Never throws: what could not be done is the outcome.
 */
export async function showBotChat(
  client: BotLike,
  matchName: string,
  openWorkspace: BotWorkspaceOpener,
  trace: BotChatTrace = () => {},
): Promise<BotChatShow> {
  try {
    trace('bots.list');
    const list = obj(await client.call('bots.list', {}));
    if (!Array.isArray(list?.['bots'])) return 'failed';
    const matches = list['bots'].map(obj).filter((b) => b?.['name'] === matchName);
    if (matches.length !== 1) {
      trace(`bot: ${matches.length === 0 ? 'none' : 'two or more'} of that name`);
      return 'missing';
    }
    const chatSessionId = str(matches[0]!['chatSessionId']);
    if (!chatSessionId) {
      trace('bot: no chat session');
      return 'no-chat';
    }
    const folderWorkspaceId = str(matches[0]!['folderWorkspaceId']);
    if (!folderWorkspaceId) {
      trace('bot: no folder workspace id');
      return 'failed';
    }
    const worktree = `id:folder:${folderWorkspaceId}`;
    const tabs = obj(await client.call('session.tabs.list', { worktree }));
    if (!Array.isArray(tabs?.['tabs'])) return 'failed';
    // Unknown is not open: only a row that says so leads to the switch and the activation.
    const open = tabs['tabs'].some(
      (t) => obj(t)?.['type'] === 'agent-session' && obj(t)?.['sessionId'] === chatSessionId,
    );
    if (!open) {
      trace('tab: Home Chat not open');
      return 'not-open';
    }
    trace('tab: Home Chat open');
    const opened = await openWorkspace(folderWorkspaceId);
    if (!opened.ok) {
      trace(`open workspace: ${opened.reason}`);
      if (opened.reason === 'no-a') return 'a-unavailable';
      if (opened.reason === 'old-a') return 'a-outdated';
      if (opened.reason === 'timeout') return 'a-timeout';
      return 'open-failed';
    }
    trace('open workspace: ok');
    try {
      await client.call('session.tabs.activate', {
        worktree,
        tabId: `agent-session:${chatSessionId}`,
        navigation: 'host',
      });
    } catch (e) {
      trace(`activate: failed (${e instanceof Error ? e.name : 'error'})`);
      return 'activate-failed';
    }
    trace('activate: ok');
    return 'switched';
  } catch (e) {
    trace(`read: failed (${e instanceof Error ? e.name : 'error'})`);
    return 'failed';
  }
}
