# Bridge protocol (plugin A <-> plugin B)

Reference for the messages exchanged between **A** (the Orca plugin, a trusted worker inside Orca) and **B** (the Stream Deck plugin). Source of truth: `packages/adapter-bridge/src/protocol.ts` (zod schemas) and `orca-plugin/src/` (A's side, bundled into `orca-plugin/main.mjs`); the version, the data dir paths and the handshake MACs are one shared source in `packages/adapter-bridge/src/` (`version.ts`, `paths.ts`, `handshake.ts`), which both sides import. A test (`protocol-doc.test.ts`) fails when the message types in `protocol.ts` and the tables below differ. Transport, socket paths and file modes live in [architecture.md](architecture.md#network-surface).

## Model

- **A pushes, B owns state and acts.** A forwards events only it receives (agent status, the Orca panel's key clicks). B holds the status model, the mapping store and the deck, and answers with acks, the deck and the result of each key click.
- B is the server (long-lived), A is the client and may come and go: Orca stops an idle worker and restarts it on the next event, so a disconnect is normal and B keeps the last known state.
- Every message is a UTF-8 JSON object with `v` (protocol major, number) and `type` (string). One connection carries one A at a time; a newer authenticated connection replaces the old one (B logs `replaced`).
- The transport only has to deliver whole messages in order. See [Transport binding](#transport-binding).

## Handshake

```mermaid
sequenceDiagram
  participant A as Plugin A (Orca)
  participant B as Plugin B (Stream Deck)
  A->>B: connect
  B->>A: challenge { nonce: nonceB }
  A->>B: auth { nonce: nonceA, mac: HMAC(token, "orca-deck/auth/v1" || nonceB || nonceA) }
  Note over B: checks mac, else closes (unauthorized)
  B->>A: proof { mac: HMAC(token, "orca-deck/proof/v1" || nonceA || nonceB) }
  Note over A: checks mac, else closes
  A->>B: hello { orcaVersion, pluginVersion }
  B->>A: helloAck { deck }
  A->>B: replay of last agentStatus per pane
```

- Nonces are 16 random bytes as 32 lowercase hex characters. Anything else is refused.
- `mac` is HMAC-SHA256 keyed with the token, over the direction label and the two nonces concatenated as strings, hex encoded. The labels differ per direction so an answer cannot be reflected or spliced into another session.
- **Nothing is sent before proof.** A sends only `auth` until B's `proof` verified. B accepts nothing but `auth` (then `hello`) from an unauthenticated peer.
- The token comes from the discovery file B writes (rotated on every B start, read by A before each connect). It is never sent on the wire.
- **Timeouts and failure:**

| Side | Limit | On failure |
| --- | --- | --- |
| A | 5 s from connect to a verified `proof` (`HANDSHAKE_MS`) | logs the cause (no challenge: older or foreign peer; no proof; bad proof), closes, retries with backoff (1 s doubling to 30 s) |
| B | 2 s from accept to `hello` (`HELLO_MS`) | closes (`hello timeout`) |
| B | wrong or missing `mac`, wrong first message, a line that is not JSON before auth | closes (`unauthorized`) |
| B | `hello` without the challenge handshake (A older than B) | closes (`unauthorized`) and records `outdatedPeerAt` so the deck can say "update the Orca plugin" |

## Messages A -> B

Fields marked `?` are optional, `null` marks nullable. All carry `v` and `type`.

| type | Fields | Meaning |
| --- | --- | --- |
| `hello` | `orcaVersion: string`, `pluginVersion: string` | First message after proof. B answers `helloAck`. |
| `auth` | `nonce: string` (32 hex), `mac: string` | Answer to `challenge`, see Handshake. |
| `agentStatus` | `paneKey: string`, `state: string`, `outcome?: string \| null`, `stateStartedAt: number` (ms epoch), `receivedAt?: number` (ms epoch), `agentType?: string \| null` | An agent in a pane changed state. `receivedAt` is when A took the event from Orca; an Orca plugin up to 1.0.0 leaves it out. `agentType` is the harness id (claude, codex, pi) when Orca's event has it. |
| `requestDeck` | none | Asks B to send `deckState` now (the Orca panel opened). |
| `assignKey` | `requestId: string`, `key: int >= 1`, `replace: boolean`, `paneKey?: string`, `hostId?: string` | A choice in the key picker of the Orca panel: B puts the pane `paneKey` names (one of `deckState.panes`, on host `hostId` when given: tab and leaf ids repeat across hosts) on that key, or the focused pane when there is none, and answers `assignResult` (`noSuchPane` when `paneKey` is not a pane Orca lists any more). A key that shows a pane needs `replace: true`, else `assignResult` says `occupied`. B checks that the key exists on the deck it shows (`noSuchKey`), never A. |
| `unmapKey` | `requestId: string`, `key: int >= 1` | Empties a key; B answers `assignResult` with `action: "unmapped"`. |
| `openPanel` | `requestId: string`, `panelId: string` | Asks B to show the Orca panel `panelId` (`deck`) in the sidebar: B calls the runtime's `plugins.open` (host-admin, what `orca plugin open` does), which a worker cannot. B answers `openPanelResult`. |
| `panelSelect` | `on: boolean` | The Orca panel is in view (whether or not a key's details are open), or no longer. While it is on, B sends `keyPicked` for a tap on a Pane key instead of focusing its pane. B drops it when A disconnects or says `hello` again. |
| `setAppearance` | `keyTheme: "classic" \| "graphite" \| "jewel"` | The Theme select of the Orca panel: B stores the key theme in its global settings (merged, as the key settings do), repaints every key and pushes `deckState` with the new `appearance`. No answer. High contrast is set in the key settings only. |
| `holdResult` | `requestId: string`, `action: "hidden" \| "show"` | The answer to `holdKey`. `hidden`: the Agent Deck panel was in view and A hid the right sidebar (B does nothing more); `show`: B shows the panel at that key. |

## Messages B -> A

| type | Fields | Meaning |
| --- | --- | --- |
| `challenge` | `nonce: string` (32 hex) | First message on every connection. |
| `proof` | `mac: string` | B proves it knows the token, see Handshake. |
| `helloAck` | `deck: { connected: boolean, devices: { model: string, keys: number }[] }` | Handshake done; reports whether the Stream Deck app is connected and which devices it sees. |
| `assignResult` | `requestId: string`, then either `ok: true, key: int >= 1, action: "mapped" \| "moved" \| "unmapped"` or `ok: false, reason: "deckOffline" \| "noFocusedPane" \| "noSuchKey" \| "occupied" \| "noSuchPane"` | The outcome of `assignKey` or `unmapKey`. `key` is the 1-based key number, as in `deckState`. `moved`: the pane was on another key and left it (a pane is on one key only). |
| `deckState` | `connected: boolean`, `model: string \| null`, `cols: int`, `rows: int`, `keys: { key: int >= 1, label: string, state: string, mapped: boolean }[]`, `layout: { key: int >= 1, kind: "pane" \| "status" \| "attention" \| "other" }[]`, `attention: { urgent: int >= 0 }`, `appearance?: { keyTheme: "classic" \| "graphite" \| "jewel", highContrast: boolean }`, `panes?` | The deck the Orca panel draws: sent after `hello`, on every change (checked once a second) and on `requestDeck`. `key` is 1-based, row-major, the number the key shows. `label` is the pane's name on the key, `""` when empty. `layout` lists every position of the deck (`cols * rows` entries sorted by `key`): `pane` is one of our Pane keys (its details are in `keys`), `status` and `attention` are our info keys, `other` is empty or another plugin's action (the Stream Deck SDK shows a plugin only its own, so the two are not told apart). `attention.urgent` is what the Attention key counts (panes that need you, on a key or not); A's status bar shows it. `cols` and `rows` are the device's key grid (MK.2 5x3, XL 8x4, Mini 3x2, Neo 4x2, + 4x2, Mobile as the app reports). `panes` lists what the key picker offers, at most 200, the focused pane first: `{ paneKey, hostId, repo: string, branch: string, tab: string, name: string, host?, hostAddress?, agent: string \| null, state, remote: boolean, focused: boolean, lastPressed?: boolean, onKey?: int }`. `name` is the pane's name: its title, else its tab's, with "pane N" (its position in the tab) when another pane of the tab has the same name. `host` is the host name, `hostAddress` the address behind a connection label (for search), `lastPressed` marks the pane last opened from the deck while Orca shows a paired server (no focus to read), `onKey` the key the pane is on; `hostId` goes back in `assignKey`. `appearance` is how the keys look; B sends it once it has read its settings, and the panel shows its Theme select only then (a B without it never sends it). |
| `openPanelResult` | `requestId: string`, `ok: boolean`, `reason?: "unavailable" \| "refused"` | `ok: true`: Orca shows the panel. `unavailable`: Orca's runtime cannot be reached; `refused`: it did not open the panel (A then falls back to the deck-only mapping). |
| `keyPicked` | `key: int >= 1` | A Pane key tapped on the deck while `panelSelect` is on, or held, which B sends once `plugins.open` showed the panel (1-based, row-major, as in `deckState`); A tells the panel, which opens that key's details. A should keep the latest one until the panel has mounted. |
| `holdKey` | `requestId: string`, `key: int >= 1` | A held Pane key: B asks A first and waits at most 1.5 s for `holdResult` (then it shows the panel). |

## Semantics

- **State source.** A derives `state` from `mainAgent.state` of Orca's `agent.status.changed` event and falls back to the top-level `state` (which can be stale; Pi reports only the top level). `outcome`, `stateStartedAt` and `agentType` come from `mainAgent` as well; `stateStartedAt` falls back to the time Orca received the event.
- **Dedup.** Orca delivers one transition two or three times. A drops an event whose `(paneKey, state, stateStartedAt)` equals the last one it forwarded for that pane.
- **Order.** A stamps every forwarded `agentStatus` with `receivedAt`, its own clock, strictly increasing within one A. B orders a pane's statuses by `receivedAt` and only between equal ones (or for a status without it, from an older A) by `stateStartedAt`: `stateStartedAt` can go back, since an agent that goes from waiting back to working in the same turn reports the turn's start again.
- **Replay.** After `helloAck` A re-sends its last `agentStatus` per pane (at most 500 panes, least recently updated dropped first) with its original `receivedAt`. B treats a replay as ordinary input: it never moves a pane backwards and never revives an expired status.
- **Ordering and loss.** Messages are ordered within a connection. A message sent while not connected is dropped (`send` returns false); the replay on the next connection covers status, not key clicks or their results.
- **Unknown types.** After auth, B ignores a message that fails validation (logged as "malformed", no content) and A hands unknown B types to its handler, which ignores them. Before auth, any invalid message closes the connection.

## Versioning

- `PROTOCOL_VERSION` (`v`) is the major version, currently 2. A message with another `v` throws `UnsupportedVersionError`; B closes the connection (`unsupported protocol version`), logs the received version and, when the peer proved the token, records `outdatedPeerAt` (the Setup list says the Orca plugin is outdated). A that gets a message of another major from a proven B logs "B speaks bridge N", closes, and its status bar and status command say "Update Agent Deck for Orca".
- **One release, one major.** The Stream Deck plugin and the Orca plugin ship together, so there are no feature levels inside a major: both sides send every frame of their major. A breaking change bumps `v` and both sides ship in the same release. Version 2 (0.4.0) dropped the feature levels of version 1 (a level number in `hello` and `helloAck`), the two frames no side sent any more (a workspace event and a replay request), renamed the click result to `assignResult` (with the key number instead of a page and index), dropped `workspaceId` and `receivedAt` from `agentStatus` and `label` and `detail` from `deckState.panes`, and made `deckState.layout` and the pane name parts required.
- **Adding an optional field needs no bump.** zod objects strip unknown keys, so an old receiver ignores a field it does not know; a new receiver treats the field as optional. Removing or renaming a field, changing a meaning, or adding a required field is breaking.
- Changing the handshake is breaking; changing only the transport binding is not.

## Limits

- At most **256 KiB** per line (`MAX_LINE` in `packages/adapter-bridge/src/wire.ts`, used by both sides). Real messages are well under 1 KiB. A longer line, or a longer tail without a newline, closes the connection on both sides.
- At most 2 unauthenticated connections are held by B; a new one evicts the oldest (`evicted`).
- A socket has no close codes: B logs why it closed a connection (`bridge connection closed: <reason>`, reasons `hello timeout`, `unauthorized`, `unsupported protocol version`, `replaced`, `evicted`, `line over the size cap`) and closes it.

## Transport binding

The only part of this document that depends on the channel.

| Channel | Framing |
| --- | --- |
| Unix socket `bridge.sock` in the data dir (macOS, Linux); named pipe `\\.\pipe\orca-deck-<user>` (Windows) | one JSON message per line (UTF-8, `\n`), written and split by the shared `packages/adapter-bridge/src/wire.ts` |

The discovery file `bridge.json` names the socket: `{ v, socket, token, pid }`. A connects only to a socket in the same folder as that file (or this user's pipe on Windows) and checks that it is a socket. A discovery file that names a `port` is from a 0.3.x Stream Deck plugin (bridge 1): A says to update.
