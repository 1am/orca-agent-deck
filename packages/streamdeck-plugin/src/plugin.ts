import { randomUUID } from 'node:crypto';
import streamDeck from '@elgato/streamdeck';
import { MappingStore, DeckController, type SlotSettings } from '@orca-agent-deck/core';
import { makeExec } from '@orca-agent-deck/adapter-cli';
import {
  RuntimeClient,
  RuntimeUnavailableError,
  createRuntimeAdapter,
  showBotChat,
  makeRuntimeExec,
  openPluginPanel,
} from '@orca-agent-deck/adapter-runtime';
import { makeRaiser } from '@orca-agent-deck/window-raiser';
import { currentHost } from './host.ts';
import { watchHost } from './host-watch.ts';
import { FileSlotStorage, defaultMappingsPath } from './mapping-file.ts';
import { makeGlobalSettings } from './global-settings.ts';
import { PaneSlot } from './actions/pane-slot.ts';
import { StatusKey } from './actions/status.ts';
import { AttentionKey } from './actions/attention.ts';
import { QuotaKey, accountListSource, accountSwitcher } from './actions/quota.ts';
import { chromeProfiles } from './chrome-profiles.ts';
import { BotKey, botReadSource } from './actions/bot.ts';
import { BridgedAdapter, WorkspaceOpener } from '@orca-agent-deck/adapter-bridge';
import { log, shortId } from './log.ts';
import { bridgeServer, deckConnected, startBridge, statusFeed, stopBridge } from './bridge.ts';

type Slots = Record<string, SlotSettings>;

/** 1-based page and row-major index of a slot (spec 7.10), for pairResult. Page is 1: the SDK hides the current page. */
const slotAddress = (slot: string) => paneSlot.address(slot);

// Never log terminal content or the Orca runtime authToken.
streamDeck.logger.setLevel('info');

/** Only a message: an error here may carry runtime text, and a failed push must never take the plugin down. */
const logFailure = (what: string) => (e: unknown) =>
  streamDeck.logger.warn(`${what} failed: ${e instanceof Error ? e.name : 'error'}`);

const runtime = new RuntimeClient();

/**
 * The plugin's global settings (the Stream Deck profile's, not a key's): the slot cache and the quota
 * key's confirmation of Orca's "Never restart" setting. Every write keeps what else is stored, and the
 * writes run one at a time so two of them cannot erase each other (global-settings.ts). Failure is
 * logged by name only.
 */
const globalSettings = makeGlobalSettings({
  getGlobalSettings: () => streamDeck.settings.getGlobalSettings(),
  setGlobalSettings: (s) => streamDeck.settings.setGlobalSettings(s),
});

