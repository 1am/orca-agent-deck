/**
 * What of the deck is in view, shared between the actions. The SDK does not say which profile or
 * page is shown; the only signs are keys appearing and disappearing. When every Pane key is gone
 * (the Stream Deck window took the deck to the generic profile, or the user turned the page) the
 * Attention keys, which sit on other pages too, carry a note for a while: that is where the user
 * looks when「the buttons do nothing」.
 */
export const presence = {
  /** Pane keys currently in view. */
  paneKeys: 0,
  /** When the last Pane key disappeared (0: none has). */
  paneKeysGoneAt: 0,
};

/** How long an Attention key says that the Pane keys are not in view. */
export const PANE_KEYS_GONE_MS = 60_000;

export const paneKeysNotInView = (now = Date.now()): boolean =>
  presence.paneKeys === 0 &&
  presence.paneKeysGoneAt > 0 &&
  now - presence.paneKeysGoneAt < PANE_KEYS_GONE_MS;
