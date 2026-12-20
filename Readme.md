# Agent Deck for Orca

**Running several agents at once is like...**

[![Running several agents at once is like...](https://media.giphy.com/media/bsoUDDuaSi2rV9T2F7/giphy.gif)](https://giphy.com/gifs/BrabantinBeelden-connecting-plug-in-plugging-bsoUDDuaSi2rV9T2F7)

Agent Deck for Orca shows the state of your agents and terminals running in [Orca](https://www.onorca.dev) on a Stream Deck, and focuses a pane when you press its key. Easy to see where and when your attention is needed.

https://github.com/user-attachments/assets/e582b431-699e-401b-8338-61762e6e8f5a

**[Open in Orca's plugin directory](https://orca.dev/plugins/1am/orca-agent-deck)**

## What you get

- **Pane keys** show each pane's state (working, needs input, awaiting reply, done, error, offline). Press one to focus that pane in Orca.
- **Attention key** counts the panes that need you and takes you to the next one, errors first. With none, it brings up finished agents you have not read yet, and with nothing new it cycles through your panes, most recent first.
- **Status key** shows setup checks.
- **Agent Deck panel** in Orca's right sidebar is where you map panes to keys. Open it by holding a key, clicking "Agent Deck" in Orca's status bar, or pressing Cmd+Alt+K (Ctrl+Alt+K on Windows and Linux).
- **Key themes**: Graphite (the default), Jewel or Classic, each with an optional High contrast. Pick the theme in the Agent Deck panel in Orca or in a key's settings.
- Works locally and over SSH, and with tmux, also ssh from a pane (see [Working with tmux](docs/working-with-tmux.md), which also says what still waits on Orca).

![Every Orca agent, one glance: pane keys in the Graphite theme](docs/marketplace/gallery-2-overview-1920x960.png)
![A full Stream Deck with the Status, Attention and pane keys](docs/marketplace/gallery-3-deck-1920x960.png)
![Press a key to focus a pane, hold a key to assign the current pane, local or SSH](docs/marketplace/gallery-4-actions-1920x960.png)
![Agent Deck on a real Stream Deck, in the Jewel theme](docs/marketplace/gallery-1-desk-1920x960.png)

## Requirements

- macOS 13+, Windows 10+ or Linux, with Orca 1.4.248 or newer and the `orca` shell command registered.
- The Elgato Stream Deck app 7.1+ (macOS, Windows) or [OpenDeck](https://github.com/nekename/opendeck) (Linux), and a Stream Deck.

It has two parts and needs both: a **Stream Deck plugin** and an **Orca plugin**.

## Install

1. Download the Stream Deck plugin from the [latest release](https://github.com/1am/orca-agent-deck/releases/latest) and double-click it.
2. Install the Orca plugin: paste `https://github.com/1am/orca-agent-deck` into Orca's Settings, Plugins, Install from Git.

Offline install, building from source and first steps: [Install and quick start](docs/install.md).

> [!NOTE]
> Early release, built for personal use: expect breaking changes and rough edges. Tested setups are listed in [Compatibility](docs/compatibility.md).

## Docs

- [Install and quick start](docs/install.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Compatibility](docs/compatibility.md)
- [Working with tmux](docs/working-with-tmux.md)
- [Known issues and limitations](docs/known-issues.md)
- [Architecture](docs/architecture.md)
- [Bridge protocol](docs/bridge-protocol.md)

## Development

```sh
pnpm i
pnpm lint && pnpm typecheck && pnpm test
pnpm sd:dev                     # build, link into the Stream Deck app, rebuild on change
pnpm orca:build                 # bundle the Orca plugin (orca:watch to rebuild on change)
orca plugin dev load orca-plugin
```

Load the Orca plugin from `orca-plugin/`, not the repository root. Its sources are in `orca-plugin/src/`: run `pnpm orca:build` (or keep `pnpm orca:watch` running) after a change, and never edit the bundle `orca-plugin/main.mjs` by hand; `pnpm orca:check` fails when it is out of date. More in [Architecture](docs/architecture.md#module-map).

## Support

An independent project, not affiliated with or endorsed by Stably (Orca) or Elgato (Stream Deck). Best effort, by one maintainer.

To report a problem, open an issue and attach the file from `node collect-diagnostics.mjs` (see [Logs](docs/install.md#logs)). Read it before attaching it.

## Thanks

Windows support was tested and helped along by [@jondmarien](https://github.com/jondmarien).

## License

[MIT](LICENSE)
