// Agent Deck for Orca plugin A (trusted-worker). Built into orca-plugin/main.mjs, one ESM file Orca loads, by
// `pnpm orca:build`: edit these sources, never the bundle.
// Finds plugin B (the Stream Deck plugin) through its discovery file, proves the shared token,
// forwards agent status, and reconnects on every activate.
// Never log tokens or terminal content.
import { appendFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join, posix, win32 } from 'node:path';
import { deckDataDir, hostDirs } from '../../packages/adapter-bridge/src/paths.ts';
import { PLUGIN_VERSION } from './version.mjs';
import { createBridge, createForwarder } from './bridge.mjs';
import { createRecorder } from './recorder.mjs';
import { STATUS_ITEM, stateLabel, statusBarItem, statusSummary } from './status-bar.mjs';
import { createLinkNotifier, createPanelApi, hideRightSidebar } from './panel-api.mjs';

// Everything the tests and the replay runners reach, from one module.
export { PROTOCOL_VERSION } from '../../packages/adapter-bridge/src/version.ts';
export {
  deckDataDir,
  defaultDiscoveryPath,
  isPrivateFile,
} from '../../packages/adapter-bridge/src/paths.ts';
export { PLUGIN_VERSION };
export * from './bridge.mjs';
export * from './recorder.mjs';
export * from './status-bar.mjs';
export * from './panel-api.mjs';

const PANEL_ID = 'deck';
/** How long an opened panel has to say it is in view; it does within a few hundred ms. */
const IN_VIEW_WAIT_MS = 1000;

const logPath = () => join(deckDataDir(), 'plugin-a.log');
// After "Uninstall" nothing may write the data dir again.
let uninstalled = false;
let logQueue = Promise.resolve();
/**
 * Appends a line to `file`, in call order. The path is fixed by the caller when the line is logged, never later in
 * the chain: a home that changes meanwhile (a test that stubs HOME and restores it) must not move the line.
 */
const fileLog = (msg, file = logPath()) => {
  if (uninstalled) return logQueue;
  const line = `${new Date().toISOString()} ${msg}\n`;
  // A line still queued when Uninstall runs is dropped, so it cannot bring the removed dir back.
  logQueue = logQueue
    .then(async () => {
      if (uninstalled) return;
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, line);
    })
    .catch(() => {});
  return logQueue;
};
/** Resolves once every log line queued so far is written (or failed). */
export const logWritten = () => logQueue;

/**
 * Removes the Agent Deck for Orca data dir (bridge.json, mappings.json, this plugin's log) and nothing else: the target must be
 * exactly what `deckDataDir` says and end in `orca-deck` or `.orca-deck`, never the home dir or a root.
 */
export async function removeDeckData(target, h = hostDirs(), remove = rm) {
  const want = deckDataDir(h);
  const p = h.platform === 'win32' ? win32 : posix;
  const name = p.basename(want);
  if (
    target !== want ||
    (name !== 'orca-deck' && name !== '.orca-deck') ||
    want === h.homedir ||
    p.dirname(want) === want
  )
    throw new Error(`refusing to remove ${String(target)}`);
  await remove(want, { recursive: true, force: true });
  return want;
}

/** The second "Uninstall" run must come within this long after the first. */
export const UNINSTALL_CONFIRM_MS = 10_000;

/** What the "Uninstall" toast says (max 200 characters): the data is gone, the two plugins are removed by hand. */
export const uninstallText = (dir) =>
  `Removed ${dir}. Remove the Stream Deck plugin too, or it recreates your mappings (Elgato app: Preferences, Plugins; OpenDeck: Plugins), then this plugin in Orca Settings.`.slice(
    0,
    200,
  );

