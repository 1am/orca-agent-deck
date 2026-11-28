/** What a Bot key's press did with the Bot's Home Chat. Only `activated` asked Orca to select a tab. */
export type BotChatShow =
  /**
   * The Home Chat was open and Orca accepted selecting its tab. Orca's window shows that tab only
   * when it already displays the Bot's workspace: Orca's own window drops the selection when it shows
   * another workspace (`src/renderer/src/hooks/ipc-events/terminal/terminal-ui-routing-ipc-bridge.ts`,
   * the `!userInitiated && store.activeWorktreeId !== worktreeId` return), no runtime method switches
   * a folder workspace into view (`worktree.activate` never matches one: `workspace-selectors.ts`
   * `resolveGitWorktreeSelector`) and none reports which workspace is in view. So this is not a
   * promise that the chat is on screen.
   */
  | 'activated'
  /** The Bot has no chat session. */
  | 'no-chat'
  /** The Bot has a chat session but its tab is not open: nothing is opened. */
  | 'not-open'
  /** No Bot of that exact name (or more than one). */
  | 'missing'
  /** The runtime could not be read or the activation failed (`tab_not_found` after the check, ...). */
  | 'failed';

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
 * Selects the tab of the Home Chat of the Bot named `matchName` when, and only when, that tab is
 * already open: `bots.list` finds the Bot by that exact name, `session.tabs.list` says whether a tab
 * of its `chatSessionId` is open, and then `session.tabs.activate` (host navigation only) selects
 * that tab. Whether Orca's window then shows the chat depends on what it displays: it switches to the
 * tab when it already shows the Bot's workspace, and keeps showing the other workspace otherwise
 * (see `activated`). That changes which tab is looked at, nothing else: no message, no chat created
 * or replaced, no thread marked seen. A chat that is not open is left as it is (there is no
 * side-effect-free way to open one); `bots.chat.open`, `agentSession.reveal` and the `orca://bot`
 * link are never called. Never throws: what could not be done is the outcome.
 */
export async function showBotChat(client: BotLike, matchName: string): Promise<BotChatShow> {
  const name = matchName;
  try {
    const list = obj(await client.call('bots.list', {}));
    if (!Array.isArray(list?.['bots'])) return 'failed';
    const matches = list['bots'].map(obj).filter((b) => b?.['name'] === name);
    if (matches.length !== 1) return 'missing';
    const chatSessionId = str(matches[0]!['chatSessionId']);
    if (!chatSessionId) return 'no-chat';
    const folderWorkspaceId = str(matches[0]!['folderWorkspaceId']);
    if (!folderWorkspaceId) return 'failed';
    const worktree = `id:folder:${folderWorkspaceId}`;
    const tabs = obj(await client.call('session.tabs.list', { worktree }));
    if (!Array.isArray(tabs?.['tabs'])) return 'failed';
    const open = tabs['tabs'].some(
      (t) => obj(t)?.['type'] === 'agent-session' && obj(t)?.['sessionId'] === chatSessionId,
    );
    // Unknown is not open: only a row that says so leads to the activation.
    if (!open) return 'not-open';
    await client.call('session.tabs.activate', {
      worktree,
      tabId: `agent-session:${chatSessionId}`,
      navigation: 'host',
    });
    return 'activated';
  } catch {
    return 'failed';
  }
}
