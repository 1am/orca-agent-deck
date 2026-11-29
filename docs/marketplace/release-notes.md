Version 1.0.0, the first stable release (it includes 0.4.0 and 0.4.1).

- The two plugins now talk over a private socket in your user folder instead of a local network port: nothing else on the computer can reach it, and there is no firewall prompt.
- Breaking change: update the Stream Deck plugin and the Orca plugin together. A 1.0.0 plugin cannot talk to a 0.3 one, and an older one shows "Update Agent Deck for Orca" until you do. Plugins from 0.4.0 on work with each other.
- Orca's status bar shows how many panes need you, the same count as the Attention key.
- Cmd+Alt+K (Ctrl+Alt+K) opens the Agent Deck panel also when the Stream Deck connected after Orca, and the first deck press with the panel open selects that key.
- Keys can take a new look: Classic, Graphite or Jewel (the default), each with an optional High contrast.
- On Windows, a Stream Deck plugin that starts while the Orca plugin is reading its discovery file now connects.
- The Auto-fill button is gone: a key shows the pane you pinned to it, or nothing.

What it does:

- Pane keys show each Orca pane's state (working, needs input, awaiting reply, done, error, offline) and the agent's icon. Press a key to focus that pane.
- The Attention key counts the panes that need you and takes you to the most urgent one.
- The Status key shows setup checks and tells you when the Orca plugin is missing.
- Map keys from the Agent Deck panel in Orca: hold a key, or press Cmd+Alt+K (Ctrl+Alt+K on Windows).
- Works with local panes, SSH hosts and tmux.
- Requires Orca 1.4.248 or newer and the companion Orca plugin.
