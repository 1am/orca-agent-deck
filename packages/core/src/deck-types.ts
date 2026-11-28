import type { DeckState } from './status.ts';

export type AssignReason =
  | 'noFocusedPane'
  | 'deckOffline'
  /** A panel click named a key that does not exist on the deck. */
  | 'noSuchKey'
  /** A panel click named a key that already shows a pane, without asking to replace it. */
  | 'occupied'
  /** A panel click named a pane Orca does not list (it closed meanwhile). */
  | 'noSuchPane';

/** The outcome of a panel click on a key (`assignPane`, `unmapSlot`). */
export type AssignResult =
  | {
      ok: true;
      slot: string;
      /** `moved`: the pane was on another slot and left it (a pane is on one key only). `unmapped`: the key was emptied. */
      action: 'mapped' | 'moved' | 'unmapped';
    }
  | { ok: false; reason: AssignReason };

export interface SlotView {
  state: DeckState;
  stale: boolean;
  /** Key line 1: project/branch or pane title. */
  label: string;
  /** Key line 2: state text. */
  line2: string;
  agent?: string | null;
  /** Short host name for remote panes. */
  host?: string | null;
  /** Orca has this pane selected (local panes only: Orca does not publish remote focus). */
  focused?: boolean;
}

/** What the Property Inspector shows for one slot. */
export interface SlotConfig {
  paneKey: string | null;
}

export type PressResult = 'focused' | 'failed' | 'unmapped';

/** Brings the Orca window to the front; must not throw. */
export type Raise = () => Promise<unknown>;
