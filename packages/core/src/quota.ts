/**
 * Claude account quota for the "Claude の残り" keys, read from `orca account list --json`.
 *
 * Only numbers and times leave this module: no e-mail address, token, key or account id is kept,
 * logged or drawn. An account is known by its position (1..4) in Orca's account list.
 */
import type { ClaudeExpression } from './claude-character.ts';

/** Below this remaining share a window counts as warning (注意); below WARN/4... see `QUOTA_LEVELS`. */
export const QUOTA_LEVELS = { warn: 20, critical: 5 } as const;
/** One read of all accounts serves every key; reads are at least this far apart. */
export const QUOTA_INTERVAL_MS = 120_000;
/** A last-good value older than this is still shown, with the stale mark (it never expires). */
export const QUOTA_TZ = 'Asia/Tokyo';

export type QuotaLevel = 'normal' | 'warning' | 'critical' | 'unknown';

export interface QuotaWindow {
  /** Remaining share in percent (100 - usedPercent), rounded to an integer. */
  remaining: number;
  /** Reset time, epoch ms (null when Orca has none: the window has not started). */
  resetsAt: number | null;
}

export interface QuotaAccount {
  /** Position in Orca's account list, 1..4. */
  index: number;
  active: boolean;
  /** Orca's read of this account: 'ok', or 'error' (waiting: rate limited, retried at `retryAt`). */
  status: 'ok' | 'error' | 'missing';
  retryAt: number | null;
  session: QuotaWindow | null;
  weekly: QuotaWindow | null;
  fable: QuotaWindow | null;
  /** When Orca last updated this account's numbers (epoch ms). */
  updatedAt: number | null;
}

export interface QuotaRead {
  accounts: QuotaAccount[];
  /** When this read was taken (epoch ms). */
  at: number;
}

/** What a key shows: one account, with the age of the numbers when they are not fresh. */
export interface QuotaView {
  index: number;
  /** Short name: the configured one, else `A` + index. Never an e-mail address (see `quotaName`). */
  name: string;
  active: boolean;
  /** Tone of the key's ground from the worst known window (stale or none = unknown). */
  level: QuotaLevel;
  session: QuotaWindow | null;
  weekly: QuotaWindow | null;
  fable: QuotaWindow | null;
  /** Values are the last good ones: the latest read failed. Shown with a clock and the time they were read. */
  stale: boolean;
  /** Orca is waiting (rate limited) for this account: a clock and the retry time are shown. */
  waiting: boolean;
  /** Time of the last good read (stale) or of the coming retry (waiting), formatted; else the next reset. */
  /** The date line: the next reset of the shown window, the clock of the last good read (stale), the retry clock (waiting), or nothing. */
  footer: { kind: 'reset' | 'last' | 'retry' | 'none'; text: string; letter?: string };
  expression: ClaudeExpression;
}

