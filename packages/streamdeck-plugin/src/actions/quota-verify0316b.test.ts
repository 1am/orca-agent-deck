// The verifier's boundary shapes of verify-0316b (its reproduce.mjs, #2..#6) as the plugin's own
// tests, with the expectations of the second fix: each refuses — select 0, writes 0 — and says why
// in one log line. The shapes of #1 that 0.3.15's condition keeps (source=none with the inspector's
// mark) are pinned here too, so a change to that road shows. Nothing real is called: the list, the
// runtime socket and the three pieces the real file reader needs are fakes.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
  action: undefined as { id: string } | undefined,
  sendToPropertyInspector: vi.fn(async () => {}),
}));
vi.mock('./pi-send.ts', () => ({ sendToInspectorOf: vi.fn(async () => {}) }));
vi.mock('@elgato/streamdeck', () => ({
  default: { ui, logger: { info: vi.fn() } },
  action: () => (target: unknown) => target,
  SingletonAction: class {},
}));

import { readClaudeRunningSessionsPolicyFile } from '@orca-agent-deck/adapter-runtime';

const T = Date.UTC(2026, 10, 29, 13, 0);
const win = (usedPercent: number) => ({ usedPercent, resetsAt: T + 3_600_000 });
type Row = {
  id: string;
  email?: string;
  organizationName?: string;
  organizationUuid?: string | null;
  createdAt?: number | null;
};
/** One row of the fake list; `local` null = no e-mail address. */
const row = (id: string, local: string | null = null, o: Partial<Row> = {}): Row => ({
  id,
  email: local === null ? undefined : `${local}@example.invalid`,
  organizationName: 'fixture-org',
  createdAt: 1,
  ...o,
});
const envelope = (accounts: Row[], activeAccountId: string | null = null) => ({
  result: {
    claude: { accounts, activeAccountId: activeAccountId as string | null },
    rateLimits: {
      claude: {
        status: 'ok',
        session: win(10),
        weekly: win(60),
        fableWeekly: win(30),
        updatedAt: T,
      },
      inactiveClaudeAccounts: accounts
        .filter((a) => a.id !== activeAccountId)
        .map((a) => ({
          accountId: a.id,
          rateLimits: {
            status: 'ok',
            session: win(10),
            weekly: win(50),
            fableWeekly: null,
            updatedAt: T,
          },
        })),
    },
  },
});

type Policy = 'keep' | 'ask' | 'restart';
type Key = {
  ev: {
    action: { id: string };
    payload: { settings: Record<string, unknown> };
  };
  writes: string[];
  press: () => Promise<string>;
  bound: () => string | null;
  view: () => { nameMismatch?: boolean; accountMissing?: boolean };
};
type Rig = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  key: any;
  methods: () => Array<{ method: string; accountId?: string; policy?: string }>;
  fileReads: () => number;
  setFailure: () => void;
  setRecovered: () => void;
  add: (id: string, accountId: string, name: string) => Promise<Key>;
};

/**
 * A QuotaKey over a fake list (the `reply` object, changed in place by a test), a fake runtime
 * socket and the real file reader over a fake sqlite3 (`file`: its stdout).
 */
