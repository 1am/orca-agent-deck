// The verifier's cases of verify-0316 (appendix B of its report), kept as the plugin's own tests with
// the expectations of the fixed 0.3.16: the real four keys on the real list (ids cut to 6, local
// parts only), the degraded stops, the repoint, the policy rules and the settings file (item 5).
// Nothing real is called: the list, the runtime and the file reader are fakes.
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

const T = Date.UTC(2026, 10, 29, 13, 0);
const win = (usedPercent: number) => ({ usedPercent, resetsAt: T + 3_600_000 });
type Acc = { id: string | null; local?: string; flags?: Record<string, unknown> };

/** `orca account list --json` in the shape the plugin parses; e-mails are `<local>@x.invalid`. */
const listJson = (
  accs: Acc[],
  activeId: string,
  mail: Record<string, { email: string; organizationName?: string; createdAt?: number }> = {},
) =>
  JSON.stringify({
    result: {
      claude: {
        activeAccountId: activeId,
        accounts: accs.map((a) => ({
          ...(a.id !== null ? { id: a.id } : {}),
          ...(a.local ? { email: `${a.local}@x.invalid` } : {}),
          ...(mail[a.id ?? ''] ?? {}),
          ...(a.flags ?? {}),
        })),
      },
      rateLimits: {
        claude: {
          status: 'ok',
          session: win(10),
          weekly: win(60),
          fableWeekly: win(30),
          updatedAt: T,
        },
        inactiveClaudeAccounts: accs
          .filter((a) => a.id !== null && a.id !== activeId)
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

const mkEv = (id: string, settings: Record<string, unknown> = {}) => ({
  action: {
    id,
    isKey: () => true,
    setImage: vi.fn(async () => {}),
    setTitle: vi.fn(async () => {}),
    setSettings: vi.fn<(s: Record<string, unknown>) => Promise<void>>(async () => {}),
    showOk: vi.fn(async () => {}),
    showAlert: vi.fn(async () => {}),
  },
  payload: { settings },
});

const logs = async () => {
  const { default: sd } = await import('@elgato/streamdeck');
  return (sd.logger.info as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) =>
    String(c[0]),
  );
};

/** A QuotaKey over a fake list exec and a fake runtime client. Nothing real is called. */
async function rig(o: {
  accs: Acc[];
  activeId: string;
  /** What settings.get says; 'none' = the key is not in the reply. */
  policy?: 'keep' | 'ask' | 'restart' | 'none' | 'broken';
  /**
   * What Orca's settings file says when the runtime does not publish the key (item 5): undefined =
   * no file (the reader answers none / no_file); 'broken' = the reader throws; else the value.
   */
  file?: 'keep' | 'ask' | 'restart' | 'broken';
  /** The accounts' e-mail (local@x.invalid) and organization, for the duplicate rule (item 7). */
  mail?: Record<string, { email: string; organizationName?: string; createdAt?: number }>;
  /** A recorded real settings.get reply, given back as it is. */
  policyReply?: unknown;
  confirmed?: boolean;
}) {
  let fail = false;
  let active = o.activeId;
  const exec = vi.fn(async () => {
    if (fail) throw new Error('orca down');
    return listJson(o.accs, active, o.mail);
  });
  const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'settings.get') {
      if (o.policyReply !== undefined) return o.policyReply;
      return {
        settings:
          o.policy && o.policy !== 'none' && o.policy !== 'broken'
            ? { claudeAccountSwitchRunningSessions: o.policy }
            : {},
      };
    }
    if (method === 'accounts.selectClaude') {
      active = String(params['accountId']);
      return { accounts: [], activeAccountId: active };
    }
    throw new Error(`unexpected ${method}`);
  });
  const globals: Record<string, unknown> = o.confirmed ? { quotaSwitchConfirmed: true } : {};
  const { QuotaKey, accountListSource, accountSwitcher } = await import('./quota.ts');
  const fileReader = vi.fn(async () => {
    const file = o.file;
    if (file === 'broken') throw new Error('EACCES /Users/someone/…');
    return file === undefined
      ? { policy: null, source: 'none' as const, reason: 'no_file' as const }
      : { policy: file, source: 'file' as const };
  });
  const key = new QuotaKey(
    async () => ({}) as never,
    accountListSource(exec),
    accountSwitcher({ call }, fileReader),
    { get: async () => ({ ...globals }), set: async () => {} },
  );
  const shown = new Map<string, ReturnType<typeof mkEv>>();
  const appear = async (id: string, settings: Record<string, unknown>) => {
    const e = mkEv(id, settings);
    shown.set(id, e);
    await key.onWillAppear(e as never);
    return e;
  };
  const press = async (id: string) => {
    await key.onKeyDown(mkEv(id) as never);
  };
  const deliver = async (id: string, settings: Record<string, unknown>) => {
    await key.onDidReceiveSettings(mkEv(id, settings) as never);
  };
  const methods = () => call.mock.calls.map((c) => c[0]);
  const selected = () =>
    call.mock.calls.filter((c) => c[0] === 'accounts.selectClaude').map((c) => c[1]);
  const writes = (id: string) => shown.get(id)!.action.setSettings.mock.calls.map((c) => c[0]);
  return {
    key,
    exec,
    call,
    fileReader,
    appear,
    press,
    deliver,
    methods,
    selected,
    writes,
    setFail: (v: boolean) => (fail = v),
  };
}

