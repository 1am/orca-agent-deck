import { describe, expect, it } from 'vitest';
import {
  QUOTA_INTERVAL_MS,
  QUOTA_LEVELS,
  QuotaCache,
  formatReset,
  formatResetRelative,
  parseAccountList,
  quotaExpression,
  quotaLevel,
  quotaName,
  quotaPick,
  quotaPickWindow,
  quotaView,
  type QuotaAccount,
} from './quota.ts';

// Shape of `orca account list --json` with made-up ids and values.
const win = (used: number, resetsAt: number | null = null) => ({ usedPercent: used, resetsAt });
const record = (
  o: Partial<Record<'session' | 'weekly' | 'fableWeekly', unknown>> = {},
  status: string = 'ok',
  retryAtMs?: number,
) => ({
  status,
  session: o.session ?? win(10, T + 3_600_000),
  weekly: o.weekly ?? win(40, T + 86_400_000),
  fableWeekly: o.fableWeekly === undefined ? win(15, T + 7_200_000) : o.fableWeekly,
  updatedAt: T,
  ...(retryAtMs === undefined ? {} : { usageMetadata: { retryAtMs } }),
});
const T = Date.UTC(2026, 10, 28, 12, 0); // 2026-11-28 21:00 JST
const list = (
  o: { accounts?: unknown[]; active?: string; claude?: unknown; inactive?: unknown[] } = {},
): { result: unknown } => ({
  result: {
    claude: {
      activeAccountId: o.active ?? 'acc-1',
      accounts: o.accounts ?? [
        { id: 'acc-1', email: 'someone@example.test' },
        { id: 'acc-2' },
        { id: 'acc-3' },
        { id: 'acc-4' },
      ],
    },
    rateLimits: {
      claude: o.claude ?? record(),
      inactiveClaudeAccounts: o.inactive ?? [
        { accountId: 'acc-2', rateLimits: record({ weekly: win(85) }) },
      ],
    },
  },
});
const json = (o: Parameters<typeof list>[0] = {}) => JSON.stringify(list(o));

describe('parseAccountList', () => {
  it('numbers the accounts as listed, marks the active one, and reads each quota', () => {
    const r = parseAccountList(json(), T)!;
    expect(r).not.toBeNull();
    expect(r.accounts.map((a) => a.index)).toEqual([1, 2, 3, 4]);
    expect(r.accounts.map((a) => a.active)).toEqual([true, false, false, false]);
    expect(r.accounts[0]).toMatchObject({
      status: 'ok',
      session: { remaining: 90 },
      weekly: { remaining: 60 },
      fable: { remaining: 85 },
    });
    expect(r.accounts[1]).toMatchObject({ status: 'ok', weekly: { remaining: 15 } });
    expect(r.at).toBe(T);
  });

  it('reads an error status, retry time, error kind, and the last windows Orca kept', () => {
    const rec = record({}, 'error', T + 60_000) as Record<string, unknown>;
    rec['error'] = 'Claude usage is rate limited right now.';
    rec['usageMetadata'] = { retryAtMs: T + 60_000, failureKind: 'rate-limited' };
    const r = parseAccountList(json({ claude: rec }), T)!;
    expect(r.accounts[0]!).toMatchObject({
      status: 'error',
      retryAt: T + 60_000,
      errorKind: 'rateLimited',
      session: { remaining: 90 },
      weekly: { remaining: 60 },
    });
    expect(JSON.stringify(r)).not.toContain('rate limited right now');
  });

  it('reads a missing account (no record) as missing', () => {
    const r = parseAccountList(json({ inactive: [] }), T)!;
    expect(r.accounts[1]!).toMatchObject({
      status: 'missing',
      session: null,
      weekly: null,
      fable: null,
    });
  });

  it('keeps whole e-mail addresses and other fields out; ids stay local, and the local part is the safe default name', () => {
    const parsed = parseAccountList(json(), T)!;
    expect(parsed.accounts[0]!.defaultName).toBe('someone');
    const text = JSON.stringify(parsed);
    for (const secret of ['someone@example.test', 'example.test', '@', 'email'])
      expect(text).not.toContain(secret);
  });

  it('migrates legacy numbers by a unique exact name first, then by the current list position', async () => {
    const { resolveLegacyAccountId } = await import('./quota.ts');
    const r = parseAccountList(json(), T)!;
    expect(resolveLegacyAccountId(r, 4, 'someone')).toBe('acc-1');
    expect(resolveLegacyAccountId(r, 2, 'no-such-name')).toBe('acc-2');
    expect(resolveLegacyAccountId(r, 2, null)).toBe('acc-2');
  });

  it('returns null for output that is not the expected shape', () => {
    expect(parseAccountList('not json', T)).toBeNull();
    expect(parseAccountList('{}', T)).toBeNull();
    expect(parseAccountList(JSON.stringify({ result: { claude: {} } }), T)).toBeNull();
    expect(parseAccountList(JSON.stringify({ error: 'not signed in' }), T)).toBeNull();
  });

  it('reads Codex and Grok provider records, classifying sign-in errors without keeping the message', () => {
    const data = list() as { result: { rateLimits: Record<string, unknown> } };
    data.result.rateLimits['codex'] = {
      status: 'ok',
      session: null,
      weekly: win(40, T + 3 * 86_400_000),
      monthly: null,
      updatedAt: T,
    };
    data.result.rateLimits['grok'] = {
      status: 'error',
      error: 'Grok sign-in expired — secret details stay here',
      session: null,
      weekly: null,
      updatedAt: T,
    };
    const r = parseAccountList(JSON.stringify(data), T)!;
    expect(r.providers?.codex).toMatchObject({
      status: 'ok',
      weekly: { remaining: 60, resetsAt: T + 3 * 86_400_000 },
      monthly: null,
    });
    expect(r.providers?.grok).toMatchObject({ status: 'error', errorKind: 'signin', weekly: null });
    expect(JSON.stringify(r)).not.toContain('secret details');
  });

  it('ignores a used share outside 0..100', () => {
    const r = parseAccountList(json({ claude: record({ session: win(140) }) }), T)!;
    expect(r.accounts[0]!.session).toBeNull();
    expect(r.accounts[0]!.weekly).not.toBeNull();
  });
});

describe('quotaLevel', () => {
  it('uses the thresholds as constants', () => {
    expect(QUOTA_LEVELS).toEqual({ warn: 20, critical: 5 });
    expect(quotaLevel(20)).toBe('normal');
    expect(quotaLevel(19.6)).toBe('warning');
    expect(quotaLevel(5)).toBe('warning');
    expect(quotaLevel(4)).toBe('critical');
    expect(quotaLevel(null)).toBe('unknown');
  });
});

