# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning: [SemVer](https://semver.org/).

## [Unreleased]

## [1.2.2] - 2026-12-24

### Fixed

- **A pane title you set keeps its tab's name.** A pane titled `lead` in the tab `auto-dev` reads `auto-dev · lead` on its key, in the key settings and in the Orca panel, where it read `lead` before. A title equal to the tab's still shows once.

## [1.2.1] - 2026-12-24

### Added

- **core:** agent icons from Orca v1.4.321 (Gemini, MiniMax Code, Reasonix)

## [1.2.0] - 2026-12-20

tmux keys, local and remote. Keys show the state of agents running inside tmux, in a local Orca pane, on an Orca server and in plain `ssh` from a pane, and the Setup list tells you when a host's tmux setup sends states to the wrong key. Panes are named after their tab and Orca's own pane title. What waits on Orca: several agents in one tmux session, and a detached or reattached session (both show the agent on the pane it started in), and Orca SSH workspaces without an Orca server on the host (their panes are not listed, so they cannot be put on a key). See [docs/working-with-tmux.md](docs/working-with-tmux.md). Update the Stream Deck plugin and the Orca plugin together.

### Added

- **A note for remote tmux panes that send no state.** When a pane on an SSH host or paired server reads `tmux` and sends no agent state while another pane on that host does, the Setup list shows `tmux on <host>` with the likely causes (missing `update-environment` on the host, or a session attached from outside Orca). It is a note, not a warning: the Status key does not count it.

- **ssh from a pane keeps the remote agent's state on the pane's key.** `scripts/orca-ssh.sh` forwards Orca's hook port and the pane's hook variables to the remote host (no sshd change), also from tmux in the pane. Recipe, security note and limits in `docs/working-with-tmux.md`. The Setup note "tmux env?" also appears for this machine when a tmux pane sends no state while local tmux is set up right.
- **The remote tmux note also shows in the key's settings** for the pane it concerns.
- **tmux documentation from a live run on local, SSH, paired-server and ssh topologies:** what works and what waits on Orca (several agents per session, detach, reattach) is now stated in `docs/working-with-tmux.md`, `docs/known-issues.md` and `docs/compatibility.md`.

### Changed

- **Pane names put Orca's own pane title after the tab title** (`lead-123 · dev`), on keys, in the key settings and in the Orca panel. A title you set (Set pane title, or a renamed single-pane tab) is shown as is. A pane whose title equals its tab's shows it once, and panes of one tab that still share a name keep the `pane N` suffix. A pane without a title of its own now shows its tab's title on its key, where it showed the branch before.
- **The Stream Deck plugin runs on Node 24 in the Elgato app** (it ran on Node 20) and needs Stream Deck 7.6 or newer (was 7.1). OpenDeck still uses the Node installed on your machine.

### Fixed

- **Keys follow the titles Orca gives each pane.** A key used to take its tab's title, which Orca changes to the focused pane's, so every pane of a tab showed the same name plus "pane N" and changed when you clicked another pane. A key now shows the pane's own Orca title; a title you set with Set pane title, or a tab you renamed that holds only that pane, still comes first.

## [1.1.0] - 2026-12-02

The Attention key becomes one "what next" key: the panes that need you first, then the agents that finished while you were away, then your recent panes. The pane list in the Agent Deck panel follows Orca's sidebar, a key no longer sticks on "needs you" after you answer an agent, and Orca's plugin directory now leads with a photo of a real Stream Deck. Update the Stream Deck plugin and the Orca plugin together to get the "needs you" fix; plugins from 0.4.0 on still work with each other.

### Changed

- **The Attention key is now one "what next" key.** A press goes to the panes that need you, errors first. With none, the key shows the finished agents you have not read yet ("2 finished", in the done colour) and a press takes you to them, the first to finish first. With nothing new, the key stays calm and a press cycles through your panes, agents and plain terminals alike, most recently active first. Orca's status bar still counts only the panes that need you.
- **The pane list in the Agent Deck panel follows the order of Orca's sidebar.** Hosts (this machine first), projects, workspaces (pinned first) and tabs come in the order Orca shows them, in the panel and in a key's settings alike.
- **Graphite is the new default theme and has Jewel's 1.0.0 look; Jewel is brighter and more playful.** A theme you picked yourself stays. Jewel keys are bright two-colour gems (blue while working, green when done, violet when stopped) with a soft gloss, white text and the state word in a chip; the keys that need you flood with sunny yellow, orange or pink. The big bubble in the corner drifts to the right and comes back in from the left, a lap every 3 to 6 minutes at a pace of its own on each key. Graphite takes over the dark keys with a deep tint per state that Jewel had in 1.0.0, so a deck that never picked a theme looks as it did. High contrast works with both and keeps every text at 4.5:1 or more.
- **A photo of a real Stream Deck is now the main picture in Orca's plugin directory**, with three lines on what the plugin does next to it. The deck grid follows as screenshots, in the Graphite and Jewel themes.