async function rig(o: {
  reply: ReturnType<typeof envelope>;
  rpc?: Policy | null | 'failed';
  file?: string | null;
  mark?: boolean;
  waitForFile?: Promise<void>;
}): Promise<Rig> {
  const { QuotaKey, accountListSource, accountSwitcher } = await import('./quota.ts');
  let shouldFail = false;
  let confirmed = o.mark ?? false;
  let fileReads = 0;
  const methods: Array<{ method: string; accountId?: string; policy?: string }> = [];
  const client = {
    async call(method: string, params: Record<string, unknown>) {
      if (method === 'settings.get') {
        methods.push({ method });
        if (o.rpc === 'failed') throw new Error('fixture runtime unavailable');
        return { settings: o.rpc ? { claudeAccountSwitchRunningSessions: o.rpc } : {} };
      }
      expect(method).toBe('accounts.selectClaude');
      methods.push({
        method,
        accountId: String(params['accountId']).slice(0, 6),
        policy: String(params['runningSessions']),
      });
      o.reply.result.claude.activeAccountId = String(params['accountId']);
      return { activeAccountId: params['accountId'] };
    },
  };
  const reader = async () => {
    fileReads++;
    if (o.waitForFile) await o.waitForFile;
    return readClaudeRunningSessionsPolicyFile({
      userDataPath: '/fixture',
      readFile: async () =>
        JSON.stringify({ activeProfileId: 'profile', profiles: [{ id: 'profile' }] }),
      fileExists: async () => o.file !== null,
      execFile: async () => ({ stdout: o.file ?? '', stderr: '' }),
    });
  };
  const source = accountListSource(async () => {
    if (shouldFail) throw new Error('fixture failed read');
    return JSON.stringify(o.reply);
  });
  const key = new QuotaKey(async () => ({}) as never, source, accountSwitcher(client, reader), {
    get: async () => ({ quotaSwitchConfirmed: confirmed }),
    set: async (value: unknown) => {
      confirmed = value === true;
    },
  });
  const add = async (id: string, accountId: string, name: string) => {
    const writes: string[] = [];
    const ev = {
      action: {
        id,
        isKey: () => true,
        setTitle: async () => {},
        setImage: async () => {},
        setSettings: async (s: Record<string, unknown>) => {
          writes.push(String(s['accountId']).slice(0, 6));
        },
        showOk: async () => {},
        showAlert: async () => {},
      },
      payload: { settings: { accountId, name } },
    };
    await key.onWillAppear(ev as never);
    return {
      ev,
      writes,
      press: () =>
        (key as unknown as { press(c: unknown, id: string): Promise<string> }).press({}, id),
      bound: () => key.setting(id).accountId?.slice(0, 6) ?? null,
      view: () => key.view(id),
    };
  };
  return {
    key,
    methods: () => methods,
    fileReads: () => fileReads,
    setFailure: () => {
      shouldFail = true;
    },
    setRecovered: () => {
      shouldFail = false;
    },
    add,
  };
}

const logs = async () => {
  const { default: sd } = await import('@elgato/streamdeck');
  return (sd.logger.info as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) =>
    String(c[0]),
  );
};
const selects = (r: Rig) => r.methods().filter((m) => m.method === 'accounts.selectClaude');
/** The due read of the list (past the pace), through the key's own read. */
const readAccounts = (r: Rig) =>
  (r.key as unknown as { readAccounts(): Promise<string> }).readAccounts();

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(T);
  vi.resetModules();
  ui.action = { id: 'K1' };
  const { default: sd } = await import('@elgato/streamdeck');
  (sd.logger.info as unknown as { mockClear(): void }).mockClear();
});

const target = row('target', 'target');
const other = row('other', 'other');

