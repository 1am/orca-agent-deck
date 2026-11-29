import { describe, expect, it } from 'vitest';
import { parseFromA, parseFromB, UnsupportedVersionError } from './protocol.ts';

const v = 2;

const fromA = [
  { v, type: 'hello', orcaVersion: '1.4.0', pluginVersion: '0.4.0' },
  {
    v,
    type: 'agentStatus',
    paneKey: 'tab1:leaf9',
    state: 'done',
    outcome: 'failure',
    stateStartedAt: 1761800000000,
  },
  { v, type: 'requestDeck' },
  { v, type: 'assignKey', requestId: 'r4', key: 3, replace: false },
  { v, type: 'assignKey', requestId: 'r6', key: 2, replace: true, paneKey: 'a:1', hostId: 'local' },
  { v, type: 'unmapKey', requestId: 'r5', key: 3 },
  { v, type: 'openPanel', requestId: 'r7', panelId: 'deck' },
  { v, type: 'panelSelect', on: true },
  { v, type: 'setAppearance', keyTheme: 'jewel' },
  { v, type: 'holdResult', requestId: 'r8', action: 'hidden' },
];

const fromB = [
  { v, type: 'helloAck', deck: { connected: true, devices: [{ model: 'mobile', keys: 6 }] } },
  { v, type: 'openPanelResult', requestId: 'r7', ok: true },
  { v, type: 'openPanelResult', requestId: 'r7', ok: false, reason: 'refused' },
  { v, type: 'keyPicked', key: 3 },
  { v, type: 'holdKey', requestId: 'r8', key: 3 },
  { v, type: 'assignResult', requestId: 'r1', ok: true, key: 5, action: 'mapped' },
  { v, type: 'assignResult', requestId: 'r1', ok: true, key: 5, action: 'moved' },
  { v, type: 'assignResult', requestId: 'r4', ok: true, key: 3, action: 'unmapped' },
  { v, type: 'assignResult', requestId: 'r4', ok: false, reason: 'occupied' },
  { v, type: 'assignResult', requestId: 'r4', ok: false, reason: 'noSuchKey' },
  { v, type: 'assignResult', requestId: 'r6', ok: false, reason: 'noSuchPane' },
  { v, type: 'assignResult', requestId: 'r6', ok: false, reason: 'deckOffline' },
  { v, type: 'assignResult', requestId: 'r6', ok: false, reason: 'noFocusedPane' },
  {
    v,
    type: 'deckState',
    connected: true,
    model: '9',
    cols: 5,
    rows: 3,
    keys: [
      { key: 1, label: 'agent-deck/main', state: 'working', mapped: true },
      { key: 2, label: '', state: 'unmapped', mapped: false },
    ],
    layout: [
      { key: 1, kind: 'pane' },
      { key: 2, kind: 'pane' },
      { key: 3, kind: 'status' },
      { key: 4, kind: 'attention' },
      { key: 5, kind: 'other' },
    ],
    attention: { urgent: 1 },
    appearance: { keyTheme: 'graphite', highContrast: false },
    panes: [
      {
        paneKey: 'a:1',
        hostId: 'ssh:build-1',
        repo: 'agent-deck',
        branch: 'main',
        tab: 'Tab 1',
        name: 'claude',
        host: 'build-1',
        agent: 'claude',
        state: 'working',
        remote: true,
        focused: true,
        onKey: 1,
      },
    ],
  },
];

describe('bridge protocol v2', () => {
  it.each(fromA)('round-trips A -> B %j', (m) => {
    expect(parseFromA(JSON.parse(JSON.stringify(m)))).toEqual(m);
  });

  it.each(fromB)('round-trips B -> A %j', (m) => {
    expect(parseFromB(JSON.parse(JSON.stringify(m)))).toEqual(m);
  });

  it('rejects another major version with a typed error, a 0.3.x peer (bridge 1) included', () => {
    expect(() => parseFromA({ ...fromA[0], v: 1 })).toThrow(UnsupportedVersionError);
    expect(() => parseFromA({ ...fromA[0], v: 3 })).toThrow(UnsupportedVersionError);
    expect(() => parseFromB({ type: 'keyPicked', key: 1 })).toThrow(UnsupportedVersionError);
  });

  it('rejects malformed or unknown messages', () => {
    expect(() => parseFromA({ v, type: 'hello' })).toThrow();
    expect(() => parseFromA({ v, type: 'nope' })).toThrow();
    expect(() =>
      parseFromA({ v, type: 'assignKey', requestId: 'r', key: 0, replace: false }),
    ).toThrow();
    expect(() => parseFromA({ v, type: 'assignKey', requestId: 'r', key: 1 })).toThrow();
    expect(() =>
      parseFromB({ v, type: 'assignResult', requestId: 'r', ok: false, reason: 'timeout' }),
    ).toThrow();
    // `action` is required on success.
    expect(() =>
      parseFromB({ v, type: 'assignResult', requestId: 'r', ok: true, key: 1 }),
    ).toThrow();
  });

  it('a workspace event from A is no longer a message', () => {
    expect(() =>
      parseFromA({ v, type: 'workspace', event: 'created', workspaceId: 'w', path: '/p' }),
    ).toThrow();
  });

  it('a deckState needs the layout, the attention count and the pane name parts', () => {
    const deck = fromB.at(-1) as Record<string, unknown>;
    const pane = (deck['panes'] as Record<string, unknown>[])[0]!;
    const { name: _name, ...noName } = pane;
    void _name;
    expect(() => parseFromB({ ...deck, panes: [noName] })).toThrow();
    const { layout: _layout, ...noLayout } = deck;
    void _layout;
    expect(() => parseFromB(noLayout)).toThrow();
    const { attention: _attention, ...noAttention } = deck;
    void _attention;
    expect(() => parseFromB(noAttention)).toThrow();
  });

  it('appearance is optional in deckState (a B without the Theme select), and only a known theme passes', () => {
    const deck = fromB.at(-1) as Record<string, unknown>;
    const { appearance: _appearance, ...noAppearance } = deck;
    void _appearance;
    expect(parseFromB(noAppearance)).not.toHaveProperty('appearance');
    expect(() =>
      parseFromB({ ...deck, appearance: { keyTheme: 'neon', highContrast: false } }),
    ).toThrow();
    expect(() => parseFromA({ v, type: 'setAppearance', keyTheme: 'neon' })).toThrow();
    expect(() => parseFromA({ v, type: 'setAppearance' })).toThrow();
  });
});
