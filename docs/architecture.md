# Architecture: how Orca and the Stream Deck talk

As built for 0.4.0, November 2026 (Orca 1.4.248, Elgato Stream Deck app and OpenDeck). This page describes what runs today, with timings from a field log of several hours (2026-11-06, incl. sleep/wake and Orca reconnecting to its servers). Upstream limits are in `docs/known-issues.md`.

## Components

Two plugins, one per host app, plus Orca's own runtime:

- **Plugin A** (`orca-plugin/main.mjs`, a committed bundle built by `pnpm orca:build` from `orca-plugin/src/` and the shared `adapter-bridge` modules) runs inside Orca as a lazy `trusted-worker`. Orca starts it on the first event and stops it after about 10 minutes without events. It only forwards agent status events to plugin B.
- **Plugin B** (`packages/streamdeck-plugin`) is hosted by the Elgato Stream Deck or OpenDeck app: the app spawns it as a child process on its own bundled Node 20 (`~/Library/Application Support/com.elgato.StreamDeck/NodeJS/20.x/node`), keeps it running while the app runs and restarts it on crash or `streamdeck restart`. B talks to the app over the SDK WebSocket. It owns the keys, the bridge server, the mapping store and all reads and focus calls into Orca.
- **Orca runtime** (in the Orca app) answers B over a unix socket, or a named pipe on Windows. **Paired Orca servers** (environments) are reachable only through the `orca --environment` CLI.

```mermaid
flowchart LR
  subgraph Mac["This computer"]
    subgraph Orca["Orca app"]
      R["Runtime<br/>(panes, worktrees, focus)"]
      PH["Plugin host"]
      A["Plugin A worker<br/>orca-plugin/main.mjs<br/>(lazy Node worker)"]
      PH -- "agent.status.changed" --> A
    end
    CLI["orca CLI<br/>(spawned per call)"]
    subgraph SDApp["Elgato Stream Deck app"]
      SDK["Plugin SDK host"]
      subgraph B["Plugin B: child process on the app's bundled Node 20"]
        BS["BridgeServer<br/>unix socket ~/.orca-deck/bridge.sock<br/>(named pipe on Windows)"]
        FEED["BridgeStatusFeed"]
        BA["BridgedAdapter"]
        RX["RuntimeExec + CliAdapter"]
        DC["DeckController<br/>+ MappingStore"]
        KEYS["PaneSlot / Status / Attention keys"]
        WR["WindowRaiser"]
      end
      SDK -- "spawns, restarts" --> B
    end
    DISC[("~/.orca-deck/bridge.json<br/>socket path + token, 0600")]
    RT[("orca-runtime.json<br/>socket path + token, 0600")]
  end
  ENV["Paired Orca server<br/>(remote runtime)"]
  SSH["SSH hosts"]
  DEV["Stream Deck MK.2 (USB)"]

  A -- "one JSON line per message,<br/>HMAC handshake, agentStatus" --> BS
  A -. "reads" .-> DISC
  BS -. "writes on start" .-> DISC
  BS --> FEED --> BA
  BA --> RX
  RX -- "unix socket NDJSON<br/>~5 ms per call" --> R
  RX -. "reads" .-> RT
  RX -- "spawn, paired servers only<br/>and fallback" --> CLI
  CLI -- "--environment" --> ENV
  R -- "Orca's own SSH relay" --> SSH
  BA --> DC --> KEYS
  DC -- "press: open -b com.stablyai.orca" --> WR
  KEYS -- "setImage, key events<br/>(SDK WebSocket to the app)" --> SDK
  SDK -- "USB" --> DEV
```

Layering inside B: `packages/core` is pure logic (no `@elgato/*`), every Orca call goes through an adapter. The stack wired in `packages/streamdeck-plugin/src/plugin.ts` is:

`DeckController(BridgedAdapter(CliAdapter(makeRuntimeExec(socket, CLI fallback)), BridgeStatusFeed))`

`CliAdapter` parses CLI-shaped JSON; `makeRuntimeExec` answers those same calls from the runtime socket, so one parser serves both paths.

### Why B also talks to the runtime directly

Plugin A cannot be the only path between Orca and B:

