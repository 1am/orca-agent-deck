/**
 * AI usage quota for the "AI の残り" keys, read from `orca account list --json`.
 *
 * Only numbers and times leave this module: no e-mail address, token, key or account id is kept,
 * logged or drawn. A Claude account is known by its id when a key has one, otherwise by its
 * position in Orca's list. Every account in that list is kept. Codex and Grok are provider-wide reads.
 */
import { createHash } from 'node:crypto';
import type { ClaudeExpression } from './claude-character.ts';

/** Below this remaining share a window counts as warning (注意); below WARN/4... see `QUOTA_LEVELS`. */
export const QUOTA_LEVELS = { warn: 20, critical: 5 } as const;
/** One read of all accounts serves every key; reads are at least this far apart. */
export const QUOTA_INTERVAL_MS = 120_000;
/** A last-good value older than this is still shown, with the stale mark (it never expires). */
export const QUOTA_TZ = 'Asia/Tokyo';

export type QuotaLevel = 'normal' | 'warning' | 'critical' | 'unknown';
/** The AI a quota key shows. Claude keeps the per-account keys; Codex and Grok are provider-wide. */
export type QuotaProvider = 'claude' | 'codex' | 'grok';
/** Providers with one provider-wide read (rather than Claude's account list). */
export type QuotaProviderKey = Exclude<QuotaProvider, 'claude'>;
/** What kind of failure the provider reported, without keeping its message. */
export type QuotaProviderError = 'signin' | 'other';
/** What kind of Claude usage read failure Orca reported, without keeping its message. */
export type QuotaAccountError = 'rateLimited' | 'other';

/** An ok usage record older than this is shown as old rather than fresh. */
export const QUOTA_VALUE_STALE_MS = 15 * 60_000;

export const QUOTA_PROVIDER_LABEL: Record<QuotaProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok',
};

export interface QuotaWindow {
  /** Remaining share in percent (100 - usedPercent), rounded to an integer. */
  remaining: number;
  /** Reset time, epoch ms (null when Orca has none: the window has not started). */
  resetsAt: number | null;
}

export interface QuotaAccount {
  /** Stable position for legacy number-only keys: createdAt order, 1..4 (never Orca's updatedAt order). */
  index: number;
  /** Orca's stable account id. It stays inside the local settings/PI path and is never drawn on a key. */
  id: string | null;
  /** When the account was added (epoch ms); missing values sort after dated accounts. */
  createdAt: number | null;
  active: boolean;
  /** Default display name: only the part before @ of the account's e-mail address (never the address itself). */
  defaultName?: string | null;
  /**
   * A fingerprint (sha256) of the account's whole e-mail address and organization (id, else name)
   * together: two rows with the same fingerprint are the same account (0.3.16,
   * `matchAccountForName`, for a list that shows one account twice). Null when either is missing.
   * The address and the name themselves never leave `parseAccountList`; the fingerprint cannot be
   * turned back into them.
   */
  same?: string | null;
  /** Orca's read of this account: 'ok', or 'error' (waiting: rate limited, retried at `retryAt`). */
  status: 'ok' | 'error' | 'missing';
  retryAt: number | null;
  /** Error kind only; Orca's error message itself is dropped. */
  errorKind?: QuotaAccountError | null;
  session: QuotaWindow | null;
  weekly: QuotaWindow | null;
  fable: QuotaWindow | null;
  /** When Orca last updated this account's numbers (epoch ms). */
  updatedAt: number | null;
  /** Orca says this account's folder holds no login yet: it cannot be selected (0.3.15). Optional so older fixtures stay valid. */
  needsSignIn?: boolean;
  /** Orca says this account's folder holds another login than the saved one: it cannot be selected (0.3.15). */
  identityMismatch?: boolean;
}

/** Orca's provider-wide quota record (Codex or Grok), reduced to numbers, times and an error kind. */
export interface ProviderQuota {
  status: 'ok' | 'error' | 'missing';
  retryAt: number | null;
  session: QuotaWindow | null;
  weekly: QuotaWindow | null;
  monthly: QuotaWindow | null;
  updatedAt: number | null;
  /** `signin` when the provider says its sign-in expired; the message itself is dropped. */
  errorKind: QuotaProviderError | null;
}

