// What the status command and the status bar button say about the link to the Stream Deck plugin.

/** The bridge state in words. */
export const stateLabel = {
  connected: 'Orca plugin connected',
  connecting: 'Connecting to the Stream Deck plugin',
  'b-not-running': 'Stream Deck plugin not running',
  disconnected: 'Disconnected from the Stream Deck plugin',
};

/** One-line status for the command toast, within Orca's 200 character limit; ends with the log file. */
export function statusSummary({ state, deck, seen, tracked, ago, versionNote = null }) {
  const link = !deck
    ? 'no Stream Deck plugin link'
    : `Stream Deck app ${deck.connected ? 'connected' : 'not connected'}, ${deck.devices.length} device(s)`;
  const tail = ' Log: ~/.orca-deck/plugin-a.log';
  const update = versionNote ? 'Update Agent Deck for Orca. ' : '';
  const body = `${update}${stateLabel[state] ?? state}. ${link}. Events ${seen.status} (${seen.forwarded} fwd), last ${ago(seen.lastAt)}; ${tracked} pane(s).`;
  return body.slice(0, 200 - tail.length) + tail;
}

/** The status bar button's id in the manifest (`contributes.statusBarItems`). */
export const STATUS_ITEM = 'deck';
const OPEN_TIP =
  'Open Agent Deck: the panel to map terminal panes to Stream Deck keys (shortcut: Cmd+Option+K, Ctrl+Alt+K on Windows and Linux)';

/**
 * The status bar button (`contributes.statusBarItems`, id `deck`): it always runs Open panel (the Agent Deck
 * panel), and its text says when that cannot work. Null while connecting, so a reconnect does not flicker.
 * `deckConnected` is the last `deckState` of this connection, else what `helloAck` said.
 */
export function statusBarItem({ state, deck, versionNote = null, deckConnected = null }) {
  if (versionNote)
    return {
      text: 'Update Agent Deck',
      tone: 'warning',
      tooltip: 'The Orca and Stream Deck plugins are from different releases: update both',
    };
  if (state === 'connecting') return null;
  if (state !== 'connected')
    return {
      text: 'Deck offline',
      tone: 'warning',
      tooltip:
        'Agent Deck: the Stream Deck plugin is not running (open the Elgato app or OpenDeck)',
    };
  if (!(deckConnected ?? deck?.connected ?? false))
    return {
      text: 'No Stream Deck',
      tone: 'warning',
      tooltip: 'Agent Deck: the Stream Deck app shows no device with Agent Deck keys',
    };
  return { text: 'Agent Deck', tone: 'neutral', tooltip: OPEN_TIP };
}