describe('formatReset (JST, the page-1 rule)', () => {
  it('shows the clock when the moment is today in Japan', () => {
    // Now is 2026-11-28 21:00 JST (12:00 UTC). 2026-11-28 23:30 JST is the same day in Japan…
    expect(formatReset(Date.UTC(2026, 10, 28, 14, 30), T)).toBe('23:30');
    // …and 2026-11-28 08:00 JST (still the 27th in UTC) too.
    expect(formatReset(Date.UTC(2026, 10, 27, 23, 0), T)).toBe('08:00');
  });

  it('shows the date only from tomorrow on in Japan', () => {
    // Just past midnight JST is the next day even though it is still the 28th in UTC.
    expect(formatReset(Date.UTC(2026, 10, 28, 17, 5), T)).toBe('11/29');
    expect(formatReset(Date.UTC(2026, 10, 30, 15, 0), T)).toBe('12/1');
    expect(formatReset(Date.UTC(2026, 10, 27, 14, 30), T)).toBe('11/27'); // yesterday: a date too
  });

  it('never shows 24:00 and returns null for nothing', () => {
    expect(formatReset(Date.UTC(2026, 10, 28, 15, 0), T)).toBe('11/29');
    expect(formatReset(null, T)).toBeNull();
  });
});

describe('formatResetRelative', () => {
  it('uses days at and above 24 hours, hours at and above one hour, then minutes', () => {
    expect(formatResetRelative(T + 3 * 86_400_000, T)).toBe('あと3日');
    expect(formatResetRelative(T + 86_400_000, T)).toBe('あと1日');
    expect(formatResetRelative(T + 86_400_000 - 1, T)).toBe('あと23時間');
    expect(formatResetRelative(T + 5 * 3_600_000, T)).toBe('あと5時間');
    expect(formatResetRelative(T + 3_600_000, T)).toBe('あと1時間');
    expect(formatResetRelative(T + 3_600_000 - 1, T)).toBe('あと59分');
    expect(formatResetRelative(T + 40 * 60_000, T)).toBe('あと40分');
    expect(formatResetRelative(T + 1, T)).toBe('あと1分');
    expect(formatResetRelative(T, T)).toBe('あと0分');
  });

  it('is independent of the JST calendar because it compares absolute instants', () => {
    // 2026-11-28 21:00 JST and a reset after midnight JST still differ by only four hours.
    expect(formatResetRelative(Date.UTC(2026, 10, 28, 16, 0), T)).toBe('あと4時間');
    expect(formatResetRelative(null, T)).toBeNull();
  });
});

describe('quotaPick', () => {
  it('is the lower of W and F, whichever is known; a dash when neither', () => {
    expect(
      quotaPick({ remaining: 40, resetsAt: null }, { remaining: 60, resetsAt: null }),
    ).toMatchObject({ letter: 'W' });
    expect(
      quotaPick({ remaining: 60, resetsAt: null }, { remaining: 40, resetsAt: null }),
    ).toMatchObject({ letter: 'F' });
    expect(quotaPick({ remaining: 40, resetsAt: null }, null)).toMatchObject({ letter: 'W' });
    expect(quotaPick(null, { remaining: 40, resetsAt: null })).toMatchObject({ letter: 'F' });
    expect(quotaPick(null, null)).toEqual({ letter: '—', window: null });
  });
});

describe('quotaPickWindow', () => {
  const w = (remaining: number) => ({ remaining, resetsAt: null });
  it('chooses the smallest of session, weekly and Fable; ties prefer session then weekly', () => {
    expect(quotaPickWindow({ session: w(30), weekly: w(18), fable: w(40) })).toMatchObject({
      key: 'weekly',
      label: '週',
    });
    expect(quotaPickWindow({ session: w(7), weekly: w(18), fable: w(40) })).toMatchObject({
      key: 'session',
      label: '5時間',
    });
    expect(quotaPickWindow({ session: w(30), weekly: w(18), fable: w(4) })).toMatchObject({
      key: 'fable',
      label: 'Fable',
    });
    expect(quotaPickWindow({ session: w(10), weekly: w(10), fable: w(10) })!.key).toBe('session');
    expect(quotaPickWindow({ session: null, weekly: w(10), fable: w(10) })!.key).toBe('weekly');
    expect(quotaPickWindow({ session: null, weekly: null, fable: null })).toEqual({
      key: null,
      label: '—',
      window: null,
    });
  });
});

describe('quotaExpression', () => {
  it('is neutral normally, surprised under the warning share, sleepy when error or no value', () => {
    expect(quotaExpression({ waiting: false, level: 'normal', known: true })).toBe('neutral');
    expect(quotaExpression({ waiting: false, level: 'warning', known: true })).toBe('surprised');
    expect(quotaExpression({ waiting: false, level: 'critical', known: true })).toBe('surprised');
    expect(quotaExpression({ waiting: true, level: 'unknown', known: true })).toBe('sleepy');
    expect(quotaExpression({ waiting: false, level: 'unknown', known: false })).toBe('sleepy');
  });
});

describe('quotaName', () => {
  it('uses a configured short name, else A + index', () => {
    expect(quotaName(2, '仕事')).toBe('仕事');
    expect(quotaName(3, null)).toBe('A3');
    expect(quotaName(4, '  ')).toBe('A4');
  });

  it('refuses an e-mail-like or secret-like configured name', () => {
    expect(quotaName(1, 'me@example.test')).toBe('A1');
    expect(quotaName(1, 'a b')).toBe('A1');
    expect(quotaName(1, 'deadbeef01')).toBe('A1');
    expect(quotaName(1, 'longname')).toBe('A1');
  });

  it('uses the safe local-part fallback, without ever accepting whitespace or @ in it', () => {
    expect(quotaName(1, null, 'someone')).toBe('someone');
    expect(quotaName(1, null, 'longlocalpart')).toBe('longlocalpart');
    expect(quotaName(1, 'dev', 'someone')).toBe('dev');
    expect(quotaName(1, null, 'has space')).toBe('A1');
    expect(quotaName(1, null, 'me@example.test')).toBe('A1');
  });
});

