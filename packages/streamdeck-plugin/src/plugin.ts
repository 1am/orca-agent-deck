import { randomUUID } from 'node:crypto';
import streamDeck from '@elgato/streamdeck';
import { MappingStore, DeckController, type SlotSettings } from '@orca-agent-deck/core';
import { makeExec } from '@orca-agent-deck/adapter-cli';
import {
  RuntimeClient,
  RuntimeUnavailableError,
  createRuntimeAdapter,
  openPluginPanel,
} from '@orca-agent-deck/adapter-runtime';
import { makeRaiser } from '@orca-agent-deck/window-raiser';
import { appearance, globalSettings } from './appearance.ts';
import { currentHost } from './host.ts';
import { deckPusher } from './deck-push.ts';
import { watchHost } from './host-watch.ts';
import { FileSlotStorage, defaultMappingsPath } from './mapping-file.ts';
import { PaneSlot } from './actions/pane-slot.ts';
import { StatusKey } from './actions/status.ts';
import { AttentionKey } from './actions/attention.ts';
import { BridgedAdapter, PROTOCOL_VERSION } from '@orca-agent-deck/adapter-bridge';
import { bridgeServer, deckConnected, startBridge, statusFeed, stopBridge } from './bridge.ts';

type Slots = Record<string, SlotSettings>;

// Never log terminal content or the Orca runtime authToken.
streamDeck.logger.setLevel('info');

/** Only a message: an error here may carry runtime text, and a failed push must never take the plugin down. */
const logFailure = (what: string) => (e: unknown) =>
  streamDeck.logger.warn(`${what} failed: ${e instanceof Error ? e.name : 'error'}`);

const runtime = new RuntimeClient();

// Slot mappings live in the plugin's global settings so they survive restarts of the app and Orca.
// Settings can only be read once connected (awaiting them before connect never settles: exit 13),
// so the controller is built lazily, after `loadGlobals`, and actions are registered before connecting.
async function createController(): Promise<DeckController> {
  await globalSettings.ready;
  const globals = globalSettings.get() as {
    slots?: Slots;
    hostAliases?: Record<string, string>;
  };
  const saved = globals.slots ?? {};
  let cache = saved;
  // Host settings are only a cache: the mappings live in ~/.orca-deck/mappings.json so they survive
  // switching between the Elgato app and OpenDeck. First run migrates from the host settings.
  const store = new MappingStore(
    new FileSlotStorage(
      defaultMappingsPath(),
      {
        load: () => structuredClone(cache),
        save: (slots) => {
          cache = structuredClone(slots);
          void globalSettings.update({ slots: cache });
        },
      },
      (m) => streamDeck.logger.info(m),
    ),
  );
  for (const d of store.dedupedOnLoad)
    streamDeck.logger.info(
      `mappings: pane ${d.paneKey} was on ${d.removed.length + 1} keys, kept the newest (${d.removed.length} cleared)`,
    );
  // Steady state reads the runtime socket (no process spawns); the CLI is the degraded fallback.
  const orca = createRuntimeAdapter({
    client: runtime,
    fallback: makeExec(),
    onFallback: (r) => streamDeck.logger.warn(`runtime socket unusable, using CLI: ${r}`),
    onRecover: () => streamDeck.logger.info('runtime socket back, CLI fallback off'),
  });
  // Windows does not let the plugin raise Orca; Orca's reveal raises its own window.
  orca.revealLocal = process.platform === 'win32';
  orca.diag = (m) => streamDeck.logger.info(m);
  const deck = new DeckController(new BridgedAdapter(orca, statusFeed), store, raise);
  deck.diag = (m) => streamDeck.logger.info(m);
  // Short host names for the badge: global setting `hostAliases` = { "ssh:build-1": "build" }.
  deck.hostAliases = globals.hostAliases ?? {};
  return deck;
}

const raiser = makeRaiser();
/** Brings Orca to the front: a focus press, and the deck gestures that change the Orca panel. */
const raise = async () => {
  const r = await raiser.raise();
  streamDeck.logger.info(`raise ok=${r.ok} ms=${r.ms}${r.error ? ` error=${r.error}` : ''}`);
};

