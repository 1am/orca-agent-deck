# Compatibility

"Tested" means someone ran it on that setup. "Untested" means it may work and nobody has checked. Reports from untested setups are welcome.

## Platform

| | Status |
|---|---|
| macOS | Tested (macOS 15). macOS 13 or newer is the declared minimum. The 0.4.0 socket bridge was tested on macOS 15.1.1 in the Elgato app 7.6.1. |
| Windows | Tested (Windows 11, Orca 1.4.255, with 0.2.0). Windows 10 or newer is the declared minimum. The 0.4.0 named pipe bridge was tested on Windows 10 19045 in the Elgato app 7.6.1 and in OpenDeck (on Node 20 and on the system Node 26). Pressing a key focuses the pane but does not raise the Orca window. |
| Linux | Tested with 0.2.0 (Ubuntu 22.04, in OpenDeck); the 0.4.0 socket bridge has not been run on Linux yet. Pressing a key focuses the pane; the Orca window is raised too under X11 with `xdotool` or `wmctrl` installed, not on Wayland. |

## Stream Deck

| | Status |
|---|---|
| Stream Deck Mobile (6 keys) | Tested |
| Stream Deck MK.2 hardware | Tested by the maintainer, on macOS and on Ubuntu 22.04 in OpenDeck |
| Stream Deck Neo hardware | Tested on Windows 11 with the Elgato Stream Deck app 7.4.2 |
| Other Stream Deck hardware | Untested |
| OpenDeck | Tested on Ubuntu 22.04 with Stream Deck MK.2; the plugin behaves the same as in the Elgato app. Each release is meant to pass the dual-host smoke checklist in both hosts; results go in the table below. |
| Other hosts | Untested |
| Elgato Stream Deck app 7.6 or newer | Required (the plugin runs on the app's Node 24). Tested with 7.4.2 (Windows 11), 7.6.1 (macOS 15.1.1, Windows 10) and 8.0.0 (macOS) |

## Orca

| | Status |
|---|---|
| 1.4.248 | Minimum, set by the Orca plugin (status bar button): older Orca refuses to install it. Before 1.4.245 the deck also shows "Orca x.y.z too old". |
| 1.4.245 to 1.4.251 | Tested |
| 1.4.252 to 1.4.279 | 1.4.257 and 1.4.265 used on macOS for the checks in [known-issues.md](known-issues.md); the versions in between are untested |
| 1.4.280 | Tested on macOS (2026-11-28): the contract tests against the running Orca and the Orca plugin's scenarios on Orca's own test kit pass |
| 1.4.315 | The 1.2.0 tmux checks ran live on macOS (2026-12-20, Claude Code, Codex, Pi; local panes, a paired server, an Orca restart). The contract tests were not run against it. |
| Other versions newer than 1.4.280 | Untested. Newer Orca versions are expected to work, and the Status key shows the version it sees. |

## Harnesses

Agent Deck for Orca draws what Orca reports, so each harness depends on Orca's agent hooks. Keys carry a small badge for the harness: a pictogram for Claude Code, Codex, Pi, OpenCode, Droid, Devin, Gemini, Copilot, Cursor and Amp, and a letter for any other agent (two letters when two agents start alike, such as Cl and Cr). The state shows either way.

| Harness | Reported states | Notes |
|---|---|---|
| Claude Code | working, needs input, done (success, failure, stopped), "asks you" when a turn ends with a question | Tested |
| Codex | Same states if Orca's Codex hooks are on | Partly tested (2026-11-07): states arrive, but Codex's shared background server reports them to one pane; start Codex with `codex --no-daemon` (not yet verified end to end, see [known-issues.md](known-issues.md)). Hooks must be enabled in Orca first. |
| Pi | Top-level state only: working, needs input, done | Reported through Orca's managed Pi extension; tested on Orca 1.4.245 |
| Others | Whatever Orca reports | Untested |

State names follow the colours on the key: working (blue), needs input (amber), asks you (orange), done (green), error (red), stopped (purple-grey), idle (grey). The mapping from Orca's states is in `packages/core/src/status.ts`.

## Agent icons on the keys
The badge on a pane key shows the agent's icon from Orca (see `NOTICE.md` for the attribution), read from Orca v1.4.281: aider, amp, ante, antigravity, aug, autohand, cline, codebuddy, codebuff, codex, command-code, continue, copilot, crush, cursor, devin, droid, dsh, freebuff, goose, grok, hermes, jcode, kilo, kimi, kiro, mimo-code, mistral-vibe, muse, omp, openclaude, openclaw, opencode, pi, prime-agent, qoder, qwen-code, rovo, trae, zcode. Solid favicons and round logos are shown as they are on the badge disc; logos on a transparent background take the key's colour. Claude Code, Gemini (Orca dropped its icon in 1.4.281), plain shells and tmux use our own glyphs, and an agent without an icon shows its first letter (two when another starts alike). The icons are PNGs and SVG paths inside the key image: not yet checked on a real Stream Deck in either host app.

## Hosts

| | Status |
|---|---|
| Local panes | Tested |
| SSH hosts with an Orca server deployed on them (Orca's "Remote" hosts) | Tested. Their panes are read like any paired server's. |
| Orca SSH workspaces without an Orca server on the host | Not visible. Orca's CLI and runtime list no terminals for them, so the deck has no pane to put on a key. Open the host through its Orca server, or use the `orca-ssh.sh` helper from a local pane. |
| Paired Orca servers | Tested, with limits: slower updates, no hold-to-assign. See [known-issues.md](known-issues.md). |
| tmux | Tested (Claude Code, Codex, Pi) locally and on a paired server, with one agent per tmux session; an Orca SSH workspace without an Orca server on the host is not visible to the deck (see Hosts). Several agents in one session share one key, and a detached or reattached session keeps lighting the pane it started in: both wait for Orca. See [working-with-tmux.md](working-with-tmux.md). |
| Plain ssh from a pane, also nested in tmux | Works with the `orca-ssh.sh` helper (Claude, Codex, Pi tested). Needs Orca's hook scripts on the remote host. See [working-with-tmux.md](working-with-tmux.md). |

## Host x version x device

Filled from the dual-host smoke runs, one row per run.

| Host | Host version | Device | Agent Deck for Orca | Result |
|---|---|---|---|---|
| Elgato Stream Deck app | 7.4.2 | MK.2 | | not run |
| Elgato Stream Deck app | 7.4.2 | Neo | 0.2.0 | OK on Windows 11 (Orca 1.4.255): plugin loads, bridge connects, keys render and focus panes |
| OpenDeck (Linux) | | MK.2 | 0.2.0 | OK on Ubuntu 22.04: plugin loads, bridge connects, keys render and focus panes, same as in the Elgato app |
| OpenDeck (macOS) | | MK.2 | | not run |
| Elgato Stream Deck app (macOS 15.1.1) | 7.6.1 | | bridge soak before 0.4.0 | OK: the socket bridge connects, survives sleep and a 720 s idle window |
| Elgato Stream Deck app (Windows 10 19045) | 7.6.1 | | bridge soak before 0.4.0 | OK: the named pipe connects; a takeover by a new plugin reconnects in 0.5 to 1.2 s |
| OpenDeck (Windows 10 19045) | | | bridge soak before 0.4.0 | OK on Node 20 and the system Node 26, including a switch to and from the Elgato app |

## OpenDeck notes

From a read of OpenDeck v2.14.2 (nekename/OpenDeck, commit `3ddecc1`); no device run yet, the dual-host smoke checklist confirms.

**Manifest decision.** The manifest lists `{"Platform": "windows", "MinimumVersion": "10"}` in `OS`. Do not add a `linux` entry: it is not in the Stream Deck manifest schema (`streamdeck validate` would fail, see ChrisRegado/streamdeck-googlemeet#62), and OpenDeck on Linux already starts a `.js` plugin when `windows` is listed. If a device run shows that is not enough, ship `manifest.linux.json` with `{"OS":[{"Platform":"linux"}]}` instead; `validate` never reads it. Keep `SDKVersion` 3, `Nodejs` 24 (the Elgato CLI's `validate` accepts only 24 or 26 since December 2026) and `Software.MinimumVersion` 7.1: OpenDeck ignores them.

**Host marker.** There is nothing better than the registration values: no env var, argv flag or info field names OpenDeck. The strongest signals, all from `plugins/info_param.rs`: `application.version === "7.1.0"` (hard-coded, 3 parts), `devicePixelRatio === 0` (the Elgato app sends the real ratio), and `platform === "windows"` while `process.platform !== "win32"` (Node plugins are told `windows` on every OS, so the current "platform other than mac/windows means OpenDeck" rule never fires). `platformVersion === "10.0.19045.4474"` is a fourth. The Elgato side (4-part build version, real pixel ratio) is device only.

## Marketplace DRM (SDKVersion 3)

Checked 2026-11-08. The Marketplace DRM needs manifest `SDKVersion` 3, `Software.MinimumVersion` 6.9 or newer and `@elgato/streamdeck` 2 or newer. Since 2026-01-19 Maker Console rejects new plugins without it: the 0.3.0 upload (`SDKVersion` 2) failed on "SDK Compatibility: Version 2 or later" and "DRM protection enabled: No". We ship `SDKVersion` 3 with `MinimumVersion` 7.6 (raised from 7.1 with Node 24 in 1.2.0; 7.6 is the newest the Elgato schema and `@elgato/cli` 1.10.7 accept, 8.0 is rejected) and `@elgato/streamdeck` 3.0.4. DRM is applied by Maker Console after upload, not by `streamdeck pack`, so the GitHub release build is not encrypted.

- The plugin does not write into its `.sdPlugin` folder: the mapping file is `~/.orca-deck/mappings.json` (`src/mapping-file.ts`), and the plugin does not read its own manifest at runtime.
- OpenDeck's manifest struct (`src-tauri/src/plugins/manifest.rs`) has no `SDKVersion` field and does not reject unknown fields, so the value should not matter to it.

Decision (2026-11-16): switch to `SDKVersion` 3, because the Marketplace requires it. Before the first Marketplace release, run the dual-host smoke checklist on the packed plugin in the Elgato app and in OpenDeck. Then upload to Maker Console with "Publish after review" off, download the DRM build from the Versions tab, and smoke-test that one too.
