/**
 * Orca Bots for the Bot keys. The runtime read carries stable ids internally, but the deck keeps
 * only the fixed key, state, counts and times: no chat title, preview, path, bot id or message text.
 */
export type BotKeyId = 'orca' | 'cursorvers' | 'kyorin';

export interface BotDefinition {
  key: BotKeyId;
  /** Exact Orca Bot name used to identify it. */
  matchName: string;
  /** Short name drawn on the key (page-1 案 3). */
  displayName: string;
  color: string;
}

export const BOT_DEFINITIONS: readonly BotDefinition[] = [
  { key: 'orca', matchName: 'Orca Bots', displayName: 'Orca Bots', color: '#0f8b8d' },
  { key: 'cursorvers', matchName: 'Cursorvers Bot', displayName: 'Cursorvers', color: '#5b3fd6' },
  { key: 'kyorin', matchName: '杏林 救急救命学科 Bot', displayName: '杏林 救急', color: '#c2306a' },
];

export const botDefinition = (key: BotKeyId): BotDefinition =>
  BOT_DEFINITIONS.find((b) => b.key === key) ?? BOT_DEFINITIONS[0]!;

/** One read serves all Bot keys; reads are at least this far apart. */
export const BOT_INTERVAL_MS = 5000;

export interface BotFacts {
  key: BotKeyId;
  /** The Bot exists (runtime `bots.list`, else a CLI home worktree). */
  found: boolean;
  /** Runtime only; null means unknown, never a guessed false. */
  paused: boolean | null;
  /** Runtime's Needs you count; null means unknown, never a guessed zero. */
  needs: number | null;
  /** Any agent assigned to the Bot is working (CLI/runtime worktree read). Null means unknown. */
  working: boolean | null;
  /** Any agent assigned to the Bot waits for input (waiting/blocked). Null means unknown. */
  attention: boolean | null;
  /** Latest activity time the read exposed, epoch ms. */
  updatedAt: number | null;
}

export interface BotRead {
  bots: BotFacts[];
  /** True when `bots.list` answered (so paused and Needs you are authoritative). */
  exact: boolean;
  at: number;
}

export type BotFetchOutcome =
  { kind: 'ok'; read: BotRead } | { kind: 'offline' } | { kind: 'unreadable' };

export type BotVisualState = 'working' | 'needs' | 'paused' | 'idle' | 'offline' | 'missing';