describe('quotaView', () => {
  const win2 = (remaining: number, resetsAt: number | null = T + 3_600_000) => ({
    remaining,
    resetsAt,
  });
  const read = (status: QuotaAccount['status'], o: Partial<QuotaAccount> = {}): QuotaAccount => ({
    index: 1,
    id: 'fixture-account',
    createdAt: T,
    active: false,
    status,
    retryAt: null,
    session: win2(80),
    weekly: win2(50),
    fable: win2(85),
    updatedAt: T,
    ...o,
  });

  it('normal: fresh values, the level of the shown (lower) window, the next reset of W or F', () => {
    const v = quotaView(1, {
      last: null,
      fresh: { accounts: [read('ok', { weekly: win2(18, T + 3_600_000) })], at: T },
      name: 'A1',
      now: T,
    });
    expect(v).toMatchObject({
      name: 'A1',
      level: 'warning',
      stale: false,
      waiting: false,
      expression: 'surprised',
      footer: { kind: 'reset', text: 'あと1時間', letter: '週' },
    });
    expect(v.weekly).toEqual(win2(18, T + 3_600_000));
    // The big number and tone are the weekly total; a low session alone no longer colours the key.
    expect(
      quotaView(1, {
        last: null,
        fresh: { accounts: [read('ok', { session: win2(2) })], at: T },
        now: T,
      }).level,
    ).toBe('normal');
  });

  it('uses the weekly reset for the big weekly number, not another window', () => {
    const v = quotaView(1, {
      last: null,
      fresh: {
        accounts: [
          read('ok', {
            session: win2(12, T + 40 * 60_000),
            weekly: win2(50, T + 3_600_000),
            fable: win2(85, T + 30 * 60_000),
          }),
        ],
        at: T,
      },
      now: T,
    });
    expect(v.footer).toMatchObject({ kind: 'reset', letter: '週', text: 'あと1時間' });
  });

  it('shows no reset when the weekly window has resetsAt null', () => {
    const v = quotaView(1, {
      last: null,
      fresh: {
        accounts: [
          read('ok', {
            session: win2(0, T + 40 * 60_000),
            weekly: win2(50, null),
            fable: win2(85, T + 30 * 60_000),
          }),
        ],
        at: T,
      },
      now: T,
    });
    expect(v.footer).toEqual({ kind: 'none', text: '' });
  });

  it('waiting: the fresh read is an error, the last good values are shown as stale with the retry time (0.3.15: the clock is when Orca retries, not when it failed)', () => {
    const last = { accounts: [read('ok', { active: true })], at: T - 120_000 };
    const fresh = {
      accounts: [read('error', { session: null, weekly: null, fable: null, retryAt: T + 60_000 })],
      at: T,
    };
    const v = quotaView(1, { last, fresh, now: T });
    // In use follows the latest read, even a failed one.
    expect(v).toMatchObject({
      active: false,
      level: 'unknown',
      stale: true,
      waiting: true,
      expression: 'sleepy',
      footer: { kind: 'retry', text: '失敗 21:01' },
    });
    expect(v.weekly).toEqual(win2(50));
  });

  it('rate-limited error with Orca-kept windows shows those values stale and says 待機 with the update time', () => {
    const fresh = {
      accounts: [
        read('error', {
          session: win2(80),
          weekly: win2(50),
          fable: win2(85),
          errorKind: 'rateLimited',
          updatedAt: T - 8 * 3_600_000,
        }),
      ],
      at: T,
    };
    const v = quotaView(1, { last: null, fresh, now: T });
    expect(v).toMatchObject({
      weekly: { remaining: 50 },
      stale: true,
      waiting: true,
      errorKind: 'rateLimited',
      footer: { kind: 'retry', text: '待機 13:00' },
    });
  });

  it('an ok but old updatedAt is dimmed and marked 旧値 with that time', () => {
    const fresh = {
      accounts: [read('ok', { updatedAt: T - 16 * 60_000 })],
      at: T,
    };
    const v = quotaView(1, { last: null, fresh, now: T });
    expect(v).toMatchObject({
      stale: true,
      waiting: false,
      level: 'unknown',
      footer: { kind: 'last', text: '旧値 20:44' },
    });
  });

  it('no value yet: unknown, sleepy, no footer text', () => {
    const v = quotaView(2, { last: null, fresh: null, now: T });
    expect(v).toMatchObject({
      name: 'A2',
      level: 'unknown',
      stale: false,
      waiting: false,
      expression: 'sleepy',
      footer: { kind: 'none', text: '未取得' },
    });
    expect([v.session, v.weekly, v.fable]).toEqual([null, null, null]);
  });

  it('stale: the read failed, the last good values stay, marked stale and unknown, with the time of that read', () => {
    const v = quotaView(1, {
      last: { accounts: [read('ok', { weekly: win2(4) })], at: T - 180_000 },
      fresh: null,
      now: T,
    });
    expect(v).toMatchObject({
      level: 'unknown',
      stale: true,
      waiting: false,
      expression: 'sleepy',
      footer: { kind: 'last', text: '20:57' },
    });
    expect(v.weekly).toEqual(win2(4));
  });

  it('an account missing from the read shows the last good one, or nothing', () => {
    expect(
      quotaView(3, { last: null, fresh: { accounts: [read('ok')], at: T }, now: T }),
    ).toMatchObject({ level: 'unknown', footer: { kind: 'none' } });
  });

  describe("0.3.15: an id that is not in Orca's list (the renota key)", () => {
    const accounts = [
      read('ok', { index: 1, id: 'a1', defaultName: 'dev', weekly: win2(11) }),
      read('ok', { index: 2, id: 'a2', defaultName: 'renota2021', weekly: win2(22) }),
      read('ok', { index: 3, id: 'a3', defaultName: 'masa', weekly: win2(33) }),
    ];
    const fresh = { accounts, at: T };
    const v = (o: { accountId: string; name?: string | null }) =>
      quotaView(1, { last: null, fresh, now: T, ...o });

    it('id in the list: that account, no missing mark, as before', () => {
      const byId = v({ accountId: 'a2', name: 'renota' });
      expect(byId).toMatchObject({ weekly: win2(22), nameMismatch: false }); // renota begins renota2021 (0.3.16)
      expect(v({ accountId: 'a2', name: 'masa' })).toMatchObject({
        weekly: win2(22),
        nameMismatch: true,
      });
      expect(v({ accountId: 'a2', name: 'renota202' })).toMatchObject({ nameMismatch: true }); // 9 characters: not a prefix
      expect(v({ accountId: 'a3', name: 'ma' })).toMatchObject({ nameMismatch: false }); // ma begins masa only
      expect(v({ accountId: 'a3', name: 'Masa' })).toMatchObject({ nameMismatch: true }); // case matters
      const two = {
        accounts: [
          ...accounts,
          read('ok', { index: 4, id: 'a4', defaultName: 'mark', weekly: win2(44) }),
        ],
        at: T,
      };
      expect(
        quotaView(1, { last: null, fresh: two, now: T, accountId: 'a3', name: 'ma' }),
      ).toMatchObject({ nameMismatch: true }); // ma begins masa and mark
      expect(byId.accountMissing).toBeUndefined();
      expect(byId.matchedByName).toBeUndefined();
    });

    it('id not in the list, exactly one account with the saved name: its numbers, marked (display only)', () => {
      expect(v({ accountId: 'old-copy', name: 'renota2021' })).toMatchObject({
        index: 2,
        name: 'renota2021',
        weekly: win2(22),
        accountMissing: true,
        matchedByName: true,
        nameMismatch: false,
        footer: { kind: 'reset', letter: '週' },
      });
      expect(v({ accountId: 'old-copy', name: 'renota2021' }).level).toBe('normal');
    });

    it('two accounts with the saved name: not in the list, the footer says so', () => {
      const two = {
        accounts: [
          ...accounts,
          read('ok', { index: 4, id: 'a4', defaultName: 'masa', weekly: win2(44) }),
        ],
        at: T,
      };
      const m = quotaView(1, {
        last: null,
        fresh: two,
        now: T,
        accountId: 'old-copy',
        name: 'masa',
      });
      expect(m).toMatchObject({
        accountMissing: true,
        weekly: null,
        level: 'unknown',
        footer: { kind: 'none', text: 'アカウント不在' },
      });
    });

    it('the saved name begins exactly one local part (renota → renota2021, 0.3.16): that account, marked', () => {
      expect(v({ accountId: 'old-copy', name: 'renota' })).toMatchObject({
        index: 2,
        name: 'renota', // the key keeps its own short name
        weekly: win2(22),
        accountMissing: true,
        matchedByName: true,
        nameMismatch: false,
      });
      expect(v({ accountId: 'old-copy', name: 'mas' })).toMatchObject({
        index: 3,
        matchedByName: true,
      });
      expect(v({ accountId: 'old-copy', name: 'Masa' }).matchedByName).toBeUndefined(); // case matters
      expect(
        quotaView(1, {
          last: null,
          fresh: {
            accounts: [...accounts, read('ok', { index: 4, id: 'a4', defaultName: 'mark' })],
            at: T,
          },
          now: T,
          accountId: 'old-copy',
          name: 'ma',
        }),
      ).toMatchObject({ accountMissing: true, footer: { kind: 'none', text: 'アカウント不在' } });
    });

    it('no account with the saved name: not in the list, the footer says so', () => {
      expect(v({ accountId: 'old-copy', name: 'nobody' })).toMatchObject({
        name: 'nobody',
        accountMissing: true,
        weekly: null,
        level: 'unknown',
        stale: false,
        footer: { kind: 'none', text: 'アカウント不在' },
      });
    });

    it('an empty saved name never matches', () => {
      expect(v({ accountId: 'old-copy', name: null })).toMatchObject({
        accountMissing: true,
      });
      expect(v({ accountId: 'old-copy', name: '  ' }).matchedByName).toBeUndefined();
    });

    it('the match is exact and trimmed, and never by local-part prefix', () => {
      expect(v({ accountId: 'old-copy', name: ' renota2021 ' }).matchedByName).toBe(true);
      expect(v({ accountId: 'old-copy', name: 'renota202' }).matchedByName).toBeUndefined();
    });

    it('repointQuotaAccount (0.3.16): the account the name points at, when the id is missing or names another', async () => {
      const { repointQuotaAccount, matchAccountForName, nameFitsLocalPart, QUOTA_NAME_MAX } =
        await import('./quota.ts');
      expect(QUOTA_NAME_MAX).toBe(6);
      // Today's four keys (the list: dev, renota2021, masa; ids shortened).
      expect(repointQuotaAccount(fresh, { accountId: 'gone', name: 'renota' })).toEqual({
        accountId: 'a2',
        account: 2,
        reason: 'missing',
        how: 'prefix',
      });
      expect(repointQuotaAccount(fresh, { accountId: 'a2', name: 'masa' })).toEqual({
        accountId: 'a3',
        account: 3,
        reason: 'mismatch',
        how: 'exact',
      });
      // The id already is the account the name points at (also by its beginning): nothing to do.
      expect(repointQuotaAccount(fresh, { accountId: 'a3', name: 'masa' })).toBeNull();
      expect(repointQuotaAccount(fresh, { accountId: 'a2', name: 'renota' })).toBeNull();
      expect(repointQuotaAccount(fresh, { accountId: 'a1', name: 'dev' })).toBeNull();
      // No single account by the name, no name, no list: nothing.
      expect(repointQuotaAccount(fresh, { accountId: 'a1', name: 'nobody' })).toBeNull();
      expect(repointQuotaAccount(fresh, { accountId: 'a1', name: '  ' })).toBeNull();
      expect(repointQuotaAccount(fresh, { accountId: null, name: 'dev' })).toBeNull(); // null id: not a Claude id key
      expect(repointQuotaAccount(null, { accountId: 'gone', name: 'dev' })).toBeNull();
      const two = {
        accounts: [...accounts, read('ok', { index: 4, id: 'a4', defaultName: 'mark' })],
        at: T,
      };
      expect(repointQuotaAccount(two, { accountId: 'gone', name: 'ma' })).toBeNull(); // masa, mark
      expect(repointQuotaAccount(two, { accountId: 'a1', name: 'ma' })).toBeNull();
      // A row without an id is never a destination.
      expect(
        repointQuotaAccount(
          { accounts: [read('ok', { index: 1, id: null, defaultName: 'dev' })], at: T },
          { accountId: 'gone', name: 'dev' },
        ),
      ).toBeNull();
      // The matcher and the fit.
      expect(matchAccountForName(fresh, 'masa')?.how).toBe('exact');
      expect(matchAccountForName(fresh, 'mas')?.account.id).toBe('a3');
      expect(matchAccountForName(fresh, 'renota2021')?.how).toBe('exact');
      expect(matchAccountForName(fresh, 'renota2')).toBeNull(); // 7 characters: no prefix
      expect(matchAccountForName(fresh, 'Dev')).toBeNull();
      expect(nameFitsLocalPart('masa', 'masa.stage1')).toBe(true);
      expect(nameFitsLocalPart('masa.x', 'masa.stage1')).toBe(false);
      expect(nameFitsLocalPart('masa', 'masa')).toBe(true);
    });

    it('matchAccountByName: one exact local-part name, else null', async () => {
      const { matchAccountByName } = await import('./quota.ts');
      expect(matchAccountByName(fresh, 'renota2021')?.id).toBe('a2');
      expect(matchAccountByName(fresh, 'renota')).toBeNull();
      expect(matchAccountByName(fresh, '')).toBeNull();
      expect(matchAccountByName(null, 'renota2021')).toBeNull();
    });
  });
});