// One controller shared by all actions (created lazily, after connect).
let shared: Promise<DeckController> | undefined;
const controller = () => (shared ??= createController());
/** A's `panelSelect`: the Orca panel is in view, so a tap on a key selects it there. */
let panelSelecting = false;
/**
 * A hidden panel cannot say so, so its `panelSelect` lapses unless A renews it (A does, every second, while in view).
 * A hide that A runs sends an off at once; this covers the others (dragging the sidebar closed) and one missed renew.
 */
const PANEL_SELECT_TTL_MS = 1500;
let panelSelectAt = 0;
/** The Orca panel of plugin A (`orca-plugin.json`). */
const PANEL_ID = 'deck';
/** Holds waiting for A's `holdResult`, by request id. */
const holdWaits = new Map<string, (action: 'hidden' | 'show') => void>();
/** How long a hold waits for A before it just shows the panel. */
const HOLD_WAIT_MS = 1500;
/** Asks A what a hold does: it hides the right sidebar while the panel is in view. 'show' when A cannot say. */
function askHold(key: number): Promise<'hidden' | 'show'> {
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const done = (action: 'hidden' | 'show') => {
      clearTimeout(timer);
      holdWaits.delete(requestId);
      resolve(action);
    };
    const timer = setTimeout(() => done('show'), HOLD_WAIT_MS);
    holdWaits.set(requestId, done);
    if (!bridgeServer.send({ v: PROTOCOL_VERSION, type: 'holdKey', requestId, key })) done('show');
  });
}
const paneSlot = new PaneSlot(
  controller,
  {
    selecting: () => panelSelecting && Date.now() - panelSelectAt < PANEL_SELECT_TTL_MS,
    pick: (key) => bridgeServer.send({ v: PROTOCOL_VERSION, type: 'keyPicked', key }),
    // A held key: with the panel in view A hides the right sidebar; else show the panel (Orca's `plugins.open`),
    // then tell it which key's details to open.
    open: async (key) =>
      (await askHold(key)) === 'hidden'
        ? 'hidden'
        : openPluginPanel(runtime, PANEL_ID)
            .then(() => {
              const sent = bridgeServer.send({ v: PROTOCOL_VERSION, type: 'keyPicked', key });
              // The panel is shown, but the Orca plugin's worker is not connected to say which key to open.
              if (!sent)
                streamDeck.logger.warn(
                  'open panel: unavailable (the Orca plugin is not connected)',
                );
              return sent;
            })
            .catch((e: unknown) => {
              streamDeck.logger.warn(
                `open panel: ${e instanceof RuntimeUnavailableError ? 'unavailable' : 'refused'}`,
              );
              return false;
            }),
  },
  raise,
);
streamDeck.actions.registerAction(paneSlot);
/** Tells A (the Orca panel and its status bar) how the deck looks, when it changed or `force`d. */
const pushDeck = deckPusher(
  async () => {
    const c = await controller();
    // The panel's Theme select shows only once the stored theme is read.
    const look = appearance.forPanel();
    return {
      ...paneSlot.deckState(),
      panes: c.panelPanes((slot) => paneSlot.keyOfSlot(slot)),
      attention: { urgent: c.overview().urgent },
      ...(look ? { appearance: look } : {}),
    };
  },
  (state) => bridgeServer.send({ v: PROTOCOL_VERSION, type: 'deckState', ...state }),
);
setInterval(() => void pushDeck().catch(logFailure('deck push')), 1000);
bridgeServer.on('hello', () => {
  panelSelecting = false;
  void pushDeck(true).catch(logFailure('deck push'));
});
// A worker that went away cannot clear it: the deck presses go back to focusing.
bridgeServer.on('disconnect', () => (panelSelecting = false));
bridgeServer.on('message', (m) => {
  if (m.type === 'requestDeck') return void pushDeck(true).catch(logFailure('deck push'));
  if (m.type === 'holdResult') return void holdWaits.get(m.requestId)?.(m.action);
  // The Orca panel's Theme select: stored like a change in the key settings; the deck push carries it back.
  if (m.type === 'setAppearance')
    return void appearance
      .set({ keyTheme: m.keyTheme })
      // A change was pushed by the listener below; this covers a pick of the theme already stored.
      .then(() => pushDeck())
      .catch(logFailure('appearance'));
  if (m.type === 'panelSelect') {
    panelSelecting = m.on;
    panelSelectAt = Date.now();
    return;
  }
  if (m.type === 'openPanel') {
    const { requestId } = m;
    // Never terminal text: the runtime's error is reduced to who could not answer.
    void openPluginPanel(runtime, m.panelId)
      .then(() => ({ ok: true as const }))
      .catch((e: unknown) => {
        const reason: 'unavailable' | 'refused' =
          e instanceof RuntimeUnavailableError ? 'unavailable' : 'refused';
        streamDeck.logger.warn(`open panel: ${reason}`);
        return { ok: false as const, reason };
      })
      .then((r) =>
        bridgeServer.send({ v: PROTOCOL_VERSION, type: 'openPanelResult', requestId, ...r }),
      );
    return;
  }
  if (m.type !== 'assignKey' && m.type !== 'unmapKey') return;
  const { requestId } = m;
  void (async () => {
    const c = await controller();
    // Clicks in the Orca panel: B checks the key exists on the deck it shows, never A.
    const slot = paneSlot.slotOfKey(m.key);
    const r =
      m.type === 'assignKey'
        ? await c.assignPane(slot, m.replace, deckConnected(), m.paneKey ?? null, m.hostId ?? null)
        : c.unmapSlot(slot);
    bridgeServer.send({
      v: PROTOCOL_VERSION,
      type: 'assignResult',
      requestId,
      // The key A asked about: B resolved it on the deck the panel shows.
      ...(r.ok
        ? { ok: true as const, key: m.key, action: r.action }
        : { ok: false as const, reason: r.reason }),
    });
    // The Orca panel shows the result: tell it the keys as they are now, not a second later.
    await paneSlot.nudge();
    await pushDeck(true);
  })().catch(logFailure('bridge request'));
});
statusFeed.onChange(() => void paneSlot.nudge().catch(logFailure('key refresh')));
const statusKey = new StatusKey(controller);
const attentionKey = new AttentionKey(controller);
paneSlot.setInfoKeys([
  { kind: 'status', source: statusKey },
  { kind: 'attention', source: attentionKey },
]);
streamDeck.actions.registerAction(statusKey);
streamDeck.actions.registerAction(attentionKey);
// A new key theme or high contrast (Property Inspector, Appearance): every key on every device, right away.
appearance.onChange(() => {
  void pushDeck(true).catch(logFailure('deck push'));
  void paneSlot.nudge().catch(logFailure('key refresh'));
  void statusKey.repaint().catch(logFailure('key refresh'));
  void attentionKey.repaint().catch(logFailure('key refresh'));
});
await streamDeck.connect();
/**
 * Reads the global settings once, right after connect, so an inspector opened before the first key never sees the
 * default appearance. Every later write merges into them: the slots cache, host aliases and the appearance share them.
 */
void (async () => {
  const globals = (await streamDeck.settings.getGlobalSettings()) as Record<string, unknown>;
  globalSettings.attach(globals, (all) => streamDeck.settings.setGlobalSettings(all as never));
  appearance.load();
})().catch(logFailure('global settings'));
const host = currentHost();
streamDeck.logger.info(
  `host: ${host.host} (${host.basis}), app ${host.version}, os ${host.os}, node ${process.version}`,
);
void startBridge();
// Exit after the bridge stopped: a process that drains out by itself would make libuv remove a newer B's socket.
process.once('SIGTERM', () => void stopBridge().finally(() => process.exit(0)));
// The SDK does not report a closed host socket: without this a plugin whose host quit stays as an orphan that
// still owns the bridge socket, and A keeps talking to it.
watchHost({
  parent: process.ppid,
  onGone: (why) => {
    streamDeck.logger.info(`Stream Deck host gone (${why}), exiting`);
    void stopBridge().finally(() => process.exit(0));
  },
});