const sinceMark = async (mark: number) => (await logs()).slice(mark);
const pressLines = (lines: string[]) =>
  lines.filter((l) => l.startsWith('press Quota') && l.includes('switch'));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(T);
  vi.resetModules();
  ui.action = { id: 'K1' };
  const { default: sd } = await import('@elgato/streamdeck');
  (sd.logger.info as unknown as { mockClear(): void }).mockClear();
});

const BASE: Acc[] = [
  { id: 'id-1', local: 'secret' },
  { id: 'id-2', local: 'other' },
  { id: 'id-3', local: 'third' },
  { id: 'id-4', local: 'fourth' },
];

describe('item 2: after a failed re-read (degraded), a Claude key is not armed and calls nothing', () => {
  it('D1: a key armed before the failure does not switch on its second press inside the 5 s', async () => {
    const r = await rig({ accs: BASE, activeId: 'id-2', policy: 'keep' });
    await r.appear('K1', { accountId: 'id-1', name: 'secret' });
    await r.appear('K2', { accountId: 'id-3', name: 'third' });
    await vi.advanceTimersByTimeAsync(118_000);
    await r.press('K1'); // inside the interval, list good: armed
    const armedBefore = (await logs()).some((l) => l.includes('switch: armed'));
    r.setFail(true); // before the due read (the 1 s repaint tick reads at T+120 s)
    await vi.advanceTimersByTimeAsync(2_500); // T+120.5 s: the due read has failed
    const mark = (await logs()).length;
    await r.press('K2'); // the due read fails (K2 is refused for that)
    await vi.advanceTimersByTimeAsync(1_000); // T+121.5 s: K1 still inside its 5 s
    await r.press('K1');
    const after = await sinceMark(mark);
    const out = { case: 'D1', armedBefore, methods: r.methods(), lines: pressLines(after) };
    console.log('VERIFY ' + JSON.stringify(out));
    expect(armedBefore).toBe(true);
    expect(r.methods()).toEqual([]);
  });

  it('D2: a key whose id is in the last good list: three presses after the failure, none arms, no call', async () => {
    const r = await rig({ accs: BASE, activeId: 'id-2', policy: 'keep' });
    await r.appear('K1', { accountId: 'id-1', name: 'secret' });
    r.setFail(true); // before the due read (the 1 s repaint tick reads at T+120 s)
    await vi.advanceTimersByTimeAsync(121_000);
    const mark = (await logs()).length;
    await r.press('K1'); // due: fails
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      await r.press('K1');
    }
    const after = await sinceMark(mark);
    const armed = after.some((l) => l.includes('switch: armed'));
    const out = { case: 'D2', armed, methods: r.methods(), lines: pressLines(after) };
    console.log('VERIFY ' + JSON.stringify(out));
    expect(armed).toBe(false);
    expect(r.methods()).toEqual([]);
  });

  const stops: Array<{
    name: string;
    accs?: Acc[];
    settings: Record<string, unknown>;
    trace: string;
  }> = [
    { name: 'byName', settings: { accountId: 'gone-1', name: 'secret' }, trace: 'by name' },
    { name: 'missing', settings: { accountId: 'gone-1', name: 'zzz' }, trace: 'no account id' },
    {
      name: 'nameMismatch',
      settings: { accountId: 'id-1', name: 'third' },
      trace: 'name and account differ',
    },
    {
      name: 'identityMismatch',
      accs: [{ id: 'id-1', local: 'secret', flags: { identityMismatch: true } }, ...BASE.slice(1)],
      settings: { accountId: 'id-1', name: 'secret' },
      trace: 'Orca says so',
    },
  ];
  for (const s of stops) {
    it(`D3-${s.name}: the stop still holds while degraded (three presses, no arm, no call, its own words)`, async () => {
      const r = await rig({ accs: s.accs ?? BASE, activeId: 'id-2', policy: 'keep' });
      await r.appear('K1', { accountId: 'id-1', name: 'secret' });
      r.setFail(true); // before the due read (the 1 s repaint tick reads at T+120 s)
      await vi.advanceTimersByTimeAsync(121_000);
      await r.press('K1'); // due: fails
      const mark = (await logs()).length;
      await r.deliver('K1', s.settings); // the app hands this setting while the list cannot be read
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(1_000);
        await r.press('K1');
      }
      const after = await sinceMark(mark);
      const armed = after.some((l) => l.includes('switch: armed'));
      const v = r.key.view('K1');
      const out = {
        case: `D3-${s.name}`,
        armed,
        methods: r.methods(),
        written: r.writes('K1').length,
        view: {
          accountMissing: v.accountMissing ?? false,
          matchedByName: v.matchedByName ?? false,
          nameMismatch: v.nameMismatch,
          identityMismatch: v.identityMismatch,
        },
        lines: pressLines(after),
      };
      console.log('VERIFY ' + JSON.stringify(out));
      expect(armed).toBe(false);
      expect(r.methods()).toEqual([]);
      expect(r.writes('K1')).toEqual([]);
      expect(pressLines(after).every((l) => l.includes(s.trace))).toBe(true);
    });
  }
});