// Slot mappings live in the plugin's global settings so they survive restarts of the app and Orca.
// Settings can only be read once connected (awaiting them before connect never settles: exit 13),
// so the controller is built lazily and actions are registered before connecting.
async function createController(): Promise<DeckController> {
  const globals = (await streamDeck.settings.getGlobalSettings()) as {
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
          void globalSettings.set({ slots: cache }).catch(logFailure('global settings'));
        },
      },
      (m) => streamDeck.logger.info(m),
    ),
  );
  for (const d of store.dedupedOnLoad)
    streamDeck.logger.info(
      `mappings: pane ${d.paneKey.slice(0, 6)} was on ${d.removed.length + 1} keys, kept the newest (${d.removed.length} cleared)`,
    );
  // Steady state reads the runtime socket (no process spawns); the CLI is the degraded fallback.
  const cli = makeExec();
  const orca = createRuntimeAdapter({
    client: runtime,
    fallback: cli,
    onFallback: (r) => streamDeck.logger.warn(`runtime socket unusable, using CLI: ${r}`),
    onRecover: () => streamDeck.logger.info('runtime socket back, CLI fallback off'),
  });
  // Windows does not let the plugin raise Orca; Orca's reveal raises its own window.
  orca.revealLocal = process.platform === 'win32';
  orca.diag = (m) => streamDeck.logger.info(m);
  const deck = new DeckController(
    new BridgedAdapter(orca, statusFeed),
    store,
    raise,
    // Back on in 0.3.6 (off since 0.1.0: "it did not fill keys on a second machine"; nothing more
    // was recorded). It only fills a key that has no pane and is not fixed empty; see deck.test.ts
    // "auto-fill". A key also stays empty when no agent pane is free (all are on keys already), which
    // is what a profile with every agent pane pinned looks like.
    { autofill: true },
  );
  deck.diag = (m) => streamDeck.logger.info(m);
  // Answers to the Orca panel's key clicks (`assignKey`, `unmapKey`) go back over the bridge.
  deck.onPairingResult = (r) => {
    bridgeServer.send({
      v: 1,
      type: 'pairResult',
      requestId: r.requestId,
      ...(r.ok
        ? { ok: true as const, slot: slotAddress(r.slot), action: r.action }
        : { ok: false as const, reason: r.reason }),
    });
    // The Orca panel shows the result: tell it the keys as they are now, not a second later.
    void paneSlot
      .nudge()
      .then(() => pushDeck(true))
      .catch(logFailure('deck push after a pairing result'));
  };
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
/** A's `panelSelect`: the Orca panel is in view and open for mapping, so a tap on a key selects it there. */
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
/** Asks A (minor 5) what a hold does: it hides the right sidebar while the panel is in view. 'show' when A cannot say. */
function askHold(key: number): Promise<'hidden' | 'show'> {
  if ((bridgeServer.connection?.minor ?? 0) < 5) return Promise.resolve('show');
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const done = (action: 'hidden' | 'show') => {
      clearTimeout(timer);
      holdWaits.delete(requestId);
      resolve(action);
    };
    const timer = setTimeout(() => done('show'), HOLD_WAIT_MS);
    holdWaits.set(requestId, done);
    if (!bridgeServer.send({ v: 1, type: 'holdKey', requestId, key })) done('show');
  });
}
const paneSlot = new PaneSlot(
  controller,
  {
    // Only an A of minor 3 sends `panelSelect`, so one that did reads `keyPicked`.
    selecting: () => panelSelecting && Date.now() - panelSelectAt < PANEL_SELECT_TTL_MS,
    pick: (key) => bridgeServer.send({ v: 1, type: 'keyPicked', key }),
    // A held key: with the panel in view A hides the right sidebar; else show the panel (Orca's `plugins.open`),
    // then tell it which key's details to open.
    open: async (key) =>
      (await askHold(key)) === 'hidden'
        ? 'hidden'
        : openPluginPanel(runtime, PANEL_ID)
            .then(() => {
              const sent = bridgeServer.send({ v: 1, type: 'keyPicked', key });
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
/** Last `deckState` sent, so an unchanged deck is not sent again. */
let lastDeck = '';
/** Tells A (the Orca panel) how the deck looks, when it changed or `force`d. Only an A that knows the frame gets it. */
async function pushDeck(force = false): Promise<void> {
  if ((bridgeServer.connection?.minor ?? 0) < 1) return;
  const c = await controller();
  const state = {
    ...paneSlot.deckState(),
    panes: c.panelPanes((slot) => paneSlot.keyOfSlot(slot)),
  };
  const sig = JSON.stringify(state);
  if (!force && sig === lastDeck) return;
  if (bridgeServer.send({ v: 1, type: 'deckState', ...state })) lastDeck = sig;
}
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
      .then((r) => bridgeServer.send({ v: 1, type: 'openPanelResult', requestId, ...r }));
    return;
  }
  if (m.type !== 'assignKey' && m.type !== 'unmapKey') return;
  void (async () => {
    const c = await controller();
    // Clicks in the Orca panel: B checks the key exists on the deck it shows, never A.
    if (m.type === 'assignKey')
      return c.assignFocusedTo(
        m.requestId,
        paneSlot.slotOfKey(m.key),
        m.replace,
        deckConnected(),
        m.paneKey ?? null,
        m.hostId ?? null,
      );
    c.unmapSlot(m.requestId, paneSlot.slotOfKey(m.key));
    return paneSlot.nudge();
  })().catch(logFailure('bridge request'));
});
statusFeed.onChange(() => void paneSlot.nudge().catch(logFailure('key refresh')));
const statusKey = new StatusKey(controller);
const attentionKey = new AttentionKey(controller);
// The quota keys and the Bot keys read through the same route as the panes (runtime socket, else the
// CLI), one exec route for all of them. A Claude account key also switches Orca's account (0.3.15)
// through the runtime socket itself (`settings.get` for one key, `accounts.selectClaude` with keep).
const execRoute = makeRuntimeExec({ client: runtime, fallback: makeExec() });
const quotaKey = new QuotaKey(
  controller,
  accountListSource(execRoute),
  accountSwitcher(runtime),
  {
    get: () => globalSettings.get(),
    set: (confirmed) => globalSettings.set({ quotaSwitchConfirmed: confirmed }),
  },
  chromeProfiles(),
);
// A Bot key press raises Orca, asks A (minor 6) to show the Bot's folder workspace in Orca's window, then
// selects the open Home Chat tab (actions/bot.ts, adapter-runtime/bot-chat.ts). The workspace opener is made
// here: it listens to the bridge from the start, so an answer is never missed between press and result.
const workspaceOpener = new WorkspaceOpener(bridgeServer, undefined, (m) =>
  streamDeck.logger.info(m),
);
const botKey = new BotKey(
  controller,
  botReadSource(execRoute),
  raise,
  undefined,
  (matchName, trace) =>
    showBotChat(
      runtime,
      matchName,
      (folderWorkspaceId) => workspaceOpener.open(folderWorkspaceId),
      trace,
    ),
);
paneSlot.setInfoKeys([
  { kind: 'status', source: statusKey },
  { kind: 'attention', source: attentionKey },
]);
streamDeck.actions.registerAction(statusKey);
streamDeck.actions.registerAction(attentionKey);
streamDeck.actions.registerAction(quotaKey);
streamDeck.actions.registerAction(botKey);
await streamDeck.connect();
const host = currentHost();
streamDeck.logger.info(
  `host: ${host.host} (${host.basis}), app ${host.version}, os ${host.os}, node ${process.version}`,
);
// Devices come and go (unplugged, asleep, Stream Deck Mobile): logged, so a key that is not on a
// connected deck can be told from a press that never arrived (0.3.10).
streamDeck.devices.onDeviceDidConnect((ev) =>
  log(
    `device connected id=${shortId(ev.device.id)} type=${ev.device.type} ${ev.device.size.columns}x${ev.device.size.rows}`,
  ),
);
streamDeck.devices.onDeviceDidDisconnect((ev) =>
  log(`device disconnected id=${shortId(ev.device.id)} type=${ev.device.type}`),
);
void startBridge();
process.once('SIGTERM', () => void stopBridge());
// The SDK does not report a closed host socket: without this a plugin whose host quit stays as an orphan that
// still owns a bridge port, and A keeps talking to it.
watchHost({
  parent: process.ppid,
  onGone: (why) => {
    streamDeck.logger.info(`Stream Deck host gone (${why}), exiting`);
    void stopBridge().finally(() => process.exit(0));
  },
});
