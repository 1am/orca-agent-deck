export interface PaneBinding {
  paneKey: string;
  worktreeId: string;
  tabId: string;
  leafId: string;
  executionHostId?: string;
  lastKnown: {
    repo?: string;
    branch?: string;
    worktreePath?: string;
    title?: string;
    paneTitle?: string;
    agent?: string;
    /** Display name of the remote host. */
    host?: string;
  };
}

/** Where a key sits on a device. Stable across reinstalls, unlike the action context. */
export interface SlotPosition {
  device: string;
  column: number;
  row: number;
}

/** A key: the pane pinned to it, or none (empty). */
export interface SlotSettings {
  /** Last known key position, used to carry the mapping over when the action context changes. */
  pos?: SlotPosition;
  pane?: PaneBinding;
  /** ms epoch when the bound pane was last seen; used for offline retention. */
  lastSeenAt?: number;
  /** ms epoch when this pane was put on this slot (not refreshed while it stays): which of two copies is newer. */
  assignedAt?: number;
}

/** A pane that a mappings file had on several keys: it stays on the newest, the others were cleared. */
export interface DedupedPane {
  paneKey: string;
  kept: string;
  removed: string[];
}

export const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * A slot as read from a mappings file: only the fields above are kept. Files up to 0.3.x also carry a `mode` and the
 * settings of the removed automatic mode; a slot in that mode only borrowed its pane, so it loads empty.
 */