export interface QuotaRead {
  accounts: QuotaAccount[];
  /** Provider-wide reads. Optional so fixtures written for 0.3.4 remain valid Claude-only reads. */
  providers?: Partial<Record<QuotaProviderKey, ProviderQuota>>;
  /** When this read was taken (epoch ms). */
  at: number;
  /**
   * Orca listed more Claude accounts than the four a deck shows (0.3.16): the list here is the
   * first four only, so a key whose id is one of the others only looks missing. Nothing is pointed
   * again on such a list (`repointQuotaAccount` answers null); the keys show as before.
   */
  truncated?: boolean;
}

/** What a key shows: one account, with the age of the numbers when they are not fresh. */
export interface QuotaView {
  index: number;
  /** The AI shown. Undefined means Claude, so callers and fixtures written for 0.3.4 are unchanged. */
  provider?: QuotaProvider;
  /** Short name: the configured one, else `A` + index. Never an e-mail address (see `quotaName`). */
  name: string;
  active: boolean;
  /** Tone of the key's ground from the worst known window (stale or none = unknown). */
  level: QuotaLevel;
  session: QuotaWindow | null;
  weekly: QuotaWindow | null;
  fable: QuotaWindow | null;
  /** Provider-wide monthly window when Orca reports one (Codex/Grok only). */
  monthly?: QuotaWindow | null;
  /** A provider sign-in failure that replaces the number; other failures use the stale/waiting rules. */
  providerError?: QuotaProviderError | null;
  /** The configured account id is no longer in Orca's list. */
  accountMissing?: boolean;
  /**
   * The id is not in Orca's list but exactly one account has the key's saved name (0.3.15): that
   * account's numbers are shown. Display only: the press never switches a key matched by name.
   */
  matchedByName?: boolean;
  /** The configured short name differs from the account's current local-part name. */
  nameMismatch?: boolean;
  /** Orca says the account needs a sign-in (0.3.15): shown in the inspector, never switched to. */
  needsSignIn?: boolean;
  /** Orca says the account's folder holds another login than the saved one (0.3.15). */
  identityMismatch?: boolean;
  /** Values are the last good ones: the latest read failed. Shown with a clock and the time they were read. */
  stale: boolean;
  /** Orca is waiting (rate limited) for this account: a clock and the retry time are shown. */
  waiting: boolean;
  /** The date line: the next reset of the shown window, the clock of the last good read (stale), the retry clock (waiting), or nothing. */
  footer: { kind: 'reset' | 'last' | 'retry' | 'none'; text: string; letter?: string };
  /** Error kind of the current account read, when it is an error. */
  errorKind?: QuotaAccountError | null;
  expression: ClaudeExpression;
}

/**
 * Short name for a key: a configured name (e-mail-like names are refused), else the part of the
 * account's e-mail address before @ when Orca gave one, else `A` + index. The fallback is already
 * only the local part when it reaches this module; even so, anything with whitespace or @ is refused.
 */
export function quotaName(
  index: number,
  configured?: string | null,
  fallback?: string | null,
): string {
  const c = (configured ?? '').trim();
  // An e-mail address never reaches a key, whatever the setting says.
  if (c && !/[@\s]/.test(c) && !/^[0-9a-f]{8,}$/i.test(c) && c.length <= 6) return c;
  const f = (fallback ?? '').trim();
  if (f && !/[@\s]/.test(f)) return f;
  return `A${index}`;
}

/** The footer of a key whose account id is not in Orca's list (0.3.15): it says why there is no number. */
export const QUOTA_ACCOUNT_MISSING = 'アカウント不在';

/**
 * The one account whose local-part name is exactly the key's saved name (null when the name is empty,
 * or when no account or more than one has it). Only for a key whose id is not in Orca's list.
 */
export function matchAccountByName(
  read: QuotaRead | null,
  name?: string | null,
): QuotaAccount | null {
  const wanted = (name ?? '').trim();
  if (!read || !wanted) return null;
  const matches = read.accounts.filter((a) => a.defaultName === wanted && a.id !== null);
  return matches.length === 1 ? matches[0]! : null;
}

/** How many characters of a name the inspector takes (0.3.16): a saved name this short may be a prefix. */
export const QUOTA_NAME_MAX = 6;

/**
 * Whether a key's saved name fits an account's local part (0.3.16): the whole of it, or — when the
 * name is as short as the inspector takes (6 characters or fewer) — its beginning. Case matters.
 */
export function nameFitsLocalPart(name: string, localPart: string | null | undefined): boolean {
  if (localPart == null || name === '') return false;
  return name === localPart || (name.length <= QUOTA_NAME_MAX && localPart.startsWith(name));
}

