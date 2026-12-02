# Install Agent Deck for Orca from the release packages

Nothing here needs the repo; only the diagnostics script needs Node 18 or newer.

## Quick start

About 5 minutes. You need Orca, the Elgato Stream Deck app (or OpenDeck on Linux) and a Stream Deck (see "You need" below).

1. **Stream Deck plugin.** Download `orca-agent-deck-<version>.streamDeckPlugin` from the [latest GitHub release](https://github.com/1am/orca-agent-deck/releases/latest) and double-click it. The Elgato app installs it. On Linux, install the same file from OpenDeck's plugin manager. Drag the Pane, Status and Attention actions from the "Agent Deck for Orca" category onto keys.
2. **Orca plugin.** With Orca running, run this in a terminal:

   ```sh
   open 'orca://plugins/1am.agent-deck?catalog=https://github.com/1am/orca-agent-deck.git'
   ```

   On Linux use `xdg-open` instead of `open`. Orca opens the plugin page. Read and accept the access consent: the plugin runs its own code, and reads agent status. It asks for nothing else. Orca updates it from the same catalog.

   Without the terminal: in Orca go to Settings, Plugins, Install from Git, and paste `https://github.com/1am/orca-agent-deck`. Orca installs the newest release tag.
3. In Orca open the command palette and run "Agent Deck: Show status".
4. Look at the Status key on the deck. Green "OK" with "live" and the Orca version means everything is connected. Anything else shows a short caption: see [troubleshooting](troubleshooting.md).
5. Start an agent in an Orca pane. To pin the pane you are in to a key, hold a free Pane key (about 1 second). To pick a pane from a list, or to assign a pane on a paired server, use the key's settings in the Elgato app.
6. Press a Pane key to focus that pane in Orca.

### More agents than keys

A plugin cannot change the page of a Stream Deck profile, so Agent Deck for Orca has no page keys of its own. Use the Elgato app's built-in Page or Folder navigation keys to add pages. The Attention key counts every pane that needs you, on any page, and adds `+N` for those that are on no key at all, so an urgent pane on another page is never hidden. Press the Attention key to focus the most urgent pane, errors first, and again for the next one. With nothing urgent it shows the finished agents you have not read yet (press to read the next), and with nothing new it cycles through your panes, most recently active first.

### Key look

Pick how every Agent Deck key looks, on every device, at once: in the Agent Deck panel in Orca (the Theme select under the keys), or in the Elgato app (or OpenDeck) by selecting a Pane or Status key and opening its settings, where the Appearance group has the theme and High contrast. Both show the same choice.

- **Key theme.** Graphite (the default) is the quiet one: calm keys stay dark with a deep tint per state and a coloured bar at the bottom, and only the keys that need you flood with their colour. Jewel makes every key a bright two-colour gem: blue while working, green when done, violet when stopped, with white text and the state icon and word in a chip at the bottom; the keys that need you (needs input, asks you, error) flood with a sunny yellow, orange or pink and dark text. On both, each key has its number, the agent's mark and the state icon with a word. Classic is the look Agent Deck had before 0.4.0: the whole key in its state colour.
- **High contrast** (key settings only). Works with every theme: white text, brighter state colours, a thicker bar, and text that keeps at least a 4.5:1 contrast with its background.

On Graphite and Jewel the Status key shows ORCA on top and a shorter caption (for example "not running" or "1.4.256 too old"); the captions in [troubleshooting](troubleshooting.md) are the Classic ones. The choice is stored in the plugin's settings and stays across restarts.

Versions and platforms that have been tested: [compatibility](compatibility.md).

## You need

- Orca 1.4.248 or newer, with the `orca` shell command registered (Orca: Settings, register CLI).
- The Elgato Stream Deck app 7.1 or newer (macOS, Windows) or [OpenDeck](https://github.com/nekename/opendeck) (Linux), and a Stream Deck.
- Linux only, to raise the Orca window on press: `xdotool` or `wmctrl` (`sudo apt install xdotool`), under an X11 session. Not available on Wayland.
- macOS 13 or newer, Windows 10 or newer, or Linux (tested on Ubuntu 22.04). Pane raising on press works on macOS, and on Linux under X11 with `xdotool` or `wmctrl` installed.
- Orca notifications can stay off. Agent Deck for Orca does not use them.

## Release files

- `orca-agent-deck-<version>.streamDeckPlugin` - the Stream Deck plugin
- `orca-agent-deck-orca-plugin-<version>.zip` - the Orca plugin, for the offline install only
- `collect-diagnostics.mjs` - for bug reports (see Logs); needs Node 18 or newer
- `SHA256SUMS` - check with `shasum -a 256 -c SHA256SUMS` (`sha256sum -c SHA256SUMS` on Linux; see Verify the download)

The packages are not notarized by Apple (no native code), so macOS may warn when you open them; see Verify the download for who built them.

## Verify the download

Every release file is signed by GitHub as built from this repository's release workflow (build attestation).

1. With the [GitHub CLI](https://cli.github.com): `gh attestation verify <file> --repo 1am/orca-agent-deck`. It must say the verification succeeded.
2. Without it: `shasum -a 256 -c SHA256SUMS` in the folder with the downloads (this checks the files against the list, not who made the list).

A changed file fails both checks. The Orca plugin installed from the catalog needs neither: Orca pins the commit.

## Offline install of the Orca plugin

Unzip `orca-agent-deck-orca-plugin-<version>.zip` into a folder you keep, since Orca loads it from there. Then in Orca go to Settings, Plugins, install from local path, and pick that folder.

## How the two plugins find each other

The Stream Deck plugin listens on a socket that only your user account can open: `~/.orca-deck/bridge.sock` on macOS and Linux, the named pipe `\\.\pipe\orca-deck-<your user name>` on Windows. It writes where it listens, with a fresh token, to `~/.orca-deck/bridge.json` (`%APPDATA%\orca-deck\bridge.json` on Windows). The Orca plugin reads that file and connects. No network port is opened, so there is no firewall prompt and nothing to configure. Both plugins must be 0.4.0 or newer: older ones used a network port and cannot talk to these.

## Permissions

Agent Deck for Orca needs no macOS permission of its own. It reads Orca through the local runtime socket, finds the `orca` command at fixed paths (no login shell), and raises the Orca window with `open -b` (macOS), which needs nothing. You should see no Files and Folders, Automation, Accessibility or Local Network dialog from it. If you do, please report it with the dialog text.

## tmux

If your agents run inside tmux, read `docs/working-with-tmux.md` first. The reference config is `docs/assets/tmux-example.conf`.

## Logs

- Orca plugin: `~/.orca-deck/plugin-a.log` (on Windows `%APPDATA%\orca-deck\plugin-a.log`), or `orca plugin logs 1am.agent-deck`. "Agent Deck: Show status" shows a one-line summary as a toast and writes the details to the log. Orca's Logs pane in the plugin settings is read once when opened and does not refresh.
- Stream Deck plugin: `~/Library/Application Support/com.elgato.StreamDeck/Plugins/pl.1am.orca-agent-deck.sdPlugin/logs/` (`pl.1am.orca-agent-deck.0.log` is the newest). `~/Library/Logs/ElgatoStreamDeck/` holds only the Elgato app's own log. On Windows the Elgato app's plugins are in `%APPDATA%\Elgato\StreamDeck\Plugins\`. OpenDeck writes the plugin's log to `<its log dir>/plugins/pl.1am.orca-agent-deck.sdPlugin.log` (macOS `~/Library/Logs/opendeck`, Windows `%LOCALAPPDATA%\opendeck\logs`, Linux `~/.local/share/opendeck/logs`).
- When reporting a problem, run `node collect-diagnostics.mjs` (from the release files; in a clone `pnpm diagnostics`) and attach the file it writes. It collects versions and both plugin logs with tokens, home paths and e-mail addresses removed.

## Uninstall

Elgato app: Preferences, Plugins, remove Agent Deck for Orca. Orca: Settings, Plugins, remove Agent Deck for Orca. Remove the Stream Deck plugin first: while it runs it recreates `mappings.json`. "Agent Deck: Uninstall" in Orca's command palette (run it twice within 10 seconds) deletes the data folder `~/.orca-deck/` (`%APPDATA%\orca-deck` on Windows): the bridge file and socket, key mappings, recordings and the plugin log. Or delete that folder by hand.
