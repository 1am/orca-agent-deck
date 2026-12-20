import { silentTmuxHosts, TmuxHint, type SilentTmuxHost } from './tmux-hint.ts';
import {
  isStaleHandle,
  unreadableResponse,
  type OrcaAdapter,
  type PaneInfo,
  type PaneStatusEvent,
  type Snapshot,
} from './adapter.ts';
import { isLocalHost, LOCAL_HOST, parseHostId, readableHostId } from './host-id.ts';
import { MappingStore, type PaneBinding, type SlotPosition } from './mapping.ts';
import { PaneRegistry } from './registry.ts';
import type { AssignResult, PressResult, Raise, SlotConfig, SlotView } from './deck-types.ts';
import { Reconciler, bindingOf } from './reconciler.ts';
import { PANEL_PANES_MAX, paneRows, paneSuffix, type PaneRow } from './picker.ts';
import { ShellActivity } from './shell-activity.ts';
import { AckTracker, type AckSource } from './ack.ts';
import {
  attentionPanes,
  endedBadly,
  urgentPanes,
  type AttentionTier,
  type Overview,
  type UrgentPane,
} from './overview.ts';
import { deriveDeckState, lineTwo, type DeckState, type PaneObservation } from './status.ts';

const short = (id: string) => id.slice(0, 6);

/** How old the snapshot's pane reads may be for the per-refresh focus check. */
const FOCUS_FROM_SNAPSHOT_MS = 300;
/** The longest a refresh may take; CLI calls time out after 5 s, so only a hung one gets here. */
const REFRESH_DEADLINE_MS = 10_000;

/** Remote panes show their host name; "Remote" when Orca did not tell us one. */
function hostLabel(hostId: string | undefined, name?: string | null): string | null {
  return !hostId || isLocalHost(hostId) ? null : name || 'Remote';
}

function labelOf(b: PaneBinding, suffix = ''): string {
  const k = b.lastKnown;
  return (k.paneTitle || k.branch || k.repo || b.paneKey) + suffix;
}

/** Orca titles a pane running a tmux client `tmux`. */
const TMUX_TITLE = /^tmux\b/;

/** A press on the Attention key after this long without one starts a new walk of the recent panes. */
const RECENT_WALK_IDLE_MS = 10_000;

const paneId = (p: PaneInfo | undefined): string => (p ? `${p.hostId} ${p.paneKey}` : '');

/**
 * Glue between the adapter and the slots: one `refresh` per poll yields the view of every
 * slot, `press` focuses the pane behind a slot. A key shows the pane pinned to it, or nothing.
 */
export class DeckController {
  private readonly registry = new PaneRegistry();
  private readonly reconciler: Reconciler;
  private readonly acks = new AckTracker();
  private readonly shell = new ShellActivity();
  /** Pane focused in Orca at the last refresh (null when unknown, undefined before the first read). */
  private focusedKey: string | null | undefined = undefined;
  /** The last pane the focus read named: what "Map pane" uses when Orca reports none (the settings view is open). */
  private lastFocusedKey: string | null = null;
  /** Execution host of the worktree shown at the last focus read: tab and leaf ids repeat across hosts. */
  private focusedHost: string | null = null;
  private lastFocusedHost: string | null = null;
  /**
   * Pane the deck focused last. Orca reports no focus while it shows a paired server, so this
   * keeps that key highlighted until Orca reports the user in another pane.
   */
  private pressedKey: string | null = null;
  private pressedHost: string | null = null;
  private snapshot: Snapshot = { panes: [], statuses: [], omittedHostIds: [] };
  /** The snapshot's status per pane (the first one, as Orca lists them), rebuilt whenever its statuses change. */
  private statusByKey = new Map<string, PaneStatusEvent>();
  private orcaRunning = false;
  /** Why the last snapshot could not be read while Orca was up (paths and codes only), else null. */
  private readFailure: string | null = null;
  private health: { version: string | null; live: boolean; unsupported: boolean; fast: boolean } = {
    version: null,
    live: false,
    unsupported: false,
    fast: false,
  };
  private attentionCursor = 0;
  /** The tier and first pane the cursor walks: a change starts the walk again from the top. */
  private attentionHead = '';
  /**
   * Tier 3's order, frozen when its walk starts: the panes' activity reshuffles the live order on every poll while
   * one prints. Null outside tier 3.
   */
  private recentWalk: { ids: string[]; next: number; pressedAt: number } | null = null;
  /** The deck has fed the ack tracker from a live Orca once (completions found before count as read). */
  private sawOrca = false;
  private refreshedAt = 0;
  /** When the adapter was last read (see `OrcaAdapter.minReadIntervalMs`). */
  private polledAt = 0;
  private lastKnown = new Map<string, DeckState>();
  /** Refreshes run one at a time; `pending` counts the queued and running ones. */
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  /** Bumped when a refresh misses its deadline: the late one must not overwrite what newer ones read. */
  private epoch = 0;
  /**
   * A refresh that takes longer than this (a call hung across sleep, a stuck CLI) gives up: the keys keep their last
   * view and the next poll starts fresh instead of queueing behind it.
   */
  refreshDeadlineMs = REFRESH_DEADLINE_MS;