/**
 * The account a key's saved name points to (0.3.16): (i) exactly one account whose local part is
 * that name; else (ii) when the name is 6 characters or fewer, exactly one whose local part begins
 * with it. 0 or 2+ matches, an empty name, a row without an id: null. `how` says which rule found it.
 * (iii) When either match finds two or more rows and they all are the
 * same account — the same whole e-mail address (local part and domain, neither empty) and the same
 * organization (its id, else its whole name; nothing cut), none of them missing — they count as
 * one: the row that comes first in a fixed order (the earliest `createdAt`, else the smaller id),
 * whichever is active, so nothing is pointed again when the active row changes. One e-mail or
 * organization that differs, is missing or unreadable, and the name names no account: nothing is
 * guessed. A truncated list cannot establish that all prefix matches belong to one account.
 * `how` is then `duplicate`.
 */
export function matchAccountForName(
  read: QuotaRead | null,
  name?: string | null,
): { account: QuotaAccount; how: 'exact' | 'prefix' | 'duplicate' } | null {
  const wanted = (name ?? '').trim();
  if (!read || !wanted) return null;
  const exact = matchAccountByName(read, wanted);
  if (exact) return { account: exact, how: 'exact' };
  const one = sameAccountOne(
    read.accounts.filter((a) => a.id !== null && a.defaultName === wanted),
  );
  if (one) return { account: one, how: 'duplicate' };
  if (wanted.length > QUOTA_NAME_MAX) return null;
  const prefixed = read.accounts.filter(
    (a) => a.id !== null && a.defaultName?.startsWith(wanted) === true,
  );
  if (prefixed.length === 1) return { account: prefixed[0]!, how: 'prefix' };
  const duplicate = read.truncated ? null : sameAccountOne(prefixed);
  return duplicate ? { account: duplicate, how: 'duplicate' } : null;
}

/** Whether two rows are the same account: the same whole e-mail address and organization (by fingerprint). */
function sameAccount(a: QuotaAccount, b: QuotaAccount): boolean {
  return !!a.same && a.same === b.same;
}

/**
 * Of two or more rows that all are the same account (`sameAccount`), the one to show: the one first
 * in a fixed order — the earliest `createdAt` (a row without one counts as later), the smaller id
 * when equal — not the active row, so a later change of the active account points nothing again.
 * None when the rows are not all one account.
 */
function sameAccountOne(rows: QuotaAccount[]): QuotaAccount | null {
  if (rows.length < 2) return null;
  const first = rows[0]!;
  if (!rows.every((r) => sameAccount(first, r))) return null;
  const createdAt = (r: QuotaAccount) => r.createdAt ?? Number.MAX_SAFE_INTEGER;
  return [...rows].sort((a, b) => createdAt(a) - createdAt(b) || (a.id! < b.id! ? -1 : 1))[0]!;
}

/**
 * Whether a key's saved name points at another account than `account` (0.3.16): the name is not
 * empty and the account has a local part, and the name does not fit that account. The name fits it
 * when it is the account's whole local part (as 0.3.15 compared the strings) and every row with
 * that local part is the same account as this one — the same whole e-mail address, domain
 * included, and organization (verify-0316 M1, narrowed by verify-0316b #2/#5: a key whose id
 * names a row that has the local part but not the address of the others is「ずれ」, as before the
 * M1 fix) — or when it is the account `matchAccountForName` names (by its beginning, or as the
 * one row of a duplicated account). Otherwise it points elsewhere. A row without an e-mail
 * address cannot be vouched for by any name: it points elsewhere too (verify-0316b #5).
 */
function namePointsElsewhere(read: QuotaRead | null, name: string, account: QuotaAccount): boolean {
  if (name === '' || read === null) return false;
  if (account.defaultName === null) return true;
  if (
    account.defaultName === name &&
    read.accounts
      .filter((a) => a.defaultName === name)
      .every((a) => a.id === account.id || sameAccount(a, account))
  )
    return false;
  const m = matchAccountForName(read, name);
  return (
    m === null ||
    (m.account.id !== account.id && !(m.how === 'duplicate' && sameAccount(m.account, account)))
  );
}

/**
 * Where a Claude key's saved id is pointed again (0.3.16), from a fresh successful list only: to the
 * account its saved name points to (`matchAccountForName`) when the saved id is not in the list
 * (`missing`) or names another account than the saved name fits (`mismatch`). Null when nothing is to
 * change: no id yet (a number-only key is the legacy migration's), no name, no single account by
 * that name, the saved id already is that account's (also when it is one row of a duplicated
 * account the name names, `duplicate`), or the saved id's row has no e-mail address (then the
 * name cannot be checked: the key is not moved, its press says「ずれ」).
 */
