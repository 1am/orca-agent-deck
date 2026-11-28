import type { PaneInfo } from './adapter.ts';
import { isLocalHost } from './host-id.ts';
import { splitPaneKey } from './pane-key.ts';
import type { DeckState } from './status.ts';

/** One pane the key settings and the Orca panel offer (the `deckState.panes` entry). */
export interface PaneRow {
  paneKey: string;
  /** Execution host id (tab and leaf ids repeat across hosts, so a choice names both). */
  hostId: string;
  /** Host name ("This machine" for a local pane). */
  host: string;
  /** The address behind a connection label, for searching; absent when `host` is already the address. */
  hostAddress?: string;
  remote: boolean;
  repo: string;
  branch: string;
  tab: string;
  /** The pane's name, the same everywhere and unique inside its tab: see `paneName`. */
  name: string;
  agent: string | null;
  state: DeckState;
  /** The key of this deck the pane is on, when the caller can tell. */
  onKey?: number;
  /** The pane Orca has focused (set by `panelPanes`). */
  focused?: boolean;
  /**
   * Orca shows a paired server, which reports no focus, and this is the pane last opened from the deck there:
   * the panel's best guess for a pane to offer first (set by `panelPanes`).
   */
  lastPressed?: boolean;
}

/** The panel lists at most this many panes: the frame stays far under the bridge's 256 KiB. */
export const PANEL_PANES_MAX = 200;

/**
 * A pane's name: its title, else its tab's title. Panes of one tab that end up with the same name get their
 * position in the tab (counted in the order Orca lists the leaves) so no two share one: "Terminal · pane 2".
 * A pane alone in its tab, or with a name of its own, gets no suffix. `panes` is every pane Orca lists.
 */
export function paneName(
  pane: Pick<PaneInfo, 'paneKey' | 'hostId' | 'title' | 'tabTitle'>,
  panes: readonly Pick<PaneInfo, 'paneKey' | 'hostId' | 'title' | 'tabTitle'>[],
): string {
  const base = pane.title || pane.tabTitle || '';
  const suffix = paneSuffix(pane, panes);
  return suffix ? (base ? `${base} · ${suffix}` : suffix) : base;
}

/** "pane N" when another pane of the same tab has the same name, else ''. */
export function paneSuffix(
  pane: Pick<PaneInfo, 'paneKey' | 'hostId' | 'title' | 'tabTitle'>,
  panes: readonly Pick<PaneInfo, 'paneKey' | 'hostId' | 'title' | 'tabTitle'>[],
): string {
  const tab = splitPaneKey(pane.paneKey).tabId;
  const nameOf = (p: Pick<PaneInfo, 'title' | 'tabTitle'>) => p.title || p.tabTitle || '';
  const siblings = panes.filter(
    (p) => p.hostId === pane.hostId && splitPaneKey(p.paneKey).tabId === tab,
  );
  if (siblings.filter((p) => nameOf(p) === nameOf(pane)).length < 2) return '';
  return `pane ${siblings.findIndex((p) => p.paneKey === pane.paneKey) + 1}`;
}

/** The rows of `panes` (orphaned ones left out), named apart inside their tab. */
export function paneRows(
  panes: readonly PaneInfo[],
  o: {
    stateOf: (p: PaneInfo) => DeckState;
    hostName: (p: PaneInfo) => string | null;
    onKey?: ((p: PaneInfo) => number | undefined) | undefined;
  },
): PaneRow[] {
  const all = panes.filter((p) => !p.orphaned);
  return all.map((p) => {
    const onKey = o.onKey?.(p);
    return {
      paneKey: p.paneKey,
      hostId: p.hostId,
      host: o.hostName(p) ?? 'This machine',
      ...(p.hostAddress ? { hostAddress: p.hostAddress } : {}),
      remote: !isLocalHost(p.hostId),
      repo: p.repo ?? '',
      branch: p.branch ?? '',
      tab: p.tabTitle ?? '',
      name: paneName(p, all),
      agent: p.agentType,
      state: o.stateOf(p),
      ...(onKey !== undefined ? { onKey } : {}),
    };
  });
}

/** The rows the Orca panel offers: marked, the focused (or last pressed) pane first, at most `PANEL_PANES_MAX`. */
export function panelRows(
  rows: PaneRow[],
  o: { focused: (p: PaneRow) => boolean; lastPressed: (p: PaneRow) => boolean },
): Array<PaneRow & { focused: boolean }> {
  return rows
    .map((p) => ({
      ...p,
      focused: o.focused(p),
      ...(o.lastPressed(p) ? { lastPressed: true } : {}),
    }))
    .sort((a, b) => Number(b.focused || !!b.lastPressed) - Number(a.focused || !!a.lastPressed))
    .slice(0, PANEL_PANES_MAX);
}
