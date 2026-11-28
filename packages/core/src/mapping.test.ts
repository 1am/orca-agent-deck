import { describe, expect, it } from 'vitest';
import { MappingStore, MemoryStorage, type SlotSettings } from './mapping.ts';

const slot = (paneKey: string): SlotSettings => ({
  pane: { paneKey, worktreeId: 'w', tabId: 't', leafId: 'l', lastKnown: {} },
});

it('indexes one pane on several slots', () => {
  const s = new MappingStore();
  s.set('s1', slot('a:b'));
  s.set('s2', slot('a:b'));
  s.set('s3', slot('c:d'));
  expect(s.slotsFor('a:b').sort()).toEqual(['s1', 's2']);
  s.clearPane('s1');
  expect(s.slotsFor('a:b')).toEqual(['s2']);
});

it('keeps a pinned mapping 24 h after the pane vanishes, then clears it', () => {
  let t = 0;
  const s = new MappingStore(new MemoryStorage(), () => t);
  s.set('s1', slot('a:b'));
  t = 23 * 3600_000;
  expect(s.reconcile(new Set())).toEqual([]);
  t = 25 * 3600_000;
  expect(s.reconcile(new Set())).toEqual(['s1']);
  expect(s.get('s1')?.pane).toBeUndefined();
});

it('refreshes retention while the pane is alive', () => {
  let t = 0;
  const s = new MappingStore(new MemoryStorage(), () => t);
  s.set('s1', slot('a:b'));
  t = 20 * 3600_000;
  s.reconcile(new Set(['a:b']));
  t = 40 * 3600_000;
  expect(s.reconcile(new Set())).toEqual([]);
});

it('persists through the storage abstraction', () => {
  const st = new MemoryStorage();
  new MappingStore(st).set('s1', slot('a:b'));
  expect(new MappingStore(st).get('s1')?.pane?.paneKey).toBe('a:b');
});

it('loads a 0.3.x mappings file with the fields of the removed automatic mode, and writes none back', () => {
  const st = new MemoryStorage();
  const pos = { device: 'D1', column: 0, row: 0 };
  const old = {
    pinned: { mode: 'pinned', pos, pane: slot('a:b').pane, lastSeenAt: 5, assignedAt: 5 },
    empty: { mode: 'pinned', pos: { ...pos, column: 1 } },
    // A slot in the removed automatic mode only borrowed its pane: it loads empty.
    auto: { mode: 'auto', pos: { ...pos, column: 2 }, pane: slot('c:d').pane, autoFilter: {} },
  };
  st.save(old as unknown as Record<string, SlotSettings>);
  const m = new MappingStore(st);
  expect(m.get('pinned')).toEqual({ pos, pane: slot('a:b').pane, lastSeenAt: 5, assignedAt: 5 });
  expect(m.get('empty')).toEqual({ pos: { ...pos, column: 1 } });
  expect(m.get('auto')).toEqual({ pos: { ...pos, column: 2 } });
  m.set('pinned', m.get('pinned')!);
  const saved = JSON.stringify(st.load());
  expect(saved).not.toContain('"mode"');
  expect(saved).not.toContain('autoFilter');
});

