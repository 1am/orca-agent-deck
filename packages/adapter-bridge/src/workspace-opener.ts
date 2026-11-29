import { randomBytes } from 'node:crypto';
import { PROTOCOL_VERSION, type MessageFromA } from './protocol.ts';
import type { BridgeServer } from './server.ts';

/**
 * What came of a Bot key press's request to show a folder workspace in Orca's window.
 * `ok`: Orca's window shows it (A's `workspace.open` answered `{ opened: true }`).
 * `no-a`: no plugin A is connected, or it went away before answering.
 * `old-a`: A speaks a bridge minor below 6, so it has no `openWorkspace` (it was never asked).
 * `timeout`: A did not answer in time.
 * `unavailable`: this Orca has no host API to open a workspace (an Orca older than the plugin needs).
 * `refused`: Orca did not open that workspace (unknown id, no window, capability withdrawn).
 */
export type OpenWorkspaceOutcome =
  { ok: true } | { ok: false; reason: 'no-a' | 'old-a' | 'timeout' | 'unavailable' | 'refused' };

/** The minor that has `openWorkspace`; an A below it cannot show a workspace for a key. */
export const OPEN_WORKSPACE_MINOR = 6;

/** How long B waits for A's `openWorkspaceResult`: Orca's renderer answers within a frame or two. */
export const OPEN_WORKSPACE_WAIT_MS = 5000;

/** A folder workspace id as `bots.list` gives it (`folderWorkspaceId`): not empty, no whitespace, no `:`. */
export const folderWorkspaceId = (v: unknown): string | null =>
  typeof v === 'string' && /^[^\s:]{1,200}$/.test(v) ? v : null;

/** `workspace.open` and `workspace.list` name a folder workspace `folder:<id>` (never the runtime's `id:folder:<id>`). */
export const folderWorkspaceRef = (folderWorkspaceId: string) =>
  `folder:${folderWorkspaceId}` as const;

/**
 * Plugin B side of minor 6: asks the connected plugin A to show a folder workspace in Orca's window.
 * B cannot: `workspace.open` is a plugin host API, only A (inside Orca) may call it. One request at a
 * time is the normal case (a key press); each has its own `requestId`, so two presses never share an answer.
 */
export class WorkspaceOpener {
  private readonly bridge: BridgeServer;
  private readonly waitMs: number;
  private readonly log: (msg: string) => void;
  private readonly waits = new Map<string, (r: OpenWorkspaceOutcome) => void>();
  /** The minor 6 is checked against the live connection on every call: A may have been replaced since. */
  constructor(
    bridge: BridgeServer,
    waitMs: number = OPEN_WORKSPACE_WAIT_MS,
    log: (msg: string) => void = () => {},
  ) {
    this.bridge = bridge;
    this.waitMs = waitMs;
    this.log = log;
    bridge.on('message', (m: MessageFromA) => {
      if (m.type !== 'openWorkspaceResult') return;
      const done = this.waits.get(m.requestId);
      if (!done) return;
      this.waits.delete(m.requestId);
      done(m.ok ? { ok: true } : { ok: false, reason: m.reason });
    });
    bridge.on('disconnect', () => {
      for (const [id, done] of this.waits) {
        this.waits.delete(id);
        done({ ok: false, reason: 'no-a' });
      }
    });
  }

  /**
   * Shows the folder workspace `fw` (a `folderWorkspaceId` of `bots.list`). Resolves `refused` without asking
   * A when the id is not one (`null` from `folderWorkspaceId`): nothing else is ever sent over the bridge.
   */
  open(fw: unknown): Promise<OpenWorkspaceOutcome> {
    const id = folderWorkspaceId(fw);
    if (!id) return Promise.resolve({ ok: false, reason: 'refused' });
    const a = this.bridge.connection;
    if (!a) return Promise.resolve({ ok: false, reason: 'no-a' });
    if (a.minor < OPEN_WORKSPACE_MINOR) return Promise.resolve({ ok: false, reason: 'old-a' });
    const requestId = randomBytes(8).toString('hex');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waits.delete(requestId);
        this.log('open workspace: no answer from A');
        resolve({ ok: false, reason: 'timeout' });
      }, this.waitMs);
      timer.unref?.();
      this.waits.set(requestId, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      // The answer is matched by requestId only; nothing of the Bot (name, chat) crosses the bridge.
      const sent = this.bridge.send({
        v: PROTOCOL_VERSION,
        type: 'openWorkspace',
        requestId,
        workspaceId: folderWorkspaceRef(id),
      });
      if (!sent) {
        this.waits.delete(requestId);
        clearTimeout(timer);
        resolve({ ok: false, reason: 'no-a' });
      }
    });
  }
}