### Fixed

- **A key no longer stays on "needs you" after you answer an agent that goes back to work in the same turn.** The Stream Deck plugin now orders an agent's updates by when the Orca plugin delivered them; update both plugins for the fix.

## [1.0.0] - 2026-11-29

The first stable release. It brings together 0.4.0 and 0.4.1, released earlier the same day, and a Windows fix, so these notes list everything since 0.3.2. The two plugins now talk over a private socket instead of a network port, Orca's status bar counts the panes that need you, keys can take a new look (Graphite, Jewel, high contrast), and the Cmd+Option+K shortcut works again after a late Stream Deck connect.

> [!IMPORTANT]
> **Breaking change: update both plugins at the same time.** The Stream Deck plugin (in the Elgato Stream Deck app or in OpenDeck) and the Orca plugin speak a new bridge protocol since 0.4.0, and a 1.0.0 plugin cannot talk to a 0.3 one. In return they connect over a private socket in your user folder that nothing else on the computer can reach, with no network port to pick or configure. Install `orca-agent-deck-1.0.0.streamDeckPlugin` in every Stream Deck app and OpenDeck you use, and `orca-agent-deck-orca-plugin-1.0.0.zip` in Orca. Until both sides are on 0.4.0 or later, Agent Deck shows "Update Agent Deck". Plugins from 0.4.0, 0.4.1 and 1.0.0 work with each other.

### Added

- **Orca's status bar shows how many panes need you.** The Agent Deck button says "2 need you" with a bell, the same count as the Attention key, and goes back to "Agent Deck" when they are answered.
- **Key themes: Classic, Graphite and Jewel, each with an optional High contrast.** Pick the theme in the Agent Deck panel in Orca (Theme, under the keys) or under Appearance in a Pane or Status key's settings, where High contrast is too; every key on every device changes at once. Jewel is the default for new installs and for upgrades; Classic, the look of 0.3, is one pick away and looks exactly as before. Graphite and Jewel keep calm keys dark and flood only the keys that need you, show the key number, the agent's mark, a state icon with its word and a coloured bar; the selected key gets a ring and a brighter gradient. High contrast keeps all text at a 4.5:1 contrast or more.

  ![Pane keys in the Jewel theme](docs/marketplace/gallery-2-overview-1920x960.png)
  ![A full Stream Deck in the Jewel theme](docs/marketplace/gallery-3-deck-1920x960.png)
  ![Jewel keys: press to focus, hold to assign, local or SSH](docs/marketplace/gallery-4-actions-1920x960.png)

### Changed

- **The two plugins now talk over a private socket in your user folder instead of a local network port.** Nothing else on the computer can reach it.
- **Breaking: the Stream Deck plugin (Elgato Stream Deck app or OpenDeck) and the Orca plugin must both be updated together, to 0.4.0 or later.** An older one shows "Update Agent Deck" until you do.

### Fixed

- **Short host names set in the plugin's global settings (`hostAliases`) are no longer lost** whenever a key's mapping is saved.
- **With the Agent Deck panel open, the first press of a deck key now selects that key**, even before any key was chosen in the panel.
- **In OpenDeck, a key you just dropped an Agent Deck action on shows its picture** instead of the default image with "1:" on it, within about 3 seconds.
- **Cmd+Option+K (Ctrl+Alt+K) opens the Agent Deck panel when the Stream Deck connected after Orca.** It used to say "Stream Deck not connected" until the Orca plugin reconnected. Each press now also leaves one line in the plugin log saying how it ended.
- **Panes in a folder workspace (Orca 1.4.280) get their tab found correctly** when the deck switches to them and in the pane list. Their ids contain a colon, which the deck used to cut in the wrong place.
- **On Windows, a Stream Deck plugin that starts while the Orca plugin is reading its discovery file now starts its bridge**, for example OpenDeck started next to the Elgato app. Windows refused to replace the open file, and the new plugin gave up.
- **Agent Deck can be listed in Orca's plugin directory.** The catalog of 0.4.0 still pointed at the listing images of older releases, which no longer matched the new Jewel art, so Orca's checks refused it.

