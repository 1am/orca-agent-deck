import streamDeck from '@elgato/streamdeck';

/**
 * The first `n` characters of an id (Stream Deck context, slot, pane key). Logs never carry a whole id,
 * nor an e-mail address or a token: a message is only ever built from these and fixed words.
 */
export function shortId(id: string | undefined | null, n = 6): string {
  return (id ?? '').slice(0, n);
}

/** One line in the plugin log. */
export function log(message: string): void {
  streamDeck.logger.info(message);
}