describe('providerQuotaView', () => {
  it('formats Codex: fixed provider name, smallest window, Japanese relative reset', async () => {
    const { providerQuotaView } = await import('./quota.ts');
    const v = providerQuotaView('codex', {
      last: null,
      fresh: {
        accounts: [],
        providers: {
          codex: {
            status: 'ok',
            retryAt: null,
            session: null,
            weekly: { remaining: 37, resetsAt: T + 3 * 86_400_000 },
            monthly: null,
            updatedAt: T,
            errorKind: null,
          },
        },
        at: T,
      },
      now: T,
    });
    expect(v).toMatchObject({
      provider: 'codex',
      name: 'Codex',
      level: 'normal',
      weekly: { remaining: 37, resetsAt: T + 3 * 86_400_000 },
      footer: { kind: 'reset', text: 'あと3日', letter: '週' },
    });
  });

  it('marks a Grok sign-in expiry separately from missing or stale values', async () => {
    const { providerQuotaView } = await import('./quota.ts');
    const rec = {
      status: 'error' as const,
      retryAt: null,
      session: null,
      weekly: null,
      monthly: null,
      updatedAt: T,
      errorKind: 'signin' as const,
    };
    const v = providerQuotaView('grok', {
      last: null,
      fresh: { accounts: [], providers: { grok: rec }, at: T },
      now: T,
    });
    expect(v).toMatchObject({
      provider: 'grok',
      name: 'Grok',
      providerError: 'signin',
      waiting: true,
      footer: { kind: 'none', text: '' },
    });
    expect(providerQuotaView('grok', { last: null, fresh: null, now: T })).toMatchObject({
      providerError: null,
      footer: { kind: 'none', text: '未取得' },
    });
  });
});

