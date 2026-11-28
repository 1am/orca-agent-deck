// Shared with plugin A (orca-plugin/src), which bundles it: no zod, no ws, only node built-ins.

/** Bridge protocol major. Both plugins ship in one release: a peer of another major is told to update. */
export const PROTOCOL_VERSION = 2;
