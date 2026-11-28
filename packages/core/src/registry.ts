import type { PaneInfo } from './adapter.ts';

/** paneKey -> current handle map, rebuilt from every pane listing. Handles are never persisted. */
export class PaneRegistry {
  private byKey = new Map<string, PaneInfo>();
  private byHostKey = new Map<string, PaneInfo>();

  update(panes: PaneInfo[]): void {
    this.byKey = new Map(panes.map((p) => [p.paneKey, p]));
    this.byHostKey = new Map(panes.map((p) => [`${p.hostId}\0${p.paneKey}`, p]));
  }

  /** Tab and leaf ids are only unique per host: with `hostId` the pane of that host wins over another with the same key. */
  get(paneKey: string, hostId?: string | null): PaneInfo | undefined {
    return (hostId && this.byHostKey.get(`${hostId}\0${paneKey}`)) || this.byKey.get(paneKey);
  }
}