export function repointQuotaAccount(
  read: QuotaRead | null,
  o: { accountId: string | null; name?: string | null },
): {
  accountId: string;
  account: number;
  reason: 'missing' | 'mismatch';
  how: 'exact' | 'prefix' | 'duplicate';
} | null {
  // A read that did not include the whole list is not used to point a key again: an id that was
  // left out only looks missing, and a short name may match one of the rows that did arrive.
  if (read?.truncated) return null;
  const m = o.accountId === null ? null : matchAccountForName(read, o.name);
  if (!m || m.account.id === null) return null;
  const current =
    o.accountId === null ? null : (read?.accounts.find((a) => a.id === o.accountId) ?? null);
  // The id's row without an e-mail address (verify-0316b #5): nothing tells it from the account
  // the name names, so nothing is pointed — the key stays and its press says「ずれ」.
  if (current !== null && current.defaultName == null) return null;
  if (current === null)
    return { accountId: m.account.id, account: m.account.index, reason: 'missing', how: m.how };
  if (!namePointsElsewhere(read, (o.name ?? '').trim(), current)) return null;
  return { accountId: m.account.id, account: m.account.index, reason: 'mismatch', how: m.how };
}

/**
 * The fingerprint two rows of one account share (verify-0316b #3), or null when anything is missing
 * or unreadable: the whole e-mail address — a local part and a domain, neither empty, no
 * whitespace — and the organization: its id (`organizationUuid`) when Orca gives one, else its
 * whole name; nothing is cut or trimmed to size. Only the hash is kept, so no address and no
 * organization survives in a parsed list.
 */
function sameFingerprint(mail: unknown, org: unknown, orgId?: unknown): string | null {
  const text = (v: unknown) => {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    return t ? t : null;
  };
  const address = text(mail);
  const m = address !== null && /^[^@\s]+@[^@\s]+$/.test(address) ? address : null;
  const o =
    orgId === undefined || orgId === null
      ? text(org)
      : typeof orgId === 'string' && orgId.trim()
        ? orgId.trim()
        : null;
  if (m === null || o === null) return null;
  return createHash('sha256').update(`${m}\n${o}`).digest('hex');
}

