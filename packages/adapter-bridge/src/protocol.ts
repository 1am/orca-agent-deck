import { KEY_THEMES } from '@orca-agent-deck/core';
import { z } from 'zod';

import { PROTOCOL_VERSION } from './version.ts';

/**
 * Bridge protocol v2. Plugin A (in Orca) <-> plugin B (Stream Deck plugin, WebSocket server). Both plugins ship in one
 * release: a peer of another major is told to update, there are no feature levels inside a major.
 */
export { PROTOCOL_VERSION };

/** Thrown for a message whose major `v` we do not speak; B shows "update Agent Deck for Orca plugin". */
export class UnsupportedVersionError extends Error {
  readonly received: unknown;
  constructor(received: unknown) {
    super(`unsupported bridge protocol version: ${String(received)}`);
    this.name = 'UnsupportedVersionError';
    this.received = received;
  }
}

const base = <T extends string>(type: T) =>
  z.object({ v: z.literal(PROTOCOL_VERSION), type: z.literal(type) });

// A -> B
export const hello = base('hello').extend({
  orcaVersion: z.string(),
  pluginVersion: z.string(),
});
/** HMAC-SHA256(token, nonceB || nonceA) as hex, answering B's `challenge`. */
export const auth = base('auth').extend({ nonce: z.string(), mac: z.string() });
export const agentStatus = base('agentStatus').extend({
  paneKey: z.string(),
  state: z.string(),
  outcome: z.string().nullish(),
  stateStartedAt: z.number(),
  /**
   * When A took the event from Orca (A's clock, ms epoch, strictly increasing within one A). B orders a pane's
   * statuses by it; a replay carries the original value. Missing from an Orca plugin up to 1.0.0.
   */
  receivedAt: z.number().optional(),
  /** Harness id (claude, codex, pi) when Orca's event has it. */
  agentType: z.string().nullish(),
});
/** A asks B to send `deckState` now (the Orca panel opened). */
export const requestDeck = base('requestDeck');
const key = z.number().int().min(1);
/**
 * Put a pane on key `key` (1-based, row-major): the pane `paneKey` names (one of `deckState.panes`),
 * else the focused one. A key that shows a pane needs `replace`.
 */
export const assignKey = base('assignKey').extend({
  requestId: z.string(),
  key,
  replace: z.boolean(),
  paneKey: z.string().optional(),
  /** The pane's host (`deckState.panes[].hostId`): tab and leaf ids repeat across hosts. */
  hostId: z.string().optional(),
});
/** Empty key `key`. */
export const unmapKey = base('unmapKey').extend({ requestId: z.string(), key });
/** A asks B to show its sidebar panel `panelId` (B calls Orca's `plugins.open`; A has no call for it). */
export const openPanel = base('openPanel').extend({ requestId: z.string(), panelId: z.string() });
/** The Orca panel is in view (`on`, a key chosen or not), or no longer; while on, B sends `keyPicked` on a tap. */
export const panelSelect = base('panelSelect').extend({ on: z.boolean() });
/** The key looks B draws (its `KeyTheme`). */
export const keyTheme = z.enum(KEY_THEMES);
/** The Theme select of the Orca panel: B stores the key theme (as the key settings do) and pushes `deckState`. */
export const setAppearance = base('setAppearance').extend({ keyTheme });