describe('item 3: repoint only when the destination is unique, and never while degraded', () => {
  const ACCS: Acc[] = [
    { id: 'id-1', local: 'renota2021' },
    { id: null, local: 'nullrow' },
    { id: 'id-3', local: 'masa.stage1' },
    { id: 'id-4', local: 'mark' },
  ];
  it('R1: 0 / 2+ / empty / id-null destinations: nothing written, nothing switched; a unique one is written', async () => {
    const r = await rig({ accs: ACCS, activeId: 'id-4', policy: 'keep' });
    const cases: Record<string, Record<string, unknown>> = {
      Ka: { accountId: 'gone-1', name: '' },
      Kb: { accountId: 'gone-1', name: 'ma' },
      Kc: { accountId: 'gone-1', name: 'zzz' },
      Kd: { accountId: 'gone-1', name: 'nullrow' },
      Kf: { accountId: 'id-3', name: 'ma' },
      Ke: { accountId: 'gone-1', name: 'renota', account: 2 },
    };
    for (const [id, s] of Object.entries(cases)) await r.appear(id, s);
    const results: Record<string, unknown> = {};
    for (const id of ['Ka', 'Kb', 'Kc', 'Kd', 'Kf']) {
      await vi.advanceTimersByTimeAsync(500);
      await r.press(id);
      await vi.advanceTimersByTimeAsync(500);
      await r.press(id);
      results[id] = { written: r.writes(id), methods: r.methods().length };
    }
    const repointLines = (await logs()).filter((l) => l.startsWith('quota repoint'));
    const out = {
      case: 'R1',
      results,
      keWritten: r.writes('Ke'),
      repointLines,
      methods: r.methods(),
    };
    console.log('VERIFY ' + JSON.stringify(out));
    for (const id of ['Ka', 'Kb', 'Kc', 'Kd', 'Kf']) expect(r.writes(id)).toEqual([]);
    expect(r.methods()).toEqual([]);
    expect(r.writes('Ke')).toEqual([{ accountId: 'id-1', name: 'renota', account: 1 }]);
    expect(repointLines).toEqual(['quota repoint key=Ke id=gone-1 -> id-1 (missing, prefix)']);
  });

  it('R2: an old id delivered while degraded is not written until a fresh read; then once, with one log line', async () => {
    const r = await rig({ accs: ACCS, activeId: 'id-4', policy: 'keep' });
    await r.appear('K1', { accountId: 'id-3', name: 'masa' });
    r.setFail(true); // before the due read (the 1 s repaint tick reads at T+120 s)
    await vi.advanceTimersByTimeAsync(121_000);
    await r.press('K1'); // due: fails
    await r.deliver('K1', { accountId: 'gone-1', name: 'renota' });
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K1');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K1');
    const writtenWhileDegraded = r.writes('K1').length;
    const methodsWhileDegraded = r.methods().length;
    r.setFail(false);
    await vi.advanceTimersByTimeAsync(121_000);
    await r.press('K1'); // due: fresh
    const lines = (await logs()).filter((l) => l.startsWith('quota repoint'));
    const out = {
      case: 'R2',
      writtenWhileDegraded,
      methodsWhileDegraded,
      writtenAfter: r.writes('K1'),
      lines,
    };
    console.log('VERIFY ' + JSON.stringify(out));
    expect(writtenWhileDegraded).toBe(0);
    expect(methodsWhileDegraded).toBe(0);
    expect(r.writes('K1')).toEqual([{ accountId: 'id-1', name: 'renota' }]);
    expect(lines).toEqual(['quota repoint key=K1 id=gone-1 -> id-1 (missing, prefix)']);
  });
});

// The real keys of today (ProfilesV3, read only; ids cut to 6) and the real list (`orca account list`,
// read only; local parts only), as read at ~22:05 JST. See real-sanitized.json.
const FLUX_ORG = { organizationName: 'org-x' };
const REAL_ACCS: Acc[] = [
  { id: '209fec', local: 'flux', flags: { ...FLUX_ORG, createdAt: 1_000 } },
  { id: '6b36b5', local: 'flux', flags: { ...FLUX_ORG, createdAt: 2_000 } },
  { id: '0fcec1', local: 'masa.stage1' },
  { id: '83cd81', local: 'renota2021' },
];
const REAL_KEYS: Record<string, Record<string, unknown>> = {
  'K-flux': { account: 4, accountId: '83cd81', name: 'flux' },
  'K-codex': { provider: 'codex', account: 1, accountId: '09a84c', name: 'renota2021' },
  'K-dev': { account: 3, accountId: '6b36b5', name: 'dev' },
  'K-grok': { provider: 'grok', account: 1, accountId: '09a84c', name: 'renota2021' },
  'K-masa': { account: 2, accountId: '0fcec1', name: 'masa' },
  'K-renota': { account: 1, accountId: '09a84c', name: 'renota' },
};

async function deckOf(
  accs: Acc[],
  activeId: string,
  keys: Record<string, Record<string, unknown>>,
  policy: 'keep' | 'none' = 'keep',
) {
  const r = await rig({ accs, activeId, policy });
  for (const [id, s] of Object.entries(keys)) await r.appear(id, s);
  const state: Record<string, unknown> = {};
  for (const id of Object.keys(keys)) {
    const v = r.key.view(id);
    state[id] = {
      written: r
        .writes(id)
        .map((w) => ({ accountId: w['accountId'], account: w['account'], name: w['name'] })),
      setting: { accountId: r.key.setting(id).accountId, provider: r.key.setting(id).provider },
      nameMismatch: v.nameMismatch ?? null,
      accountMissing: v.accountMissing ?? false,
      name: v.name,
    };
  }
  return { r, state };
}