export default async function activate(orca) {
  uninstalled = false;
  // The data dir of this worker, resolved once: every line of this activation goes to the same file.
  const logFile = logPath();
  const log = (m) => {
    orca.log?.(m);
    void fileLog(m, logFile);
  };
  // The worker idles out and is restarted by the next event: reconnect on every activate.
  let forwarder;
  const recorder = createRecorder({
    onStop: (file, why) => log(`record: ${why}, recording is in ${file}`),
  });
  const resumed = await recorder.resume();
  if (resumed) log(`record: resumed after a restart of this worker, writing to ${resumed}`);
  // activate() gets no app version, only the plugin API version; B reads the app version itself.
  // The panel's calls are registered once the bridge exists; its messages arrive before that only if B is fast.
  let panelApi = { onMessage: () => {}, resync: () => {} };
  // Orca before 1.4.248 has no status bar for plugins; the button is a convenience, never an error.
  const canShowItem = orca.host?.has?.('statusBar.update') === true;
  let shownItem = '';
  let lastDeck = { session: -1, connected: null, urgent: 0 };
  /**
   * Whether the Stream Deck app shows a device: the last `deckState` of this connection, else what `helloAck` said.
   * `helloAck` alone goes stale when the deck connects (or goes) after the handshake.
   */
  const deckConnected = () => {
    const s = bridge.status();
    return lastDeck.session === s.session ? lastDeck.connected : s.deck?.connected === true;
  };
  const updateItem = () => {
    if (!canShowItem) return;
    const urgent = lastDeck.session === bridge.status().session ? lastDeck.urgent : 0;
    const item = statusBarItem({ ...bridge.status(), deckConnected: deckConnected(), urgent });
    const sig = JSON.stringify(item);
    if (!item || sig === shownItem) return;
    shownItem = sig;
    orca.host.call('statusBar.update', { id: STATUS_ITEM, ...item }).catch((e) => {
      shownItem = '';
      log(`status bar: update failed (${e?.message ?? e})`);
    });
  };
  const bridge = createBridge({
    orcaVersion: orca.api ? `api ${orca.api.major}.${orca.api.minor}` : 'unknown',
    log,
    onAck: () => {
      forwarder?.replay();
      panelApi.resync();
    },
    onChange: () => {
      updateItem();
      link.change();
    },
    onMessage: (msg) => {
      recorder.frame('b', msg);
      panelApi.onMessage(msg);
      if (msg.type === 'deckState') {
        lastDeck = {
          session: bridge.status().session,
          connected: msg.connected === true,
          urgent: Number.isInteger(msg.attention?.urgent) ? msg.attention.urgent : 0,
        };
        updateItem();
      }
    },
  });
  const link = createLinkNotifier({
    bridge,
    post: (payload) => orca.panels?.post?.('deck.changed', payload),
  });
  // Frames A sends are recorded where they leave (the handshake does not pass here).
  const sendRaw = bridge.send;
  bridge.send = (msg) => {
    recorder.frame('a', msg);
    return sendRaw(msg);
  };
  forwarder = createForwarder(bridge);
  panelApi = createPanelApi(bridge, {
    onDeck: (state) => orca.panels?.post?.('deck.changed', { status: 'ok', deck: state }),
    onOpened: () => orca.panels?.post?.('panel.opened', {}),
    onKeyPicked: (key) => orca.panels?.post?.('deck.keyPicked', { key }),
    onHold: async () => ((await hideIfInView()) ? 'hidden' : 'show'),
    log,
  });
  orca.panels?.handle?.('deck.get', () => panelApi.get());
  orca.panels?.handle?.('deck.assign', (input) => panelApi.assign(input ?? {}));
  orca.panels?.handle?.('deck.unmap', (input) => panelApi.unmap(input ?? {}));
  orca.panels?.handle?.('deck.panelSelect', (input) => panelApi.select(input?.on));
  orca.panels?.handle?.('deck.theme', (input) => panelApi.theme(input ?? {}));
  orca.panels?.handle?.('deck.panelView', (input) => panelApi.view(input?.on));
  orca.panels?.handle?.('deck.panelLog', (input) => panelApi.panelLog(input?.event));
  const seen = { status: 0, forwarded: 0, lastAt: 0, wokeAt: Date.now() };
  log(`worker started: plugin ${PLUGIN_VERSION}, ${bridge.status().state}`);
  // The event that woke a lazy worker arrives right after activate(); keep it even if B is down.
  orca.events.on('agent.status.changed', async (ev) => {
    seen.status++;
    seen.lastAt = Date.now();
    recorder.event('agent.status.changed', ev);
    if (forwarder.onStatus(ev)) seen.forwarded++;
    await bridge.ensure();
  });
  await bridge.ensure();
  updateItem();
  /** With the panel in view, hides the right sidebar (and tells the panel API, so the next press shows the panel). */
  const hideIfInView = async () => {
    if (!panelApi.inView() || !(await hideRightSidebar(orca, log))) return false;
    panelApi.hidden();
    return true;
  };
  // The status bar button, the shortcut and the palette toggle the Agent Deck panel: in view, they hide the right
  // sidebar (`commands.run`, which needs the workspace:write capability; Orca's API cannot hide a single panel);
  // otherwise B shows the panel, which opens the key of the pane Orca has focused, if it is on one.
  // Every press leaves one outcome line (never content), and an opened panel one more: whether it said it is in view.
  orca.commands.register('deck.map', async () => {
    log(
      `panel toggle: in view ${panelApi.inView()} (last report ${panelApi.viewAge() ?? 'none'} ms ago)`,
    );
    const outcome = (what, text) => (log(`panel toggle: ${what}`), text);
    if (await hideIfInView())
      return outcome('hidden', 'Agent Deck panel hidden (the right sidebar)');
    await bridge.ensure();
    await new Promise((r) => setTimeout(r, 300));
    if (bridge.status().state !== 'connected')
      return outcome('B not running', 'Stream Deck plugin not running');
    if (!deckConnected()) return outcome('deck not connected', 'Stream Deck not connected');
    const opened = await panelApi.open(PANEL_ID);
    if (!opened.ok)
      return outcome(
        `open ${opened.reason}`,
        'Could not open the Agent Deck panel: open it from the sidebar',
      );
    log('panel toggle: open ok');
    const since = Date.now();
    panelApi.opened();
    const ms = await panelApi.reportedInView(since, IN_VIEW_WAIT_MS);
    // Orca said it showed the panel, but the panel never said so: tell the user where else to find it.
    if (ms === null)
      return outcome(
        `no in-view report within ${IN_VIEW_WAIT_MS / 1000} s`,
        'Agent Deck panel: if it is not showing, open it from the right sidebar',
      );
    return outcome(`in view after ${ms} ms`, 'Agent Deck panel');
  });
  // Orca's plugin API has no confirm dialog (and notifications stay off), so Uninstall asks twice: the first run only arms.
  let armedAt = 0;
  orca.commands.register('deck.uninstall', async () => {
    const dir = deckDataDir();
    if (Date.now() - armedAt > UNINSTALL_CONFIRM_MS) {
      armedAt = Date.now();
      return `Run Agent Deck: Uninstall again within ${UNINSTALL_CONFIRM_MS / 1000} s to remove ${dir} (bridge file, key mappings, recordings, this plugin's log).`.slice(
        0,
        200,
      );
    }
    armedAt = 0;
    recorder.stop('uninstall');
    link.stop();
    bridge.stop();
    uninstalled = true;
    await removeDeckData(dir);
    orca.log?.(
      `uninstall: removed ${dir}; remove the Stream Deck plugin in the Elgato app or OpenDeck, then this plugin in Orca`,
    );
    return uninstallText(dir);
  });
  // A toggle: the first run starts a recording, the second stops it and says where the file is.
  orca.commands.register('deck.record', async () => {
    if (recorder.active) {
      const file = recorder.stop('stopped by the command');
      await recorder.flush();
      return `Recording stopped: ${file}`.slice(0, 200);
    }
    const file = await recorder.start();
    log(`record: started, writing to ${file}`);
    return `Recording events to ${file}. Run Agent Deck: Record events again to stop (it stops by itself after 10 min or 5 MB).`.slice(
      0,
      200,
    );
  });
  orca.commands.register('deck.status', async () => {
    await bridge.ensure();
    await new Promise((r) => setTimeout(r, 300));
    const { state, deck, versionNote } = bridge.status();
    if (versionNote) log(`status: update Agent Deck for Orca: ${versionNote}`);
    // Never a toast or OS notification: the deck is the attention surface and notifications may be off.
    // Counts and ages only, never pane titles, terminal content or the bridge token.
    const ago = (t) => (t ? `${Math.round((Date.now() - t) / 1000)}s ago` : 'none yet');
    log(`status: ${stateLabel[state] ?? state}`);
    log(
      `status: plugin ${PLUGIN_VERSION}, ${orca.api ? `Orca plugin api ${orca.api.major}.${orca.api.minor}` : 'api unknown'}, worker up ${Math.round((Date.now() - seen.wokeAt) / 1000)}s`,
    );
    log(
      deck
        ? `status: Stream Deck app ${deck.connected ? 'connected' : 'not connected'}, ${deck.devices.length} device(s)${deck.devices.map((d) => ` ${d.model}/${d.keys} keys`).join(',')}`
        : `status: no Stream Deck plugin link (discovery file ${bridge.discoveryPath})`,
    );
    log(
      `status: agent events ${seen.status} (${seen.forwarded} forwarded), last ${ago(seen.lastAt)}; ${forwarder.size()} pane(s) tracked`,
    );
    log(`status: log file ${logFile}; also: orca plugin logs 1am.agent-deck`);
    // Orca's Logs pane never shows orca.log output, but it shows a returned string (max 200 chars)
    // as the toast description of the palette command. This is the visible result.
    return statusSummary({ state, deck, seen, tracked: forwarder.size(), ago, versionNote });
  });
}
