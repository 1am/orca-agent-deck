import type { PaneInfo } from './adapter.ts';
import { rank } from './priority.ts';
import type { DeckState } from './status.ts';

export type HealthMode = 'live' | 'degraded' | 'down';

/** What the Status and Attention keys show. */
export interface Overview {
  mode: HealthMode;
  version: string | null;
  unsupported: boolean;
  /** Orca answered the health check, but its latest listing did not parse: the panes are the last good read. */
  badResponse: boolean;
  /** Hosts whose panes are currently missing. */
  hostsDown: number;
  /** The same hosts by name (alias, Orca's name, else the id), for the Setup list. */
  hostsDownNames: string[];
  /** Number of panes that need the user (needs_input, awaiting_reply, error). */
  urgent: number;
  /** State of the most urgent pane; null when nothing is urgent. */
  topState: DeckState | null;
  /** Urgent panes that are on no key (overflow): the Attention key shows them as "+N". */
  offDeck: number;
  /** Reads are served by the runtime socket (no CLI spawns). */
  fast: boolean;
  /**
   * What an Attention press walks: 1 = the urgent panes, 2 = finished panes not read yet, 3 = every live pane, most
   * recent first, 0 = no live pane at all.
   */
  attentionTier: AttentionTier;
  /** Tier 2: how many finished panes are unread, and how many of them are on no key. 0 in the other tiers. */
  finished: number;
  finishedOffDeck: number;
}

export interface UrgentPane {
  pane: PaneInfo;
  state: DeckState;
}

export type AttentionTier = 0 | 1 | 2 | 3;

/** What the deck knows of one pane for the Attention key's tiers. */
export interface AttentionFacts {
  state: DeckState;
  /** The current state's episode is unacknowledged (undefined: the deck does not track the pane). */
  unread: boolean | undefined;
  /** The completion was already there when the deck first saw Orca: it counts as read for tier 2. */
  beforeStart: boolean;
  /** When the current state started (ms). */
  startedAt: number;
  /** When the deck saw the current state begin (the ack episode), the same clock for every pane; tier 2 order. */
  seenAt: number;
  /** The pane's last output (ms), when Orca reports it. */
  lastOutputAt: number | null;
}

/** Tier 1 order of the Attention key: errors first, then permission prompts, then questions. */
const NEEDS_YOU: DeckState[] = ['error', 'needs_input', 'awaiting_reply'];

/**
 * What the next Attention press walks, the first tier with any pane in it:
 * 1. needs you: errors, then needs_input, then awaiting_reply, the one waiting longest first;
 * 2. finished and unread: completions the user has not looked at, the one the deck saw finish first first;
 * 3. nothing new: every live pane, agents and plain terminals alike, most recently active first.
 * Tier 0 (no panes) when no pane is live. `facts` returns null for a pane whose host is down.
 */
export function attentionPanes(
  panes: readonly PaneInfo[],
  facts: (pane: PaneInfo) => AttentionFacts | null,
): { tier: AttentionTier; panes: PaneInfo[] } {
  const live = panes
    .filter((p) => !p.orphaned)
    .flatMap((pane) => {
      const f = facts(pane);
      return f ? [{ pane, f }] : [];
    });
  const urgent = live
    .filter(
      ({ pane, f }) =>
        (pane.agentType || endedBadly(pane)) &&
        NEEDS_YOU.includes(f.state) &&
        (f.state !== 'error' || f.unread !== false),
    )
    .sort(
      (a, b) =>
        NEEDS_YOU.indexOf(a.f.state) - NEEDS_YOU.indexOf(b.f.state) ||
        a.f.startedAt - b.f.startedAt,
    );
  if (urgent.length) return { tier: 1, panes: urgent.map((e) => e.pane) };
  const finished = live
    .filter(({ f }) => f.state === 'completed' && f.unread === true && !f.beforeStart)
    .sort((a, b) => a.f.seenAt - b.f.seenAt);
  if (finished.length) return { tier: 2, panes: finished.map((e) => e.pane) };
  const activity = (f: AttentionFacts) => f.lastOutputAt ?? f.startedAt;
  const recent = [...live].sort((a, b) => activity(b.f) - activity(a.f));
  return recent.length ? { tier: 3, panes: recent.map((e) => e.pane) } : { tier: 0, panes: [] };
}

/** The pane's process crashed or exited non-zero: Orca lists it with no agent, but it needs a look. */
export const endedBadly = (p: PaneInfo): boolean =>
  p.exitCause === 'crash' || p.exitCause === 'nonzero';

/**
 * The panes that need you, most urgent state first and, within a state, the one that has waited longest.
 * Permission prompts and questions wait for an answer; an error drops out once acknowledged (`unread` false).
 */
export function urgentPanes(
  panes: readonly PaneInfo[],
  stateOf: (pane: PaneInfo) => DeckState,
  startedAt: (pane: PaneInfo) => number,
  unread: (pane: PaneInfo) => boolean | undefined,
): UrgentPane[] {
  return panes
    .filter((p) => (p.agentType || endedBadly(p)) && !p.orphaned)
    .map((pane) => ({ pane, state: stateOf(pane), lastActivityAt: startedAt(pane) }))
    .filter(
      (e) =>
        e.state === 'needs_input' ||
        e.state === 'awaiting_reply' ||
        (e.state === 'error' && unread(e.pane) !== false),
    )
    .sort((a, b) => rank(a) - rank(b) || a.lastActivityAt - b.lastActivityAt)
    .map(({ pane, state }) => ({ pane, state }));
}
