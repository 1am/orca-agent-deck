# Working with tmux

Orca tracks agents per Orca pane. tmux hides the agents from Orca's process scan and, by default, gives every agent in a tmux server the pane key of the Orca pane that started the server. Follow this setup so each Orca pane gets its own key on the Stream Deck. Background and upstream status: `docs/known-issues.md` (tmux section).

## What works in 1.2.0, and what waits on Orca

| Case | State |
| ---- | ----- |
| tmux in a local Orca pane, one agent per session | Works (Claude Code, Codex with `--no-daemon`, Pi) with the reference config. |
| tmux on a paired server | Works with the same config on that host (checked live). A remote host's missing setup shows as a note in the Setup list and the key's settings. |
| tmux in an Orca SSH workspace without an Orca server on the host | Not supported: Orca lists no terminals for such a workspace, so no key can show it (checked live). With an Orca server deployed on the host (Orca's "Remote" hosts), it works like a paired server. |
| Plain ssh from a pane, also from tmux in a pane | Works with `scripts/orca-ssh.sh` (section "ssh from a pane"). |
| Several agents in one session (windows) | Waits on Orca: the key follows the first Claude; keep one agent per session. |
| A detached session | Waits on Orca: the pane keeps showing the agent's state; locally it may go idle for a while first. |
| A session attached from another Orca pane | Waits on Orca: the old pane keeps the state, the new one stays dark. Restart the agent in the new pane, or keep the session in the pane it started in. |

## Setup

1. **Use the reference config.** `docs/assets/tmux-example.conf` has the whole recommended setup; copy it into `~/.tmux.conf`. It does two things:

   - `update-environment` passes the Orca variables from the attaching client into the session, so the agent's hooks reach Orca. Without them a key stays gray (stablyai/orca#32293). The Setup doctor checks this.
   - `extended-keys on` lets modified keys (Shift+Enter and similar) reach the agent inside tmux. Needs tmux 3.2 or newer.

2. **One tmux session per Orca pane.** Attach each Orca pane to its own session, for example `tmux new -A -s cc`. Sessions share the server, but each gets the environment of the pane that attached it.

3. **One agent per session.** Windows inside a session share its environment, so they share one pane key. Several agents in one session overwrite each other's state on a single key.

4. **SSH hosts need the same config.** tmux on a remote host starts from Orca's shell there, so copy `docs/assets/tmux-example.conf` into the remote `~/.tmux.conf` as well. Without it every agent on that host reports to the pane that started the tmux server.

5. **Start Codex with `codex --no-daemon`.** Codex's shared background server otherwise reports every Codex to one pane, also outside tmux (`docs/known-issues.md`).

6. **Restart the agents** after changing the config or session layout. A running process keeps the environment it started with. A fresh tmux server (`tmux kill-server`) is the safest way to pick up the config.

## Check it

Run inside each tmux session:

```
tmux show-environment ORCA_PANE_KEY
```

Each session must print a different value. `orca worktree ps --json` should then list one agent per pane. If two sessions print the same key, they will still share a key on the deck.

Checked (C8, 2026-12-22): with the `update-environment` lines, two local tmux sessions started from two Orca panes each hold their own `ORCA_PANE_KEY`. Not yet seen on the deck with an agent in each.

## ssh from a pane

Plain `ssh host` typed in an Orca pane, or ssh from tmux in a pane, does not carry Orca's hook variables or a way back to Orca's hook port, so an agent started on the remote host reports nowhere. Preferred: open the host as an Orca SSH target or a paired server (no setup, see above). When you want plain ssh, use the helper:

```
orca-agent-deck/scripts/orca-ssh.sh [--no-tmux] [--session NAME] <host>
```

Run it in the Orca pane whose key should show the remote agent (it works the same inside local tmux in that pane, as long as your local `~/.tmux.conf` has the `update-environment` lines above). It:

1. opens one ssh connection with a reverse forward of Orca's hook port (`-R 127.0.0.1:<random remote port>:127.0.0.1:<hook port>`), bound to the remote's loopback;
2. sends this pane's `ORCA_*` variables over ssh stdin into a private temporary file that the remote shell sources and deletes, with the forwarded port in place of the local one and `ORCA_AGENT_HOOK_ENDPOINT` left out (the remote Orca's own endpoint file would override port and token);
3. starts a tmux session (or, with `--no-tmux`, a login shell) there. Start Claude Code, or `codex --no-daemon`, in it, in a folder you trust.

**One `--session NAME` per pane.** When two Orca panes go to the same host, give each its own name (`--session t4`, `--session t5`). With the default name (`orca`) the second run attaches to the first pane's session: the agent there keeps reporting to the first pane's key, and the second key only mirrors the screen and stays without an agent.

State then lands on the key of the pane you ran the script in. `--check` only runs the pre-checks and probes the forward. No sshd change (`AcceptEnv`/`SendEnv`) and no sudo.

Needs on the remote host: tmux, `curl`, and Orca's hook scripts with the Claude / Codex hook config installed (present when Orca, or its server, runs there; a host without Orca has none and the agents report nowhere).

Security: the hook token travels to the remote host, never appears in a command line or log, and is not left in a file. The forward is open to the remote's other users, but every hook needs the token. Use it only on hosts you trust. The remote tmux session keeps the variables after the script ends; kill it with `ssh <host> tmux kill-session -t <name>`.

The Setup list shows a note (`tmux on this machine`, caption `tmux env?`) when a pane on this machine reads tmux and sends no state while another pane does, and your local tmux passes the variables on: the usual cause is an ssh hop without this helper.

## Symptom: one key shows every harness

You have several tmux sessions, harnesses in each, and typing in any of them updates the same key. Cause: all sessions inherited one `ORCA_PANE_KEY` from the tmux server, so Orca holds a single agent entry and the last hook wins. Apply the setup above.
