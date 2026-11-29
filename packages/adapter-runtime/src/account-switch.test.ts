import { describe, expect, it, vi } from 'vitest';
import {
  type FileExec,
  POLICY_FILE_QUERY,
  SQLITE3_BIN,
  defaultOrcaUserDataPath,
  readClaudeRunningSessionsPolicy,
  readClaudeRunningSessionsPolicyFile,
  selectClaudeAccount,
} from './account-switch.ts';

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
      expect(await readClaudeRunningSessionsPolicy({ call }, trace)).toEqual({
        policy: value,
        source: 'rpc',
      });
      expect(call.mock.calls).toEqual([['settings.get', {}]]);
      expect(trace).toHaveBeenCalledWith(`settings.get: running sessions=${value}`);
      expect(JSON.stringify(trace.mock.calls)).not.toContain('a name');
    }
  });

  it('null (not published) when the reply has no such key, is not an object, or the call fails; the error text is dropped', async () => {
    const trace = vi.fn();
    expect(
      await readClaudeRunningSessionsPolicy({ call: client({ settings: {} }) }, trace),
    ).toEqual({ policy: null, source: 'none' });
    expect(trace).toHaveBeenLastCalledWith('settings.get: running sessions=not published');
    expect(await readClaudeRunningSessionsPolicy({ call: client(null) }, trace)).toEqual({
      policy: null,
      source: 'none',
    });
    expect(await readClaudeRunningSessionsPolicy({ call: client('str') }, trace)).toEqual({
      policy: null,
      source: 'none',
    });
    expect(await readClaudeRunningSessionsPolicy({ call: client(null, true) }, trace)).toEqual({
      policy: null,
      source: 'none',
    });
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

describe("the policy from Orca's settings file (0.3.16: settings.get does not publish the key)", () => {
  /** A file reader over fakes of the three real pieces: the spawn, the index read, the db check. */
  const rig = (o: {
    index?: unknown;
    indexFails?: boolean;
    dbExists?: boolean;
    stdout?: string;
    spawn?: FileExec;
  }) => {
    const readFile = vi.fn(async (path: string) => {
      if (path.endsWith('orca-profile-index.json')) {
        if (o.indexFails) throw new Error('EACCES');
        return JSON.stringify(o.index);
      }
      throw new Error(`unexpected read ${path}`);
    });
    const fileExists = vi.fn(async () => o.dbExists ?? true);
    const execFile = vi.fn<FileExec>(
      o.spawn ?? (async () => ({ stdout: o.stdout ?? '', stderr: '' })),
    );
    const read = () =>
      readClaudeRunningSessionsPolicyFile({
        execFile,
        readFile,
        fileExists,
        userDataPath: '/Users/u/Library/Application Support/orca',
      });
    return { read, execFile, readFile, fileExists };
  };
  const INDEX = { activeProfileId: 'prof-1', profiles: [{ id: 'prof-1' }, { id: 'prof-2' }] };
  const DB = '/Users/u/Library/Application Support/orca/profiles/prof-1/profile-state.db';

  it('keep / ask / restart: /usr/bin/sqlite3 by absolute path, a read-only URI, one query; the value only is the answer', async () => {
    for (const value of ['keep', 'ask', 'restart']) {
      const r = rig({ index: INDEX, stdout: `${value}\n` });
      expect(await r.read()).toEqual({ policy: value, source: 'file' });
      expect(await rig({ index: INDEX, stdout: value }).read()).toEqual({
        policy: value,
        source: 'file',
      });
      expect(r.execFile.mock.calls).toHaveLength(1);
      const [file, args, opts] = r.execFile.mock.calls[0]! as unknown as [
        string,
        string[],
        unknown,
      ];
      expect(file).toBe(SQLITE3_BIN);
      expect(args).toEqual(['-readonly', `file:${DB}?mode=ro`, POLICY_FILE_QUERY]);
      expect(JSON.stringify(args)).not.toContain('shell');
      expect(opts).toEqual({ timeout: 2000, encoding: 'utf8', maxBuffer: 64 * 1024 });
      expect(r.readFile).toHaveBeenCalledTimes(1); // the index only: the db itself is not read here
    }
  });

  it('a value outside the three, an empty answer, a reply with two rows: bad_value, null', async () => {
    // Read strictly (verify-0316b #1b): only sqlite3's one trailing newline is dropped, nothing
    // else is trimmed — a space, a tab, a second newline, another case, CRLF are not a value.
    for (const stdout of [
      '',
      'sometimes\n',
      'keep\nask\n',
      'null\n',
      ' keep ',
      'keep\t',
      'keep\n\n',
      'KEEP',
      'keep\r\n',
      ' ask',
      'restart ',
    ]) {
      expect(await rig({ index: INDEX, stdout }).read()).toEqual({
        policy: null,
        source: 'none',
        reason: 'bad_value',
      });
    }
  });

  it('no database file (the profile has none yet): no_file, and nothing is spawned', async () => {
    const r = rig({ index: INDEX, dbExists: false, stdout: 'keep\n' });
    expect(await r.read()).toEqual({ policy: null, source: 'none', reason: 'no_file' });
    expect(r.execFile).not.toHaveBeenCalled();
  });

  it('no profile: the index is missing, unreadable, not JSON, has no activeProfileId, or names one not in its list', async () => {
    for (const o of [
      { indexFails: true },
      { index: {} },
      { index: { activeProfileId: 'prof-9', profiles: [{ id: 'prof-1' }] } },
      { index: { activeProfileId: '', profiles: [] } },
      { index: { activeProfileId: 7, profiles: [{ id: 7 }] } },
      { index: null },
    ]) {
      const r = rig({ ...o, stdout: 'keep\n' });
      expect(await r.read()).toEqual({ policy: null, source: 'none', reason: 'no_profile' });
      expect(r.execFile).not.toHaveBeenCalled();
    }
  });

  it('an active profile id that is not one safe path segment (as Orca validates it): no_profile, nothing spawned', async () => {
    for (const id of [
      'invalid/segment',
      '..',
      'a\\b',
      'a\u0000b',
      '-lead',
      'a.b',
      'a b',
      'x'.repeat(129),
      '',
    ]) {
      const r = rig({
        index: { activeProfileId: id, profiles: [{ id }] },
        stdout: 'keep\n',
      });
      expect(await r.read()).toEqual({ policy: null, source: 'none', reason: 'no_profile' });
      expect(r.execFile).not.toHaveBeenCalled();
    }
    for (const id of ['prof-1', 'Prof_1-a', 'x'.repeat(128)]) {
      const r = rig({ index: { activeProfileId: id, profiles: [{ id }] }, stdout: 'keep\n' });
      expect(await r.read()).toEqual({ policy: 'keep', source: 'file' });
      expect(r.execFile.mock.calls[0]![1][1]).toBe(
        `file:/Users/u/Library/Application Support/orca/profiles/${id}/profile-state.db?mode=ro`,
      );
    }
  });

  it('broken: the spawn fails (ENOENT), the process exits non-zero, it times out; nothing of stderr is kept', async () => {
    const enoent = Object.assign(new Error('spawn sqlite3 ENOENT'), { code: 'ENOENT' });
    expect(await rig({ index: INDEX, spawn: async () => Promise.reject(enoent) }).read()).toEqual({
      policy: null,
      source: 'none',
      reason: 'spawn_failed',
    });
    expect(
      await rig({
        index: INDEX,
        spawn: async () => {
          throw Object.assign(new Error('x'), { code: 1 });
        },
      }).read(),
    ).toEqual({ policy: null, source: 'none', reason: 'exit' });
    expect(
      await rig({
        index: INDEX,
        spawn: async () => {
          throw Object.assign(new Error('x'), { killed: true });
        },
      }).read(),
    ).toEqual({ policy: null, source: 'none', reason: 'timeout' });
    expect(
      await rig({
        index: INDEX,
        spawn: async () => {
          throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' });
        },
      }).read(),
    ).toEqual({ policy: null, source: 'none', reason: 'timeout' });
  });

  it('settings.get first: a published key (keep, ask or restart) wins and the file is not read; none published or the call failed, the file', async () => {
    for (const value of ['keep', 'ask', 'restart']) {
      const fileReader = vi.fn(async () => ({
        policy: 'restart' as const,
        source: 'file' as const,
      }));
      expect(
        await readClaudeRunningSessionsPolicy(
          { call: client({ settings: { claudeAccountSwitchRunningSessions: value } }) },
          () => {},
          fileReader,
        ),
      ).toEqual({ policy: value, source: 'rpc' });
      expect(fileReader).not.toHaveBeenCalled();
    }
    for (const call of [client({ settings: {} }), client(null, true)]) {
      const fileReader = vi.fn(async () => ({ policy: 'keep' as const, source: 'file' as const }));
      expect(await readClaudeRunningSessionsPolicy({ call }, () => {}, fileReader)).toEqual({
        policy: 'keep',
        source: 'file',
      });
      expect(fileReader).toHaveBeenCalledTimes(1);
    }
    expect(await readClaudeRunningSessionsPolicy({ call: client({ settings: {} }) })).toEqual({
      policy: null,
      source: 'none',
    });
  });

  it('a file reader that throws is not known (never a crash, never a value)', async () => {
    expect(
      await readClaudeRunningSessionsPolicy(
        { call: client({ settings: {} }) },
        () => {},
        async () => {
          throw new Error('secret path');
        },
      ),
    ).toEqual({ policy: null, source: 'none', reason: 'exit' });
  });

  it("Orca's user data directory per platform (the runtime file's root)", () => {
    expect(defaultOrcaUserDataPath('darwin', {}, '/Users/u')).toBe(
      '/Users/u/Library/Application Support/orca',
    );
    expect(
      defaultOrcaUserDataPath(
        'win32',
        { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
        'C:\\Users\\u',
      ),
    ).toBe('C:\\Users\\u\\AppData\\Roaming/orca');
    expect(defaultOrcaUserDataPath('linux', {}, '/home/u')).toBe('/home/u/.config/orca');
  });
});