function fromFile(raw: SlotSettings & { mode?: unknown }): SlotSettings {
  const { pos, pane, lastSeenAt, assignedAt } = raw;
  if (raw.mode === 'auto' || !pane) return pos ? { pos } : {};
  return {
    pane,
    ...(pos ? { pos } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
    ...(assignedAt !== undefined ? { assignedAt } : {}),
  };
}

/** Storage abstraction (Stream Deck action settings are plugged in by EPIC 5). */
export interface SlotStorage {
  load(): Record<string, SlotSettings>;
  save(slots: Record<string, SlotSettings>): void;
}

export class MemoryStorage implements SlotStorage {
  private data: Record<string, SlotSettings> = {};
  load() {
    return structuredClone(this.data);
  }
  save(slots: Record<string, SlotSettings>) {
    this.data = structuredClone(slots);
  }
}

const samePos = (a?: SlotPosition, b?: SlotPosition) =>
  !!a && !!b && a.device === b.device && a.column === b.column && a.row === b.row;

export class MappingStore {
  private slots: Record<string, SlotSettings>;
  private readonly storage: SlotStorage;
  private readonly now: () => number;
  private readonly retentionMs: number;
  constructor(
    storage: SlotStorage = new MemoryStorage(),
    now: () => number = Date.now,
    retentionMs = DEFAULT_RETENTION_MS,
  ) {
    this.storage = storage;
    this.now = now;
    this.retentionMs = retentionMs;
    this.slots = Object.fromEntries(
      Object.entries(storage.load()).map(([k, v]) => [k, fromFile(v)]),
    );
    this.dedupedOnLoad = this.dedupe();
  }

  /** What loading cleaned up (a pane on two keys, from before a pane lived on one key only), for the log. */
  readonly dedupedOnLoad: DedupedPane[];

  /** A pane is on at most one key: where a file has it on several, the most recently assigned keeps it. */
  private dedupe(): DedupedPane[] {
    const by = new Map<string, string[]>();
    for (const [k, s] of Object.entries(this.slots)) {
      if (!s.pane) continue;
      const id = `${s.pane.executionHostId ?? 'local'}\0${s.pane.paneKey}`;
      by.set(id, [...(by.get(id) ?? []), k]);
    }
    const out: DedupedPane[] = [];
    for (const keys of by.values()) {
      const paneKey = this.slots[keys[0]!]!.pane!.paneKey;
      if (keys.length < 2) continue;
      // Files from before `assignedAt` order by position in the file, which is assignment order.
      const kept = keys.reduce((a, b) =>
        (this.slots[b]!.assignedAt ?? 0) >= (this.slots[a]!.assignedAt ?? 0) ? b : a,
      );
      const removed = keys.filter((k) => k !== kept);
      for (const k of removed) delete this.slots[k];
      out.push({ paneKey, kept, removed });
    }
    if (out.length) this.persist();
    return out;
  }

  get(slot: string): SlotSettings | undefined {
    return this.slots[slot];
  }

  set(slot: string, s: SlotSettings): void {
    const prev = this.slots[slot];
    this.slots[slot] = {
      ...s,
      pos: s.pos ?? prev?.pos,
      lastSeenAt: s.pane ? this.now() : s.lastSeenAt,
      ...(s.pane
        ? {
            assignedAt:
              s.assignedAt ??
              (prev?.pane?.paneKey === s.pane.paneKey ? prev.assignedAt : this.now()),
          }
        : {}),
    };
    this.persist();
  }

  /**
   * Records where a key sits. A key with no settings of its own takes over the mapping of a vanished
   * key (reinstall, re-imported profile: new action context) at the same position, when exactly one
   * such key exists (the other keys being on another page cannot be told apart from vanished ones,
   * hence only keys without any settings inherit). Returns true when a mapping was carried over.
   */
  locate(
    slot: string,
    pos: SlotPosition,
    live: ReadonlySet<string>,
    /** Devices seen live since this process started: their keys are not a host switch, a deck just went away. */
    seenDevices: ReadonlySet<string> = new Set(),
  ): boolean {
    const cur = this.slots[slot];
    // Only a key never seen before may inherit: a known key keeps its own settings, and a key that is
    // merely on another page right now must not be mistaken for a vanished one.
    if (cur) {
      if (!samePos(cur.pos, pos)) {
        cur.pos = pos;
        this.persist();
      }
      return false;
    }
    const vanished = Object.entries(this.slots).filter(
      ([k, o]) =>
        k !== slot &&
        !live.has(k) &&
        o.pane &&
        o.pos?.column === pos.column &&
        o.pos.row === pos.row,
    );
    // The same deck seen by another host has another device id (OpenDeck: `sd-<serial>`): without an exact
    // device match, take a vanished key whose device has no live key left, so two real decks are never merged.
    const liveDevices = new Set(
      Object.entries(this.slots).flatMap(([k, o]) => (live.has(k) && o.pos ? [o.pos.device] : [])),
    );
    // Another live deck with a key at this position could be the owner of that orphan, and a deck that was live a
    // moment ago (Stream Deck Mobile disconnecting) is gone, not another host's name for this one: neither inherits.
    const liveElsewhere = Object.entries(this.slots).some(
      ([k, o]) =>
        live.has(k) &&
        o.pos?.device !== pos.device &&
        o.pos?.column === pos.column &&
        o.pos.row === pos.row,
    );
    const exact = vanished.filter(([, o]) => samePos(o.pos, pos));
    const orphans = exact.length
      ? exact
      : liveElsewhere
        ? []
        : vanished.filter(
            ([, o]) => !liveDevices.has(o.pos!.device) && !seenDevices.has(o.pos!.device),
          );
    if (orphans.length === 1) {
      const [k, o] = orphans[0]!;
      delete this.slots[k];
      this.slots[slot] = { ...o, pos };
    } else {
      this.slots[slot] = { pos };
    }
    this.persist();
    return orphans.length === 1;
  }

  remove(slot: string): void {
    delete this.slots[slot];
    this.persist();
  }

  /** paneKey -> slot contexts (a pane may be shown on several slots). */
  /** Slots showing `paneKey`; with `hostId` only that host's pane (tab and leaf ids repeat across hosts). */
  slotsFor(paneKey: string, hostId?: string | null): string[] {
    return Object.entries(this.slots)
      .filter(
        ([, s]) =>
          s.pane?.paneKey === paneKey &&
          (!hostId || (s.pane.executionHostId ?? 'local') === hostId),
      )
      .map(([k]) => k);
  }

  /**
   * Pins `binding` to `slot`, replacing what the slot showed. A pane is on one key only: the other slots that showed
   * it (same host) are emptied and keep their position. `moved` when one did.
   */
  assign(slot: string, binding: PaneBinding): 'mapped' | 'moved' {
    const others = this.slotsFor(binding.paneKey, binding.executionHostId).filter(
      (s) => s !== slot,
    );
    for (const s of others) this.clearPane(s);
    // `set` keeps the assignment time only when the slot keeps the same pane.
    this.set(slot, { ...this.get(slot), assignedAt: undefined, pane: binding });
    return others.length > 0 ? 'moved' : 'mapped';
  }

  /** Empties a slot: its pane goes, its position stays. */
  clearPane(slot: string): void {
    const pos = this.slots[slot]?.pos;
    this.slots[slot] = pos ? { pos } : {};
    this.persist();
  }

  /** Number of slots currently holding a pane. */
  mappedCount(): number {
    return Object.values(this.slots).filter((s) => s.pane).length;
  }

  mappedPaneKeys(): Set<string> {
    return new Set(this.bindings().map((b) => b.paneKey));
  }

  /** The pane of every mapped slot. */
  bindings(): PaneBinding[] {
    return Object.values(this.slots).flatMap((s) => (s.pane ? [s.pane] : []));
  }

  /**
   * Reconcile with the live pane list: refresh lastSeenAt for present panes, drop the mappings of panes gone longer
   * than retention. Returns the slots that were cleared.
   */
  reconcile(livePaneKeys: Set<string>): string[] {
    const cleared: string[] = [];
    const t = this.now();
    for (const [k, s] of Object.entries(this.slots)) {
      if (!s.pane) continue;
      if (livePaneKeys.has(s.pane.paneKey)) {
        s.lastSeenAt = t;
      } else if (t - (s.lastSeenAt ?? t) > this.retentionMs) {
        delete s.pane;
        cleared.push(k);
      }
    }
    this.persist();
    return cleared;
  }

  private persist(): void {
    this.storage.save(this.slots);
  }
}
