import type { PaneInfo, Snapshot } from './adapter.ts';
import { LOCAL_HOST, isLocalHost } from './host-id.ts';
import { composePaneName } from './picker.ts';
import type { MappingStore, PaneBinding } from './mapping.ts';
import type { PaneRegistry } from './registry.ts';

export function bindingOf(p: PaneInfo): PaneBinding {
  const { tabId, leafId } = p;
  const lastKnown: PaneBinding['lastKnown'] = {};
  if (p.repo) lastKnown.repo = p.repo;
  if (p.branch) lastKnown.branch = p.branch;
  if (p.worktreePath) lastKnown.worktreePath = p.worktreePath;
  const name = composePaneName(p);
  if (name) lastKnown.paneTitle = name;
  if (p.agentType) lastKnown.agent = p.agentType;
  if (p.hostName) lastKnown.host = p.hostName;
  return {
    paneKey: p.paneKey,
    worktreeId: p.worktreeId,
    tabId,
    leafId,
    executionHostId: p.hostId,
    lastKnown,
  };
}

/**
 * Keeps the mappings in step with each snapshot: the panes per remote host (a host that drops out for a poll stays
 * listed), the hosts that showed something, retention of panes gone for good, and the remembered labels.
 */
export class Reconciler {
  /** Last seen panes per remote host, so the picker keeps listing a host that drops out for a poll. */
  private remotePanes = new Map<string, PaneInfo[]>();
  /** Hosts that showed something (worktree, terminal, agent) the last time they answered: only these count as down. */
  private busyHosts = new Set<string>();
  private readonly store: MappingStore;
  private readonly registry: PaneRegistry;

  constructor(store: MappingStore, registry: PaneRegistry) {
    this.store = store;
    this.registry = registry;
  }

  update(snap: Snapshot, slots: string[], orcaRunning: boolean, diag?: (m: string) => void): void {
    this.registry.update(snap.panes);
    const byHost = new Map<string, PaneInfo[]>();
    for (const p of snap.panes)
      if (!isLocalHost(p.hostId)) byHost.set(p.hostId, [...(byHost.get(p.hostId) ?? []), p]);
    for (const [h, list] of byHost) this.remotePanes.set(h, list);
    for (const h of [...this.remotePanes.keys()])
      if (!byHost.has(h) && !snap.omittedHostIds.includes(h)) this.remotePanes.delete(h);
    if (!orcaRunning) return;
    if (snap.busyHostIds) this.trackBusyHosts(snap);
    // A pane that is only temporarily missing (host down) must keep its mapping.
    const keep = new Set(snap.panes.map((p) => p.paneKey));
    for (const s of slots) {
      const b = this.store.get(s)?.pane;
      if (b && snap.omittedHostIds.includes(b.executionHostId ?? LOCAL_HOST)) keep.add(b.paneKey);
    }
    const before = new Map(slots.map((x) => [x, this.store.get(x)?.pane?.paneKey]));
    for (const c of this.store.reconcile(keep))
      diag?.(`slot ${c.slice(0, 6)} freed: pane ${before.get(c)} gone`);
    this.refreshBindings(slots);
  }

  /** Panes of remote hosts that the latest listing left out. */
  missingRemotePanes(live: ReadonlySet<string>): PaneInfo[] {
    return [...this.remotePanes.values()].flat().filter((p) => !live.has(p.paneKey));
  }

  /** The host name Orca last gave for a remote host, if any. */
  seenHostName(hostId: string): string | undefined {
    return this.remotePanes.get(hostId)?.find((p) => p.hostName)?.hostName ?? undefined;
  }

  /** A host that answered keeps its mark only while it shows something; one that is down keeps the last one. */
  private trackBusyHosts(snap: Snapshot): void {
    const busy = new Set(snap.busyHostIds);
    const quiet = new Set([...snap.omittedHostIds, ...(snap.downHostIds ?? [])]);
    for (const h of busy) this.busyHosts.add(h);
    for (const h of [...this.busyHosts])
      if (!busy.has(h) && !quiet.has(h)) this.busyHosts.delete(h);
  }

  /**
   * Down hosts that matter: ones that showed something when they last answered, or that a key is
   * mapped to (that survives a restart while the host is down). A configured host the user does
   * not use is not "down".
   */
  downHostsInUse(snap: Snapshot): string[] {
    const down = snap.downHostIds ?? snap.omittedHostIds;
    if (!snap.busyHostIds) return down;
    const mapped = new Set(this.store.bindings().map((b) => b.executionHostId ?? LOCAL_HOST));
    return down.filter((h) => this.busyHosts.has(h) || mapped.has(h));
  }

  /** Keeps the remembered label data of mapped panes current (titles change while mapped). */
  private refreshBindings(slots: string[]): void {
    for (const s of slots) {
      const cur = this.store.get(s);
      const pane = cur?.pane && this.registry.get(cur.pane.paneKey, cur.pane.executionHostId);
      if (!cur?.pane || !pane) continue;
      const fresh = bindingOf(pane);
      if (JSON.stringify(fresh.lastKnown) !== JSON.stringify(cur.pane.lastKnown)) {
        this.store.set(s, { ...cur, pane: { ...cur.pane, lastKnown: fresh.lastKnown } });
      }
    }
  }
}