describe('verify-0316b #1: the running-sessions policy (what allows a switch)', () => {
  // [shape, settings.get, the file's text, the mark, selects, the log's line]. The none / bad /
  // empty shapes with the mark are 0.3.15's kept condition (the coordinator accepted it for this
  // build): source=none, the mark decides.
  const CASES: Array<[string, Policy | null | 'failed', string | null, boolean, number, string]> = [
    ['none-unmarked', null, null, false, 0, 'running sessions=not known source=none (no_file)'],
    ['none-marked', null, null, true, 1, 'running sessions=not known source=none (no_file)'],
    [
      'bad-unmarked',
      null,
      'broken',
      false,
      0,
      'running sessions=not known source=none (bad_value)',
    ],
    ['bad-marked', null, 'broken', true, 1, 'running sessions=not known source=none (bad_value)'],
    ['empty-unmarked', null, '', false, 0, 'running sessions=not known source=none (bad_value)'],
    ['empty-marked', null, '', true, 1, 'running sessions=not known source=none (bad_value)'],
    ['file-ask', null, 'ask', true, 0, 'running sessions=ask source=file'],
    ['file-restart', null, 'restart', true, 0, 'running sessions=restart source=file'],
    ['file-keep', null, 'keep', false, 1, 'running sessions=keep source=file'],
    ['file-keep-newline', null, 'keep\n', false, 1, 'running sessions=keep source=file'],
    [
      'space-wrapped-keep-unmarked',
      null,
      ' keep ',
      false,
      0,
      'running sessions=not known source=none (bad_value)',
    ],
    [
      'space-wrapped-keep-marked',
      null,
      ' keep ',
      true,
      1,
      'running sessions=not known source=none (bad_value)',
    ],
    [
      'tab-keep-marked',
      null,
      'keep\t',
      true,
      1,
      'running sessions=not known source=none (bad_value)',
    ],
    [
      'two-newlines-marked',
      null,
      'keep\n\n',
      true,
      1,
      'running sessions=not known source=none (bad_value)',
    ],
    [
      'upper-keep-marked',
      null,
      'KEEP',
      true,
      1,
      'running sessions=not known source=none (bad_value)',
    ],
    ['rpc-ask-file-keep', 'ask', 'keep', true, 0, 'running sessions=ask source=rpc'],
    ['rpc-restart-file-keep', 'restart', 'keep', true, 0, 'running sessions=restart source=rpc'],
    ['rpc-keep-file-ask', 'keep', 'ask', false, 1, 'running sessions=keep source=rpc'],
    ['rpc-failed-file-keep', 'failed', 'keep', false, 1, 'running sessions=keep source=file'],
    ['rpc-failed-file-ask-marked', 'failed', 'ask', true, 0, 'running sessions=ask source=file'],
  ];
  for (const [name, rpc, file, mark, expected, line] of CASES) {
    it(`${name}: ${expected} select(s), ${line}`, async () => {
      const r = await rig({ reply: envelope([target, other], other.id), rpc, file, mark });
      const k = await r.add('verify', target.id, 'target');
      await k.press();
      await k.press();
      expect(selects(r)).toHaveLength(expected);
      // The value is read strictly: only sqlite3's one trailing newline is dropped, so ` keep `,
      // a tab, a second newline or KEEP are not keep: bad_value, source none.
      expect((await logs()).some((l) => l.includes(line))).toBe(true);
      if (rpc && rpc !== 'failed') expect(r.fileReads()).toBe(0);
    });
  }
});

describe('verify-0316b #6: the active profile id is one safe path segment', () => {
  const run = (activeProfileId: string, listed: string[], spawned: string[]) =>
    readClaudeRunningSessionsPolicyFile({
      userDataPath: '/fixture',
      readFile: async () =>
        JSON.stringify({ activeProfileId, profiles: listed.map((id) => ({ id })) }),
      fileExists: async () => true,
      execFile: async (_file, args) => {
        spawned.push(args[1]!);
        return { stdout: 'keep\n', stderr: '' };
      },
    });

  it.each([
    ['invalid/segment'],
    ['..'],
    ['a\\b'],
    ['a\u0000b'],
    ['-lead'],
    ['a.b'],
    ['x'.repeat(129)],
    [''],
  ])(
    '%j (listed as itself): source none, no_profile, nothing is spawned into a path',
    async (profileId) => {
      const spawned: string[] = [];
      expect(await run(profileId, [profileId], spawned)).toEqual({
        policy: null,
        source: 'none',
        reason: 'no_profile',
      });
      expect(spawned).toEqual([]);
    },
  );

  it('a valid id reaches the path as one segment; one not listed does not', async () => {
    const spawned: string[] = [];
    expect(await run('Prof_1-a', ['Prof_1-a'], spawned)).toEqual({
      policy: 'keep',
      source: 'file',
    });
    expect(spawned).toEqual(['file:/fixture/profiles/Prof_1-a/profile-state.db?mode=ro']);
    expect(await run('Prof_1-a', ['other'], spawned)).toEqual({
      policy: null,
      source: 'none',
      reason: 'no_profile',
    });
    expect(spawned).toHaveLength(1);
  });
});