describe('QuotaCache', () => {
  const read = (at: number): QuotaAccount => ({
    index: 1,
    id: 'fixture-account',
    createdAt: T,
    active: true,
    status: 'ok',
    retryAt: null,
    session: win2(90),
    weekly: win2(70),
    fable: win2(85),
    updatedAt: at,
  });
  const win2 = (remaining: number) => ({ remaining, resetsAt: null });

  function harness() {
    let t = T;
    let calls = 0;
    let gate: Promise<void> | null = null;
    let fail = false;
    const fetch = async () => {
      calls++;
      if (gate) await gate;
      if (fail) return null;
      return { accounts: [read(t)], at: t };
    };
    const cache = new QuotaCache(fetch, { now: () => t });
    return {
      cache,
      calls: () => calls,
      advance: (ms: number) => (t += ms),
      gate: (p: Promise<void>) => (gate = p),
      fail: () => (fail = true),
      ok: () => (fail = false),
    };
  }

  it('reads once for the four keys, then not again before the interval', async () => {
    const h = harness();
    await Promise.all([h.cache.refresh(), h.cache.refresh(), h.cache.refresh(), h.cache.refresh()]);
    expect(h.calls()).toBe(1);
    await h.cache.refresh();
    expect(h.calls()).toBe(1);
    h.advance(QUOTA_INTERVAL_MS - 1);
    await h.cache.refresh();
    expect(h.calls()).toBe(1);
    h.advance(1);
    await h.cache.refresh();
    expect(h.calls()).toBe(2);
  });

  it('the interval is two minutes or more', () => {
    expect(QUOTA_INTERVAL_MS).toBeGreaterThanOrEqual(120_000);
  });

  it('outcome (0.3.11): ok for a read that got numbers, failed for one that got none, reused when none was due', async () => {
    const h = harness();
    expect(h.cache.outcome).toBe('reused'); // nothing was read yet
    await h.cache.refresh();
    expect(h.cache.outcome).toBe('ok');
    // Within the interval no read is due: the key cannot be told OK for numbers it already shows.
    await h.cache.refresh();
    expect(h.cache.outcome).toBe('reused');
    h.advance(QUOTA_INTERVAL_MS);
    h.fail();
    await h.cache.refresh();
    expect(h.cache.outcome).toBe('failed');
    expect(h.cache.degraded).toBe(true);
    // A failed read does not retry before the interval: that refresh is `reused` too (nothing new, still stale).
    await h.cache.refresh();
    expect(h.cache.outcome).toBe('reused');
    h.advance(QUOTA_INTERVAL_MS);
    h.ok();
    await h.cache.refresh();
    expect(h.cache.outcome).toBe('ok');
    // A key that asked while the read was in flight gets that read's outcome.
    let release!: () => void;
    h.advance(QUOTA_INTERVAL_MS);
    h.gate(new Promise<void>((r) => (release = r)));
    const a = h.cache.refresh();
    const b = h.cache.refresh();
    release();
    await Promise.all([a, b]);
    expect(h.cache.outcome).toBe('ok');
  });

  it('nextReadInMs (0.3.12): what is left of the interval, 0 when a read is due or none ever ran', async () => {
    const h = harness();
    expect(h.cache.nextReadInMs).toBe(0); // nothing was read yet: a read is due now
    await h.cache.refresh();
    expect(h.cache.nextReadInMs).toBe(QUOTA_INTERVAL_MS);
    h.advance(30_000);
    expect(h.cache.nextReadInMs).toBe(QUOTA_INTERVAL_MS - 30_000);
    h.advance(89_999);
    expect(h.cache.nextReadInMs).toBe(1);
    h.advance(1);
    expect(h.cache.nextReadInMs).toBe(0);
    h.advance(5000);
    expect(h.cache.nextReadInMs).toBe(0); // never negative
    h.fail();
    await h.cache.refresh(); // a failed read also waits for the interval, like any other
    expect(h.cache.nextReadInMs).toBe(QUOTA_INTERVAL_MS);
  });

  it('keys that ask while a read is in flight wait for that read, not a second one', async () => {
    const h = harness();
    let release!: () => void;
    h.gate(new Promise<void>((r) => (release = r)));
    const first = h.cache.refresh();
    const second = h.cache.refresh();
    await Promise.resolve();
    expect(h.calls()).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(h.calls()).toBe(1);
    expect(h.cache.views([null])[0]).toMatchObject({ level: 'normal', stale: false });
  });

  it('a failed read keeps the last good values (stale) and does not retry before the interval', async () => {
    const h = harness();
    await h.cache.refresh();
    expect(h.cache.views([null])[0]).toMatchObject({ level: 'normal', stale: false });
    h.advance(QUOTA_INTERVAL_MS);
    h.fail();
    await h.cache.refresh();
    expect(h.cache.degraded).toBe(true);
    expect(h.cache.views([null])[0]).toMatchObject({
      level: 'unknown',
      stale: true,
      expression: 'sleepy',
    });
    await h.cache.refresh();
    expect(h.calls()).toBe(2);
    h.advance(QUOTA_INTERVAL_MS);
    h.ok();
    await h.cache.refresh();
    expect(h.cache.degraded).toBe(false);
    expect(h.cache.views([null])[0]).toMatchObject({ level: 'normal', stale: false });
  });

  it('before the first good read a failure shows nothing, not a value', async () => {
    const h = harness();
    h.fail();
    await h.cache.refresh();
    expect(h.cache.views([null])[0]).toMatchObject({
      level: 'unknown',
      stale: false,
      expression: 'sleepy',
    });
  });

  it('names the views by index and never carries an id or e-mail', async () => {
    const h = harness();
    await h.cache.refresh();
    const views = h.cache.views(['仕事', null, 'me@example.test', null]);
    expect(views.map((v) => v.name)).toEqual(['仕事', 'A2', 'A3', 'A4']);
    expect(views.map((v) => v.index)).toEqual([1, 2, 3, 4]);
  });

  it('reports a failure without a value', async () => {
    const h = harness();
    const messages: string[] = [];
    h.cache.diag = (m) => messages.push(m);
    h.fail();
    await h.cache.refresh();
    expect(messages).toHaveLength(1);
    expect(messages[0]).not.toMatch(/acc-|example|\d+%/);
  });
});