describe("item 4: today's real four keys on today's real list (read only)", () => {
  it('RE1: what 0.3.16 does with them', async () => {
    const { r, state } = await deckOf(REAL_ACCS, '6b36b5', REAL_KEYS);
    const lines = (await logs()).filter((l) => l.startsWith('quota repoint'));
    // masa: two presses — the first must ask「切替?」(not「ずれ」), the second goes to the switch.
    const mark = (await logs()).length;
    await r.press('K-masa');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-masa');
    const masaLines = pressLines(await sinceMark(mark));
    const out = {
      case: 'RE1',
      state,
      repointLines: lines,
      masaLines,
      methods: r.methods(),
      selected: r.selected(),
    };
    console.log('VERIFY ' + JSON.stringify(out));
    // What the brief expects (renota→renota2021, flux→flux, dev→dev, masa→masa.stage1):
    expect((state['K-renota'] as { setting: { accountId: string } }).setting.accountId).toBe(
      '83cd81',
    );
    expect((state['K-masa'] as { nameMismatch: boolean }).nameMismatch).toBe(false);
    expect(masaLines[0]).toContain('switch: armed');
    expect(r.selected()).toEqual([{ accountId: '0fcec1', runningSessions: 'keep' }]);
    expect(r.writes('K-codex')).toEqual([]);
    expect(r.writes('K-grok')).toEqual([]);
  });

  it("RE2: today's list: flux is pointed at the fixed row of the duplicate (the earlier one, 209fec) and two presses switch to it; dev (no dev in the list) stays「ずれ」", async () => {
    const { r, state } = await deckOf(REAL_ACCS, '6b36b5', REAL_KEYS);
    // Item 7 as fixed (verify-0316b #4): the flux key (id 83cd81 = renota2021, name flux) is pointed
    // at 209fec — the earlier of the two flux rows, whichever is active — with one line; not a switch.
    expect(r.writes('K-flux')).toEqual([{ accountId: '209fec', name: 'flux', account: 1 }]);
    expect((await logs()).filter((l) => l.startsWith('quota repoint key=K-flux'))).toEqual([
      'quota repoint key=K-flux id=83cd81 -> 209fec (mismatch, duplicate)',
    ]);
    expect((state['K-flux'] as { nameMismatch: boolean }).nameMismatch).toBe(false);
    const res: Record<string, unknown> = {};
    for (const id of ['K-flux', 'K-dev']) {
      const mark = (await logs()).length;
      await r.press(id);
      await vi.advanceTimersByTimeAsync(1_000);
      await r.press(id);
      res[id] = { state: state[id], lines: pressLines(await sinceMark(mark)) };
      await vi.advanceTimersByTimeAsync(6_000);
    }
    console.log('VERIFY ' + JSON.stringify({ case: 'RE2', res, methods: r.methods() }));
    // 209fec is not the active row (6b36b5 is): the second press switches to it, policy keep.
    expect(r.selected()).toEqual([{ accountId: '209fec', runningSessions: 'keep' }]);
    expect(
      (res['K-dev'] as { lines: string[] }).lines.some((l) =>
        l.includes('name and account differ'),
      ),
    ).toBe(true);
  });

  it('RE3: a key whose id is right and whose name is the whole local part, when two accounts share that local part', async () => {
    const r = await rig({ accs: REAL_ACCS, activeId: '209fec', policy: 'keep' });
    await r.appear('K-x', { accountId: '6b36b5', name: 'flux' });
    const v = r.key.view('K-x');
    const mark = (await logs()).length;
    await r.press('K-x');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-x');
    const out = {
      case: 'RE3',
      nameMismatch: v.nameMismatch,
      written: r.writes('K-x'),
      lines: pressLines(await sinceMark(mark)),
      selected: r.selected(),
    };
    console.log('VERIFY ' + JSON.stringify(out));
    // M1 (0.3.16 fixed): the name is the whole local part of the row the id names — not「ずれ」, as
    // 0.3.15 compared the strings; nothing written (the duplicate names no one row to point at); the
    // second press goes to the switch of that id (policy keep).
    expect(v.nameMismatch).toBe(false);
    expect(r.writes('K-x')).toEqual([]);
    expect(out.lines[0]).toContain('switch: armed');
    expect(r.selected()).toEqual([{ accountId: '6b36b5', runningSessions: 'keep' }]);
  });
});

