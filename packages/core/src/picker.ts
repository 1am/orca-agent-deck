import type { PaneInfo } from './adapter.ts';
import { isLocalHost } from './host-id.ts';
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

type NamedPane = Pick<
  PaneInfo,
  'paneKey' | 'hostId' | 'tabId' | 'title' | 'tabTitle' | 'titleSet' | 'tabPanes'
>;

/** Joins the parts of a pane's name. */
const NAME_JOINER = ' · ';

/**
 * A pane's name before any position suffix. A title the user set is used as is. Otherwise Orca's own title for
 * the pane follows the tab's title ("lead-123 · dev"). A tab of one pane that Orca titles after it shows the title
 * once; in a tab of several panes the prefix stays even when a pane's title equals the tab's ("lead · lead").
 * Without a tab title the pane's title stands alone, and the other way round.
 */
export function composePaneName(
  pane: Pick<PaneInfo, 'title' | 'tabTitle' | 'titleSet' | 'tabPanes'>,
): string {
  const title = pane.title || '';
  const tab = pane.tabTitle || '';
  const alone = (pane.tabPanes ?? 1) <= 1;
  if (pane.titleSet || !tab || !title || (title === tab && alone)) return title || tab;
  return `${tab}${NAME_JOINER}${title}`;
}

/**
 * A pane's name: see `composePaneName`. Panes of one tab that end up with the same name get their position in
 * the tab (counted in the order Orca lists the leaves) so no two share one: "Terminal · pane 2". A pane alone in
 * its tab, or with a name of its own, gets no suffix. `panes` is every pane Orca lists.
 */
export function paneName(pane: NamedPane, panes: readonly NamedPane[]): string {
  const base = composePaneName(pane);
  const suffix = paneSuffix(pane, panes);
  return suffix ? (base ? `${base}${NAME_JOINER}${suffix}` : suffix) : base;
}

/** "pane N" when another pane of the same tab has the same name, else ''. */
export function paneSuffix(pane: NamedPane, panes: readonly NamedPane[]): string {
  const tab = pane.tabId;
  const siblings = panes.filter((p) => p.hostId === pane.hostId && p.tabId === tab);
  if (siblings.filter((p) => composePaneName(p) === composePaneName(pane)).length < 2) return '';
  return `pane ${siblings.findIndex((p) => p.paneKey === pane.paneKey) + 1}`;
}

/** Orders two sidebar ranks item by item; a pane without one comes after every pane with one. */
export function compareSidebarRank(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): number {
  if (!a || !b) return Number(!a) - Number(!b);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * The rows of `panes` (orphaned ones left out), named apart inside their tab, in the order of Orca's sidebar
 * (`PaneInfo.sidebarRank`; panes without one keep Orca's order after the rest).
 */
export function paneRows(
  panes: readonly PaneInfo[],
  o: {
    stateOf: (p: PaneInfo) => DeckState;
    hostName: (p: PaneInfo) => string | null;
    onKey?: ((p: PaneInfo) => number | undefined) | undefined;
  },
): PaneRow[] {
  const all = panes.filter((p) => !p.orphaned);
  const sorted = [...all].sort((a, b) => compareSidebarRank(a.sidebarRank, b.sidebarRank));
  return sorted.map((p) => {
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