describe('locate (mapping survives a changed action context)', () => {
  const binding = (paneKey: string) => ({
    paneKey,
    worktreeId: 'w',
    tabId: 't',
    leafId: 'l',
    lastKnown: {},
  });
  const pos = { device: 'D1', column: 1, row: 0 };

  it('moves the mapping to a new key at the same position', () => {
    const m = new MappingStore();
    m.locate('old', pos, new Set());
    m.set('old', { pane: binding('p1') });
    expect(m.locate('new', pos, new Set(['new']))).toBe(true);
    expect(m.get('new')?.pane?.paneKey).toBe('p1');
    expect(m.get('old')).toBeUndefined();
  });

  it('keeps settings of a known key and never takes from a live key', () => {
    const m = new MappingStore();
    m.locate('a', pos, new Set());
    m.set('a', { pane: binding('p1') });
    expect(m.locate('b', pos, new Set(['a', 'b']))).toBe(false);
    expect(m.get('a')?.pane?.paneKey).toBe('p1');
    m.set('b', { pane: binding('p2') });
    expect(m.locate('b', pos, new Set())).toBe(false);
    expect(m.get('b')?.pane?.paneKey).toBe('p2');
  });

  it('carries the mapping over when the other host names the device differently', () => {
    const m = new MappingStore();
    m.locate('old', pos, new Set());
    m.set('old', { pane: binding('p1') });
    const other = { ...pos, device: 'sd-ABC' };
    expect(m.locate('new', other, new Set(['new']))).toBe(true);
    expect(m.get('new')?.pane?.paneKey).toBe('p1');
    expect(m.get('new')?.pos).toEqual(other);
    expect(m.get('old')).toBeUndefined();
  });

  it('prefers the exact device match over a key of another device', () => {
    const m = new MappingStore();
    for (const [k, device, p] of [
      ['same', 'D1', 'p-same'],
      ['other', 'D2', 'p-other'],
    ] as const) {
      m.locate(k, { ...pos, device }, new Set(['same', 'other']));
      m.set(k, { pane: binding(p) });
    }
    expect(m.locate('new', pos, new Set(['new']))).toBe(true);
    expect(m.get('new')?.pane?.paneKey).toBe('p-same');
    expect(m.get('other')?.pane?.paneKey).toBe('p-other');
  });

  it('never takes from a device that still has live keys', () => {
    const m = new MappingStore();
    m.locate('gone', { ...pos, device: 'D2' }, new Set());
    m.set('gone', { pane: binding('p2') });
    m.locate('here', { device: 'D2', column: 0, row: 0 }, new Set());
    expect(m.locate('new', pos, new Set(['new', 'here']))).toBe(false);
    expect(m.get('new')?.pane).toBeUndefined();
  });

  it('does not give a deck that went away to a new key on another live deck', () => {
    // Stream Deck Mobile maps (1,0), disconnects; a fresh key at the same position of the hardware deck must not adopt it.
    const m = new MappingStore();
    const mobile = { ...pos, device: 'MOBILE' };
    m.locate('m1', mobile, new Set());
    m.set('m1', { pane: binding('p-mobile') });
    const seen = new Set(['MOBILE']); // it was live earlier in this run
    expect(m.locate('hw1', pos, new Set(['hw1']), seen)).toBe(false);
    expect(m.get('hw1')?.pane).toBeUndefined();
    expect(m.get('m1')?.pane?.paneKey).toBe('p-mobile');
  });

  it('still carries a mapping across a host switch, where the old device was never live in this run', () => {
    const m = new MappingStore();
    m.locate('old', pos, new Set());
    m.set('old', { pane: binding('p1') });
    expect(m.locate('new', { ...pos, device: 'sd-ABC' }, new Set(['new']), new Set())).toBe(true);
  });

  it('does not inherit when another live deck has a key at that position', () => {
    const m = new MappingStore();
    m.locate('gone', { ...pos, device: 'D2' }, new Set());
    m.set('gone', { pane: binding('p2') });
    m.locate('third', { ...pos, device: 'D3' }, new Set());
    expect(m.locate('new', { ...pos, device: 'D1' }, new Set(['new', 'third']))).toBe(false);
    expect(m.get('new')?.pane).toBeUndefined();
  });

  it('does not guess when two vanished keys share the position on different devices', () => {
    const m = new MappingStore();
    for (const [k, device] of [
      ['x', 'D2'],
      ['y', 'D3'],
    ] as const) {
      m.locate(k, { ...pos, device }, new Set(['x', 'y']));
      m.set(k, { pane: binding(`p-${k}`) });
    }
    expect(m.locate('new', pos, new Set(['new']))).toBe(false);
    expect(m.get('new')?.pane).toBeUndefined();
  });

  it('does not guess when two vanished keys share the position', () => {
    const m = new MappingStore();
    for (const k of ['x', 'y']) {
      m.locate(k, pos, new Set(['x', 'y']));
      m.set(k, { pane: binding(`p-${k}`) });
    }
    expect(m.locate('new', pos, new Set())).toBe(false);
    expect(m.get('new')?.pane).toBeUndefined();
  });
});

describe('a pane is on one key only', () => {
  const binding = (paneKey: string) => ({
    paneKey,
    worktreeId: 'w',
    tabId: 't',
    leafId: 'l',
    lastKnown: {},
  });

  it('assign moves a pane: on key 2, assigned to key 5, key 2 is left empty with its position', () => {
    let t = 1000;
    const m = new MappingStore(new MemoryStorage(), () => t);
    const pos = { device: 'd', column: 1, row: 0 };
    m.set('key2', { pos, pane: binding('p1') });
    m.set('key5', { pane: binding('p2') });
    t = 2000;
    expect(m.assign('key5', binding('p1'))).toBe('moved');
    expect(m.slotsFor('p1')).toEqual(['key5']);
    expect(m.get('key2')).toEqual({ pos });
    expect(m.get('key2')?.pane).toBeUndefined();
    // A new pane on the key: its assignment time is now, not the time of the pane it replaced.
    expect(m.get('key5')).toMatchObject({ assignedAt: 2000 });
    expect(m.assign('key5', binding('p1'))).toBe('mapped');
  });

  it('assign leaves the same pane id of another host where it is', () => {
    const m = new MappingStore();
    m.set('key1', { pane: { ...binding('t:1'), executionHostId: 'ssh:box' } });
    expect(m.assign('key2', { ...binding('t:1'), executionHostId: 'local' })).toBe('mapped');
    expect(m.get('key1')?.pane?.executionHostId).toBe('ssh:box');
  });

  it('loading a file with a pane on two keys keeps the most recently assigned', () => {
    const st = new MemoryStorage();
    st.save({
      key1: { pane: binding('p1'), assignedAt: 100 },
      key8: { pane: binding('p1'), assignedAt: 200 },
      key3: { pane: binding('p2'), assignedAt: 50 },
    });
    const m = new MappingStore(st);
    expect(m.slotsFor('p1')).toEqual(['key8']);
    expect(m.get('key3')?.pane?.paneKey).toBe('p2');
    expect(m.dedupedOnLoad).toEqual([{ paneKey: 'p1', kept: 'key8', removed: ['key1'] }]);
    // Cleaned on disk too, so the next load has nothing to report.
    expect(new MappingStore(st).dedupedOnLoad).toEqual([]);
  });

  it('a file from before assignedAt keeps the later key of the file', () => {
    const st = new MemoryStorage();
    st.save({
      a: { pane: binding('p1') },
      b: { pane: binding('p1') },
    });
    expect(new MappingStore(st).slotsFor('p1')).toEqual(['b']);
  });

  it('assignedAt is set on assignment and kept while the same pane stays', () => {
    let t = 10;
    const m = new MappingStore(new MemoryStorage(), () => t);
    m.set('s', { pane: binding('p1') });
    t = 99;
    m.set('s', { ...m.get('s')! });
    expect(m.get('s')?.assignedAt).toBe(10);
    m.set('s', { pane: binding('p2') });
    expect(m.get('s')?.assignedAt).toBe(99);
  });
});