// The list as Orca showed it at 23:23 JST (the Orca Bots notice; `orca account list --json` read
// once, ids cut to 6, local parts only): the flux rows are gone, dev is back, and renota2021 is
// listed twice — 209fec and 83cd81 — with the same whole address and organization.
describe("item 4 (the list of 23:23): flux's rows are gone, dev is back, renota2021 twice", () => {
  const RENOTA_ORG = { organizationName: 'org-x', createdAt: 1_000 };
  const NOW: Acc[] = [
    { id: '62d023', local: 'dev', flags: { organizationName: 'org-x', createdAt: 1_000 } },
    { id: '209fec', local: 'renota2021', flags: { ...RENOTA_ORG, createdAt: 2_000 } },
    { id: '0fcec1', local: 'masa.stage1', flags: { organizationName: 'org-x', createdAt: 3_000 } },
    { id: '83cd81', local: 'renota2021', flags: { ...RENOTA_ORG, createdAt: 4_000 } },
  ];
  const KEYS: Record<string, Record<string, unknown>> = {
    'K-flux': { account: 4, accountId: '83cd81', name: 'flux' },
    'K-dev': { account: 3, accountId: '6b36b5', name: 'dev' },
    'K-masa': { account: 2, accountId: '0fcec1', name: 'masa' },
    'K-renota': { account: 1, accountId: '09a84c', name: 'renota' },
  };
  const writeOf = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
    r.writes(id).map((w) => ({ accountId: w['accountId'], account: w['account'] }));
  const repointLines = async () => (await logs()).filter((l) => l.startsWith('quota repoint'));

  it('(a) dev and renota are pointed by name, masa stays, and flux still refuses', async () => {
    const r = await rig({ accs: NOW, activeId: '83cd81', policy: 'keep' });
    for (const [id, s] of Object.entries(KEYS)) await r.appear(id, s);
    expect(writeOf(r, 'K-dev')).toEqual([{ accountId: '62d023', account: 1 }]);
    expect((await repointLines()).filter((l) => l.includes('K-dev'))).toEqual([
      'quota repoint key=K-dev id=6b36b5 -> 62d023 (missing, exact)',
    ]);
    expect(writeOf(r, 'K-masa')).toEqual([]);
    // flux: its id 83cd81 now names a renota2021 row — a name that does not fit it. No row is
    // named flux, so nothing is decided: the key is「ずれ」, written nowhere, until the owner signs
    // in again as flux (the duplicate rule does not apply to flux today).
    expect(writeOf(r, 'K-flux')).toEqual([]);
    expect(r.key.view('K-flux').nameMismatch).toBe(true);
    expect(r.key.view('K-flux').active).toBe(true);
    // A prefix of two rows with the same complete fingerprint points to the earlier row.
    expect(writeOf(r, 'K-renota')).toEqual([{ accountId: '209fec', account: 2 }]);
    expect(r.key.view('K-renota').accountMissing).toBeFalsy();
    const mark = (await logs()).length;
    await r.press('K-flux');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-flux');
    expect(pressLines(await sinceMark(mark)).filter((l) => l.includes('switch: armed'))).toEqual(
      [],
    );
    expect(r.selected()).toEqual([]);
    // dev switches (62d023 is not the active row; policy keep).
    const mark2 = (await logs()).length;
    await r.press('K-dev');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-dev');
    expect(pressLines(await sinceMark(mark2))[0]).toContain('switch: armed');
    expect(r.selected()).toEqual([{ accountId: '62d023', runningSessions: 'keep' }]);
    expect((await logs()).join('\n')).not.toMatch(/x\.invalid|org-x/);
  });

  it('(b) the duplicate rule is on the renota2021 rows: a key named renota2021 is pointed at the fixed row (209fec, the earlier one), whichever is active', async () => {
    const r = await rig({ accs: NOW, activeId: '83cd81', policy: 'keep' });
    // A key whose saved id is gone, named with the whole local part: the fixed row of the duplicate.
    await r.appear('K-x', { account: 1, accountId: 'gone-1', name: 'renota2021' });
    expect(r.writes('K-x')).toEqual([{ accountId: '209fec', name: 'renota2021', account: 2 }]);
    expect((await repointLines()).filter((l) => l.includes('K-x'))).toEqual([
      'quota repoint key=K-x id=gone-1 -> 209fec (missing, duplicate)',
    ]);
    // A key on the other row (83cd81, the active one) is not moved and is not「ずれ」.
    await r.appear('K-y', { account: 4, accountId: '83cd81', name: 'renota2021' });
    expect(r.writes('K-y')).toEqual([]);
    expect(r.key.view('K-y').nameMismatch).toBe(false);
    expect(r.key.view('K-y').active).toBe(true);
  });

  it('(c) the two renota2021 rows with another address or organization: nothing is decided (no fallback to the prefix)', async () => {
    const other = NOW.map((a) =>
      a.id === '83cd81' ? { ...a, flags: { ...a.flags, email: 'renota2021@y.invalid' } } : a,
    );
    const r = await rig({ accs: other, activeId: '83cd81', policy: 'keep' });
    await r.appear('K-x', { account: 1, accountId: 'gone-1', name: 'renota2021' });
    expect(r.writes('K-x')).toEqual([]);
    expect(r.key.view('K-x').accountMissing).toBe(true);
    await r.press('K-x');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-x');
    expect(r.selected()).toEqual([]);
  });

  it('keeps the saved active duplicate row when its short name is a prefix', async () => {
    const r = await rig({ accs: NOW, activeId: '83cd81', policy: 'keep' });
    await r.appear('K-renota', { accountId: '83cd81', name: 'renota' });
    expect(r.writes('K-renota')).toEqual([]);
    expect(r.key.view('K-renota')).toMatchObject({ nameMismatch: false, active: true });
    await r.press('K-renota');
    expect(r.methods()).toEqual([]);
    expect(await logs()).toContain('press Quota key=K-reno switch: already active');
  });

  it.each([
    { organizationName: 'org-y' },
    { organizationName: '' },
    { email: 'renota2021@y.invalid' },
  ])('refuses a prefix match with an incomplete or different identity: %j', async (flags) => {
    const accs = NOW.map((a) =>
      a.id === '83cd81' ? { ...a, flags: { ...a.flags, ...flags } } : a,
    );
    const r = await rig({ accs, activeId: '62d023', policy: 'keep' });
    await r.appear('K-renota', { accountId: '209fec', name: 'renota' });
    expect(r.writes('K-renota')).toEqual([]);
    expect(r.key.view('K-renota').nameMismatch).toBe(true);
    await r.press('K-renota');
    await r.press('K-renota');
    expect(r.methods()).toEqual([]);
  });
});