### Removed

- **The `ORCA_DECK_BRIDGE_PORTS` setting.**
- **The Auto-fill button in the key settings.** A key shows the pane you pinned to it, or nothing; Unassign empties it. Auto-fill had been off since 0.1.0, so no key changes.

## [0.4.1] - 2026-11-29

Folded into 1.0.0, which has the full notes. A fix for the Orca plugin directory listing. Coming from 0.3 or earlier, update the Stream Deck plugin (Elgato Stream Deck app or OpenDeck) and the Orca plugin together.

## [0.4.0] - 2026-11-29

Folded into 1.0.0, which has the full notes. Breaking: the Stream Deck plugin (Elgato Stream Deck app or OpenDeck) and the Orca plugin must both be updated together, to 0.4.0 or later.

## [0.3.2] - 2026-11-22

Three fixes for the Agent Deck panel and for keys of paired servers.

### Fixed

- **Deck keys work again right after you hide the Agent Deck panel in Orca.** A tap no longer does nothing for a few seconds.
- **Cmd+Option+K and the Agent Deck status bar button hide the panel again when it is open**, also after it has been on screen for a while.
- **Keys of a paired server recover at the next refresh after a network hiccup, instead of staying grey.** One failed read no longer marks every paired server down, and a refresh that hangs no longer freezes the keys.

### Changed

- **Known issues:** a Codex reply that ends with a question shows as finished; the deck does not read message text to tell.

## [0.3.1] - 2026-11-16

### Changed

- **Orca catalog listing.** A clearer plugin description, a reworded caption and a new desk photo in the gallery.
- **Marketplace materials.** Rewritten listing copy, an OpenDeck description, release notes and a renumbered gallery with the desk image first.
- **Shorter README** with a new demo video.
- **More stable replay tests.** The plugin B replay suite waits for inspector replies to settle before each step.
- **Version 0.3.1** across the Stream Deck plugin, the Orca plugin and their manifests.

### Fixed

- **manifest:** switch to SDKVersion 3 for Marketplace DRM

## [0.3.0] - 2026-11-14

Map keys from inside Orca, see at a glance which agent is on each key, and switch between the Elgato app and OpenDeck without losing your setup.

### Added

- **Agent Deck panel in Orca.** Your deck as a grid of numbered keys in Orca's right sidebar, laid out like the real thing (MK.2, XL, Mini, Neo, ...). Click a key, pick a pane, done. Search panes by title, tab, agent or host. Picking a pane that is already on another key moves it, so a pane is never on two keys.
- **Open the panel from anywhere.** Hold a deck key, click "Agent Deck" in Orca's status bar, run "Agent Deck: Open panel" or press Cmd+Alt+K (Ctrl+Alt+K on Windows and Linux). It opens at the key of the pane you are in. Press again to hide the sidebar. While a key is open in the panel, tapping a deck key selects it there instead of focusing its pane.
- **Agent icons on keys.** Pane keys show the agent's own icon for 40+ agents, among them Codex, Cursor, Gemini, Copilot, OpenCode, Droid, Devin, Amp, Kimi and Cline. Claude Code, plain shells and tmux keep their drawn glyph. The logos belong to their owners, see `NOTICE.md`.
- **Elgato app or OpenDeck, your choice.** The plugin recognizes which app is running on macOS, Windows and Linux, and your key mappings carry over when you switch between them.
- **Clearer setup.** The Status key tells you when the Orca plugin is missing, and the Setup tab has a button that installs it. "Check again" shows that it is running, when it last finished, and names the paired servers it could not reach. Both plugins ask you to update when their versions do not match, instead of failing quietly.
- **Event recording for bug reports.** "Agent Deck: Record events" captures what Orca sends the plugin, for up to 10 minutes or 5 MB. It stores only pane ids, states and timestamps: never terminal content, titles, branch names, paths or tokens.
- **Verified downloads.** Release files carry GitHub build attestations. See "Verify the download" in `docs/install.md`.

### Changed

- **One way to map a key.** Holding a deck key opens the panel at that key, for local, SSH and paired-server panes alike. The deck's own "Assign here" mode is gone. If the panel cannot open, the key says "Map in Orca".
- **Fewer permissions.** The Orca plugin asks only for what it uses. Orca will ask you to accept the access once more on update.
- **Needs Orca 1.4.248 or newer.** Older Orca keeps getting v0.2.2 from the catalog.
- **"Hosts down" counts only hosts you use.** A host counts when it last showed a worktree, terminal or agent, or when a key points to it. An unused SSH host or paired server no longer shows as down.
- **Windows: a key press brings Orca to the front.**
- **"Needs you" everywhere.** A key waiting for permission always reads "needs you", whichever way the status arrived.
- **Lighter animation.** The working spinner is smoother with up to two keys working, and keys with nothing to animate no longer repaint.
- **Same look on every OS.** Key text prefers Liberation Sans and DejaVu Sans, so labels lay out the same on Linux and Windows.