/** Only the local part of an e-mail address, bounded so no whole address can survive this module. */
function emailLocalPart(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const local = value.split('@', 1)[0]?.trim() ?? '';
  if (!local || /[@\s]/.test(local)) return null;
  return local.slice(0, 32);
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

/** Classify a Claude usage failure without keeping Orca's error text. */
function accountErrorKind(error: unknown, meta: Record<string, unknown>): QuotaAccountError {
  const kind = typeof meta['failureKind'] === 'string' ? meta['failureKind'] : '';
  const text = `${kind} ${typeof error === 'string' ? error : ''}`;
  return /rate[-_ ]?limit|429/i.test(text) ? 'rateLimited' : 'other';
}

/** Orca's quota record of one account (the active one, or an entry of `inactiveClaudeAccounts`). */
function account(
  r: unknown,
): Pick<
  QuotaAccount,
  'status' | 'retryAt' | 'errorKind' | 'session' | 'weekly' | 'fable' | 'updatedAt'
> {
  if (!r || typeof r !== 'object')
    return {
      status: 'missing',
      retryAt: null,
      errorKind: null,
      session: null,
      weekly: null,
      fable: null,
      updatedAt: null,
    };
  const o = r as Record<string, unknown>;
  const meta = (o['usageMetadata'] ?? {}) as Record<string, unknown>;
  return {
    status: o['status'] === 'error' ? 'error' : o['status'] === 'ok' ? 'ok' : 'missing',
    // When Orca retries a failed read (0.3.15): the key's clock is this time, not the failure's.
    retryAt: num(meta['retryAtMs']),
    errorKind: o['status'] === 'error' ? accountErrorKind(o['error'], meta) : null,
    // Error records carry the last windows Orca knows; show them as old values rather than nothing.
    session: window(o['session']),
    weekly: window(o['weekly']),
    fable: window(o['fableWeekly']),
    updatedAt: num(o['updatedAt']),
  };
}

/** Classify a provider error without keeping its text (auth messages can name the sign-in route). */
function providerErrorKind(error: unknown): QuotaProviderError {
  const text = typeof error === 'string' ? error : '';
  return /sign[- ]?in|log[- ]?in|auth|expired|unauthori[sz]ed|401/i.test(text) ? 'signin' : 'other';
}

/** Orca's provider-wide record of Codex or Grok. Values are kept only when the read is ok. */
function provider(r: unknown): ProviderQuota {
  if (!r || typeof r !== 'object')
    return {
      status: 'missing',
      retryAt: null,
      session: null,
      weekly: null,
      monthly: null,
      updatedAt: null,
      errorKind: null,
    };
  const o = r as Record<string, unknown>;
  const meta = (o['usageMetadata'] ?? {}) as Record<string, unknown>;
  const status = o['status'] === 'error' ? 'error' : o['status'] === 'ok' ? 'ok' : 'missing';
  return {
    status,
    retryAt: num(meta['retryAtMs']),
    session: status === 'ok' ? window(o['session']) : null,
    weekly: status === 'ok' ? window(o['weekly']) : null,
    monthly: status === 'ok' ? window(o['monthly']) : null,
    updatedAt: num(o['updatedAt']),
    errorKind: status === 'error' ? providerErrorKind(o['error']) : null,
  };
}

/**
 * Parses the stdout of `orca account list --json`. Legacy key numbers are Orca's current list order (the 0.3.4 meaning);
 * the quota of the active one comes from `rateLimits.claude`, the others from
 * `rateLimits.inactiveClaudeAccounts[]` by account id. Codex and Grok come from the provider-wide
 * `rateLimits.codex` and `rateLimits.grok`. Ids, e-mails, error text and every other field are dropped.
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
  // Keep Orca's current list order here: it is the 0.3.4 meaning of legacy number-only keys.
  // The fixed order shown in the PI is derived from createdAt when the choices are built.
  // Every account is kept. Cutting the list at four dropped whichever account Orca listed fifth,
  // so a key for that account could not show its numbers (0.3.18).
  list.forEach((a, i) => {
    const id = (a as { id?: unknown } | null)?.id;
    const isActive = typeof id === 'string' && id === activeId;
    const rec = isActive ? limits['claude'] : typeof id === 'string' ? byId.get(id) : undefined;
    accounts.push({
      index: i + 1,
      id: typeof id === 'string' ? id : null,
      createdAt: num((a as { createdAt?: unknown } | null)?.createdAt),
      active: isActive,
      defaultName: emailLocalPart((a as { email?: unknown } | null)?.email),
      ...account(rec),
      same: sameFingerprint(
        (a as { email?: unknown } | null)?.email,
        (a as { organizationName?: unknown } | null)?.organizationName,
        (a as { organizationUuid?: unknown } | null)?.organizationUuid,
      ),
      needsSignIn: (a as { needsSignIn?: unknown } | null)?.needsSignIn === true,
      identityMismatch: (a as { identityMismatch?: unknown } | null)?.identityMismatch === true,
    });
  });
  return {
    accounts,
    providers: { codex: provider(limits['codex']), grok: provider(limits['grok']) },
    at: now,
  };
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

/**
 * Relative reset time for the key: days at 24 hours or more, hours at one hour or more, then minutes.
 * The comparison is on the absolute instant, so the JST clock/date rules cannot shift the result.
 */
export function formatResetRelative(
  epochMs: number | null | undefined,
  now = Date.now(),
): string | null {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) return null;
  const diff = epochMs - now;
  if (diff >= 86_400_000) return `あと${Math.floor(diff / 86_400_000)}日`;
  if (diff >= 3_600_000) return `あと${Math.floor(diff / 3_600_000)}時間`;
  if (diff > 0) return `あと${Math.max(1, Math.floor(diff / 60_000))}分`;
  return 'あと0分';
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

export type QuotaWindowKey = 'session' | 'weekly' | 'fable' | 'monthly';

/** User-visible names of the windows on the key (never the one-letter abbreviations). */
export const QUOTA_WINDOW_LABEL: Record<QuotaWindowKey, string> = {
  session: '5時間',
  weekly: '週',
  fable: 'Fable',
  monthly: '月',
};

/** Windows relevant to one provider, in display order and tie-break order. */
export function quotaWindowKeys(provider: QuotaProvider = 'claude'): QuotaWindowKey[] {
  return provider === 'claude' ? ['session', 'weekly', 'fable'] : ['session', 'weekly', 'monthly'];
}

type Windows = Partial<Record<QuotaWindowKey, QuotaWindow | null>>;

/** The window with the smallest remaining share; ties choose the display order of its provider. */
export function quotaPickWindow(
  a: Windows,
  provider: QuotaProvider = 'claude',
): {
  key: QuotaWindowKey | null;
  label: string;
  window: QuotaWindow | null;
} {
  const rows = quotaWindowKeys(provider).map(
    (key) => [key, a[key] ?? null] as [QuotaWindowKey, QuotaWindow | null],
  );
  let best: [QuotaWindowKey, QuotaWindow] | null = null;
  for (const [key, w] of rows) {
    if (w === null) continue;
    if (best === null || w.remaining < best[1].remaining) best = [key, w];
  }
  return best
    ? { key: best[0], label: QUOTA_WINDOW_LABEL[best[0]], window: best[1] }
    : { key: null, label: '—', window: null };
}

/** The reset of the window the key shows (the smallest share), in relative form; null when none. */
export function nextReset(
  a: Windows,
  now = Date.now(),
  provider: QuotaProvider = 'claude',
): { letter: string; text: string } | null {
  const pick = quotaPickWindow(a, provider);
  if (!pick.window || pick.window.resetsAt === null) return null;
  const text = formatResetRelative(pick.window.resetsAt, now);
  return text ? { letter: pick.label, text } : null;
}

/** 0.3.5's big number is always the weekly (all-model) window. No weekly value means no big number. */
export function weeklyReset(a: Windows, now = Date.now()): { letter: string; text: string } | null {
  const w = a['weekly'] ?? null;
  if (!w || w.resetsAt === null) return null;
  const text = formatResetRelative(w.resetsAt, now);
  return text ? { letter: QUOTA_WINDOW_LABEL.weekly, text } : null;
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
  o: {
    last: QuotaRead | null;
    fresh: QuotaRead | null;
    name?: string | null;
    accountId?: string | null;
    now?: number;
  },
): QuotaView {
  const now = o.now ?? Date.now();
  const configuredId = o.accountId ?? null;
  const byId = (read: QuotaRead | null, id: string | null): QuotaAccount | null =>
    id === null ? null : (read?.accounts.find((a) => a.id === id) ?? null);
  // The list the stops are judged against (0.3.16): the latest read, or while that failed (no fresh
  // list, the keys show the last good values) the last good one. The stops never lapse with a read.
  const guard = o.fresh ?? o.last;
  // An id that is not in the latest successful list is read by name when the name points at exactly
  // one account (0.3.15; 0.3.16 the beginning of a longer local part counts too). Display only:
  // `accountMissing` stays true, so the press never switches (the key is pointed again after a fresh read).
  const idInList = configuredId !== null && guard !== null && byId(guard, configuredId) !== null;
  const byName =
    configuredId !== null && !idInList && guard !== null
      ? (matchAccountForName(guard, o.name)?.account ?? null)
      : null;
  const id = idInList ? configuredId : (byName?.id ?? configuredId);
  const find = (read: QuotaRead | null): QuotaAccount | null =>
    configuredId !== null
      ? byId(read, id)
      : (read?.accounts.find((a) => a.index === index) ?? null);
  const last = find(o.last);
  const fresh = find(o.fresh);
  const judged = find(guard);
  // A configured id that is not in the latest successful list (and matched no account by name) is
  // missing: never fall onto another account. Judged on the fresh list, or on the last good one while
  // the latest read failed (0.3.16: the mark stays, so the press keeps refusing).
  if (configuredId !== null && guard !== null && judged === null) {
    return {
      index,
      provider: 'claude',
      name: quotaName(index, o.name, null),
      active: false,
      level: 'unknown',
      session: null,
      weekly: null,
      fable: null,
      accountMissing: true,
      stale: false,
      waiting: false,
      footer: { kind: 'none', text: QUOTA_ACCOUNT_MISSING },
      expression: 'sleepy',
    };
  }
  // Values: the fresh account when it read ok. An error record can carry Orca's last windows;
  // otherwise fall back to this plugin's last good read. Either way old values are dimmed/marked.
  const freshOk = fresh !== null && fresh.status === 'ok';
  const freshHasValues =
    fresh !== null && [fresh.session, fresh.weekly, fresh.fable].some((w) => w !== null);
  const a = freshOk ? fresh : freshHasValues ? fresh : last;
  const identity = fresh ?? last;
  const waiting = fresh !== null && fresh.status === 'error';
  const okButOld =
    freshOk && fresh?.updatedAt != null && now - fresh.updatedAt > QUOTA_VALUE_STALE_MS;
  const stale = okButOld || (!freshOk && a !== null);
  // The key shows all three windows; its tone follows the weekly total.
  const ws = a ? [a.session, a.weekly, a.fable] : [null, null, null];
  const known = ws.some((w) => w !== null);
  const level = stale || !a?.weekly ? 'unknown' : quotaLevel(a.weekly.remaining);
  const reset = a ? weeklyReset(a, now) : null;
  // The clock of a waiting key is when Orca retries (0.3.15); the failure's time only when it has none.
  const errorTime = fresh?.retryAt ?? fresh?.updatedAt ?? o.fresh?.at ?? null;
  const errorClock = formatReset(errorTime, now);
  const footer = waiting
    ? {
        kind: 'retry' as const,
        text: `${fresh?.errorKind === 'rateLimited' ? '待機' : '失敗'} ${errorClock ?? ''}`.trim(),
      }
    : okButOld && errorClock
      ? { kind: 'last' as const, text: `旧値 ${errorClock}` }
      : stale && o.last
        ? { kind: 'last' as const, text: formatReset(o.last.at, now) ?? '' }
        : reset
          ? { kind: 'reset' as const, text: reset.text, letter: reset.letter }
          : { kind: 'none' as const, text: known ? '' : '未取得' };
  const configured = (o.name ?? '').trim();
  const shownIndex = identity?.index ?? a?.index ?? index;
  return {
    index: shownIndex,
    provider: 'claude',
    name: quotaName(shownIndex, o.name, identity?.defaultName ?? a?.defaultName ?? null),
    active: (fresh ?? last)?.active ?? false,
    level,
    session: a?.session ?? null,
    weekly: a?.weekly ?? null,
    fable: a?.fable ?? null,
    // A key read by name (its id is not in Orca's list) keeps the missing mark; the press refuses it.
    ...(byName !== null ? { accountMissing: true, matchedByName: true } : {}),
    // The saved name must point at the account it shows (`matchAccountForName`: the whole local part,
    // or its beginning when the name is 6 characters or fewer and that beginning names one account
    // only, 0.3.16); else「ずれ」.
    nameMismatch: identity !== null && namePointsElsewhere(guard, configured, identity),
    needsSignIn: identity?.needsSignIn === true,
    identityMismatch: identity?.identityMismatch === true,
    stale,
    waiting,
    errorKind: waiting ? (fresh?.errorKind ?? 'other') : null,
    footer,
    expression: quotaExpression({ waiting, level, known: known && !stale }),
  };
}

/**
 * Builds what a Codex or Grok key shows. The stale/waiting rules are the same as Claude's;
 * a current sign-in expiry is marked separately so the renderer can replace the number.
 */
export function providerQuotaView(
  provider: QuotaProviderKey,
  o: { last: QuotaRead | null; fresh: QuotaRead | null; now?: number },
): QuotaView {
  const now = o.now ?? Date.now();
  const last = o.last?.providers?.[provider] ?? null;
  const fresh = o.fresh?.providers?.[provider] ?? null;
  const freshOk = fresh !== null && fresh.status === 'ok';
  const a = freshOk ? fresh : last;
  const stale = !freshOk && a !== null && a !== fresh;
  const waiting = fresh !== null && fresh.status === 'error';
  const ws = a ? [a.session, a.weekly, a.monthly] : [null, null, null];
  const known = ws.some((w) => w !== null);
  const windows = a
    ? { session: a.session, weekly: a.weekly, monthly: a.monthly }
    : { session: null, weekly: null, monthly: null };
  const level = stale || !windows.weekly ? 'unknown' : quotaLevel(windows.weekly.remaining);
  const reset = a ? weeklyReset(windows, now) : null;
  const signin = waiting && fresh?.errorKind === 'signin';
  const footer =
    signin || (waiting && fresh?.retryAt)
      ? signin
        ? { kind: 'none' as const, text: '' }
        : { kind: 'retry' as const, text: formatReset(fresh!.retryAt!, now) ?? '' }
      : stale && o.last
        ? { kind: 'last' as const, text: formatReset(o.last.at, now) ?? '' }
        : reset
          ? { kind: 'reset' as const, text: reset.text, letter: reset.letter }
          : { kind: 'none' as const, text: known ? '' : '未取得' };
  return {
    index: 1,
    provider,
    name: QUOTA_PROVIDER_LABEL[provider],
    active: false,
    level,
    session: a?.session ?? null,
    weekly: a?.weekly ?? null,
    fable: null,
    monthly: a?.monthly ?? null,
    providerError: signin ? 'signin' : null,
    stale,
    waiting,
    footer,
    expression: quotaExpression({ waiting, level, known: known && !stale }),
  };
}

/** Migrate a 0.3.4 number-only key: a unique exact local-part name wins; otherwise use the number in Orca's current order. */
export function resolveLegacyAccountId(
  read: QuotaRead | null,
  account: number,
  name?: string | null,
): string | null {
  if (!read) return null;
  const wanted = (name ?? '').trim();
  if (wanted) {
    const matches = read.accounts.filter((a) => a.defaultName === wanted && a.id !== null);
    if (matches.length === 1) return matches[0]!.id;
  }
  return read.accounts[account - 1]?.id ?? null;
}

/** Account choices for the PI, fixed in createdAt order; labels are local parts only. */
export function quotaAccountChoices(
  read: QuotaRead | null,
): { id: string; label: string; index: number }[] {
  return [...(read?.accounts ?? [])]
    .filter((a) => a.id !== null)
    .sort(
      (a, b) => (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER),
    )
    .map((a) => ({ id: a.id!, label: a.defaultName ?? `A${a.index}`, index: a.index }));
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
  /** How the last `refresh` ended (see `outcome`). */
  private lastOutcome: 'ok' | 'failed' | 'reused' = 'reused';
  private flight: Promise<void> | null = null;
  private readonly fetch: QuotaFetcher;
  private readonly intervalMs: number;
  private readonly now: () => number;
  /** Called with a short reason (never a value) when a read fails. */
  diag?: (message: string) => void;
  /** Called with every read that got new numbers (0.3.15: the key logs each account's status). */
  onRead?: (read: QuotaRead) => void;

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
      this.lastOutcome = 'ok';
      this.onRead?.(r);
    } catch {
      this.failed = true;
      this.fresh = null;
      this.lastOutcome = 'failed';
      this.diag?.('claude quota: read failed, keeping the last good values');
    }
  }

  /**
   * How the last `refresh` ended (0.3.11): `ok` a due read got new numbers; `failed` a due read
   * got none (the keys show the last good values, `degraded`); `reused` no read was due, so the
   * numbers on the keys are the ones already shown (nothing new was read, nothing failed).
   */
  get outcome(): 'ok' | 'failed' | 'reused' {
    return this.lastOutcome;
  }

  /**
   * How long before a read is due again (0.3.12): the interval less the age of the last read, 0 when
   * one is due now or never was. What a key says for a press inside the interval (`kept`).
   */
  get nextReadInMs(): number {
    if (this.lastAt === 0) return 0;
    return Math.max(0, this.intervalMs - (this.now() - this.lastAt));
  }

  /** Resolves when a due read is done; reads nothing when one is not due. Keys that ask while a read is in flight wait for that same read. */
  async refresh(force = false): Promise<void> {
    if (this.flight) {
      // A forced read (after an account switch, 0.3.15) waits for the one in flight, then reads once more.
      return force ? this.flight.then(() => this.refresh(true)) : this.flight;
    }
    if (!force && !this.due()) {
      this.lastOutcome = 'reused';
      return;
    }
    this.flight = this.run().finally(() => (this.flight = null));
    return this.flight;
  }

  /** The freshest parsed account list available to local migration/PI code (never logged). */
  get current(): QuotaRead | null {
    return this.fresh ?? this.last;
  }

  /** What the keys show now: the latest read and the last good one. */
  views(names: (string | null | undefined)[], now = this.now()): QuotaView[] {
    return names.map((name, i) =>
      quotaView(i + 1, { last: this.last, fresh: this.fresh, name, now }),
    );
  }

  /** What one id-selected Claude key shows from the same shared read. */
  viewById(accountId: string, name?: string | null, now = this.now()): QuotaView {
    return quotaView(1, { last: this.last, fresh: this.fresh, name, accountId, now });
  }

  /** What one provider-wide key (Codex or Grok) shows from the same shared read. */
  providerView(provider: QuotaProviderKey, now = this.now()): QuotaView {
    return providerQuotaView(provider, { last: this.last, fresh: this.fresh, now });
  }

  /** True while the latest read failed and the last good values are shown. */
  get degraded(): boolean {
    return this.failed;
  }
}