export interface BotView {
  key: BotKeyId;
  name: string;
  color: string;
  state: BotVisualState;
  /** Shown only when known; absent is no badge, not zero. */
  needs: number | null;
  /** Values include fields of an older exact read. */
  stale: boolean;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function emptyFacts(): BotFacts[] {
  return BOT_DEFINITIONS.map((b) => ({
    key: b.key,
    found: false,
    paused: null,
    needs: null,
    working: null,
    attention: null,
    updatedAt: null,
  }));
}

/**
 * Parses the envelope of the runtime's `bots.list` (routed as `bot list` by the runtime exec).
 * Only identity, paused and Needs you are kept. A missing positive-count entry in the sparse
 * `needsYou` object is zero; if the object itself is absent the count is unknown.
 */
export function parseBotList(json: string, now = Date.now()): BotRead | null {
  let root: unknown;
  try {
    root = JSON.parse(json);
  } catch {
    return null;
  }
  const result = obj((obj(root) ?? {})['result']);
  if (!result || !Array.isArray(result['bots'])) return null;
  const rows = arr(result['bots']);
  const needsYou = obj(result['needsYou']);
  const bots = emptyFacts();
  for (const [i, def] of BOT_DEFINITIONS.entries()) {
    const row = rows.map(obj).find((r) => r?.['name'] === def.matchName);
    if (!row) continue;
    const id = typeof row['id'] === 'string' ? row['id'] : null;
    const needsRaw = id && needsYou ? needsYou[id] : undefined;
    bots[i] = {
      ...bots[i]!,
      found: true,
      paused: bool(row['paused']),
      needs: needsYou
        ? typeof needsRaw === 'number' && Number.isFinite(needsRaw)
          ? Math.max(0, Math.round(needsRaw))
          : 0
        : null,
      updatedAt: num(row['updatedAt']),
    };
  }
  return { bots, exact: true, at: now };
}

/**
 * Parses `worktree ps` for Bot activity. This is the CLI fallback and the source of the working /
 * waiting states. Content fields of agent rows are never inspected.
 */
export function parseBotWorktrees(json: string, now = Date.now()): BotRead | null {
  let root: unknown;
  try {
    root = JSON.parse(json);
  } catch {
    return null;
  }
  const result = obj((obj(root) ?? {})['result']);
  const worktrees = arr(result?.['worktrees'])
    .map(obj)
    .filter((w): w is NonNullable<typeof w> => !!w);
  if (!result || !Array.isArray(result['worktrees'])) return null;
  const bots = emptyFacts();
  for (const [i, def] of BOT_DEFINITIONS.entries()) {
    const rows = worktrees.filter((w) => w['bot'] === def.matchName);
    if (rows.length === 0) continue;
    const home = rows.some((w) => w['botHome'] === true);
    let working = false;
    let attention = false;
    let updated = 0;
    for (const w of rows) {
      updated = Math.max(updated, num(w['lastActivityAt']) ?? 0, num(w['updatedAt']) ?? 0);
      for (const a of arr(w['agents'])
        .map(obj)
        .filter((x): x is NonNullable<typeof x> => !!x)) {
        const main = obj(a['mainAgent']);
        const state = typeof main?.['state'] === 'string' ? main['state'] : a['state'];
        if (state === 'working') working = true;
        if (state === 'waiting' || state === 'blocked') attention = true;
        updated = Math.max(
          updated,
          num(a['updatedAt']) ?? 0,
          num(a['stateStartedAt']) ?? 0,
          num(main?.['stateStartedAt']) ?? 0,
        );
      }
    }
    bots[i] = {
      ...bots[i]!,
      found: home || rows.length > 0,
      working,
      attention,
      updatedAt: updated || null,
    };
  }
  return { bots, exact: false, at: now };
}

/** Merges exact Bot facts (paused/needs) with the activity read (working/attention), per field. */
export function mergeBotReads(
  exact: BotRead | null,
  activity: BotRead | null,
  now = Date.now(),
): BotRead {
  const bots = emptyFacts().map((base) => {
    const e = exact?.bots.find((b) => b.key === base.key);
    const a = activity?.bots.find((b) => b.key === base.key);
    return {
      ...base,
      found: (e?.found ?? false) || (a?.found ?? false),
      paused: e?.paused ?? null,
      needs: e?.needs ?? null,
      working: a?.working ?? null,
      attention: a?.attention ?? null,
      updatedAt: Math.max(e?.updatedAt ?? 0, a?.updatedAt ?? 0) || null,
    };
  });
  return { bots, exact: exact !== null, at: now };
}

function mergeFields(fresh: BotRead | null, lastExact: BotRead | null): BotRead | null {
  const base = fresh ?? lastExact;
  if (!base) return null;
  return {
    ...base,
    bots: base.bots.map((b) => {
      const last = lastExact?.bots.find((x) => x.key === b.key);
      return {
        ...b,
        paused: b.paused ?? last?.paused ?? null,
        needs: b.needs ?? last?.needs ?? null,
      };
    }),
  };
}

export type BotFetcher = () => Promise<BotFetchOutcome>;

/**
 * One read for all Bot keys: shared in flight, paced, and never read while no key asks. Orca stopped
 * is `offline`; an unreadable answer keeps the last exact values, marked stale by `botView`.
 */
export class BotCache {
  private fresh: BotRead | null = null;
  private lastExact: BotRead | null = null;
  private lastAt = 0;
  private flight: Promise<void> | null = null;
  private offlineNow = false;
  private unreadableNow = false;
  private readonly fetch: BotFetcher;
  private readonly intervalMs: number;
  private readonly now: () => number;
  diag?: (message: string) => void;

  constructor(fetch: BotFetcher, o: { intervalMs?: number; now?: () => number } = {}) {
    this.fetch = fetch;
    this.intervalMs = o.intervalMs ?? BOT_INTERVAL_MS;
    this.now = o.now ?? Date.now;
  }

  private async run(): Promise<void> {
    this.lastAt = this.now();
    let out: BotFetchOutcome;
    try {
      out = await this.fetch();
    } catch {
      out = { kind: 'unreadable' };
    }
    if (out.kind === 'ok') {
      this.fresh = out.read;
      if (out.read.exact) this.lastExact = out.read;
      this.offlineNow = false;
      this.unreadableNow = false;
    } else {
      this.fresh = null;
      this.offlineNow = out.kind === 'offline';
      this.unreadableNow = out.kind === 'unreadable';
      this.diag?.(
        out.kind === 'offline'
          ? 'orca bots: Orca is not answering'
          : 'orca bots: read failed, keeping the last good values',
      );
    }
  }

  async refresh(force = false): Promise<void> {
    if (this.flight) return this.flight;
    if (!force && this.lastAt !== 0 && this.now() - this.lastAt < this.intervalMs) return;
    this.flight = this.run().finally(() => (this.flight = null));
    return this.flight;
  }

  private read(): { read: BotRead | null; stale: boolean; offline: boolean } {
    const read = mergeFields(this.fresh, this.lastExact);
    const exactFresh = this.fresh?.exact === true;
    return {
      read,
      stale:
        !exactFresh &&
        this.lastExact !== null &&
        (this.unreadableNow || this.fresh?.exact === false),
      offline: this.offlineNow,
    };
  }

  view(key: BotKeyId): BotView {
    const def = botDefinition(key);
    const { read, stale, offline } = this.read();
    const b = read?.bots.find((x) => x.key === key) ?? null;
    let state: BotVisualState;
    if (offline) state = 'offline';
    else if (!b?.found) state = 'missing';
    else if (b.paused === true) state = 'paused';
    else if ((b.needs ?? 0) > 0 || b.attention === true) state = 'needs';
    else if (b.working === true) state = 'working';
    else state = 'idle';
    return {
      key,
      name: def.displayName,
      color: def.color,
      state,
      needs: state === 'needs' ? (b?.needs ?? null) : null,
      stale,
    };
  }
}
