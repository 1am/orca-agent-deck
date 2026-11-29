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

/** A plugin A that answers `outcome` to every `openWorkspace`, after `delay` ms (0: at once). */
const fakeOpener = (
  outcome: { ok: true } | { ok: false; reason: string } | Error,
  delay = 0,
  onAsk?: (id: unknown) => void,
) => {
  const open = vi.fn(async (folderWorkspaceId: unknown) => {
    onAsk?.(folderWorkspaceId);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return open;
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
const OK = { ok: true as const };
const refused = (reason: string) => ({ ok: false as const, reason });

describe('showBotChat (a Bot key press, 0.3.14: show the workspace, then select the tab)', () => {
  it('A new and Orca opens the workspace: bots.list, tabs, openWorkspace(folder id), then activate, host navigation only', async () => {
    const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
    const open = fakeOpener(OK);
    const trace: string[] = [];
    expect(
      await showBotChat(r.client, 'Cursorvers Bot', open, (s, d) =>
        trace.push(d ? `${s} ${d}` : s),
      ),
    ).toBe('switched');
    expect(r.methods()).toEqual([...BOT_CHAT_SHOW_METHODS]);
    expect(r.calls[1]!.params).toEqual({ worktree: WORKTREE });
    expect(r.calls[2]!.params).toEqual({
      worktree: WORKTREE,
      tabId: 'agent-session:sess-1',
      navigation: 'host',
    });
    // A gets the folder workspace id of bots.list, nothing else (no name, no chat session).
    expect(open).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith('fw-1');
    // The workspace is opened only after the tab was found open, and before the activation.
    expect(r.calls[1]!.method).toBe('session.tabs.list');
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(
      r.client.call.mock.invocationCallOrder[2]!,
    );
    expect(trace).toEqual([
      'bots.list',
      'tab: Home Chat open',
      'open workspace: ok',
      'activate: ok',
    ]);
  });

  it('does not switch the workspace when the chat session has no open tab', async () => {
    const r = fakeRuntime({
      'bots.list': bot(),
      'session.tabs.list': { tabs: [{ type: 'agent-session', id: 'x', sessionId: 'other' }] },
    });
    const open = fakeOpener(OK);
    expect(await showBotChat(r.client, 'Cursorvers Bot', open)).toBe('not-open');
    r.expectOnly('bots.list', 'session.tabs.list');
    expect(open).not.toHaveBeenCalled();
  });

  it('does not read the tabs when the Bot has no chat session', async () => {
    const r = fakeRuntime({ 'bots.list': bot({ chatSessionId: null }) });
    expect(await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(OK))).toBe('no-chat');
    r.expectOnly('bots.list');
  });

  it('does nothing for no Bot of that exact name, or two', async () => {
    const open = fakeOpener(OK);
    const r = fakeRuntime({ 'bots.list': { bots: [{ name: 'Cursorvers Bot 2' }] } });
    expect(await showBotChat(r.client, 'Cursorvers Bot', open)).toBe('missing');
    r.expectOnly('bots.list');
    const two = fakeRuntime({
      'bots.list': { bots: [...bot().bots, ...bot({ id: 'b2' }).bots] },
    });
    expect(await showBotChat(two.client, 'Cursorvers Bot', open)).toBe('missing');
    two.expectOnly('bots.list');
    expect(open).not.toHaveBeenCalled();
  });

  it('stops at a Bot it cannot address (no folder workspace id)', async () => {
    const r = fakeRuntime({ 'bots.list': bot({ folderWorkspaceId: undefined }) });
    expect(await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(OK))).toBe('failed');
    r.expectOnly('bots.list');
  });

  it('stops when a read fails or is unreadable (no runtime socket, garbled answer)', async () => {
    const open = fakeOpener(OK);
    const down = fakeRuntime({
      'bots.list': new Error('orca runtime unavailable: no runtime file'),
    });
    expect(await showBotChat(down.client, 'Cursorvers Bot', open)).toBe('failed');
    down.expectOnly('bots.list');
    const garbled = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': 'nope' });
    expect(await showBotChat(garbled.client, 'Cursorvers Bot', open)).toBe('failed');
    garbled.expectOnly('bots.list', 'session.tabs.list');
    const bad = fakeRuntime({ 'bots.list': 42 });
    expect(await showBotChat(bad.client, 'Cursorvers Bot', open)).toBe('failed');
    bad.expectOnly('bots.list');
    expect(open).not.toHaveBeenCalled();
  });

  describe('A old, absent or silent: the workspace is not switched and the tab is not selected', () => {
    it.each([
      ['no-a', 'a-unavailable'],
      ['old-a', 'a-outdated'],
      ['timeout', 'a-timeout'],
    ] as const)('A answers %s: %s, no session.tabs.activate', async (reason, outcome) => {
      const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
      expect(await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(refused(reason)))).toBe(
        outcome,
      );
      r.expectOnly('bots.list', 'session.tabs.list');
    });

    it('an opener that throws: failed, the tab is not selected', async () => {
      const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
      expect(
        await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(new Error('bridge down'))),
      ).toBe('failed');
      r.expectOnly('bots.list', 'session.tabs.list');
    });

    it('the trace says which step stopped it', async () => {
      const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
      const trace: string[] = [];
      await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(refused('old-a')), (s, d) =>
        trace.push(d ? `${s} ${d}` : s),
      );
      expect(trace).toEqual(['bots.list', 'tab: Home Chat open', 'open workspace: old-a']);
    });
  });

  describe('workspace.open fails', () => {
    it.each(['refused', 'unavailable'] as const)(
      'A answers %s: open-failed, the tab is not selected',
      async (reason) => {
        const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
        expect(await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(refused(reason)))).toBe(
          'open-failed',
        );
        r.expectOnly('bots.list', 'session.tabs.list');
      },
    );

    it('a folder workspace id A cannot take (whitespace): still asked, A refuses it: open-failed', async () => {
      const r = fakeRuntime({
        'bots.list': bot({ folderWorkspaceId: 'fw 1' }),
        'session.tabs.list': OPEN,
      });
      expect(await showBotChat(r.client, 'Cursorvers Bot', fakeOpener(refused('refused')))).toBe(
        'open-failed',
      );
      r.expectOnly('bots.list', 'session.tabs.list');
    });
  });

  it('activate fails after the workspace was switched: activate-failed (the switch is not undone)', async () => {
    const r = fakeRuntime({
      'bots.list': bot(),
      'session.tabs.list': OPEN,
      'session.tabs.activate': Object.assign(new Error('tab_not_found: tab_not_found'), {
        code: 'tab_not_found',
      }),
    });
    const open = fakeOpener(OK);
    const trace: string[] = [];
    expect(
      await showBotChat(r.client, 'Cursorvers Bot', open, (s, d) =>
        trace.push(d ? `${s} ${d}` : s),
      ),
    ).toBe('activate-failed');
    r.expectOnly(...BOT_CHAT_SHOW_METHODS);
    expect(open).toHaveBeenCalledOnce();
    expect(trace).toEqual([
      'bots.list',
      'tab: Home Chat open',
      'open workspace: ok',
      'activate: failed (Error)',
    ]);
  });

  it('the activation waits for the workspace to be shown (never before A answered)', async () => {
    const r = fakeRuntime({ 'bots.list': bot(), 'session.tabs.list': OPEN });
    let opened = false;
    const open = fakeOpener(OK, 0, () => (opened = true));
    expect(await showBotChat(r.client, 'Cursorvers Bot', open)).toBe('switched');
    expect(opened).toBe(true);
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(
      r.client.call.mock.invocationCallOrder[2]!,
    );
  });

  it('never opens, reveals, sends or marks: every runtime call is one of the three, in every outcome', async () => {
    const outcomes: Array<[Record<string, unknown>, ReturnType<typeof fakeOpener>]> = [
      [{ 'bots.list': bot(), 'session.tabs.list': OPEN }, fakeOpener(OK)],
      [{ 'bots.list': bot(), 'session.tabs.list': { tabs: [] } }, fakeOpener(OK)],
      [{ 'bots.list': bot({ chatSessionId: null }) }, fakeOpener(OK)],
      [{ 'bots.list': { bots: [] } }, fakeOpener(OK)],
      [{ 'bots.list': new Error('down') }, fakeOpener(OK)],
      [{ 'bots.list': bot(), 'session.tabs.list': OPEN }, fakeOpener(refused('no-a'))],
      [{ 'bots.list': bot(), 'session.tabs.list': OPEN }, fakeOpener(refused('old-a'))],
      [{ 'bots.list': bot(), 'session.tabs.list': OPEN }, fakeOpener(refused('refused'))],
      [
        { 'bots.list': bot(), 'session.tabs.list': OPEN, 'session.tabs.activate': new Error('x') },
        fakeOpener(OK),
      ],
    ];
    for (const [results, open] of outcomes) {
      const r = fakeRuntime(results);
      await showBotChat(r.client, 'Orca Bots', open);
      for (const m of r.methods()) expect(BOT_CHAT_SHOW_METHODS).toContain(m);
      expect(open.mock.calls.every((c) => c.length === 1 && typeof c[0] === 'string')).toBe(true);
    }
  });
});
