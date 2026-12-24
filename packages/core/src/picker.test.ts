import { describe, expect, it } from 'vitest';
import { layoutLabel } from './layout.ts';
import { composePaneName, paneName } from './picker.ts';

const pane = (
  key: string,
  o: {
    tab?: string;
    title?: string;
    tabTitle?: string | null;
    set?: boolean;
    host?: string;
    panes?: number;
  } = {},
) => ({
  paneKey: key,
  hostId: o.host ?? 'local',
  tabId: o.tab ?? 't',
  title: o.title ?? '',
  tabTitle: o.tabTitle === undefined ? 'lead-123' : o.tabTitle,
  titleSet: o.set ?? false,
  ...(o.panes === undefined ? {} : { tabPanes: o.panes }),
});

describe('composePaneName', () => {
  it("puts Orca's pane title after the tab title", () => {
    expect(composePaneName(pane('a', { title: 'dev' }))).toBe('lead-123 · dev');
    expect(composePaneName(pane('b', { title: '..ub/agent-deck' }))).toBe(
      'lead-123 · ..ub/agent-deck',
    );
  });

  it('puts a title the user set after the tab title too, in a tab of any size', () => {
    for (const panes of [1, 4]) {
      const p = pane('a', { title: 'lead', tabTitle: 'auto-dev', set: true, panes });
      expect(composePaneName(p)).toBe('auto-dev · lead');
    }
  });

  it('shows a title the user set once when the tab has the same one', () => {
    const p = pane('a', { title: 'build', tabTitle: 'build', set: true, panes: 4 });
    expect(composePaneName(p)).toBe('build');
  });

  it('does not repeat the tab title when the pane title equals it', () => {
    expect(composePaneName(pane('a', { title: 'sanity-t1', tabTitle: 'sanity-t1' }))).toBe(
      'sanity-t1',
    );
  });

  it('uses the pane title alone without a tab title, and the tab title alone without a pane title', () => {
    expect(composePaneName(pane('a', { title: 'dev', tabTitle: null }))).toBe('dev');
    expect(composePaneName(pane('a', { title: '' }))).toBe('lead-123');
    expect(composePaneName(pane('a', { title: '', tabTitle: null }))).toBe('');
  });
});

describe('a pane titled like its tab', () => {
  it('keeps the tab prefix in a tab of several panes ("lead · lead")', () => {
    const p = pane('a', { title: 'lead', tabTitle: 'lead', panes: 4 });
    expect(composePaneName(p)).toBe('lead · lead');
  });

  it('shows the title once in a tab of one pane, or when the count is unknown', () => {
    expect(composePaneName(pane('a', { title: 'lead', tabTitle: 'lead', panes: 1 }))).toBe('lead');
    expect(composePaneName(pane('a', { title: 'lead', tabTitle: 'lead' }))).toBe('lead');
  });
});

describe('paneName', () => {
  it('keeps the position suffix for panes of one tab that still share a name', () => {
    const panes = [
      pane('a', { title: 'dev' }),
      pane('b', { title: 'dev' }),
      pane('c', { title: 'lead' }),
    ];
    expect(panes.map((p) => paneName(p, panes))).toEqual([
      'lead-123 · dev · pane 1',
      'lead-123 · dev · pane 2',
      'lead-123 · lead',
    ]);
  });

  it('tells two user-titled panes of the same title apart too', () => {
    const panes = [pane('a', { title: 'x', set: true }), pane('b', { title: 'x', set: true })];
    expect(paneName(panes[1]!, panes)).toBe('lead-123 · x · pane 2');
  });

  it('a user title does not collide with an untitled pane that composes to the same text', () => {
    const panes = [
      pane('a', { title: 'lead-123 · dev', set: true, tabTitle: null }),
      pane('b', { title: 'dev' }),
    ];
    expect(paneName(panes[0]!, panes)).toBe('lead-123 · dev · pane 1');
  });

  it('another host or tab is not a sibling', () => {
    const panes = [pane('a', { title: 'dev' }), pane('b', { title: 'dev', host: 'ssh:x' })];
    expect(paneName(panes[0]!, panes)).toBe('lead-123 · dev');
  });
});

describe('a composed name on a key', () => {
  it('stays inside the label box: wrapped, never smaller than the minimum size, long names cut', () => {
    const names = [
      composePaneName(pane('a', { title: 'dev' })),
      composePaneName(pane('b', { title: '..ub/agent-deck' })),
      composePaneName(
        pane('c', { title: 'a-very-long-pane-title', tabTitle: 'a-very-long-tab-title' }),
      ) + ' · pane 12',
    ];
    for (const n of names) {
      const { lines, size } = layoutLabel(`4: ${n}`);
      expect(size).toBeGreaterThanOrEqual(12);
      expect(lines.length).toBeLessThanOrEqual(4);
      expect(lines.join(' ')).toContain('4:');
    }
  });

  it('never starts a wrapped line with the joiner: it stays at the end of the line before', () => {
    for (const n of [
      '3: lead-123 · dev',
      '3: lead-123 · ..ub/agent-deck',
      '3: Discord release · build · pane 2',
      '12: a-very-long-tab-title · a-very-long-pane-title · pane 12',
    ]) {
      const { lines } = layoutLabel(n);
      expect(lines.length).toBeGreaterThan(1);
      for (const l of lines) expect(l.startsWith('·')).toBe(false);
      expect(lines.join(' ').replaceAll('.', '')).toContain('·');
    }
  });
});