/** Short name for a key: a configured name (e-mail-like names are refused), else `A` + index. */
export function quotaName(index: number, configured?: string | null): string {
  const c = (configured ?? '').trim();
  // An e-mail address never reaches a key, whatever the setting says.
  if (c && !/[@\s]/.test(c) && !/^[0-9a-f]{8,}$/i.test(c) && c.length <= 6) return c;
  return `A${index}`;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One window: `{usedPercent, resetsAt}` or null; a used share outside 0..100 reads as unknown. */
function window(w: unknown): QuotaWindow | null {
  if (!w || typeof w !== 'object') return null;
  const o = w as Record<string, unknown>;
  const used = num(o['usedPercent']);
  if (used === null || used < 0 || used > 100) return null;
  const resets = num(o['resetsAt']);
  return {
    remaining: Math.round(100 - used),
    resetsAt: resets !== null && resets > 0 ? resets : null,
  };
}

/** Orca's quota record of one account (the active one, or an entry of `inactiveClaudeAccounts`). */
function account(
  r: unknown,
): Pick<QuotaAccount, 'status' | 'retryAt' | 'session' | 'weekly' | 'fable' | 'updatedAt'> {
  if (!r || typeof r !== 'object')
    return {
      status: 'missing',
      retryAt: null,
      session: null,
      weekly: null,
      fable: null,
      updatedAt: null,
    };
  const o = r as Record<string, unknown>;
  const meta = (o['usageMetadata'] ?? {}) as Record<string, unknown>;
  return {
    status: o['status'] === 'error' ? 'error' : o['status'] === 'ok' ? 'ok' : 'missing',
    retryAt: num(meta['retryAtMs']),
    // Only a record that read ok carries values; an error or a missing record carries none.
    session: o['status'] === 'ok' ? window(o['session']) : null,
    weekly: o['status'] === 'ok' ? window(o['weekly']) : null,
    fable: o['status'] === 'ok' ? window(o['fableWeekly']) : null,
    updatedAt: num(o['updatedAt']),
  };
}

/**
 * Parses the stdout of `orca account list --json`. Accounts are numbered as Orca lists them (1..4);
 * the quota of the active one comes from `rateLimits.claude`, the others from
 * `rateLimits.inactiveClaudeAccounts[]` by account id. Ids, e-mails and every other field are dropped.
 * Null when the output is not what we expect (then the caller keeps its last good read).
 */
export function parseAccountList(json: string, now = Date.now()): QuotaRead | null {
  let root: unknown;
  try {
    root = JSON.parse(json);
  } catch {
    return null;
  }
  const r = (root as { result?: unknown } | null)?.result;
  if (!r || typeof r !== 'object') return null;
  const result = r as Record<string, unknown>;
  const claude = result['claude'];
  if (!claude || typeof claude !== 'object') return null;
  const c = claude as Record<string, unknown>;
  const list = c['accounts'];
  if (!Array.isArray(list)) return null;
  const limits = (result['rateLimits'] ?? {}) as Record<string, unknown>;
  const inactive = Array.isArray(limits['inactiveClaudeAccounts'])
    ? limits['inactiveClaudeAccounts']
    : [];
  const byId = new Map<string, unknown>();
  for (const e of inactive) {
    const id = (e as { accountId?: unknown } | null)?.accountId;
    if (typeof id === 'string') byId.set(id, (e as { rateLimits?: unknown }).rateLimits);
  }
  const activeId = typeof c['activeAccountId'] === 'string' ? c['activeAccountId'] : null;
  const accounts: QuotaAccount[] = [];
  list.slice(0, 4).forEach((a, i) => {
    const id = (a as { id?: unknown } | null)?.id;
    const isActive = typeof id === 'string' && id === activeId;
    const rec = isActive ? limits['claude'] : typeof id === 'string' ? byId.get(id) : undefined;
    accounts.push({ index: i + 1, active: isActive, ...account(rec) });
  });
  return { accounts, at: now };
}

/** Level of one remaining share: thresholds are constants (`QUOTA_LEVELS`). */
export function quotaLevel(v: number | null | undefined): QuotaLevel {
  if (v === null || v === undefined) return 'unknown';
  if (v < QUOTA_LEVELS.critical) return 'critical';
  if (v < QUOTA_LEVELS.warn) return 'warning';
  return 'normal';
}

const pad = (n: number) => String(n).padStart(2, '0');

const jst = (o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: QUOTA_TZ, ...o });

/** `M/D` in JST. */
const jstDay = (t: Date) => jst({ year: 'numeric', month: 'numeric', day: 'numeric' }).format(t);

