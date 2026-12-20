import type { PaneInfo } from './adapter.ts';
import { isLocalHost } from './host-id.ts';

/**
 * Remote tmux env hint (#243). The real `update-environment` check only runs on this machine: nothing in Orca's
 * CLI, runtime or plugin API runs a command on a remote host without opening a terminal there
 * (docs/wp3-remote-tmux-hint.md). On a remote host the deck can only see the symptom: a pane that reads tmux and
 * sends no agent state while another pane of the same host does.
 */

/** A pane Orca titles `tmux` runs a tmux client. */
const TMUX_TITLE = /^tmux\b/;

/** How recently a tmux pane must have printed to count as live (the tmux status line redraws on its own). */
export const TMUX_LIVE_MS = 10 * 60_000;

/** What the hint is made of: the Setup row and the key's settings use the same ids and text. */
export const TmuxHint = {
  CheckId: 'tmux-env-remote',
  Label: 'tmux on',
  Caption: 'tmux env?',
  /** The name of this machine in the texts below. */
  ThisMachine: 'this machine',
  Reason: (hostName: string, panes: number, local = false) =>
    `${panes === 1 ? 'A tmux pane' : `${panes} tmux panes`} on ${hostName} read${panes === 1 ? 's' : ''} tmux and send no agent state, while other panes ${local ? 'do' : 'on that host do'}. ${
      local
        ? "tmux here passes Orca's variables on, so if an agent runs there over ssh (plain ssh, or ssh inside tmux) it has none of them"
        : "If an agent runs there, tmux on that host may not pass Orca's variables to it"
    }`,
  /** The fix for a pane on this machine: the checked local tmux is fine, so the ssh hop or an outside attach is the cause. */
  LocalHint:
    'For an agent started over ssh from a pane, use the ssh helper from docs/working-with-tmux.md (section "ssh from a pane"), or an Orca SSH target or a paired server instead. A session last attached from a terminal outside Orca also loses the variables: detach it, attach it from this Orca pane and restart the agent.',
  Hint: 'On that host, add to ~/.tmux.conf: set -ga update-environment "ORCA_AGENT_HOOK_PORT ORCA_AGENT_HOOK_TOKEN ORCA_AGENT_HOOK_ENDPOINT ORCA_PANE_KEY", then start a new tmux server (tmux kill-server). A session last attached from a terminal outside Orca also loses the variables: detach it, attach it from this Orca pane and restart the agent. Full setup: docs/working-with-tmux.md',
} as const;

export interface SilentTmuxHost {
  hostId: string;
  /** Mapped panes of the host that read tmux and send no state. */
  paneKeys: string[];
}

export interface SilentTmuxInput {
  panes: readonly Pick<
    PaneInfo,
    'paneKey' | 'hostId' | 'title' | 'agentType' | 'lastOutputAt' | 'orphaned'
  >[];
  /** Pane keys that have a status (polled or pushed). */
  statusKeys: ReadonlySet<string>;
  /** Pane keys shown on a key. */
  mapped: ReadonlySet<string>;
  /** Hosts Orca does not answer for. */
  down: ReadonlySet<string>;
  now: number;
  /** This machine's tmux was checked and passes the hook variables on: its silent tmux panes are then hinted too. */
  localEnvOk?: boolean;
}

/**
 * Hosts whose mapped tmux panes look like they miss the Orca hook variables: the host is up, another pane
 * on it has agent state (so its hook path works), and a mapped pane that reads tmux has none and printed recently.
 * A silent tmux pane may also just have no agent in it; the hint says "if an agent runs there".
 */
export function silentTmuxHosts({
  panes,
  statusKeys,
  mapped,
  down,
  now,
  localEnvOk = false,
}: SilentTmuxInput): SilentTmuxHost[] {
  const byHost = new Map<string, typeof panes>();
  for (const p of panes) {
    if (p.orphaned || (isLocalHost(p.hostId) && !localEnvOk) || down.has(p.hostId)) continue;
    byHost.set(p.hostId, [...(byHost.get(p.hostId) ?? []), p]);
  }
  const hasState = (p: (typeof panes)[number]) => !!p.agentType || statusKeys.has(p.paneKey);
  const out: SilentTmuxHost[] = [];
  for (const [hostId, onHost] of byHost) {
    const silent = onHost.filter(
      (p) =>
        mapped.has(p.paneKey) &&
        TMUX_TITLE.test(p.title) &&
        !hasState(p) &&
        typeof p.lastOutputAt === 'number' &&
        now - p.lastOutputAt < TMUX_LIVE_MS,
    );
    // The sibling that proves the host delivers state is another pane than the silent ones.
    const sibling = onHost.some((p) => hasState(p) && !silent.includes(p));
    if (silent.length && sibling) out.push({ hostId, paneKeys: silent.map((p) => p.paneKey) });
  }
  return out;
}