// B -> A
/** First message on every connection: B's nonce. A answers with `auth`, B proves itself with `proof`. */
export const challenge = base('challenge').extend({ nonce: z.string() });
/** HMAC-SHA256(token, nonceA || nonceB) as hex. A sends nothing else until this checks out. */
export const proof = base('proof').extend({ mac: z.string() });
export const helloAck = base('helloAck').extend({
  deck: z.object({
    connected: z.boolean(),
    devices: z.array(z.object({ model: z.string(), keys: z.number() })),
  }),
});
/** The deck as the Orca panel draws it; pushed after `hello`, on change and on `requestDeck`. */
export const deckState = base('deckState').extend({
  connected: z.boolean(),
  model: z.string().nullable(),
  cols: z.number().int().min(0),
  rows: z.number().int().min(0),
  keys: z.array(z.object({ key, label: z.string(), state: z.string(), mapped: z.boolean() })),
  /**
   * What sits at every position of the deck (`cols * rows` entries, 1-based row-major, sorted): `pane`, our `status` or
   * `attention` key, or `other` (empty, or another plugin's action: the SDK does not say).
   */
  layout: z.array(z.object({ key, kind: z.enum(['pane', 'status', 'attention', 'other']) })),
  /** What the Attention key counts: the panes that need you, on a key or not. */
  attention: z.object({ urgent: z.number().int().min(0) }),
  /** How the keys look, once B has read its settings; absent from a B without the Theme select. */
  appearance: z.object({ keyTheme, highContrast: z.boolean() }).optional(),
  /** The panes the panel offers for a key (at most 200, the focused one first). */
  panes: z
    .array(
      z.object({
        paneKey: z.string(),
        /** Execution host id, sent back in `assignKey`. */
        hostId: z.string(),
        /** Structured parts for a grouped list. */
        repo: z.string(),
        branch: z.string(),
        tab: z.string(),
        /** The pane's name, unique inside its tab: its title, else the tab's, plus "pane N" for same-named panes. */
        name: z.string(),
        /** Host name of a remote pane. */
        host: z.string().optional(),
        /** The address behind a connection label, searchable; absent when the host is shown by its address. */
        hostAddress: z.string().optional(),
        agent: z.string().nullable(),
        state: z.string(),
        remote: z.boolean(),
        focused: z.boolean(),
        /** Orca shows a paired server (no focus to read) and this pane was last opened from the deck there. */
        lastPressed: z.boolean().optional(),
        /** The 1-based key the pane is on, when it is on one. */
        onKey: z.number().int().min(1).optional(),
      }),
    )
    .optional(),
});
/** The answer to `openPanel`. `unavailable`: Orca's runtime cannot be reached; `refused`: it did not open the panel. */
export const openPanelResult = base('openPanelResult')
  .extend({ requestId: z.string() })
  .and(
    z.union([
      z.object({ ok: z.literal(true) }),
      z.object({ ok: z.literal(false), reason: z.enum(['unavailable', 'refused']) }),
    ]),
  );
/** A key tapped on the deck while `panelSelect` is on, or held, after `openPanel`: the panel opens its details. */
export const keyPicked = base('keyPicked').extend({ key });
/** B asks A what a hold on a key should do. */
export const holdKey = base('holdKey').extend({ requestId: z.string(), key });
/** The answer to `holdKey`. `hidden`: the Agent Deck panel was in view and A hid the right sidebar; `show`: B shows the panel at that key. */
export const holdResult = base('holdResult').extend({
  requestId: z.string(),
  action: z.enum(['hidden', 'show']),
});
/** The answer to `assignKey` and `unmapKey`; `key` is the 1-based key number. */
export const assignResult = base('assignResult')
  .extend({ requestId: z.string() })
  .and(
    z.union([
      z.object({ ok: z.literal(true), key, action: z.enum(['mapped', 'moved', 'unmapped']) }),
      z.object({
        ok: z.literal(false),
        reason: z.enum(['deckOffline', 'noFocusedPane', 'noSuchKey', 'occupied', 'noSuchPane']),
      }),
    ]),
  );

export const messageFromA = z.union([
  hello,
  auth,
  agentStatus,
  requestDeck,
  assignKey,
  unmapKey,
  openPanel,
  panelSelect,
  setAppearance,
  holdResult,
]);
export const messageFromB = z.union([
  challenge,
  proof,
  helloAck,
  assignResult,
  deckState,
  openPanelResult,
  keyPicked,
  holdKey,
]);

export type MessageFromA = z.infer<typeof messageFromA>;
export type MessageFromB = z.infer<typeof messageFromB>;

function parse<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const v = typeof raw === 'object' && raw !== null ? (raw as { v?: unknown }).v : undefined;
  if (v !== PROTOCOL_VERSION) throw new UnsupportedVersionError(v);
  return schema.parse(raw);
}

/** Parse a message received by B. Unknown major `v` throws UnsupportedVersionError; malformed throws ZodError. */
export const parseFromA = (raw: unknown): MessageFromA => parse(messageFromA, raw);
/** Parse a message received by A. */
export const parseFromB = (raw: unknown): MessageFromB => parse(messageFromB, raw);