/** `HH:mm` in JST (never `24:00`). */
export function formatClock(epochMs: number): string {
  const f = jst({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(
    new Date(epochMs),
  );
  const get = (type: string) => f.find((p) => p.type === type)?.value ?? '';
  return `${pad(Number(get('hour')))}:${get('minute')}`;
}

/**
 * A date on the key (the rule of the page-1 layout, "更新日の決まり"): the clock when the moment is today
 * in Japan (e.g. `05:00`), the date only from tomorrow on (e.g. `12/4`). Null for nothing.
 */
export function formatReset(epochMs: number | null | undefined, now = Date.now()): string | null {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) return null;
  const t = new Date(epochMs);
  if (jstDay(t) === jstDay(new Date(now))) return formatClock(epochMs);
  return jst({ month: 'numeric', day: 'numeric' }).format(t).replace(',', '');
}

/** The letter of the window the key shows: the lower (earlier to run out) of W and F; `—` when neither is known. */
export function quotaPick(
  w: QuotaWindow | null,
  f: QuotaWindow | null,
): { letter: string; window: QuotaWindow | null } {
  if (w === null && f === null) return { letter: '—', window: null };
  if (w === null) return { letter: 'F', window: f };
  if (f === null) return { letter: 'W', window: w };
  return w.remaining <= f.remaining ? { letter: 'W', window: w } : { letter: 'F', window: f };
}

/** The earliest reset of the known windows, with the letter of its window; null when none. */
export function nextReset(
  a: Pick<QuotaAccount, 'session' | 'weekly' | 'fable'>,
  now = Date.now(),
): { letter: string; text: string } | null {
  // The shown windows only: S is not on the key (案 3), so its reset does not either.
  const rows: [string, QuotaWindow | null][] = [
    ['W', a.weekly],
    ['F', a.fable],
  ];
  let best: { letter: string; at: number } | null = null;
  for (const [letter, w] of rows)
    if (
      w?.resetsAt !== null &&
      w?.resetsAt !== undefined &&
      (best === null || w.resetsAt < best.at)
    )
      best = { letter, at: w.resetsAt };
  const text = best ? formatReset(best.at, now) : null;
  return best && text ? { letter: best.letter, text } : null;
}

/** Expression from the sheet: sleepy when error or no value, surprised under the warning share, else neutral. */
export function quotaExpression(o: {
  waiting: boolean;
  level: QuotaLevel;
  known: boolean;
}): ClaudeExpression {
  if (o.waiting || !o.known) return 'sleepy';
  if (o.level === 'warning' || o.level === 'critical') return 'surprised';
  return 'neutral';
}

/** Builds what one key shows. `last` is the last good read (null: never read), `fresh` the latest one. */
export function quotaView(
  index: number,
  o: { last: QuotaRead | null; fresh: QuotaRead | null; name?: string | null; now?: number },
): QuotaView {
  const now = o.now ?? Date.now();
  const last = o.last?.accounts.find((a) => a.index === index) ?? null;
  const fresh = o.fresh?.accounts.find((a) => a.index === index) ?? null;
  // Values: the fresh account when it read ok, else the last good ones (stale).
  const freshOk = fresh !== null && fresh.status === 'ok';
  const a = freshOk ? fresh : last;
  const stale = !freshOk && a !== null && a !== fresh;
  const waiting = fresh !== null && fresh.status === 'error';
  // The ground colour follows the values the key shows (W and F); S is read but not shown.
  const ws = a ? [a.weekly, a.fable] : [null, null];
  const known = ws.some((w) => w !== null);
  const pick = a ? quotaPick(a.weekly, a.fable) : { letter: '—', window: null };
  const level = stale || !known || !pick.window ? 'unknown' : quotaLevel(pick.window.remaining);
  const reset = a ? nextReset(a, now) : null;
  const footer =
    waiting && fresh?.retryAt
      ? { kind: 'retry' as const, text: formatReset(fresh.retryAt, now) ?? '' }
      : stale && o.last
        ? { kind: 'last' as const, text: formatReset(o.last.at, now) ?? '' }
        : reset
          ? { kind: 'reset' as const, text: reset.text, letter: reset.letter }
          : { kind: 'none' as const, text: '' };
  return {
    index,
    name: quotaName(index, o.name),
    active: (fresh ?? last)?.active ?? false,
    level,
    session: a?.session ?? null,
    weekly: a?.weekly ?? null,
    fable: a?.fable ?? null,
    stale,
    waiting,
    footer,
    expression: quotaExpression({ waiting, level, known: known && !stale }),
  };
}

export type QuotaFetcher = () => Promise<QuotaRead | null>;

/**
 * One read for all keys: `read()` shares the fetch in flight and reads at most once per
 * `intervalMs`. A failed read keeps the last good one (marked stale by `quotaView`); null when
 * there never was one.
 */
export class QuotaCache {
  private last: QuotaRead | null = null;
  private fresh: QuotaRead | null = null;
  private lastAt = 0;
  private failed = false;
  private flight: Promise<void> | null = null;
  private readonly fetch: QuotaFetcher;
  private readonly intervalMs: number;
  private readonly now: () => number;
  /** Called with a short reason (never a value) when a read fails. */
  diag?: (message: string) => void;

  constructor(fetch: QuotaFetcher, o: { intervalMs?: number; now?: () => number } = {}) {
    this.fetch = fetch;
    this.intervalMs = o.intervalMs ?? QUOTA_INTERVAL_MS;
    this.now = o.now ?? Date.now;
  }

  /** True when a read is due (no read yet, or the interval passed and the last one did not fail). */
  private due(): boolean {
    const age = this.now() - this.lastAt;
    // After a failure, retry at the same pace rather than on every repaint.
    return this.lastAt === 0 || age >= this.intervalMs;
  }

  private async run(): Promise<void> {
    this.lastAt = this.now();
    try {
      const r = await this.fetch();
      if (r === null) throw new Error('unreadable');
      this.last = r;
      this.fresh = r;
      this.failed = false;
    } catch {
      this.failed = true;
      this.fresh = null;
      this.diag?.('claude quota: read failed, keeping the last good values');
    }
  }

  /** Resolves when a due read is done; reads nothing when one is not due. Keys that ask while a read is in flight wait for that same read. */
  async refresh(): Promise<void> {
    if (this.flight) return this.flight;
    if (!this.due()) return;
    this.flight = this.run().finally(() => (this.flight = null));
    return this.flight;
  }

  /** What the keys show now: the latest read and the last good one. */
  views(names: (string | null | undefined)[], now = this.now()): QuotaView[] {
    return names.map((name, i) =>
      quotaView(i + 1, { last: this.last, fresh: this.fresh, name, now }),
    );
  }

  /** True while the latest read failed and the last good values are shown. */
  get degraded(): boolean {
    return this.failed;
  }
}