describe('verify-0316b #2: what the press judged is judged again right before the call', () => {
  /** Arms the key and starts the second press, stopped inside the policy read. */
  const armedSecondPress = async (o: { reply: ReturnType<typeof envelope> }) => {
    let release!: () => void;
    const waitForFile = new Promise<void>((resolve) => {
      release = resolve;
    });
    const r = await rig({ reply: o.reply, file: 'keep', waitForFile });
    const k = await r.add('verify', target.id, 'target');
    vi.setSystemTime(T + 119_800);
    await k.press();
    const second = k.press();
    await vi.advanceTimersByTimeAsync(10);
    expect(r.fileReads()).toBe(1);
    return { r, k, second, release };
  };

  it('the list goes degraded while the policy is being read: no select, one line with the reason', async () => {
    const { r, k, second, release } = await armedSecondPress({
      reply: envelope([target, other], other.id),
    });
    r.setFailure();
    vi.setSystemTime(T + 120_100); // the pace is over: the due read fails
    await readAccounts(r);
    release();
    expect(await second).toBe('failed');
    expect(selects(r)).toEqual([]);
    const lines = await logs();
    expect(lines.filter((l) => l.includes('switch: not (degraded)'))).toHaveLength(1);
    expect(lines.some((l) => l.includes('switch: running sessions=keep source=file'))).toBe(true);
    expect(k.bound()).toBe('target');
  });

  it.each([
    ['another id', { accountId: 'other', name: 'other', switch: true }],
    ['switch off', { accountId: 'target', name: 'target', switch: false }],
    ['another name', { accountId: 'target', name: 'renamed', switch: true }],
  ])(
    'the key settings change while the policy is being read (%s): no select, one line',
    async (_what, settings) => {
      const { r, k, second, release } = await armedSecondPress({
        reply: envelope([target, other], other.id),
      });
      k.ev.payload.settings = settings;
      await r.key.onDidReceiveSettings(k.ev as never);
      release();
      expect(await second).toBe('failed');
      expect(selects(r)).toEqual([]);
      expect((await logs()).filter((l) => l.includes('switch: not (changed)'))).toHaveLength(1);
    },
  );

  it('the account became the active one meanwhile (the list was read again):「使用中」, no select', async () => {
    const reply = envelope([target, other], other.id);
    const { r, second, release } = await armedSecondPress({ reply });
    reply.result.claude.activeAccountId = target.id; // switched in the desktop meanwhile
    vi.setSystemTime(T + 120_100);
    await readAccounts(r);
    release();
    expect(await second).toBe('nothing');
    expect(selects(r)).toEqual([]);
    expect((await logs()).some((l) => l.includes('switch: already active'))).toBe(true);
  });

  it('nothing changed meanwhile: the call goes out once, to the id the press judged', async () => {
    const r = await rig({ reply: envelope([target, other], other.id), file: 'keep' });
    const k = await r.add('verify', target.id, 'target');
    vi.setSystemTime(T + 119_800);
    await k.press();
    await k.press();
    expect(selects(r)).toEqual([
      { method: 'accounts.selectClaude', accountId: 'target', policy: 'keep' },
    ]);
  });
});