  private readonly adapter: OrcaAdapter;
  private readonly store: MappingStore;
  private readonly raise: Raise | undefined;

  constructor(adapter: OrcaAdapter, store: MappingStore, raise?: Raise) {
    this.adapter = adapter;
    this.store = store;
    this.raise = raise;
    this.reconciler = new Reconciler(store, this.registry);
  }

  /**
   * The pane a panel click is about: the one A named, else the one focused in Orca, else the last one focused. Null
   * when none can be resolved.
   */
  async resolvePane(
    paneKey: string | null,
    hostId: string | null = null,
  ): Promise<PaneBinding | null> {
    if (paneKey) {
      const named = this.registry.get(paneKey, hostId);
      if (named && !named.orphaned) return bindingOf(named);
    }
    const focused = paneKey ? null : await this.focusedPane();
    if (focused) return bindingOf(focused);
    // Run from the plugin settings, Orca reports no focused pane: the last one it did is the one meant.
    const last =
      !paneKey && this.lastFocusedKey
        ? this.registry.get(this.lastFocusedKey, this.lastFocusedHost)
        : undefined;
    return last && !last.orphaned ? bindingOf(last) : null;
  }

  /**
   * The Orca panel's click on a key: the named pane (else the focused one) goes to `slot`. A pane already on another
   * key moves here: a pane is on one key only. A key that already shows a pane needs `replace`.
   */
  async assignPane(
    slot: string | null,
    replace: boolean,
    deckConnected: boolean,
    paneKey: string | null = null,
    hostId: string | null = null,
  ): Promise<AssignResult> {
    const r = await this.tryAssign(slot, replace, deckConnected, paneKey, hostId);
    this.diag?.(r.ok ? `assign: slot ${short(r.slot)} ${r.action}` : `assign: ${r.reason}`);
    return r;
  }

  private async tryAssign(
    slot: string | null,
    replace: boolean,
    deckConnected: boolean,
    paneKey: string | null,
    hostId: string | null,
  ): Promise<AssignResult> {
    if (!slot) return { ok: false, reason: 'noSuchKey' };
    if (!replace && this.store.get(slot)?.pane) return { ok: false, reason: 'occupied' };
    // A pane the panel chose must still be there: never fall back to the focused one.
    const target = await this.resolvePane(paneKey, hostId);
    if (paneKey && !target) return { ok: false, reason: 'noSuchPane' };
    if (!deckConnected) return { ok: false, reason: 'deckOffline' };
    if (!target) return { ok: false, reason: 'noFocusedPane' };
    const action = this.store.assign(slot, target);
    return { ok: true, slot, action };
  }

  /** The Orca panel's Unmap on a key: the pane leaves it. */
  unmapSlot(slot: string | null): AssignResult {
    if (!slot) {
      this.diag?.('unmap: noSuchKey');
      return { ok: false, reason: 'noSuchKey' };
    }
    this.empty(slot);
    this.diag?.(`unmap: slot ${short(slot)}`);
    return { ok: true, slot, action: 'unmapped' };
  }

  /** User-chosen short names per host id (Orca's `ssh:build-1` etc.); they win over Orca's own name. */
  hostAliases: Record<string, string> = {};

  private hostName(hostId: string | undefined, name?: string | null): string | null {
    return hostLabel(hostId, (hostId && this.hostAliases[hostId]?.trim()) || name);
  }

