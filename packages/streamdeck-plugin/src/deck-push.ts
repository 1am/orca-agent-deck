/**
 * Sends the deck the Orca panel draws (and the count its status bar shows) when anything in it changed, or when
 * `force`d. `build` reads the deck as it is now; `send` returns false when no Orca plugin is connected, so the next
 * push sends it again.
 */
export function deckPusher<T>(build: () => Promise<T>, send: (state: T) => boolean) {
  let last = '';
  return async (force = false): Promise<void> => {
    const state = await build();
    const sig = JSON.stringify(state);
    if (!force && sig === last) return;
    if (send(state)) last = sig;
  };
}
