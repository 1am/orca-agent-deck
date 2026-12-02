// The Agent Deck panel's calls into the worker (deck.get, deck.assign, ...) and the push that tells it the link is gone.
import { randomBytes } from 'node:crypto';
import { PROTOCOL_VERSION } from '../../packages/adapter-bridge/src/version.ts';
import { KEY_THEMES as THEME_LIST } from '../../packages/core/src/key-theme.ts';

/** How long the panel waits for the deck's state, and for the result of a click. */
const DECK_WAIT_MS = 2000;
const RESULT_WAIT_MS = 10_000;
/** B answers `openPanel` once Orca did, or failed to. */
const OPEN_WAIT_MS = 3000;
/**
 * The panel renews its in-view report every second. Its timer can stall while the panel stays on screen, so silence
 * does not mean hidden: only an explicit `on: false` (or a hide by A) does. A renew after this much silence is logged.
 */
const PANEL_VIEW_GAP_MS = 5000;
/** The key themes the panel's Theme select may set (B's `KeyTheme`). */
const KEY_THEMES = new Set(THEME_LIST);
/** What the panel may ask A to log about its own lifecycle (never content). */
const PANEL_LOG_EVENTS = new Set(['setup', 'abort']);

/** Orca objects that were already logged as lacking the host API. */
const missingLogged = new WeakSet();

/**
 * Hides the right sidebar by running Orca's built-in action (`commands.run`, host API 1.3, workspace:write): it is a
 * host method, reached through `orca.host.call`. False when this Orca lacks it or refuses, so the caller shows the
 * panel instead; a missing method is logged once.
 */
export async function hideRightSidebar(orca, log = () => {}) {
  if (typeof orca.host?.call !== 'function') {
    if (!missingLogged.has(orca)) {
      missingLogged.add(orca);
      log('sidebar toggle: this Orca has no host API to run its commands, showing the panel');
    }
    return false;
  }
  try {
    await orca.host.call('commands.run', { action: 'sidebar.right.toggle' });
    return true;
  } catch (err) {
    log(`sidebar toggle refused (${err?.message ?? err}), showing the panel`);
    return false;
  }
}

/**
 * What the Agent Deck sidebar panel asks the worker (`plugin.request` in the panel, `orca.panels.handle`
 * here). The deck is B's: this only asks for its state and forwards clicks as `assignKey` / `unmapKey`, and
 * B checks the key and resolves the focused pane. `deckState` and `assignResult` arrive through `onMessage`.
 */