describe('0.3.15: switching marks and the forced read', () => {
  const list = (o: { activeId: string; flags?: Record<string, unknown> }) =>
    JSON.stringify({
      result: {
        claude: {
          activeAccountId: o.activeId,
          accounts: [{ id: 'a1', email: 'one@example.test', ...(o.flags ?? {}) }, { id: 'a2' }],
        },
        rateLimits: {},
      },
    });

  it("parseAccountList keeps Orca's sign-in and identity marks (booleans only) for each account", () => {
    const read = parseAccountList(list({ activeId: 'a2', flags: { needsSignIn: true } }));
    expect(read?.accounts[0]).toMatchObject({ needsSignIn: true, identityMismatch: false });
    expect(read?.accounts[1]).toMatchObject({ needsSignIn: false, identityMismatch: false });
    const other = parseAccountList(list({ activeId: 'a2', flags: { identityMismatch: true } }));
    expect(other?.accounts[0]).toMatchObject({ needsSignIn: false, identityMismatch: true });
    // Not the literal true: not a mark.
    expect(
      parseAccountList(list({ activeId: 'a2', flags: { needsSignIn: 'yes' } }))?.accounts[0]
        ?.needsSignIn,
    ).toBe(false);
  });

  it("quotaView carries the marks of the key's account (from the latest list, also after a failed read)", () => {
    const fresh = parseAccountList(
      list({ activeId: 'a2', flags: { needsSignIn: true, identityMismatch: true } }),
    );
    const v = quotaView(1, { last: null, fresh, accountId: 'a1' });
    expect(v.needsSignIn).toBe(true);
    expect(v.identityMismatch).toBe(true);
    const afterFail = quotaView(1, { last: fresh, fresh: null, accountId: 'a1' });
    expect(afterFail.needsSignIn).toBe(true);
  });

  it('QuotaCache.refresh(true) reads again inside the interval; without force it does not', async () => {
    let n = 0;
    const cache = new QuotaCache(async () => ({ accounts: [], at: ++n }), { intervalMs: 120_000 });
    await cache.refresh();
    await cache.refresh();
    expect(n).toBe(1);
    expect(cache.outcome).toBe('reused');
    await cache.refresh(true);
    expect(n).toBe(2);
    expect(cache.outcome).toBe('ok');
    expect(cache.nextReadInMs).toBe(120_000); // and the pace starts again from this read
  });

  it('a forced read while one is in flight waits for it, then reads once more', async () => {
    let n = 0;
    let release: () => void = () => {};
    const cache = new QuotaCache(
      async () => {
        n += 1;
        if (n === 1) await new Promise<void>((r) => (release = r));
        return { accounts: [], at: n };
      },
      { intervalMs: 120_000 },
    );
    const first = cache.refresh();
    const second = cache.refresh(true);
    release();
    await Promise.all([first, second]);
    expect(n).toBe(2);
  });

  it('onRead hears every read that got new numbers (the per-account log of 0.3.15)', async () => {
    const seen: number[] = [];
    let n = 0;
    const cache = new QuotaCache(async () => ({ accounts: [], at: ++n }));
    cache.onRead = (r) => seen.push(r.at);
    await cache.refresh();
    await cache.refresh(true);
    expect(seen).toEqual([1, 2]);
  });
});

/**
 * Today's real list as Orca gave it (verify-0316 §2 item 4; ids cut to 6, e-mails on x.invalid,
 * the organization made up): two rows that are one account shown twice (flux), then masa and renota.
 */