describe('verify-0316b #3/#4/#5: rows of one account, and where a key is pointed or refused', () => {
  /** The verifier's sequence: a due read, two presses, another due read; then what was written and called. */
  const run = async (rows: Row[], active: string, stored: string, label: string) => {
    const r = await rig({ reply: envelope(rows, active), file: 'keep' });
    const k = await r.add('verify', stored, label);
    vi.setSystemTime(Date.now() + 120_001);
    await k.press();
    await k.press();
    vi.setSystemTime(Date.now() + 120_001);
    await readAccounts(r);
    return {
      writes: k.writes,
      mismatch: k.view().nameMismatch ?? false,
      selected: selects(r).map((s) => s.accountId),
      bound: k.bound(),
    };
  };

  it.each([
    // [shape, rows, active, the key's saved id, its name, writes, nameMismatch, selects]
    [
      'ambiguous-missing-id: the saved id is gone and two rows of another domain share the local part',
      [row('one', 'same'), row('two', 'same', { email: 'same@other.invalid' })],
      'other',
      'absent',
      'same',
      [],
      false,
      [],
    ],
    [
      'known-id-same-local-different-domain (#5 first half): the id names a row with the local part but another domain',
      [row('one', 'same'), row('two', 'same', { email: 'same@other.invalid' })],
      'other',
      'two',
      'same',
      [],
      true,
      [],
    ],
    [
      'known-id-no-email (#5 second half): the id names a row without an e-mail address, another row has the name',
      [target, row('two', null)],
      'other',
      'two',
      'target',
      [],
      true,
      [],
    ],
    [
      'same account twice, the key on the saved id of neither (gone): pointed once at the fixed row, then it switches',
      [row('one', 'same', { createdAt: 1 }), row('two', 'same', { createdAt: 2 })],
      'other',
      'absent',
      'same',
      ['one'],
      false,
      ['one'],
    ],
    [
      'the key on the other row of one account (two): not moved, not「ずれ」; switches to that row',
      [row('one', 'same', { createdAt: 1 }), row('two', 'same', { createdAt: 2 })],
      'other',
      'two',
      'same',
      [],
      false,
      ['two'],
    ],
    [
      'five rows: nothing is pointed again',
      [
        row('one', 'same-ext'),
        other,
        row('three', 'third'),
        row('four', 'fourth'),
        row('five', 'same'),
      ],
      'five',
      'absent',
      'same',
      [],
      false,
      [],
    ],
  ])(
    '$name: writes $6, nameMismatch $7, selects $8',
    async (_n, rows, active, stored, label, writes, mismatch, selected) => {
      expect(await run(rows, active, stored, label)).toEqual({
        writes,
        mismatch,
        selected,
        bound: writes[0] ?? stored,
      });
    },
  );

  it('a clearly wrong known id (on another account, named for this one): pointed once, and the active account is not switched', async () => {
    // target is active: after the repoint the key is on the account in use —「使用中」, no call.
    expect(await run([target, other], target.id, other.id, 'target')).toEqual({
      writes: ['target'],
      mismatch: false,
      selected: [],
      bound: 'target',
    });
  });

  it('#4: the active row of one account changes, the key is pointed at nothing again (no prefix resolution either)', async () => {
    const rows = [row('first', 'same-extended'), row('second', 'same-extended')];
    const reply = envelope(rows, 'first');
    const r = await rig({ reply, file: 'keep' });
    const k = await r.add('verify', 'absent', 'same'); // the beginning of both local parts
    expect(k.writes).toEqual([]); // two rows by a beginning: nothing is decided
    for (const next of ['second', 'first']) {
      reply.result.claude.activeAccountId = next;
      vi.setSystemTime(Date.now() + 120_001);
      await readAccounts(r);
    }
    expect(k.writes).toEqual([]);
    expect(selects(r)).toEqual([]);
  });

  it('#4: a key on one row of a duplicated account is not moved when the active row changes (no「ずれ」either)', async () => {
    // (The cache of the accounts is one per plugin: this is its own plugin instance.)
    const same = envelope(
      [row('one', 'same', { createdAt: 1 }), row('two', 'same', { createdAt: 2 })],
      'one',
    );
    const r2 = await rig({ reply: same, file: 'keep' });
    const k2 = await r2.add('verify', 'two', 'same');
    expect(k2.writes).toEqual([]);
    same.result.claude.activeAccountId = 'two';
    vi.setSystemTime(Date.now() + 120_001);
    await readAccounts(r2);
    same.result.claude.activeAccountId = 'one';
    vi.setSystemTime(Date.now() + 120_001);
    await readAccounts(r2);
    expect(k2.writes).toEqual([]);
    expect(k2.view().nameMismatch).toBe(false);
    expect(selects(r2)).toEqual([]);
  });

  it('neither the fixture e-mail nor its organization reaches the log', async () => {
    await run(
      [row('one', 'same'), row('two', 'same', { email: 'same@other.invalid' })],
      'two',
      'two',
      'same',
    );
    expect((await logs()).join('\n')).not.toMatch(/example\.invalid|fixture-org/);
  });
});
