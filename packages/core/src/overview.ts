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
}

export interface UrgentPane {
  pane: PaneInfo;
  state: DeckState;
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