- **A's host API has no pane calls.** A trusted worker gets events plus `notifications`, `storage`, `terminal.sendText` and `workspace.*` host calls. Orca exposes no host call to list panes, read the focused pane or focus one. Those exist only on the runtime socket, so A would have to open the same socket and proxy it: one more hop, same dependency.
- **A cannot show its own panel.** Orca has no host call for it either. The "Agent Deck" status bar button and the shortcut therefore send B an `openPanel` frame, and B calls the runtime's `plugins.open` (`{ pluginKey, panelId }`, what `orca plugin open` does; the local runtime token is the owner's, so it needs no extra grant). B tries `1am.agent-deck`, then `local.agent-deck`, because the install decides the key. If that fails A keeps the deck-side mapping.
- **A is not always running.** Orca starts the worker on an event and stops it after about 10 minutes without events. Nothing outside Orca can start it, so a key press or the 2 s poll after a quiet period would have nobody to answer. B must work while A sleeps; A only makes status changes arrive sooner.
- **A is optional.** With A missing or disabled the deck still works from polling (the Status key's "slow updates").

So the split is: A pushes (events only it receives), B pulls and acts (calls only the runtime answers). The bridge is a unix socket in `~/.orca-deck` (mode 0600, in the 0700 dir), a named pipe on Windows: no port, nothing a browser can reach, file permissions plus the token handshake.

Message formats, handshake and versioning are in [bridge-protocol.md](bridge-protocol.md); this file keeps the transport and security details.

## Network surface

Everything is a local socket, a named pipe or listens on loopback. Nothing accepts traffic from other machines.

| Endpoint | Owner | Bind / path | Who connects | Auth |
|---|---|---|---|---|
| Bridge socket | Plugin B (`packages/adapter-bridge/src/server.ts`) | unix socket `~/.orca-deck/bridge.sock` (0600 in the 0700 data dir; a stale one is removed before listening, and B never removes a newer B's socket), named pipe `\\.\pipe\orca-deck-<user>` on Windows (retried every 500 ms for up to 10 s while an older B holds it). One JSON message per line | Plugin A only, after checking the path is a socket next to `bridge.json` | 32-byte token from `bridge.json` (0600 in a 0700 dir, rotated per start; refused when a symlink, foreign-owned or readable by others. On Windows, which has no mode bits, only the symlink check applies and the user profile's ACL keeps it private), never sent: A and B prove it to each other with HMAC-SHA256 over two 16-byte nonces and a direction label before A sends anything; a line over 256 KiB or one that is not JSON before auth closes the connection; 2 s to finish the handshake, at most 2 pending connections (a new one evicts the oldest) |
| Orca runtime socket | Orca | unix socket `o-<pid>-<id>.sock` (0600); named pipe `\\.\pipe\orca-<pid>-<id>` on Windows | Plugin B, `orca` CLI | `authToken` from `orca-runtime.json` (0600) in every request; rotated on each Orca start. Never logged. Windows pipe names are visible to every local account, so with Orca stopped and a stale `orca-runtime.json` another account could open the old name and receive a token that no longer works. |
| Orca paired-device WebSocket | Orca | `ws://127.0.0.1:6768` | Not used by us (needs an E2EE handshake) | Orca's |
| Stream Deck SDK WebSocket | Elgato app | `127.0.0.1`, port passed to B at launch | Plugin B (client) | Registration UUID from the app |
| Paired server | Remote Orca | over the network, via Orca's own transport | `orca --environment` CLI | Orca's device pairing; `orca-environments.json` holds the tokens, B only `stat`s it |

## Status push (plugin A to the keys)

```mermaid
sequenceDiagram
  participant Ag as Agent (claude, codex, pi)
  participant O as Orca
  participant A as Plugin A
  participant B as BridgeServer (B)
  participant F as BridgeStatusFeed
  participant S as PaneSlot keys
  participant C as DeckController
  Ag->>O: hook event (working / waiting / done)
  O->>A: agent.status.changed (starts the worker if asleep)
  A->>A: mainAgent first, drop duplicates (pane+state+stateStartedAt)
  A->>B: agentStatus {paneKey, state, outcome, stateStartedAt, receivedAt, agentType?}
  B->>F: message (only after an authenticated hello)
  F->>F: ignore older or repeated deliveries (receivedAt, then stateStartedAt), and expired statuses
  F->>S: onChange -> nudge()
  S->>C: refresh(slots)
  C-->>S: SlotView per key
  S->>S: render SVG, setImage only if changed
```

A merges at snapshot time (`BridgedAdapter.snapshot`): a push wins over the polled row when it is newer, polled `toolName` and `agentType` are kept when the state is the same, and a push for a pane that has had no Orca agent row for two polls is expired for good (Orca sends no event when a row disappears). After a reconnect A replays its last state per pane with its original delivery time (`receivedAt`); replays never move a pane backwards and never revive an expired status.

## Refresh loop

Pane keys refresh every 2 s and on every push (a refresh that hangs past 10 s gives up and the keys keep their last view); the Status and Attention keys repaint every 1 s. Refreshes are queued in `DeckController.refresh`, and a Status/Attention refresh rides on one that is running or ran in the last 1.5 s, so Orca sees one round at a time.

```mermaid
sequenceDiagram
  participant K as Keys (2 s / 1 s / push)
  participant C as DeckController
  participant BA as BridgedAdapter
  participant X as RuntimeExec
  participant R as Orca runtime socket
  participant CLI as orca --environment
  K->>C: refresh(slots)
  C->>BA: health()
  BA->>X: status
  X->>R: status.get
  C->>BA: snapshot()
  par local panes
    X->>R: terminal.list (+ layouts)
    X->>R: worktree.ps
    X->>R: repo.list (at most once a minute, for the sidebar order)
  end
  X->>R: ssh.listTargets (+ stat orca-environments.json)
  loop each paired server
    X->>CLI: terminal list / worktree ps (served from a cache, refreshed in the background every 5 s, a failed read on the next poll), repo list (at most once a minute)
  end
  BA-->>C: panes + statuses merged with pushes
  C->>C: shell activity, reconcile, refresh labels
  C->>BA: focusedPaneKey(300 ms)
  Note over BA,C: answered from the snapshot's own worktree ps + layouts, no extra calls
  C->>C: focus-in-Orca acknowledges the pane
  C-->>K: SlotView per key
```

Steady state for local and SSH panes is 4 socket calls per refresh and zero process spawns. When the socket is unusable the same calls go to the CLI (about 150-230 ms each) and the Status key shows "slow link (CLI)".

## Key press

A tap (let go before the 1 s hold) runs `DeckController.press`. The key is redrawn as focused at once, then the pane switch and the window raise run in parallel.

```mermaid
sequenceDiagram
  participant U as User
  participant S as PaneSlot
  participant C as DeckController
  participant W as WindowRaiser
  participant R as Orca runtime socket
  participant CLI as orca CLI
  participant E as Paired server
  U->>S: key up (tap)
  S->>S: draw the key focused now
  S->>C: press(slot)
  par raise
    C->>W: open -b com.stablyai.orca (35-100 ms)
  and switch, local or SSH pane
    C->>R: terminal.focus {handle} (~5 ms)
  and switch, paired-server pane
    C->>R: terminal.reveal {worktreeId, tabId, leafId, runtime:envId} (~20 ms)
    Note over C,CLI: fallback when reveal says not navigated or the socket is down
    C->>CLI: terminal switch --terminal h --environment id
    CLI->>E: new connection + switch (1.3-3.4 s measured)
  end
  C->>C: acknowledge the pane, clear Orca's unread dot (local worktrees)
  C-->>S: focused / failed / unmapped
  S->>S: alert on failure, refresh
```

The pressed key stays highlighted while Orca reports no focus (it does not publish focus for a paired server), until Orca reports you in another pane. A pane that is missing for now (a paired server still reconnecting after wake) cannot be switched; the press still raises Orca and the key shows an alert.

## Plugin A and the bridge connection

```mermaid
sequenceDiagram
  participant B as Plugin B
  participant D as bridge.json
  participant O as Orca
  participant A as Plugin A worker
  B->>B: listen ~/.orca-deck/bridge.sock (0600; named pipe on Windows)
  Note over B: Windows: an older B still holds the pipe (EADDRINUSE): retry every 500 ms for up to 10 s
  B->>D: {v, socket, token, pid} mode 0600
  O->>A: start worker on the first event
  A->>D: read socket + token (private file only)
  A->>B: connect (a socket next to bridge.json only), one JSON message per line
  B-->>A: challenge {nonceB}
  A->>B: auth {nonceA, mac: HMAC(token, "auth" + nonceB + nonceA)}
  B-->>A: proof {mac: HMAC(token, "proof" + nonceA + nonceB)}
  Note over A: A sends nothing more until the proof checks out (5 s deadline)
  A->>B: hello {orcaVersion, pluginVersion}
  B-->>A: helloAck {deck: connected, devices}
  A->>B: replay last agentStatus per pane
  Note over A,B: ~10 min without events: Orca stops the worker, B keeps the last state ("asleep", not an error)
  B--xA: Elgato app restarts B: new token
  A->>D: re-read after a failed connect, backoff 1 s to 30 s
  Note over A,D: connected: A re-reads bridge.json every 5 s - another pid/token (a newer B, which took the socket path over) drops the connection and A connects to it
  Note over B: the host quits: B sees its parent pid change or vanish (checked every 2 s), closes the bridge, removes bridge.json only if it still names itself, exits
```

Both Stream Deck apps swap freely: the SDK reports no closed host socket, so B polls its parent pid (`watchHost`, `packages/streamdeck-plugin/src/host-watch.ts`) and exits when the host is gone, instead of staying as an orphan on the bridge socket. A newer B just overwrites `bridge.json`; the older one, once it exits, leaves that file alone (`BridgeServer.stop` checks pid and token).

### The socket in practice

Measured with a stand-alone soak of the transport before it shipped (macOS 15.1.1 in the Elgato app 7.6.1, 2026-11-15; Windows 10 19045 in the Elgato app 7.6.1 and OpenDeck, 2026-11-22/23):

- Orca did not stop or restart the plugin worker during idle windows of 300 s and 720 s while the socket was open: the idle stop after about 10 minutes without events did not show up in those runs. B does not depend on either: it treats a stopped worker as asleep and A reconnects on its next start.
- A unix socket or pipe listener survives machine sleep; A reconnects only when B was restarted.
- On Windows a new B that takes over from an older one sees `EADDRINUSE` 4 or 5 times about 500 ms apart while the older B exits; A is connected again 0.5 to 1.2 s later. On macOS and Linux the newer B removes the stale socket file and listens at once.
- B runs on the Node 20 bundled with the Elgato app and on the system Node in OpenDeck (v26 seen); the transport uses only `node:net`, so both behave the same.

## Module map

Plugin B and the shared packages:

| Package / file | What it holds |
|---|---|
| `packages/core/src/deck.ts` | `DeckController`: refresh, press, hold, assign and unmap, health, the Setup list. Wires the modules below |
| `packages/core/src/reconciler.ts` | `Reconciler`: keeps each key's binding to its pane across pane handle changes and Orca restarts |
| `packages/core/src/overview.ts` | the Status and Attention key model: health mode, which panes are urgent, the tiers an Attention press walks, "ended badly" |
| `packages/core/src/picker.ts` | the rows of the Orca panel's key picker (`PaneRow`, pane names, at most 200) |
| `packages/core/src/deck-types.ts` | the types the deck hands to the keys (`SlotView`, `AssignResult`, `PressResult`) |
| `packages/core/src/shell-activity.ts` | working / idle for panes without an agent, from Orca's terminal activity |
| `packages/core/src/render.ts`, `render-art.ts`, `layout.ts` | SVG for each key: state, text layout, the drawn art. Classic draws flat keys; Graphite and Jewel go through one `frame()` for pane, Status and Attention keys, with the palettes, state glyphs and contrast checks in `render-art.ts` |
| `packages/core/src/mapping.ts`, `registry.ts` | the key to pane mapping and its retention |
| `packages/adapter-runtime` | the Orca runtime socket client and `makeRuntimeExec` (CLI-shaped answers from the socket) |
| `packages/adapter-cli` | `CliAdapter`: parses Orca's JSON, the `orca` binary lookup and the CLI fallback |
| `packages/adapter-bridge/src/server.ts` | `BridgeServer`: listens on the socket, the handshake on B's side, one A at a time |
| `packages/adapter-bridge/src/bridged-adapter.ts` | `BridgedAdapter` and `BridgeStatusFeed`: merges A's pushes into the polled snapshot |
| `packages/adapter-bridge/src/protocol.ts` | the zod schemas of every bridge message |
| `packages/adapter-bridge/src/wire.ts`, `handshake.ts`, `paths.ts`, `version.ts` | shared with A (no zod, no `ws`, only Node built-ins): line framing and the size cap, socket path and pipe name, the HMACs, the data dir, the protocol version |
| `packages/streamdeck-plugin/src/plugin.ts` | wires the stack, the bridge messages to the deck, the host watch |
| `packages/streamdeck-plugin/src/appearance.ts` | the plugin's global settings, read once after connect, every write merged into one copy (slots cache, host aliases, appearance), and the key theme / high contrast the inspectors set |
| `packages/streamdeck-plugin/src/actions/` | the Stream Deck actions: `pane-slot.ts` (Pane keys), `status.ts`, `attention.ts`, on the shared `info-key.ts` and `key-canvas.ts` (which keys are visible, drawing only what changed), `pi.ts` (the inspector) |
| `packages/window-raiser` | brings the Orca window to the front |
| `packages/fake-orca` | the simulated Orca (runtime socket, CLI shim, bridge peer) and the replay runner, test only |

Plugin A lives in `orca-plugin/src/` and is bundled with Rollup into the committed `orca-plugin/main.mjs`, the file Orca loads:

| File | What it holds |
|---|---|
| `main.mjs` | the worker's entry: Orca events, commands, the shortcut and the status bar button |
| `bridge.mjs` | the connection to B: discovery, connect, handshake, backoff, following a newer B |
| `panel-api.mjs` | what the Orca panel calls: the deck, assign and unmap, open and hide, the key theme (`setAppearance`) |
| `status-bar.mjs` | the status bar text, tone and icon |
| `recorder.mjs` | records bridge traffic for replay scenarios (only on demand) |
| `version.mjs` | A's version, checked against the manifest |

`pnpm orca:build` writes the bundle, `pnpm orca:watch` rebuilds it on change, and `pnpm orca:check` fails when the committed bundle is not what the sources build (`make package` and the release checks run it; the unit tests, which CI runs, check the same). Never edit `orca-plugin/main.mjs` by hand.

## Timings

| What | Value | Where |
|---|---|---|
| Pane key refresh | every 2 s and on every push; gives up after 10 s | `pane-slot.ts`, `deck.ts` |
| Status and Attention keys | every 1 s, riding on a refresh of the last 1.5 s | `info-key.ts`, `deck.ts` |
| Focused pane from the snapshot | used while at most 300 ms old | `deck.ts` |
| Paired servers | CLI reads refreshed in the background every 5 s; 5 s timeout per CLI call | `adapter-runtime/src/exec.ts`, `adapter-cli` |
| CLI fallback | a full read at most every 4 s (4 spawns) when the runtime socket is unusable | `adapter-cli` |
| Project order (`repo list`) | read at most once a minute per Orca, for the pane list's sidebar order; a failed read keeps the last order | `adapter-cli` |
| A's handshake | 5 s from connect to a verified proof | `orca-plugin/src/bridge.mjs` |
| B's handshake | 2 s from accept to `hello` | `server.ts` |
| A reconnect | backoff 1 s doubling to 30 s; re-reads `bridge.json` every 5 s while connected | `orca-plugin/src/bridge.mjs` |
| Pipe busy on Windows | retried every 500 ms for up to 10 s | `server.ts` |
| Host gone | B checks its parent pid every 2 s | `host-watch.ts` |
| Orca plugin outdated | the Setup list says so for 90 s after an old A was refused | `streamdeck-plugin/src/bridge.ts` |
| Panel toggle | waits up to 1 s for the panel to say it is in view | `orca-plugin/src/main.mjs` |
| Worker idle stop | about 10 min without events (Orca's) | Orca |