describe("item 4 (synthetic, the brief's premise: the list as renota-cu read it at 19:50)", () => {
  it('SY1: renota2021 / flux / dev / masa.stage1 as local parts', async () => {
    const SY_ACCS: Acc[] = [
      { id: '209fec', local: 'dev' },
      { id: '6b36b5', local: 'flux' },
      { id: '0fcec1', local: 'masa.stage1' },
      { id: '83cd81', local: 'renota2021' },
    ];
    const { r, state } = await deckOf(SY_ACCS, '209fec', REAL_KEYS);
    const lines = (await logs()).filter((l) => l.startsWith('quota repoint'));
    const mark = (await logs()).length;
    await r.press('K-masa');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-masa');
    const masaLines = pressLines(await sinceMark(mark));
    console.log(
      'VERIFY ' +
        JSON.stringify({
          case: 'SY1',
          state,
          repointLines: lines,
          masaLines,
          selected: r.selected(),
        }),
    );
    const idOf = (k: string) => (state[k] as { setting: { accountId: string } }).setting.accountId;
    expect([idOf('K-renota'), idOf('K-flux'), idOf('K-dev'), idOf('K-masa')]).toEqual([
      '83cd81',
      '6b36b5',
      '209fec',
      '0fcec1',
    ]);
    expect((state['K-masa'] as { nameMismatch: boolean }).nameMismatch).toBe(false);
    expect(r.selected()).toEqual([{ accountId: '0fcec1', runningSessions: 'keep' }]);
    expect(r.writes('K-codex')).toEqual([]);
    expect(r.writes('K-grok')).toEqual([]);
  });
});

describe('item 10: Orca says ask / restart: the inspector mark does not win', () => {
  for (const policy of ['ask', 'restart', 'none', 'keep'] as const) {
    for (const confirmed of [true, false]) {
      it(`P-${policy}-${confirmed ? 'marked' : 'unmarked'}`, async () => {
        const r = await rig({ accs: BASE, activeId: 'id-2', policy, confirmed });
        await r.appear('K1', { accountId: 'id-1', name: 'secret' });
        const mark = (await logs()).length;
        await r.press('K1');
        await vi.advanceTimersByTimeAsync(1_000);
        await r.press('K1');
        const lines = (await sinceMark(mark)).filter((l) => l.startsWith('press Quota'));
        const out = {
          case: `P-${policy}-${confirmed}`,
          methods: r.methods(),
          selected: r.selected(),
          lines,
        };
        console.log('VERIFY ' + JSON.stringify(out));
        const shouldSwitch = policy === 'keep' || (policy === 'none' && confirmed);
        expect(r.selected().length).toBe(shouldSwitch ? 1 : 0);
      });
    }
  }
});

describe("item 4/5 together: masa on today's list with what the real Orca says (the key is absent = policy null)", () => {
  for (const confirmed of [false, true]) {
    it(`RE4-${confirmed ? 'marked' : 'unmarked'}: masa, two presses, policy not published`, async () => {
      const r = await rig({ accs: REAL_ACCS, activeId: '6b36b5', policy: 'none', confirmed });
      for (const [id, s] of Object.entries(REAL_KEYS)) await r.appear(id, s);
      const mark = (await logs()).length;
      await r.press('K-masa');
      await vi.advanceTimersByTimeAsync(1_000);
      await r.press('K-masa');
      const lines = (await sinceMark(mark)).filter(
        (l) =>
          l.startsWith('press Quota key=K-masa') &&
          !/ -> /.test(l) &&
          l !== 'press Quota key=K-masa',
      );
      console.log(
        'VERIFY ' +
          JSON.stringify({
            case: `RE4-${confirmed}`,
            nameMismatch: r.key.view('K-masa').nameMismatch,
            methods: r.methods(),
            selected: r.selected(),
            lines,
          }),
      );
      expect(lines[0]).toContain('switch: armed');
      expect(r.selected()).toEqual(
        confirmed ? [{ accountId: '0fcec1', runningSessions: 'keep' }] : [],
      );
    });
  }
});