  /** Devices whose keys appeared in this run (see `MappingStore.locate`). */
  private readonly seenDevices = new Set<string>();

  /** Name of any remote host (alias, the name Orca gave it, else a readable id), up or down. */
  private hostDisplayName(hostId: string): string {
    if (isLocalHost(hostId)) return TmuxHint.ThisMachine;
    return (
      this.hostAliases[hostId]?.trim() ||
      this.reconciler.seenHostName(hostId) ||
      readableHostId(hostId)
    );
  }

  /** Optional trace of mapping changes and slow refreshes, for the plugin log. Ids only, never content. */
  diag?: (message: string) => void;

  /**
   * Pane keys and the Status/Attention keys refresh on their own timers. Overlapping refreshes
   * each paid the full Orca round trip and raced on the snapshot, so they are queued, and an info
   * refresh (no slots) rides on one that is running or just ran.
   */
  async refresh(slots: string[], opts: { force?: boolean } = {}): Promise<Map<string, SlotView>> {
    if (opts.force) this.polledAt = 0;
    if (slots.length === 0 && !opts.force) {
      if (this.pending > 0) {
        await this.queue;
        return new Map();
      }
      if (Date.now() - this.refreshedAt < 1500) return new Map();
    }
    this.pending++;
    const run = this.queue.then(() => this.refreshNow(slots));
    this.queue = run.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.refreshDeadlineMs);
      timer.unref?.();
    });
    try {
      const done = await Promise.race([run, late]);
      if (done) return done;
      this.epoch++;
      this.queue = Promise.resolve();
      this.diag?.(`refresh gave up after ${this.refreshDeadlineMs}ms: keys keep their last view`);
      return new Map(slots.map((s) => [s, this.view(s)]));
    } finally {
      clearTimeout(timer);
      this.pending--;
    }
  }

  private async refreshNow(slots: string[]): Promise<Map<string, SlotView>> {
    const epoch = this.epoch;
    /** A refresh that missed its deadline stops here, before it writes what it read. */
    const given = () => {
      if (epoch !== this.epoch) throw new Error('refresh abandoned after its deadline');
    };
    this.refreshedAt = Date.now();
    const started = this.refreshedAt;
    const phase = { health: 0, snapshot: 0, focus: 0 };
    const reuse =
      this.orcaRunning &&
      !this.health.fast &&
      Date.now() - this.polledAt < (this.adapter.minReadIntervalMs ?? 0);
    if (!reuse) {
      try {
        this.polledAt = Date.now();
        const h = await this.adapter.health();
        given();
        phase.health = Date.now() - started;
        this.orcaRunning = h.orcaRunning;
        this.health = {
          version: h.version,
          live: h.live ?? false,
          unsupported: h.unsupported ?? false,
          fast: h.fast ?? false,
        };
        if (this.orcaRunning) {
          const snapshot = await this.adapter.snapshot();
          given();
          this.snapshot = snapshot;
        }
        this.readFailure = null;
        phase.snapshot = Date.now() - started - phase.health;
      } catch (e) {
        given();
        const bad = this.orcaRunning ? unreadableResponse(e) : null;
        // Orca answered but its reply did not parse: it is not down, and the last good snapshot stays.
        if (bad === null) this.orcaRunning = false;
        if (bad !== this.readFailure) {
          if (bad !== null) this.diag?.(`orca answered, but the response did not parse: ${bad}`);
          this.readFailure = bad;
        }
      }
    }
    // Panes without an agent get a working / done status from their output activity.
    if (this.orcaRunning)
      this.snapshot = {
        ...this.snapshot,
        statuses: this.shell.statuses(this.snapshot, Date.now()),
      };
    this.indexStatuses();
    const snap = this.snapshot;
    this.reconciler.update(snap, slots, this.orcaRunning, this.diag);
    if (this.orcaRunning) {
      const t0 = Date.now();
      await this.trackAcks();
      phase.focus = Date.now() - t0;
    }
    // Something needs you or finished meanwhile: the next walk of the recent panes starts fresh.
    if (this.recentWalk && this.attentionPanes().tier !== 3) this.recentWalk = null;

    const out = new Map<string, SlotView>();
    for (const s of slots) out.set(s, this.view(s));
    const took = Date.now() - started;
    if (took > 1000) {
      this.diag?.(
        `slow refresh ${took}ms: health ${phase.health}, snapshot ${phase.snapshot}, focus ${phase.focus} (${this.health.fast ? 'socket' : 'CLI'}, ${snap.panes.length} panes)`,
      );
    }
    return out;
  }

  async press(slot: string): Promise<PressResult> {
    const b = this.store.get(slot)?.pane;
    if (!b) return 'unmapped';
    const pane = this.registry.get(b.paneKey, b.executionHostId);
    if (!pane) {
      // The pane is missing for now (a paired server reconnecting after wake): at least bring
      // Orca forward, the key still shows the alert.
      await this.raise?.();
      return 'failed';
    }
    const r = await this.focus(pane);
    if (r === 'focused') this.ack(b.paneKey, 'press');
    return r;
  }

  /**
   * Feeds every agent pane's state into the ack tracker and applies the focus-in-Orca ack
   * (the way highlights clear with notifications off). The focus read is only
   * done when reads are cheap (runtime socket), never as two CLI spawns per poll.
   */
  private async trackAcks(): Promise<void> {
    const now = Date.now();
    const firstSight = !this.sawOrca;
    this.sawOrca = true;
    for (const pane of this.snapshot.panes) {
      const synthetic = !!this.statusByKey.get(pane.paneKey)?.synthetic;
      if ((!pane.agentType && !synthetic && !endedBadly(pane)) || pane.orphaned) continue;
      const state = this.paneState(pane);
      if (state) this.acks.update(pane.paneKey, state, now, firstSight);
    }
    if (!this.health.fast || !this.adapter.focusedPaneKey) {
      this.focusedKey = undefined;
      return;
    }
    const prev = this.focusedKey;
    // The snapshot just read the same worktree and terminal lists: no second round trip.
    this.focusedKey = await this.adapter.focusedPaneKey(FOCUS_FROM_SNAPSHOT_MS).catch(() => null);
    this.noteFocus(this.focusedKey);
    // The user moved to another pane Orca can report: the deck's last focus is over.
    if (this.focusedKey && this.focusedKey !== prev && this.focusedKey !== this.pressedKey) {
      this.pressedKey = null;
    }
    // Only focus arriving acknowledges. Orca keeps reporting its last active pane while the
    // window is in the background, and a pane you are already in when the agent asks has not
    // been looked at since: both must stay highlighted.
    if (this.focusedKey && prev !== undefined && this.focusedKey !== prev) {
      this.ack(this.focusedKey, 'focus');
    }
  }

  /** Derived deck state of a live pane, ignoring acknowledgement. Null when its host is down. */
  private paneState(pane: PaneInfo): DeckState | null {
    if (this.snapshot.omittedHostIds.includes(pane.hostId)) return null;
    return deriveDeckState(this.observe(pane.paneKey, pane, false)).state;
  }

  private indexStatuses(): void {
    this.statusByKey = new Map();
    for (const e of this.snapshot.statuses)
      if (!this.statusByKey.has(e.paneKey)) this.statusByKey.set(e.paneKey, e);
  }

  /** What the deck knows of a pane (`pane` undefined: Orca does not list it now) for `deriveDeckState`. */
  private observe(
    paneKey: string,
    pane: PaneInfo | undefined,
    hostDown: boolean,
    agentType = pane?.agentType ?? null,
  ): PaneObservation {
    const status = this.statusByKey.get(paneKey);
    return {
      orcaRunning: this.orcaRunning,
      found: !!pane,
      connected: pane?.connected ?? false,
      hostDown,
      agentType,
      agent: status
        ? {
            state: status.state,
            outcome: status.outcome ?? null,
            awaiting: status.awaiting ?? null,
          }
        : null,
      exitCause: pane?.exitCause ?? null,
    };
  }

  /** Acknowledges a pane and, once nothing in its worktree is unread any more, clears Orca's dot. */
  private ack(paneKey: string, source: AckSource): void {
    const pane = this.snapshot.panes.find((p) => p.paneKey === paneKey);
    if (!pane) return;
    this.acks.ack(paneKey, source);
    const stillUnread = this.snapshot.panes.some(
      (p) =>
        p.worktreeId === pane.worktreeId &&
        p.paneKey !== paneKey &&
        this.acks.view(p.paneKey, Date.now())?.unread,
    );
    if (!stillUnread && isLocalHost(pane.hostId)) {
      void this.adapter.markWorktreeRead?.(pane.worktreeId)?.catch(() => {});
    }
  }

  /** The key of the deck `keyOf` describes that shows the pane, if any. */
  private keyOnDeck(
    p: Pick<PaneInfo, 'paneKey' | 'hostId'>,
    keyOf: (slot: string) => number | null,
  ): number | undefined {
    return this.store
      .slotsFor(p.paneKey, p.hostId)
      .map(keyOf)
      .find((k): k is number => k !== null);
  }

  /** Panes that can be mapped, grouped by the caller as host > repo > branch > tab > pane. */
  listPanes(keyOf?: (slot: string) => number | null): PaneRow[] {
    const down = new Set(this.snapshot.omittedHostIds);
    const live = new Set(this.snapshot.panes.map((p) => p.paneKey));
    const missing = this.reconciler.missingRemotePanes(live);
    return paneRows([...this.snapshot.panes, ...missing], {
      stateOf: (p) => deriveDeckState(this.observe(p.paneKey, p, down.has(p.hostId))).state,
      hostName: (p) => this.hostName(p.hostId, p.hostName),
      onKey: keyOf && ((p) => this.keyOnDeck(p, keyOf)),
    });
  }

  /**
   * The panes the Orca panel offers for a key: the focused one first, then the rest as listed.
   * `keyOf` turns a slot into the key number it has on the deck the panel draws.
   */
  panelPanes(keyOf: (slot: string) => number | null): Array<PaneRow & { focused: boolean }> {
    return this.listPanes(keyOf)
      .map((p) => ({
        ...p,
        focused: this.isFocused(p),
        ...(this.isLastPressedRemote(p) ? { lastPressed: true } : {}),
      }))
      .sort((a, b) => Number(b.focused || !!b.lastPressed) - Number(a.focused || !!a.lastPressed))
      .slice(0, PANEL_PANES_MAX);
  }

  /** The pane key focused in Orca at the last poll, else the last one that was. */
  currentFocusKey(): string | null {
    return this.focusedKey ?? this.lastFocusedKey;
  }

  /** Whether `pane` is the one focused in Orca (key and host: a remote pane may share ids with a local one). */
  private isFocused(pane: Pick<PaneInfo, 'paneKey' | 'hostId'>): boolean {
    const key = this.currentFocusKey();
    return (
      !!key &&
      this.isFocusedAt(pane, key, this.focusedKey ? this.focusedHost : this.lastFocusedHost)
    );
  }

  private isFocusedAt(
    pane: Pick<PaneInfo, 'paneKey' | 'hostId'>,
    key: string,
    host: string | null,
  ): boolean {
    if (pane.paneKey !== key) return false;
    if (!host || pane.hostId === host) return true;
    // The host Orca names may not be the pane's own id: only trust it when it tells panes apart.
    return !this.snapshot.panes.some((p) => p.paneKey === key && p.hostId === host);
  }

  /**
   * Keeps the last focus for "Map pane" when Orca reports none (the settings view is open). Not when
   * Orca shows a remote host: the last local pane is not the one meant then. Orca marks no worktree
   * active both in its settings and while it shows a paired server, so with paired-server panes
   * around that answer may be a remote pane too.
   */
  private noteFocus(key: string | null): void {
    this.focusedHost = this.adapter.focusHostId ?? null;
    if (key) {
      this.lastFocusedKey = key;
      this.lastFocusedHost = this.focusedHost;
    } else if (
      (this.focusedHost && !isLocalHost(this.focusedHost)) ||
      (!this.focusedHost && this.mayShowPairedServer())
    ) {
      this.lastFocusedKey = null;
      this.lastFocusedHost = null;
    }
  }

  /** The pane last opened from the deck, while Orca shows a paired server with no focus to read. */
  private isLastPressedRemote(pane: Pick<PaneInfo, 'paneKey' | 'hostId'>): boolean {
    return (
      !this.focusedKey &&
      pane.paneKey === this.pressedKey &&
      pane.hostId === this.pressedHost &&
      parseHostId(pane.hostId).kind === 'env' &&
      this.mayShowPairedServer()
    );
  }

  /** No worktree is shown and Orca has paired-server panes: one of them may be the one on screen. */
  private mayShowPairedServer(): boolean {
    return (
      (this.adapter.focusNote ?? '').includes('no-active-worktree') &&
      this.snapshot.panes.some((p) => parseHostId(p.hostId).kind === 'env')
    );
  }

  slotConfig(slot: string): SlotConfig {
    return { paneKey: this.store.get(slot)?.pane?.paneKey ?? null };
  }

  /** The picker's Unassign: the key is emptied (the same as `configure` with no pane). */
  clear(slot: string): void {
    this.diag?.(`slot ${short(slot)} emptied by the picker`);
    this.empty(slot);
  }

  /** Empties a slot: the pane goes, the key keeps its position, and nothing refills it. */
  private empty(slot: string): void {
    this.store.clearPane(slot);
  }

  /** Execution host of the pane on a slot ('local', 'ssh:..', 'env:..'), for the press log. */
  slotHost(slot: string): string | null {
    const b = this.store.get(slot)?.pane;
    return b ? (b.executionHostId ?? LOCAL_HOST) : null;
  }

  /** Pins a pane to a slot (null empties it); a pane lives on one slot at a time. */
  configure(slot: string, c: { paneKey: string | null; hostId?: string | null }): void {
    if (c.paneKey === null) return this.clear(slot);
    const pane = this.registry.get(c.paneKey, c.hostId);
    if (!pane) return;
    const action = this.store.assign(slot, bindingOf(pane));
    this.diag?.(`slot ${short(slot)} pinned to ${c.paneKey} (${action})`);
  }

  /** The pane focused in Orca right now (local runtime), or null when unknown. */
  private async focusedPane(): Promise<PaneInfo | null> {
    const key = await this.adapter.focusedPaneKey?.().catch(() => null);
    if (!key) {
      this.noteFocus(null);
      return null;
    }
    this.noteFocus(key);
    const find = () => this.snapshot.panes.find((p) => this.isFocusedAt(p, key, this.focusedHost));
    let pane = find();
    if (!pane) {
      // The pane may be newer than the last poll.
      this.snapshot = await this.adapter.snapshot().catch(() => this.snapshot);
      this.registry.update(this.snapshot.panes);
      this.indexStatuses();
      pane = find();
    }
    return pane && !pane.orphaned ? pane : null;
  }

  /** A key appeared at `pos`: remember it, and inherit the mapping a key at that position had before. */
  locateSlot(slot: string, pos: SlotPosition, live: ReadonlySet<string>): boolean {
    const inherited = this.store.locate(slot, pos, live, this.seenDevices);
    this.seenDevices.add(pos.device);
    return inherited;
  }

  mappedSlotCount(): number {
    return this.store.mappedCount();
  }

  /**
   * Remote hosts whose mapped tmux panes look like they miss the Orca hook variables (#243). The activity
   * indicator's own statuses (`synthetic`) are not agent state.
   */
  silentTmuxHosts(localEnvOk = false): { hostId: string; name: string; panes: number }[] {
    return this.silentTmux(localEnvOk).map((h) => ({
      hostId: h.hostId,
      name: this.hostDisplayName(h.hostId),
      panes: h.paneKeys.length,
    }));
  }

  /** The tmux hint for the pane on this slot, only when that pane is one of the silent ones (#243); else null. */
  tmuxHintFor(slot: string, localEnvOk = false): string | null {
    const key = this.store.get(slot)?.pane?.paneKey;
    const host = key
      ? this.silentTmux(localEnvOk).find((h) => h.paneKeys.includes(key))
      : undefined;
    if (!host) return null;
    const local = isLocalHost(host.hostId);
    return `${TmuxHint.Reason(this.hostDisplayName(host.hostId), 1, local)}. ${local ? TmuxHint.LocalHint : TmuxHint.Hint}`;
  }

  private silentTmux(localEnvOk = false): SilentTmuxHost[] {
    if (!this.orcaRunning) return [];
    const statusKeys = new Set(
      [...this.statusByKey].filter(([, st]) => !st.synthetic).map(([k]) => k),
    );
    return silentTmuxHosts({
      panes: this.snapshot.panes,
      statusKeys,
      mapped: this.store.mappedPaneKeys(),
      down: new Set(this.snapshot.omittedHostIds),
      now: Date.now(),
      localEnvOk,
    });
  }

  /** Health plus urgent count, from the latest refresh. Omitted hosts keep their keys' last state: not down. */
  overview(): Overview {
    const urgent = this.urgentPanes();
    const next = this.attentionPanes();
    const onKeys = this.store.mappedPaneKeys();
    const down = this.reconciler.downHostsInUse(this.snapshot);
    return {
      mode: !this.orcaRunning ? 'down' : this.health.live ? 'live' : 'degraded',
      version: this.health.version,
      unsupported: this.health.unsupported,
      badResponse: this.orcaRunning && this.readFailure !== null,
      hostsDown: down.length,
      hostsDownNames: down.map((id) => this.hostDisplayName(id)),
      urgent: urgent.length,
      topState: urgent[0]?.state ?? null,
      offDeck: urgent.filter((u) => !onKeys.has(u.pane.paneKey)).length,
      fast: this.health.fast,
      attentionTier: next.tier,
      finished: next.tier === 2 ? next.panes.length : 0,
      finishedOffDeck:
        next.tier === 2 ? next.panes.filter((p) => !onKeys.has(p.paneKey)).length : 0,
    };
  }

  /**
   * Focuses the first pane of the Attention key's current tier (`attentionPanes`); repeated presses walk down the
   * list and wrap around. A new tier, or a new pane at its top, starts the walk again, so a new event is always next.
   */
  async pressAttention(): Promise<PressResult> {
    const { tier, panes } = this.attentionPanes();
    if (panes.length === 0) return 'unmapped';
    const pane = tier === 3 ? this.nextRecent(panes) : this.nextInTier(tier, panes);
    const r = await this.focus(pane);
    if (r === 'focused' && pane) this.ack(pane.paneKey, 'press');
    return r;
  }

  /** Tiers 1 and 2: walk the live list; a new tier or a new pane at its top starts again from the top. */
  private nextInTier(tier: AttentionTier, panes: PaneInfo[]): PaneInfo | undefined {
    this.recentWalk = null;
    const head = `${tier} ${paneId(panes[0])}`;
    if (head !== this.attentionHead) {
      this.attentionHead = head;
      this.attentionCursor = 0;
    }
    this.attentionCursor %= panes.length;
    return panes[this.attentionCursor++];
  }

  /**
   * Tier 3: walk the order frozen at the walk's first press, skipping panes that have gone. A walk starts again after
   * another tier, or after `RECENT_WALK_IDLE_MS` without a press.
   */
  private nextRecent(panes: PaneInfo[]): PaneInfo | undefined {
    const now = Date.now();
    const live = new Map(panes.map((p) => [paneId(p), p]));
    let w = this.recentWalk;
    if (!w || now - w.pressedAt > RECENT_WALK_IDLE_MS || !w.ids.some((id) => live.has(id))) {
      w = { ids: panes.map(paneId), next: 0, pressedAt: now };
      this.recentWalk = w;
    }
    this.attentionHead = '3';
    w.pressedAt = now;
    for (let i = 0; i < w.ids.length; i++) {
      const at = (w.next + i) % w.ids.length;
      const pane = live.get(w.ids[at] ?? '');
      if (pane) {
        w.next = at + 1;
        return pane;
      }
    }
    return undefined;
  }

  private attentionPanes(): { tier: AttentionTier; panes: PaneInfo[] } {
    if (!this.orcaRunning) return { tier: 0, panes: [] };
    const down = new Set(this.snapshot.omittedHostIds);
    const now = Date.now();
    return attentionPanes(this.snapshot.panes, (p) => {
      if (down.has(p.hostId)) return null;
      const av = this.acks.view(p.paneKey, now);
      const status = this.statusByKey.get(p.paneKey);
      return {
        state: deriveDeckState(this.observe(p.paneKey, p, false)).state,
        unread: av?.unread,
        beforeStart: av?.beforeStart ?? false,
        startedAt: status?.stateStartedAt ?? 0,
        seenAt: av?.since ?? 0,
        lastOutputAt: p.lastOutputAt ?? null,
      };
    });
  }

  private urgentPanes(): UrgentPane[] {
    if (!this.orcaRunning) return [];
    const down = new Set(this.snapshot.omittedHostIds);
    return urgentPanes(
      this.snapshot.panes,
      (p) => deriveDeckState(this.observe(p.paneKey, p, down.has(p.hostId))).state,
      (p) => this.statusByKey.get(p.paneKey)?.stateStartedAt ?? 0,
      (p) => this.acks.view(p.paneKey, Date.now())?.unread,
    );
  }

  private async focus(pane: PaneInfo | undefined): Promise<PressResult> {
    if (!pane) return 'failed';
    // Highlight the key while the switch runs, so a refresh meanwhile does not drop it.
    const before = { key: this.pressedKey, host: this.pressedHost };
    this.pressedKey = pane.paneKey;
    this.pressedHost = pane.hostId;
    // Switch the pane and raise the window concurrently: both are slow subprocess calls.
    const focusPane = (p: PaneInfo) =>
      this.adapter.focus({
        paneKey: p.paneKey,
        hostId: p.hostId,
        handle: p.handle,
        environment: p.environment ?? null,
        worktreeId: p.worktreeId,
        tabId: p.tabId,
        leafId: p.leafId,
      });
    const [first] = await Promise.all([focusPane(pane), this.raise?.()]);
    let r = first;
    if (!r.ok && isStaleHandle(r)) {
      // Orca restarted since the last read and its terminal handles rotated: read the panes again, through the
      // same queue as every refresh, and retry once, only when the pane now has another handle (no loop).
      await this.refresh([], { force: true }).catch(() => {});
      const fresh = this.registry.get(pane.paneKey, pane.hostId);
      if (fresh && fresh.handle !== pane.handle) r = await focusPane(fresh);
    }
    if (!r.ok && this.pressedKey === pane.paneKey) {
      this.pressedKey = before.key;
      this.pressedHost = before.host;
    }
    return r.ok ? 'focused' : 'failed';
  }

  private view(slot: string): SlotView {
    const b = this.store.get(slot)?.pane;
    // Orca down: every slot looks empty (the Status key says why); mappings stay for the recovery.
    if (!b || !this.orcaRunning)
      return { state: 'unmapped', stale: false, label: '', line2: lineTwo('unmapped') };
    const pane = this.registry.get(b.paneKey, b.executionHostId);
    // A split tab with unnamed panes: the key says which one it is.
    const suffix = (p: PaneInfo) => {
      const s = paneSuffix(p, this.snapshot.panes);
      return s ? ` · ${s}` : '';
    };
    const status = this.statusByKey.get(b.paneKey);
    const hostDown = this.snapshot.omittedHostIds.includes(b.executionHostId ?? LOCAL_HOST);
    // Trust the live agentType while the pane exists (agent exited -> plain shell); lastKnown only when offline.
    const liveAgent = pane ? (pane.agentType ?? null) : (b.lastKnown.agent ?? null);
    // tmux hides its agents from Orca (stablyai/orca#7797): without hook state the pane is "tmux", not a stale harness.
    const kind = liveAgent ?? (pane && TMUX_TITLE.test(pane.title) ? 'tmux' : null);
    const d = deriveDeckState(
      this.observe(b.paneKey, pane, hostDown, liveAgent),
      this.lastKnown.get(slot),
    );
    if (!d.stale) this.lastKnown.set(slot, d.state);
    // An acknowledged completion reads as idle ("done 12m"), but only while
    // the pane is still in that state: offline (Orca quit, pane gone) must show as offline.
    const av = d.stale ? undefined : this.acks.view(b.paneKey, Date.now());
    const acked =
      av && av.state !== av.from && av.state === 'idle' && av.from === d.state ? av : undefined;
    const shown = acked ? 'idle' : d.state;
    return {
      state: shown,
      stale: d.stale,
      label: labelOf(b, pane && suffix(pane)),
      agent: kind,
      host: this.hostName(b.executionHostId, b.lastKnown.host),
      focused:
        !!pane &&
        ((this.focusedKey && this.isFocused(pane)) ||
          (!this.focusedKey && this.pressedKey === pane.paneKey)),
      line2: acked
        ? `done ${acked.doneMinutes ?? 0}m`
        : lineTwo(d.state, {
            elapsedMs: status ? Date.now() - status.stateStartedAt : 0,
            agentName: kind,
          }),
    };
  }
}
