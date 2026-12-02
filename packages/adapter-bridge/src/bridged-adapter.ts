import type {
  AdapterHealth,
  AgentRawState,
  FocusResult,
  OrcaAdapter,
  PaneRef,
  PaneStatusEvent,
  Snapshot,
} from '@orca-agent-deck/core';
import type { BridgeServer } from './server.ts';

const RAW_STATES = new Set<AgentRawState>(['working', 'waiting', 'blocked', 'done', 'idle']);

/** A pushed status plus when B received it (B's clock; `stateStartedAt` may be a remote host's). */
export type PushedStatus = PaneStatusEvent & { arrivedAt: number };

/** Where a pushed status sits in its pane's order: A's delivery time, then `stateStartedAt`. */
type Order = { receivedAt?: number | undefined; stateStartedAt: number };

/**
 * Orders two statuses of one pane: A's delivery time (`receivedAt`, one clock for every pane)
 * decides, `stateStartedAt` only between equal ones or when a side has none (an older Orca plugin).
 * `stateStartedAt` alone is not enough: an agent that goes from waiting back to working in the
 * same turn reports the turn's start again, which is older than the waiting.
 */
function compareOrder(a: Order, b: Order): number {
  if (a.receivedAt !== undefined && b.receivedAt !== undefined && a.receivedAt !== b.receivedAt)
    return a.receivedAt - b.receivedAt;
  return a.stateStartedAt - b.stateStartedAt;
}

/**
 * Latest agent status per pane as pushed by plugin A. Status events are idempotent: a message
 * that comes before the stored one in delivery order (`compareOrder`) never replaces it, so the
 * replay A sends after every reconnect, which carries the original delivery time, cannot move a
 * pane backwards. A repeat of the stored status keeps its first arrival time, and an expired
 * status is never taken back from a replay.
 */
export class BridgeStatusFeed {
  private readonly byPane = new Map<string, PushedStatus>();
  /** paneKey -> order of each stored status. */
  private readonly orderOf = new Map<string, Order>();
  /** paneKey -> order of a status the poll showed was dropped by Orca. */
  private readonly expired = new Map<string, Order>();
  private seenA = false;
  private readonly listeners = new Set<() => void>();
  private readonly bridge: BridgeServer;
  private readonly now: () => number;

  constructor(bridge: BridgeServer, now: () => number = Date.now) {
    this.bridge = bridge;
    this.now = now;
    bridge.on('hello', () => {
      this.seenA = true;
      this.notify();
    });
    bridge.on('disconnect', () => this.notify());
    bridge.on('message', (m) => {
      if (m.type !== 'agentStatus') return;
      if (!RAW_STATES.has(m.state as AgentRawState)) return;
      const order: Order = { receivedAt: m.receivedAt, stateStartedAt: m.stateStartedAt };
      const dead = this.expired.get(m.paneKey);
      if (dead && compareOrder(order, dead) <= 0) return;
      const prev = this.byPane.get(m.paneKey);
      const prevOrder = this.orderOf.get(m.paneKey);
      if (prev && prevOrder) {
        const c = compareOrder(order, prevOrder);
        if (c < 0 || (c === 0 && prev.state === m.state)) return;
      }
      this.byPane.set(m.paneKey, {
        paneKey: m.paneKey,
        state: m.state as AgentRawState,
        outcome: m.outcome ?? null,
        stateStartedAt: m.stateStartedAt,
        agentType: m.agentType ?? null,
        arrivedAt: this.now(),
      });
      this.orderOf.set(m.paneKey, order);
      this.notify();
    });
  }

  /** True once A has said hello since B started. An idle A still counts: its last state stays valid. */
  get hasBridge(): boolean {
    return this.seenA;
  }
  get connected(): boolean {
    return this.bridge.connection !== null;
  }
  status(paneKey: string): PushedStatus | undefined {
    return this.byPane.get(paneKey);
  }
  all(): PushedStatus[] {
    return [...this.byPane.values()];
  }
  /** Forgets a pane's status for good: Orca sends no event when an agent row goes away. */
  expire(paneKey: string): void {
    const order = this.orderOf.get(paneKey);
    if (!this.byPane.has(paneKey) || !order) return;
    this.byPane.delete(paneKey);
    this.orderOf.delete(paneKey);
    this.expired.set(paneKey, order);
  }
  /** Fires on every change; use it to refresh keys without waiting for the next poll. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

/**
 * Steady state = bridge status (push) over the base adapter (panes, handles, focus). The base
 * keeps polling for the pane list. Its own status rows are only used where the bridge has
 * nothing newer, which is also the degraded fallback when A is missing.
 */
export class BridgedAdapter implements OrcaAdapter {
  private readonly base: OrcaAdapter;
  private readonly feed: BridgeStatusFeed;
  private readonly now: () => number;
  /** When the previous poll started; null before the first one. */
  private lastPollAt: number | null = null;

  constructor(base: OrcaAdapter, feed: BridgeStatusFeed, now: () => number = Date.now) {
    this.base = base;
    this.feed = feed;
    this.now = now;
  }

  async health(): Promise<AdapterHealth> {
    const h = await this.base.health();
    return { ...h, live: h.orcaRunning && this.feed.hasBridge ? true : (h.live ?? false) };
  }

  async snapshot(): Promise<Snapshot> {
    const pollAt = this.now();
    const snap = await this.base.snapshot();
    const prevPoll = this.lastPollAt;
    this.lastPollAt = pollAt;
    if (!this.feed.hasBridge) return snap;
    const alive = new Set(snap.panes.map((p) => p.paneKey));
    const merged = new Map(snap.statuses.map((s) => [s.paneKey, s]));
    for (const { arrivedAt, ...pushed } of this.feed.all()) {
      if (!alive.has(pushed.paneKey)) continue; // pane is gone, drop its status
      const polled = merged.get(pushed.paneKey);
      if (!polled && prevPoll !== null && arrivedAt < prevPoll) {
        // Two polls since the push and Orca has no agent row for the pane: the agent is gone.
        this.feed.expire(pushed.paneKey);
        continue;
      }
      if (!polled || pushed.stateStartedAt >= polled.stateStartedAt) {
        // Keep what only the poll knows (tool name, agent type) when the state is unchanged.
        merged.set(pushed.paneKey, {
          ...(polled && polled.state === pushed.state ? polled : {}),
          ...pushed,
          agentType: pushed.agentType ?? polled?.agentType ?? null,
        });
      }
    }
    // A push-only pane (tmux hides the agent from Orca's pane identity) still gets its harness badge.
    const panes = snap.panes.map((p) =>
      p.agentType ? p : { ...p, agentType: merged.get(p.paneKey)?.agentType ?? null },
    );
    return { ...snap, panes, statuses: [...merged.values()] };
  }

  focus(pane: Parameters<OrcaAdapter['focus']>[0]): Promise<FocusResult> {
    return this.base.focus(pane);
  }
  get focusNote(): string {
    return this.base.focusNote ?? '';
  }
  get focusHostId(): string | null {
    return this.base.focusHostId ?? null;
  }
  focusedPaneKey(maxAgeMs?: number): Promise<string | null> {
    return this.base.focusedPaneKey?.(maxAgeMs) ?? Promise.resolve(null);
  }
}

export type { PaneRef };
