/**
 * The plugin's global settings (the Stream Deck profile's, not a key's). They hold the slot cache and,
 * since 0.3.15, the quota key's confirmation of Orca's "Never restart" setting: every write keeps what
 * else is stored, so the two never erase each other. Failure is logged by name only.
 *
 * A write is read → merge → write, so two writes that overlap would each read the other's old value and
 * the last one written would drop the other's key (verify-cf §1.3). Writes therefore run one at a time:
 * each waits for the one before it, then reads. The merge is what the SDK offers; the line makes it
 * hold under concurrency too.
 */
export function makeGlobalSettings(sd: {
  getGlobalSettings(): Promise<unknown>;
  setGlobalSettings(settings: never): Promise<void>;
}) {
  const read = async (): Promise<Record<string, unknown>> =>
    (await sd.getGlobalSettings()) as Record<string, unknown>;
  /** The writes in line: the next one starts when the one before it has settled (a failure does not stop the line). */
  let line: Promise<void> = Promise.resolve();
  return {
    get: read,
    set: (patch: Record<string, unknown>): Promise<void> => {
      const write = async () => {
        const current = await read();
        await sd.setGlobalSettings({ ...current, ...patch } as never);
      };
      line = line.then(write, write);
      return line;
    },
  };
}