### Fixed

- Switching between the Elgato app and OpenDeck left an orphaned plugin behind and nothing synced. Both sides now notice within a few seconds and reconnect.
- The panel says "The Stream Deck plugin is not running." within about 2 seconds of the plugin going away, and shows the grid again by itself when it is back.
- Mapping a pane while Orca showed an SSH host or paired server mapped the first local pane instead. Remote panes are now matched by host, and "Use the focused pane" follows the pane you actually see.
- A pane could end up on two keys. It is now on one key only, and existing mapping files are cleaned on load.
- An agent that crashed showed as "offline" and the Attention key stayed calm. It now shows as an error and counts.
- A key press during an Orca restart failed. It now retries with the new terminal handle.
- The Status key counted a paired server's runtime peers as hosts down, and missed paired servers whose id needs encoding.
- An Orca plugin installed from a local folder was reported as missing.
- On Windows, an `orca.cmd` launcher on `PATH` would not start with recent Node.
- The Setup tab no longer scrolls sideways, and its result marks render on every system.

## [0.2.2] - 2026-11-12

### Fixed

- A shell tab without a title (common after an Orca restart) no longer breaks the whole listing, which made the Status key say "Orca not running" and emptied the pane keys. Fields Orca leaves out read as defaults, and one bad entry is skipped instead of failing the rest.
- When Orca answers but a listing does not parse, the Status key says "unexpected Orca response" and the keys keep their last good state.
- An SSH host with worktrees but no terminals no longer shows as "host down".

## [0.2.1] - 2026-11-11

Renamed to Agent Deck for Orca.

### Changed

- The plugin is now "Agent Deck for Orca": Orca's plugin directory reserves names that start with "Orca" for official plugins. The Orca commands are "Agent Deck: Map pane to key", "Unmap pane" and "Show status". Plugin ids are unchanged, so existing installs update in place and keep their key mappings.

## [0.2.0] - 2026-11-10

Windows and Linux support.

### Added

- **Windows.** Windows 10 or newer, tested with Stream Deck Neo on Windows 11. Reads Orca over the named pipe and finds the per-user Orca install.
- **Linux through [OpenDeck](https://github.com/nekename/opendeck).** Tested with Stream Deck MK.2 on Ubuntu 22.04, same package, same behaviour. Under X11 with `xdotool` or `wmctrl` installed, a key press raises the Orca window.

### Fixed

- Windows: a missing or empty `APPDATA` no longer puts the bridge and mapping files in the wrong folder, and the plugin no longer looks for `orca` in folders another local account could create.
- Linux X11: only the Orca window is raised, not `orca-ide` windows.
- Windows: the bridge and runtime files must be regular files. A symlink is refused, as on macOS.

## [0.1.2] - 2026-11-08

### Removed

- The bundled Stream Deck Mobile key profile: Orca's plugin catalog rejects releases with binary files. Drag the Pane, Status and Attention actions onto keys instead.

## [0.1.1] - 2026-11-08

### Fixed

- Orca's "Install from Git" works with the repository URL (`https://github.com/1am/orca-agent-deck`).

## [0.1.0] - 2026-11-08

First public release.

### Added

- Pane keys show each pane's state (working, needs input, awaiting reply, done, error, offline) and focus the pane in Orca on press. The focused pane's key is drawn light with a state-coloured frame.
- Hold a key to assign the selected pane, or pick one from the searchable pane picker.
- The Attention key counts the panes that need you. The Status key shows setup checks.
- Shell panes without an agent show working while they print and done when the output stops.
- Panes on SSH hosts and paired Orca servers, with host aliases for SSH hosts.
- Local tmux and tmux in Orca SSH worktrees, one agent per tmux session: see `docs/working-with-tmux.md` and `docs/known-issues.md`.
- Key mappings survive a plugin reinstall.
- The Orca plugin pushes agent status to the deck as it changes, with "Map pane", "Unmap pane" and "Show status" commands.
- Pressing a key raises Orca on macOS without the Accessibility permission.
- Both plugins share one version. GitHub releases ship checksums and `collect-diagnostics.mjs`.