describe('M1 (0.3.15 again) and L4', () => {
  it("RE5: id 6b36b5 with an empty name on today's list (two flux rows): not「ずれ」, switches", async () => {
    const r = await rig({ accs: REAL_ACCS, activeId: '209fec', policy: 'keep' });
    await r.appear('K-x', { accountId: '6b36b5', name: '' });
    const v = r.key.view('K-x');
    const mark = (await logs()).length;
    await r.press('K-x');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-x');
    const out = {
      case: 'RE5',
      nameMismatch: v.nameMismatch,
      shownName: v.name,
      written: r.writes('K-x'),
      lines: pressLines(await sinceMark(mark)),
      selected: r.selected(),
    };
    console.log('VERIFY ' + JSON.stringify(out));
    expect(v.nameMismatch).toBe(false);
    expect(r.writes('K-x')).toEqual([]);
    expect(r.selected()).toEqual([{ accountId: '6b36b5', runningSessions: 'keep' }]);
  });

  it('L4: a fifth account is not read; a key on it whose name prefixes one of the first four is pointed (and stored) there', async () => {
    const r = await rig({
      accs: [
        { id: 'id-1', local: 'renota2021' },
        { id: 'id-2', local: 'flux' },
        { id: 'id-3', local: 'masa.stage1' },
        { id: 'id-4', local: 'dev' },
        { id: 'id-5', local: 'renota' },
      ],
      activeId: 'id-2',
      policy: 'keep',
    });
    await r.appear('K5', { accountId: 'id-5', name: 'renota' });
    const lines = (await logs()).filter((l) => l.startsWith('quota repoint'));
    console.log(
      'VERIFY ' +
        JSON.stringify({
          case: 'L4',
          written: r.writes('K5'),
          lines,
          setting: r.key.setting('K5').accountId,
        }),
    );
    // L4 (fixed): a list of five is cut to four, and nothing is pointed again on it.
    expect(r.writes('K5')).toEqual([]);
    expect(lines).toEqual([]);
    expect(r.key.setting('K5').accountId).toBe('id-5');
    // Two presses: no account to switch to is vouched for; nothing called.
    const mark = (await logs()).length;
    await r.press('K5');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K5');
    const after = pressLines(await sinceMark(mark));
    console.log(
      'VERIFY ' + JSON.stringify({ case: 'L4-press', lines: after, methods: r.methods() }),
    );
    expect(r.methods()).toEqual([]);
  });
});
describe("item 5 (fixed): the policy from Orca's settings file, when settings.get does not publish the key", () => {
  const FLUX_ORG = { organizationName: 'org-x' };
  const accs: Acc[] = [
    { id: '209fec', local: 'flux', flags: { ...FLUX_ORG, createdAt: 1_000 } },
    { id: '6b36b5', local: 'flux', flags: { ...FLUX_ORG, createdAt: 2_000 } },
    { id: '0fcec1', local: 'masa.stage1' },
    { id: '83cd81', local: 'renota2021' },
  ];
  /** masa on today's list, two presses, the key absent from settings.get: what the file allows. */
  const masa = async (
    file: 'keep' | 'ask' | 'restart' | 'broken' | undefined,
    confirmed = false,
  ) => {
    const r = await rig({ accs, activeId: '6b36b5', policy: 'none', file, confirmed });
    await r.appear('K-masa', { account: 2, accountId: '0fcec1', name: 'masa' });
    const mark = (await logs()).length;
    await r.press('K-masa');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-masa');
    const lines = (await sinceMark(mark)).filter(
      (l) => l.startsWith('press Quota key=K-masa') && l.includes('switch:'),
    );
    return { r, lines };
  };
  // What each file value allows, with and without the inspector's mark (switch = 1):
  //   keep → switch either way; ask / restart → refuse either way (the mark never wins);
  //   no file / broken → not known: refuse without the mark, switch with it (the rule of 0.3.15).
  const CASES = [
    ['keep', 'file', { unmarked: 1, marked: 1 }],
    ['ask', 'file', { unmarked: 0, marked: 0 }],
    ['restart', 'file', { unmarked: 0, marked: 0 }],
    [undefined, 'none', { unmarked: 0, marked: 1 }],
    ['broken', 'none', { unmarked: 0, marked: 1 }],
  ] as const;
  for (const [file, source, expected] of CASES) {
    for (const confirmed of [false, true]) {
      it(`file ${file ?? 'absent'}, ${confirmed ? 'with' : 'without'} the mark: two presses ${expected[confirmed ? 'marked' : 'unmarked'] ? 'switch' : 'refuse'}; one line with source=${source}`, async () => {
        const { r, lines } = await masa(file, confirmed);
        console.log(
          'VERIFY ' +
            JSON.stringify({
              case: `F-${file ?? 'none'}`,
              confirmed,
              fileReads: r.fileReader.mock.calls.length,
              selected: r.selected(),
              lines,
            }),
        );
        expect(r.fileReader).toHaveBeenCalledTimes(1); // read once per switch decision, after settings.get
        expect(r.methods().filter((m) => m !== 'settings.get')).toEqual(
          expected[confirmed ? 'marked' : 'unmarked'] ? ['accounts.selectClaude'] : [],
        );
        expect(lines.some((l) => l.includes(`source=${source}`))).toBe(true);
        // The log never carries the path or the file's name.
        expect(lines.join('\n')).not.toContain('/Users');
        expect(lines.join('\n')).not.toContain('profile-state');
        if (expected[confirmed ? 'marked' : 'unmarked'])
          expect(r.selected()).toEqual([{ accountId: '0fcec1', runningSessions: 'keep' }]);
        if (file === 'ask' || file === 'restart')
          expect(lines.some((l) => l.includes(`Orca ${file}s running sessions`))).toBe(true);
      });
    }
  }

  it('a published key wins over the file: settings.get says ask, the file says keep — refused, file not read', async () => {
    const r = await rig({ accs, activeId: '6b36b5', policy: 'ask', file: 'keep' });
    await r.appear('K-masa', { account: 2, accountId: '0fcec1', name: 'masa' });
    await r.press('K-masa');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-masa');
    expect(r.fileReader).not.toHaveBeenCalled();
    expect(r.selected()).toEqual([]);
    expect((await logs()).some((l) => l.includes('source=rpc'))).toBe(true);
  });
});

