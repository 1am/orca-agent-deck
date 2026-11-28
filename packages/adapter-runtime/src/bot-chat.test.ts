import { describe, expect, it, vi } from 'vitest';
import { BOT_CHAT_SHOW_METHODS, showBotChat } from './bot-chat.ts';

/** A runtime that answers from fixed results (default: an empty result) and records every call. */
const fakeRuntime = (results: Record<string, unknown> = {}) => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const call = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    calls.push({ method, params });
    const r = results[method];
    if (r instanceof Error) throw r;
    return r ?? {};
  });
  const methods = () => calls.map((c) => c.method);
  /** Only the three methods of the show, in this order. */
  const expectOnly = (...methods: string[]) => expect(calls.map((c) => c.method)).toEqual(methods);
  return { client: { call }, calls, methods, expectOnly };
};

const bot = (o: Record<string, unknown> = {}) => ({
  bots: [
    { id: 'b1', name: 'Cursorvers Bot', chatSessionId: 'sess-1', folderWorkspaceId: 'fw-1', ...o },
  ],
});
const OPEN = {
  tabs: [
    { type: 'terminal', id: 't1', title: 'zsh' },
    {
      type: 'agent-session',
      id: 'agent-chat-tab-v1-x',
      sessionId: 'sess-1',
      title: 'Home',
      isActive: false,
    },
  ],
};
const WORKTREE = 'id:folder:fw-1';

describe('showBotChat (a Bot key press)', () => {
  it('selects the open Home Chat tab, host navigation only (what the window shows is not promised)', async () => {
    const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
    expect(await showBotChat(r.client, 'Cursorvers Bot')).toBe('activated');
    expect(r.methods()).toEqual([...BOT_CHAT_SHOW_METHODS]);
    expect(r.calls[1]!.params).toEqual({ worktree: WORKTREE });
    expect(r.calls[2]!.params).toEqual({
      worktree: WORKTREE,
      tabId: 'agent-session:sess-1',
      navigation: 'host',
    });
  });

  it('does not activate when the chat session has no open tab', async () => {
    const r = fakeRuntime({
      'bots.list': bot(),
      'session.tabs.list': { tabs: [{ type: 'agent-session', id: 'x', sessionId: 'other' }] },
    });
    expect(await showBotChat(r.client, 'Cursorvers Bot')).toBe('not-open');
    r.expectOnly('bots.list', 'session.tabs.list');
  });

  it('does not read the tabs when the Bot has no chat session', async () => {
    const r = fakeRuntime({ 'bots.list': bot({ chatSessionId: null }) });
    expect(await showBotChat(r.client, 'Cursorvers Bot')).toBe('no-chat');
    r.expectOnly('bots.list');
  });

  it('does nothing for no Bot of that exact name, or two', async () => {
    const r = fakeRuntime({ 'bots.list': { bots: [{ name: 'Cursorvers Bot 2' }] } });
    expect(await showBotChat(r.client, 'Cursorvers Bot')).toBe('missing');
    r.expectOnly('bots.list');
    const two = fakeRuntime({
      'bots.list': { bots: [...bot().bots, ...bot({ id: 'b2' }).bots] },
    });
    expect(await showBotChat(two.client, 'Cursorvers Bot')).toBe('missing');
    two.expectOnly('bots.list');
  });

  it('stops at a Bot it cannot address (no folder workspace id)', async () => {
    const r = fakeRuntime({ 'bots.list': bot({ folderWorkspaceId: undefined }) });
    expect(await showBotChat(r.client, 'Cursorvers Bot')).toBe('failed');
    r.expectOnly('bots.list');
  });

  it('stops when a read fails or is unreadable (no runtime socket, garbled answer)', async () => {
    const down = fakeRuntime({
      'bots.list': new Error('orca runtime unavailable: no runtime file'),
    });
    expect(await showBotChat(down.client, 'Cursorvers Bot')).toBe('failed');
    down.expectOnly('bots.list');
    const garbled = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': 'nope' });
    expect(await showBotChat(garbled.client, 'Cursorvers Bot')).toBe('failed');
    garbled.expectOnly('bots.list', 'session.tabs.list');
    const bad = fakeRuntime({ 'bots.list': 42 });
    expect(await showBotChat(bad.client, 'Cursorvers Bot')).toBe('failed');
    bad.expectOnly('bots.list');
  });

  it('a failed activation (tab closed between the check and the call) stays failed', async () => {
    const r = fakeRuntime({
      'bots.list': bot(),
      'session.tabs.list': OPEN,
      'session.tabs.activate': Object.assign(new Error('tab_not_found: tab_not_found'), {
        code: 'tab_not_found',
      }),
    });
    expect(await showBotChat(r.client, 'Cursorvers Bot')).toBe('failed');
    r.expectOnly(...BOT_CHAT_SHOW_METHODS);
  });

  it('never opens, reveals, sends or marks: every call is one of the three, in every outcome', async () => {
    const outcomes = [
      { 'bots.list': bot(), 'session.tabs.list': OPEN },
      { 'bots.list': bot(), 'session.tabs.list': { tabs: [] } },
      { 'bots.list': bot({ chatSessionId: null }) },
      { 'bots.list': { bots: [] } },
      { 'bots.list': new Error('down') },
      { 'bots.list': bot(), 'session.tabs.list': OPEN, 'session.tabs.activate': new Error('x') },
    ] as const;
    for (const results of outcomes) {
      const r = fakeRuntime(results);
      await showBotChat(r.client, 'Orca Bots');
      for (const m of r.methods()) expect(BOT_CHAT_SHOW_METHODS).toContain(m);
    }
  });
});
