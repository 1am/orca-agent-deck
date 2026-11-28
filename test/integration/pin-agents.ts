// A deck set up by hand: the free agent panes pinned to the keys without one, in pane-key order.
import type { DeckController, MappingStore, Snapshot } from '@orca-agent-deck/core';

export function pinAgents(d: DeckController, slots: string[]): void {
  const taken = (d['store'] as MappingStore).mappedPaneKeys();
  const free = (d['snapshot'] as Snapshot).panes
    .filter((p) => p.agentType && !p.orphaned && !taken.has(p.paneKey))
    .sort((a, b) => a.paneKey.localeCompare(b.paneKey));
  for (const s of slots) {
    if (d.slotConfig(s).paneKey) continue;
    const p = free.shift();
    if (!p) break;
    d.configure(s, { paneKey: p.paneKey, hostId: p.hostId });
  }
}

/** A refresh with the free agent panes pinned first (see `pinAgents`). */
export async function refreshPinned(d: DeckController, slots: string[]) {
  await d.refresh(slots);
  pinAgents(d, slots);
  return d.refresh(slots, { force: true });
}