describe('item 7 (added): two rows of one account, on the plugin', () => {
  const FLUX_ORG = { organizationName: 'org-x' };
  const NOW: Acc[] = [
    { id: '209fec', local: 'flux', flags: { ...FLUX_ORG, createdAt: 1_000 } },
    { id: '6b36b5', local: 'flux', flags: { ...FLUX_ORG, createdAt: 2_000 } },
    { id: '0fcec1', local: 'masa.stage1' },
    { id: '83cd81', local: 'renota2021' },
  ];
  const LATER: Acc[] = [
    { id: '209fec', local: 'dev', flags: { ...FLUX_ORG, createdAt: 1_000 } },
    ...NOW.slice(1),
  ];
  const KEYS: Record<string, Record<string, unknown>> = {
    'K-flux': { account: 4, accountId: '83cd81', name: 'flux' },
    'K-dev': { account: 3, accountId: '6b36b5', name: 'dev' },
    'K-masa': { account: 2, accountId: '0fcec1', name: 'masa' },
    'K-renota': { account: 1, accountId: '09a84c', name: 'renota' },
  };
  const writeOf = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
    r
      .writes(id)
      .map((w) => ({ accountId: w['accountId'], account: w['account'], name: w['name'] }));
  const repointLines = async () => (await logs()).filter((l) => l.startsWith('quota repoint'));

  it('(a) the flux key (id 83cd81, name flux) is pointed at the fixed row of the two flux rows (209fec, the earlier one), whichever is active, and two presses switch to it', async () => {
    // The fixed order decides where it points, whoever is in use (verify-0316b #4).
    const r = await rig({ accs: NOW, activeId: '0fcec1', policy: 'keep' });
    for (const [id, s] of Object.entries(KEYS)) await r.appear(id, s);
    expect(writeOf(r, 'K-flux')).toEqual([{ accountId: '209fec', name: 'flux', account: 1 }]);
    expect((await repointLines()).filter((l) => l.includes('K-flux'))).toEqual([
      'quota repoint key=K-flux id=83cd81 -> 209fec (mismatch, duplicate)',
    ]);
    expect(r.key.view('K-flux').nameMismatch).toBe(false);
    expect(r.key.view('K-flux').name).toBe('flux');
    expect(r.key.view('K-flux').active).toBe(false);
    const mark = (await logs()).length;
    await r.press('K-flux');
    await vi.advanceTimersByTimeAsync(1_000);
    await r.press('K-flux');
    const lines = pressLines(await sinceMark(mark));
    console.log('VERIFY ' + JSON.stringify({ case: 'DUP-a', lines, selected: r.selected() }));
    expect(lines[0]).toContain('switch: armed');
    expect(r.selected()).toEqual([{ accountId: '209fec', runningSessions: 'keep' }]);
    // renota is pointed as before; masa stays; the dev key (id 6b36b5, name dev) is「ずれ」: no dev today.
    expect(writeOf(r, 'K-renota')).toEqual([{ accountId: '83cd81', name: 'renota', account: 4 }]);
    expect(writeOf(r, 'K-masa')).toEqual([]);
    expect(writeOf(r, 'K-dev')).toEqual([]);
    expect(r.key.view('K-dev').nameMismatch).toBe(true);
    // The e-mail and the organization never reach the log.
    expect((await logs()).join('\n')).not.toMatch(/x\.invalid|org-x/);
  });

  it('(b) after 209fec became dev: the flux key (as (a) left it, on 209fec, name flux) is pointed at the remaining flux row 6b36b5; dev (still on 6b36b5) → 209fec; masa not touched; all four decided', async () => {
    const r = await rig({ accs: LATER, activeId: '209fec', policy: 'keep' });
    // The ids as (a) left them: flux already on 6b36b5; dev still on 6b36b5 with the name dev.
    for (const [id, s] of Object.entries({
      ...KEYS,
      'K-flux': { account: 1, accountId: '209fec', name: 'flux' },
    }))
      await r.appear(id, s);
    expect(writeOf(r, 'K-flux')).toEqual([{ accountId: '6b36b5', name: 'flux', account: 2 }]);
    expect(writeOf(r, 'K-dev')).toEqual([{ accountId: '209fec', name: 'dev', account: 1 }]);
    expect(writeOf(r, 'K-renota')).toEqual([{ accountId: '83cd81', name: 'renota', account: 4 }]);
    expect(writeOf(r, 'K-masa')).toEqual([]);
    expect(r.key.view('K-flux').nameMismatch).toBe(false);
    expect(r.key.view('K-dev').nameMismatch).toBe(false);
    expect((await repointLines()).filter((l) => l.includes('K-dev'))).toEqual([
      'quota repoint key=K-dev id=6b36b5 -> 209fec (mismatch, exact)',
    ]);
    // (c) a key still on the other row of one account is not moved: 6b36b5 with the name flux, on NOW.
    const same = await rig({ accs: NOW, activeId: '6b36b5', policy: 'keep' });
    await same.appear('K-x', { account: 2, accountId: '6b36b5', name: 'flux' });
    expect(same.writes('K-x')).toEqual([]);
    expect(same.key.view('K-x').nameMismatch).toBe(false);
  });

  it('(d) pointed once: the same list read again (a fresh read past the pace, and a re-delivered setting) points nothing again', async () => {
    const r = await rig({ accs: NOW, activeId: '6b36b5', policy: 'keep' });
    await r.appear('K-flux', KEYS['K-flux']!);
    expect(r.writes('K-flux')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000);
    await r.press('K-flux'); // due: a fresh read of the same list
    expect(r.writes('K-flux')).toHaveLength(1);
    await r.deliver('K-flux', { account: 2, accountId: '6b36b5', name: 'flux' });
    await vi.advanceTimersByTimeAsync(120_000);
    await r.press('K-flux');
    expect(r.writes('K-flux')).toHaveLength(1);
    expect((await repointLines()).filter((l) => l.includes('K-flux'))).toHaveLength(1);
  });
});
