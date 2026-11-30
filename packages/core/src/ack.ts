import type { DeckState } from './status.ts';

export type AckSource = 'press' | 'focus';

export interface AckView {
  /** State to show; an acknowledged `completed` is shown as `idle`. Everything else stays until the agent moves on. */
  state: DeckState;
  /** Highlighted until acknowledged (needs_input, awaiting_reply, error, completed). */
  unread: boolean;
  /** Minutes since an acknowledged completion, for "done 12m". */
  doneMinutes: number | null;
  /** The state before acknowledgement (what the episode really was). */
  from: DeckState;
  /** The episode is a completion the deck found when it first saw Orca (see `update`). */
  beforeStart: boolean;
  /** When the deck saw the current state begin (ms). */
  since: number;
}

interface Entry {
  state: DeckState;
  since: number;
  acked: boolean;
  ackedBy?: AckSource;
  beforeStart?: boolean;
}

const HIGHLIGHTED = new Set<DeckState>(['needs_input', 'awaiting_reply', 'error', 'completed']);

/** Tracks acknowledgement per pane. The agent leaving a state resets it. */
export class AckTracker {
  private readonly entries = new Map<string, Entry>();

  /**
   * Feed the derived state; a change of state starts a new, unacknowledged episode. `firstSight`: the deck sees Orca
   * for the first time, so a completion found now happened before it and is marked `beforeStart`.
   */
  update(paneKey: string, state: DeckState, now: number, firstSight = false): void {
    const e = this.entries.get(paneKey);
    if (!e || e.state !== state)
      this.entries.set(paneKey, {
        state,
        since: now,
        acked: false,
        ...(firstSight && !e && state === 'completed' ? { beforeStart: true } : {}),
      });
  }

  /** Any source acknowledges the current episode (a press, or focus in Orca). */
  ack(paneKey: string, source: AckSource): void {
    const e = this.entries.get(paneKey);
    if (e) {
      e.acked = true;
      e.ackedBy = source;
    }
  }

  view(paneKey: string, now: number): AckView | undefined {
    const e = this.entries.get(paneKey);
    if (!e) return undefined;
    const highlighted = HIGHLIGHTED.has(e.state);
    const unread = highlighted && !e.acked;
    const mins = Math.floor((now - e.since) / 60_000);
    // Only a completion can be read away; a question, like a permission prompt, stays until answered.
    const ackedDone = e.state === 'completed' && e.acked;
    return {
      state: ackedDone ? 'idle' : e.state,
      unread,
      doneMinutes: ackedDone ? mins : null,
      from: e.state,
      beforeStart: !!e.beforeStart,
      since: e.since,
    };
  }
}