export function createPanelApi(
  bridge,
  {
    onDeck = () => {},
    onOpened = () => {},
    onKeyPicked = () => {},
    onHold = async () => 'show',
    deckWaitMs = DECK_WAIT_MS,
    resultWaitMs = RESULT_WAIT_MS,
    openWaitMs = OPEN_WAIT_MS,
    log = () => {},
  } = {},
) {
  // The panel is in view (a key chosen or not): B hands deck taps to it.
  let selecting = false;
  const sendSelect = () => {
    if (bridge.status().state === 'connected')
      bridge.send({ v: PROTOCOL_VERSION, type: 'panelSelect', on: selecting });
  };
  // The key B last asked to show (a hold opens the panel, then sends keyPicked): a panel that was not mounted yet
  // missed the post, so `get` hands it over once, while it is fresh.
  let picked = null;
  // Whether the panel last said it is in view, and when it last said so (0: hidden or never).
  let viewOn = false;
  let viewAt = 0;
  const PICKED_FRESH_MS = 5000;
  let deckNow = null;
  let deckSession = -1;
  const pending = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const omit = (o, keys) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

  const current = () => (deckNow && deckSession === bridge.status().session ? deckNow : null);
  /** The link as the panel needs it: `ok` when connected, `update` when B speaks another bridge major, else `offline`. */
  async function link() {
    if (bridge.status().state !== 'connected') {
      await bridge.ensure();
      await sleep(300);
    }
    const { state, versionNote } = bridge.status();
    if (state === 'connected') return 'ok';
    return versionNote ? 'update' : 'offline';
  }
  const idOf = () => randomBytes(8).toString('hex');

  async function get() {
    const status = await link();
    if (status !== 'ok') return { status };
    if (!current()) {
      bridge.send({ v: PROTOCOL_VERSION, type: 'requestDeck' });
      const end = Date.now() + deckWaitMs;
      while (!current() && Date.now() < end) await sleep(50);
    }
    // B answers at once: silence means it went away meanwhile.
    if (!current()) return { status: 'offline' };
    const key = picked && Date.now() - picked.at < PICKED_FRESH_MS ? picked.key : undefined;
    picked = null;
    return { status: 'ok', deck: current(), ...(key ? { picked: key } : {}) };
  }

  async function click(frame, waitMs = resultWaitMs) {
    const status = await link();
    if (status !== 'ok') return { ok: false, reason: status };
    const requestId = idOf();
    const answer = new Promise((resolve) => {
      pending.set(requestId, resolve);
      setTimeout(() => resolve({ ok: false, reason: 'timeout' }), waitMs).unref?.();
    });
    bridge.send({ v: PROTOCOL_VERSION, requestId, ...frame });
    const r = await answer;
    pending.delete(requestId);
    return r;
  }

  return {
    get,
    assign: async ({ key, replace, paneKey, hostId }) => {
      if (!Number.isInteger(key) || key < 1) return { ok: false, reason: 'noSuchKey' };
      return click({
        type: 'assignKey',
        key,
        replace: replace === true,
        ...(typeof paneKey === 'string' && paneKey ? { paneKey } : {}),
        ...(typeof hostId === 'string' && hostId ? { hostId } : {}),
      });
    },
    /** Asks B to show the panel in Orca's sidebar. */
    open: (panelId) => click({ type: 'openPanel', panelId }, openWaitMs),
    /** The panel was asked for (status bar, shortcut, palette): it shows the focused pane's key, if it has one. */
    opened: () => onOpened(),
    /**
     * The panel's Theme select: B stores the key theme and pushes `deckState` with it (no answer). Only to a B that
     * reported an appearance, so an older B is never sent a message it does not know.
     */
    theme: ({ keyTheme } = {}) => {
      if (!KEY_THEMES.has(keyTheme)) return { ok: false, reason: 'unknownTheme' };
      if (bridge.status().state !== 'connected' || !current()?.appearance)
        return { ok: false, reason: 'offline' };
      bridge.send({ v: PROTOCOL_VERSION, type: 'setAppearance', keyTheme });
      return { ok: true };
    },
    /** The panel says whether deck taps should select keys in it. */
    select: (on) => {
      selecting = on === true;
      sendSelect();
      return { ok: true };
    },
    /** The panel says whether it is in view; it stays in view until it says otherwise or A hides it. */
    view: (on) => {
      const now = Date.now();
      if (on === true && viewOn && now - viewAt > PANEL_VIEW_GAP_MS)
        log(`panel view: renewed after ${now - viewAt} ms of silence`);
      viewOn = on === true;
      viewAt = viewOn ? now : 0;
      return { ok: true };
    },
    /** Whether the panel last said it is in view. */
    inView: () => viewOn,
    /** Milliseconds from `since` to the panel's first in-view report after it, or null when none came within `waitMs`. */
    async reportedInView(since, waitMs) {
      const end = since + waitMs;
      while (!(viewOn && viewAt >= since) && Date.now() < end) await sleep(25);
      return viewOn && viewAt >= since ? viewAt - since : null;
    },
    /** Milliseconds since the panel last said it is in view, null when it never did (or said it is hidden). */
    viewAge: () => (viewOn ? Date.now() - viewAt : null),
    /** A hid the sidebar: forget the report, so the next press shows the panel, and give deck taps back to B at once. */
    hidden: () => {
      viewOn = false;
      viewAt = 0;
      if (!selecting) return;
      selecting = false;
      sendSelect();
    },
    /** The panel tells about its own lifecycle, for the log; anything else is dropped. */
    panelLog: (event) => {
      if (PANEL_LOG_EVENTS.has(event)) log(`panel: ${event}`);
      return { ok: true };
    },
    /** A new connection: B forgot the panel state with the old one. */
    resync: () => {
      if (selecting) sendSelect();
    },
    unmap: ({ key }) =>
      Number.isInteger(key) && key >= 1
        ? click({ type: 'unmapKey', key })
        : { ok: false, reason: 'noSuchKey' },
    onMessage(msg) {
      if (msg.type === 'deckState') {
        const state = omit(msg, ['type', 'v']);
        deckNow = state;
        deckSession = bridge.status().session;
        onDeck(state);
      } else if (
        (msg.type === 'assignResult' || msg.type === 'openPanelResult') &&
        pending.has(msg.requestId)
      ) {
        pending.get(msg.requestId)(omit(msg, ['type', 'v', 'requestId']));
      } else if (msg.type === 'holdKey' && typeof msg.requestId === 'string') {
        // B asks what a hold on a key should do: hide the sidebar while the panel is in view, else show the panel.
        void Promise.resolve(onHold(msg.key))
          .catch(() => 'show')
          .then((action) =>
            bridge.send({
              v: PROTOCOL_VERSION,
              type: 'holdResult',
              requestId: msg.requestId,
              action,
            }),
          );
      } else if (msg.type === 'keyPicked' && Number.isInteger(msg.key)) {
        picked = { key: msg.key, at: Date.now() };
        onKeyPicked(msg.key);
      }
    },
  };
}

const OFFLINE_PUSH_MS = 1000;

/**
 * Tells the panel when the link to the Stream Deck plugin is gone, since it only learns by asking (`deck.get`). A drop
 * is told after `delayMs` of staying down (a switch of the Stream Deck plugin reconnects within that and must not
 * flicker); the deck B pushes after the next handshake brings the grid back.
 */
export function createLinkNotifier({ bridge, post, delayMs = OFFLINE_PUSH_MS }) {
  let timer = null;
  let told = false;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    /** The bridge state changed. */
    change() {
      if (bridge.status().state === 'connected') {
        // B pushes its deck after the handshake, which brings the panel back.
        told = false;
        return cancel();
      }
      if (timer || told) return;
      timer = setTimeout(() => {
        timer = null;
        if (bridge.status().state === 'connected') return;
        told = true;
        post({ status: 'offline' });
      }, delayMs);
      timer.unref?.();
    },
    stop: cancel,
  };
}