describe('verify-0316: M1 (a key whose id is one of two rows with the same local part) and item 7 (duplicated rows)', () => {
  const FLUX = { email: 'flux@x.invalid', organizationName: 'org-x', createdAt: 1_000 };
  const FLUX2 = { email: 'flux@x.invalid', organizationName: 'org-x', createdAt: 2_000 };
  const REAL = [
    { id: '209fec', ...FLUX },
    { id: '6b36b5', ...FLUX2 },
    { id: '0fcec1', email: 'masa.stage1@x.invalid', organizationName: 'org-x', createdAt: 3_000 },
    { id: '83cd81', email: 'renota2021@x.invalid', organizationName: 'org-y', createdAt: 4_000 },
  ];
  const parse = (accounts: unknown[], active: string | null = '6b36b5') =>
    parseAccountList(
      JSON.stringify({ result: { claude: { activeAccountId: active, accounts } } }),
      T,
    )!;
  const view = (read: ReturnType<typeof parse>, accountId: string, name: string) =>
    quotaView(1, { last: null, fresh: read, now: T, accountId, name });

  it('the fingerprint: the same e-mail and organization give the same value; neither the address nor the organization is kept', () => {
    const r = parse(REAL);
    expect(r.accounts[0]!.same).toBe(r.accounts[1]!.same);
    expect(r.accounts[0]!.same).not.toBe(r.accounts[2]!.same);
    expect(r.accounts[0]!.same).not.toBe(r.accounts[3]!.same);
    const text = JSON.stringify(r);
    for (const secret of ['x.invalid', '@', 'org-x', 'email', 'organization'])
      expect(text).not.toContain(secret);
    // One of the two missing: no fingerprint (such rows cannot be told apart).
    expect(
      parse([
        { id: 'a', email: 'x@y.invalid' },
        { id: 'b', organizationName: 'o' },
      ]).accounts.map((a) => a.same),
    ).toEqual([null, null]);
  });

  it('M1 / RE3: id 6b36b5, name flux — the name is the whole local part of that row: not「ずれ」(as 0.3.15), though matchAccountForName alone would name no row', async () => {
    const { matchAccountForName } = await import('./quota.ts');
    const r = parse(REAL);
    expect(view(r, '6b36b5', 'flux').nameMismatch).toBe(false);
    expect(view(r, '209fec', 'flux').nameMismatch).toBe(false);
    // A key on another account, named flux: still「ずれ」— no way around it through the duplicate.
    expect(view(r, '0fcec1', 'flux').nameMismatch).toBe(true);
    expect(view(r, '83cd81', 'flux').nameMismatch).toBe(true);
    expect(view(r, '0fcec1', 'masa').nameMismatch).toBe(false);
    // verify-0316b #2/#5: the exception is only for rows of one account — the same whole address
    // (domain too) and organization. One row's organization or domain different, the other's e-mail
    // missing: the id's row is「ずれ」again, as before the M1 fix (b5049eb); nothing is guessed.
    const split = parse([
      { id: '209fec', ...FLUX },
      { id: '6b36b5', ...FLUX2, organizationName: 'org-z' },
      ...REAL.slice(2),
    ]);
    expect(view(split, '6b36b5', 'flux').nameMismatch).toBe(true);
    expect(view(split, '0fcec1', 'flux').nameMismatch).toBe(true);
    expect(matchAccountForName(split, 'flux')).toBeNull();
    const otherDomain = parse([
      { id: '209fec', ...FLUX },
      { id: '6b36b5', ...FLUX2, email: 'flux@y.invalid' },
      ...REAL.slice(2),
    ]);
    expect(view(otherDomain, '6b36b5', 'flux').nameMismatch).toBe(true);
    expect(view(otherDomain, '209fec', 'flux').nameMismatch).toBe(true);
    const noMail = parse([
      { id: '209fec', ...FLUX },
      { id: '6b36b5', ...FLUX2, email: undefined },
      ...REAL.slice(2),
    ]);
    expect(view(noMail, '6b36b5', 'flux').nameMismatch).toBe(true);
    // The organization id decides when Orca gives one: the same name, another id: not one account.
    const otherOrgId = parse([
      { id: '209fec', ...FLUX, organizationUuid: 'org-1' },
      { id: '6b36b5', ...FLUX2, organizationUuid: 'org-2' },
    ]);
    expect(otherOrgId.accounts[0]!.same).not.toBe(otherOrgId.accounts[1]!.same);
    expect(view(otherOrgId, '6b36b5', 'flux').nameMismatch).toBe(true);
    expect(
      view(
        parse([
          { id: '209fec', ...FLUX, organizationUuid: 'org-1' },
          { id: '6b36b5', ...FLUX2, organizationUuid: 'org-1' },
        ]),
        '6b36b5',
        'flux',
      ).nameMismatch,
    ).toBe(false);
    // An organization id that is present but empty: nothing is decided (the name is not fallen back to).
    expect(
      parse([{ id: 'a', email: 'x@y.invalid', organizationName: 'o', organizationUuid: '' }])
        .accounts[0]!.same,
    ).toBeNull();
  });

  // The verifier's own figures (verify-0316b reproduce.mjs, the `same-*` table): the expected row
  // under the second fix — the fixed order (earliest createdAt, else the smaller id), not the active
  // row; a missing domain or an organization that differs (also past 320 characters) decides nothing.
  it.each([
    ['same-prefer-active', [FLUX, FLUX2], '209fec', '209fec'],
    ['same-prefer-newest', [FLUX, FLUX2], null, '209fec'],
    ['same-no-input-date', [FLUX, { ...FLUX2, createdAt: null }], null, '209fec'],
    ['same-tie', [FLUX, { ...FLUX, createdAt: 1_000 }], null, '209fec'],
    ['same-two-active', [FLUX, FLUX2], 'both', '209fec'],
    ['different-domain', [FLUX, { ...FLUX2, email: 'flux@other.invalid' }], '6b36b5', null],
    ['different-org', [FLUX, { ...FLUX2, organizationName: 'other-org' }], '6b36b5', null],
    ['missing-org', [FLUX, { ...FLUX2, organizationName: ' ' }], '6b36b5', null],
    [
      'missing-domain',
      [
        { ...FLUX, email: 'flux@' },
        { ...FLUX2, email: 'flux@' },
      ],
      '6b36b5',
      null,
    ],
    [
      'different-org-past-320',
      [
        { ...FLUX, organizationName: 'x'.repeat(320) + '1' },
        { ...FLUX2, organizationName: 'x'.repeat(320) + '2' },
      ],
      '6b36b5',
      null,
    ],
  ])(
    'verify-0316b figure %s: matchAccountForName(same) → %s',
    async (_name, accounts, active, expected) => {
      const { matchAccountForName } = await import('./quota.ts');
      const ids = ['209fec', '6b36b5'];
      const r = parse(
        accounts.map((a, i) => ({ id: ids[i]!, ...a })),
        active === 'both' ? '209fec' : active,
      );
      // The verifier's figure has one active id (its `same-two-active` has both rows one id).
      expect(matchAccountForName(r, 'flux')?.account.id ?? null).toBe(expected);
    },
  );

  it('RE5: id 6b36b5 with an empty name: not「ずれ」, shown as flux', () => {
    const r = parse(REAL);
    expect(view(r, '6b36b5', '')).toMatchObject({ nameMismatch: false, name: 'flux' });
  });

  it('(a) matchAccountForName on two rows of one account: one row in a fixed order — the earliest createdAt, else the smaller id — whatever is active (verify-0316b #4)', async () => {
    const { matchAccountForName } = await import('./quota.ts');
    // 209fec is the earlier row: it is the one, whether it or the other is active, or none.
    expect(matchAccountForName(parse(REAL, '6b36b5'), 'flux')).toEqual({
      account: parse(REAL).accounts[0],
      how: 'duplicate',
    });
    expect(matchAccountForName(parse(REAL, '209fec'), 'flux')?.account.id).toBe('209fec');
    expect(matchAccountForName(parse(REAL, null), 'flux')?.account.id).toBe('209fec');
    // The same createdAt on both: the smaller id.
    const tied = parse([
      { id: '6b36b5', ...FLUX },
      { id: '209fec', ...FLUX2, createdAt: 1_000 },
    ]);
    expect(matchAccountForName(tied, 'flux')?.account.id).toBe('209fec');
    // A row without createdAt counts as the later one; still decided, still fixed.
    const undated = parse([
      { id: '209fec', ...FLUX, createdAt: undefined },
      { id: '6b36b5', ...FLUX2 },
    ]);
    expect(matchAccountForName(undated, 'flux')?.account.id).toBe('6b36b5');
    const undatedTie = parse([
      { id: '6b36b5', ...FLUX },
      { id: '209fec', ...FLUX2, createdAt: undefined },
    ]);
    expect(matchAccountForName(undatedTie, 'flux')?.account.id).toBe('6b36b5');
    // Exactly on two rows of one account with a longer local part: the duplicate (exact on both).
    const long = parse([
      { id: '209fec', ...FLUX, email: 'fluxwork@x.invalid' },
      { id: '6b36b5', ...FLUX2, email: 'fluxwork@x.invalid' },
    ]);
    expect(matchAccountForName(long, 'fluxwork')).toMatchObject({
      how: 'duplicate',
      account: { id: '209fec' },
    });
    expect(matchAccountForName(long, 'flux')).toMatchObject({
      how: 'duplicate',
      account: { id: '209fec' },
    });
    expect(matchAccountForName({ ...long, truncated: true }, 'flux')).toBeNull();
    const twoAccounts = parse([
      { id: '209fec', ...FLUX, email: 'fluxwork@x.invalid' },
      { id: '6b36b5', ...FLUX2, email: 'fluxwork@y.invalid' },
    ]);
    expect(matchAccountForName(twoAccounts, 'flux')).toBeNull();
    expect(
      matchAccountForName(
        parse([
          ...REAL.slice(0, 2),
          { id: 'x', email: 'flux2@x.invalid', organizationName: 'org-x', createdAt: 5 },
        ]),
        'flux',
      )?.account.id,
    ).toBe('209fec');
  });

  it('(c) the organization alone, the domain alone, or one organization empty: no account is decided', async () => {
    const { matchAccountForName, repointQuotaAccount } = await import('./quota.ts');
    const cases = [
      // organization differs
      [
        { id: '209fec', ...FLUX },
        { id: '6b36b5', ...FLUX2, organizationName: 'org-z' },
      ],
      // domain differs
      [
        { id: '209fec', ...FLUX },
        { id: '6b36b5', ...FLUX2, email: 'flux@y.invalid' },
      ],
      // one organization empty / missing
      [
        { id: '209fec', ...FLUX },
        { id: '6b36b5', ...FLUX2, organizationName: '' },
      ],
      [
        { id: '209fec', ...FLUX },
        { id: '6b36b5', email: 'flux@x.invalid', createdAt: 2_000 },
      ],
      // no domain (verify-0316b #3)
      [
        { id: '209fec', ...FLUX, email: 'flux@' },
        { id: '6b36b5', ...FLUX2, email: 'flux@' },
      ],
      // the same for 320 characters, another organization after them
      [
        { id: '209fec', ...FLUX, organizationName: 'x'.repeat(320) + '1' },
        { id: '6b36b5', ...FLUX2, organizationName: 'x'.repeat(320) + '2' },
      ],
      // another organization id under one organization name
      [
        { id: '209fec', ...FLUX, organizationUuid: 'org-1' },
        { id: '6b36b5', ...FLUX2, organizationUuid: 'org-2' },
      ],
    ];
    for (const accounts of cases) {
      const r = parse(accounts);
      expect(matchAccountForName(r, 'flux')).toBeNull();
      expect(repointQuotaAccount(r, { accountId: '83cd81', name: 'flux' })).toBeNull();
    }
  });

  it('(a)/(b)/(d) repoint: the flux key (id 83cd81, name flux) goes to the fixed row of the duplicate (the earlier one); after 209fec became dev, flux → 6b36b5 and dev → 209fec; nothing twice', async () => {
    const { repointQuotaAccount } = await import('./quota.ts');
    const now = parse(REAL);
    expect(repointQuotaAccount(now, { accountId: '83cd81', name: 'flux' })).toEqual({
      accountId: '209fec',
      account: 1,
      reason: 'mismatch',
      how: 'duplicate',
    });
    // (d) pointed at that row: the same list again changes nothing.
    expect(repointQuotaAccount(now, { accountId: '6b36b5', name: 'flux' })).toBeNull();
    expect(repointQuotaAccount(now, { accountId: '209fec', name: 'flux' })).toBeNull();
    // (b) the list as the brief's premise had it: 209fec is dev again.
    const later = parse([
      { id: '209fec', email: 'dev@x.invalid', organizationName: 'org-x', createdAt: 1_000 },
      ...REAL.slice(1),
    ]);
    expect(repointQuotaAccount(later, { accountId: '83cd81', name: 'flux' })).toEqual({
      accountId: '6b36b5',
      account: 2,
      reason: 'mismatch',
      how: 'exact',
    });
    // The dev key held 6b36b5 (flux's id) with the name dev: pointed at 209fec.
    expect(repointQuotaAccount(later, { accountId: '6b36b5', name: 'dev' })).toEqual({
      accountId: '209fec',
      account: 1,
      reason: 'mismatch',
      how: 'exact',
    });
    // masa (id 0fcec1, name masa): nothing. renota (id gone, name renota): the prefix, as before.
    expect(repointQuotaAccount(later, { accountId: '0fcec1', name: 'masa' })).toBeNull();
    expect(repointQuotaAccount(later, { accountId: '09a84c', name: 'renota' })).toEqual({
      accountId: '83cd81',
      account: 4,
      reason: 'missing',
      how: 'prefix',
    });
    expect(view(later, '6b36b5', 'flux').nameMismatch).toBe(false); // 209fec is dev now: 6b36b5 is the one flux
  });

  it('L4: a list of five accounts is kept whole, so the fifth key shows that account and is not pointed again', async () => {
    const { repointQuotaAccount } = await import('./quota.ts');
    const five = parseAccountList(
      JSON.stringify({
        result: {
          claude: {
            activeAccountId: 'id-2',
            accounts: [
              { id: 'id-1', email: 'renota2021@x.invalid', organizationName: 'o' },
              { id: 'id-2', email: 'flux@x.invalid', organizationName: 'o' },
              { id: 'id-3', email: 'masa.stage1@x.invalid', organizationName: 'o' },
              { id: 'id-4', email: 'dev@x.invalid', organizationName: 'o' },
              { id: 'id-5', email: 'renota@x.invalid', organizationName: 'o' },
            ],
          },
        },
      }),
      T,
    )!;
    expect(five.accounts).toHaveLength(5);
    expect(five.accounts[4]).toMatchObject({ index: 5, id: 'id-5', defaultName: 'renota' });
    expect(five.truncated).toBeUndefined();
    expect(repointQuotaAccount(five, { accountId: 'id-5', name: 'renota' })).toBeNull();
    // A saved id that is not in the complete list still moves to the one account its name names.
    expect(repointQuotaAccount(five, { accountId: 'gone', name: 'dev' })).toEqual({
      accountId: 'id-4',
      account: 4,
      reason: 'missing',
      how: 'exact',
    });
    const shown = quotaView(1, {
      last: null,
      fresh: five,
      now: T,
      accountId: 'id-5',
      name: 'renota',
    });
    expect(shown.name).toBe('renota');
    expect(shown.accountMissing).toBeUndefined();
    expect(shown.matchedByName).toBeUndefined();
    expect(parse(REAL).truncated).toBeUndefined();
  });
});
