import { describe, expect, it, vi } from 'vitest';
import { readClaudeRunningSessionsPolicy, selectClaudeAccount } from './account-switch.ts';

const client = (reply: unknown, fail = false) => {
  const call = vi.fn<(method: string, params: Record<string, unknown>) => Promise<unknown>>(
    async () => {
      if (fail) throw new Error('secret text from the runtime');
      return reply;
    },
  );
  return call;
};

describe('readClaudeRunningSessionsPolicy', () => {
  it('reads one key of settings.get and says its value; the rest of the settings is dropped', async () => {
    for (const value of ['keep', 'ask', 'restart']) {
      const trace = vi.fn();
      const call = client({
        settings: { claudeAccountSwitchRunningSessions: value, machineName: 'a name', token: 'x' },
      });
      expect(await readClaudeRunningSessionsPolicy({ call }, trace)).toBe(value);
      expect(call.mock.calls).toEqual([['settings.get', {}]]);
      expect(trace).toHaveBeenCalledWith(`settings.get: running sessions=${value}`);
      expect(JSON.stringify(trace.mock.calls)).not.toContain('a name');
    }
  });

  it('null (not published) when the reply has no such key, is not an object, or the call fails; the error text is dropped', async () => {
    const trace = vi.fn();
    expect(
      await readClaudeRunningSessionsPolicy({ call: client({ settings: {} }) }, trace),
    ).toBeNull();
    expect(trace).toHaveBeenLastCalledWith('settings.get: running sessions=not published');
    expect(await readClaudeRunningSessionsPolicy({ call: client(null) }, trace)).toBeNull();
    expect(await readClaudeRunningSessionsPolicy({ call: client('str') }, trace)).toBeNull();
    expect(await readClaudeRunningSessionsPolicy({ call: client(null, true) }, trace)).toBeNull();
    expect(trace).toHaveBeenLastCalledWith('settings.get: failed (Error)');
    expect(JSON.stringify(trace.mock.calls)).not.toContain('secret');
  });
});

describe('selectClaudeAccount', () => {
  it('calls accounts.selectClaude by id with runningSessions keep and answers the active id Orca reports', async () => {
    const trace = vi.fn();
    const call = client({ accounts: [], activeAccountId: 'account-123456789' });
    expect(await selectClaudeAccount({ call }, 'account-abcdefghi', trace)).toEqual({
      ok: true,
      activeAccountId: 'account-123456789',
    });
    expect(call.mock.calls).toEqual([
      ['accounts.selectClaude', { accountId: 'account-abcdefghi', runningSessions: 'keep' }],
    ]);
    expect(trace).toHaveBeenCalledWith('accounts.selectClaude: ok active=accoun');
  });

  it('a refusal is { ok: false } with the error name only, never its message', async () => {
    const trace = vi.fn();
    const r = await selectClaudeAccount({ call: client(null, true) }, 'a', trace);
    expect(r).toEqual({ ok: false, error: 'Error' });
    expect(trace).toHaveBeenCalledWith('accounts.selectClaude: failed (Error)');
    expect(JSON.stringify(trace.mock.calls)).not.toContain('secret');
  });
});
