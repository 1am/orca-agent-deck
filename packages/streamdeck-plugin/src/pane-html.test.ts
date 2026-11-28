import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

// The Pane slot's property inspector (ui/pane.html): its layout, and what its two buttons do.

const html = readFileSync(
  new URL('../pl.1am.orca-agent-deck.sdPlugin/ui/pane.html', import.meta.url),
  'utf8',
);

/** A tiny DOM: elements with children, attributes, text and handlers; `size` from the markup. */
interface FakeElement {
  tag: string;
  children: unknown[];
  attrs: Record<string, string>;
  value: string;
  textContent: string;
  disabled: boolean;
  hidden: boolean;
  selected: boolean;
  appendChild(c: unknown): void;
  click(): unknown;
  onclick?: () => unknown;
  [key: string]: unknown;
}
function el(tag: string, attrs: Record<string, string> = {}): FakeElement {
  const e: FakeElement = {
    tag,
    children: [],
    attrs,
    value: attrs['value'] ?? '',
    textContent: '',
    disabled: false,
    hidden: false,
    selected: false,
    appendChild(c: FakeElement) {
      e.children.push(c);
    },
    click() {
      return e.onclick?.();
    },
  };
  for (const [k, v] of Object.entries(attrs)) if (!(k in e)) e[k] = v ?? '';
  return e;
}

/**
 * `measure`: a fake canvas (what the browser's measureText answers for a text, given the font it was
 * asked for); none = a DOM without a canvas (the page estimates widths instead). `clientWidth`: the
 * list's inner width once laid out.
 */
function inspector(
  o: { measure?: (text: string, font: string) => number; clientWidth?: number } = {},
) {
  const ids = new Map<string, FakeElement>();
  const byId = (id: string) => {
    if (!ids.has(id)) ids.set(id, el(id));
    return ids.get(id);
  };
  const body: FakeElement[] = [];
  // Elements with an id, in document order (a tag may be wrapped over several lines).
  const tagged = [...html.matchAll(/<(\w+)\b([^>]*)>/g)].map((m) => ({
    tag: m[1] ?? '',
    attrs: Object.fromEntries(
      [...m[2]!.matchAll(/(\w+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!]),
    ) as Record<string, string>,
  }));
  for (const t of tagged) {
    const id = t.attrs['id'];
    if (!id) continue;
    const e = byId(id)!;
    e['tag'] = t.tag;
    Object.assign(e['attrs'], t.attrs);
    body.push(e);
  }
  // Where each id sits in the document, so the layout can be asserted.
  const order = tagged.map((t) => t.attrs['id']).filter(Boolean);
  const sent: { type?: string; paneKey?: string | null }[] = [];
  let reply: ((m: unknown) => void) | undefined;
  const send = (m: { type?: string; paneKey?: string | null }) => void sent.push(m);
  const connectPi = (_type: string, onReply: (m: unknown) => void) => {
    reply = onReply;
    return send;
  };
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  // The canvas the page measures with: its `font` is what the page set (the list's font, bold).
  const canvas = {
    font: '',
    measureText: (t: string) => ({ width: o.measure ? o.measure(t, canvas.font) : 0 }),
  };
  runInNewContext(script, {
    document: {
      getElementById: byId,
      createElement: (tag: string) => (tag === 'canvas' ? { getContext: () => canvas } : el(tag)),
    },
    ...(o.measure ? { getComputedStyle: () => ({ fontSize: '11px', fontFamily: 'Fake' }) } : {}),
    connectPi,
    Map,
    Set,
    String,
  });
  if (o.clientWidth) byId('pane')!.clientWidth = o.clientWidth;
  const state = (o: {
    mode?: string;
    paneKey?: string | null;
    autofill?: boolean;
    panes?: unknown[];
  }) =>
    reply!({
      panes: o.panes ?? [
        { paneKey: 't:1', state: 'working', agent: 'claude', tab: 't', title: 't', host: 'local' },
      ],
      config: {
        mode: o.mode ?? 'auto',
        paneKey: o.paneKey ?? null,
        autofill: o.autofill ?? true,
      },
    });
  return { byId: (id: string) => byId(id)!, order, sent, state, canvas };
}

describe('the Pane slot inspector', () => {
  it('lists five rows, with the search and the buttons above and the hint last', () => {
    const { byId, order } = inspector();
    // Search -> two buttons -> the five-row list -> what a press does -> hint: it fits a short
    // settings pane (measured in headless Chrome at 260 px wide, impl-preview-0310/pi/pi-pane-*.png:
    // 185 px, 199 px in the longest state; 0.3.9: 173 / 194).
    expect(order).toEqual(['search', 'clear', 'unmap', 'pane', 'hint']);
    expect(byId('pane').attrs['size']).toBe('5');
    expect(html).toContain('空にする (固定)');
    expect(html).toContain('>空にする (固定)</button>');
    expect(html).toContain('>自動に戻す</button>');
    // Neither button is hidden by the markup.
    expect(html).not.toMatch(/id="(clear|unmap)"[^>]*hidden/);
    expect(html).not.toMatch(/\$\('unmap'\)\.hidden/);
  });

  it('says what a press does, in one line below the list (0.3.10)', () => {
    const press = /<div class="press">([^<]*)<\/div>/.exec(html)![1]!.replace(/\s+/g, ' ');
    expect(press).toContain('押すと Orca を前に出し、pane を選びます');
    expect(press).toContain('長押しは panel');
    expect(press).toContain('空きキーは「割り当てなし」×');
    // One line of 10 px text: the page stays within 200 px, so no caption above the list any more.
    expect(/\.press,\s*#hint\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    expect(html).not.toContain('<label for="pane">');
  });

  it('with auto-fill on, 「自動に戻す」 is enabled and asks for the automatic mode', () => {
    const { byId, sent, state } = inspector();
    state({ mode: 'pinned', paneKey: 't:1' });
    expect(byId('unmap').disabled).toBe(false);
    expect(byId('hint').textContent).toContain('Pinned');
    byId('unmap').click();
    expect(sent).toEqual([{ type: 'configure', paneKey: null }]);
  });

  it('with auto-fill off, 「自動に戻す」 is disabled, sends nothing and the hint says why', () => {
    const { byId, sent, state } = inspector();
    state({ mode: 'pinned', paneKey: 't:1', autofill: false });
    expect(byId('unmap').disabled).toBe(true);
    expect(byId('hint').textContent).toContain('Auto-fill is off');
    byId('unmap').click();
    expect(sent).toEqual([]);
  });

  it('「空にする」 empties and fixes the key whatever auto-fill says', () => {
    for (const autofill of [true, false]) {
      const { byId, sent, state } = inspector();
      state({ mode: 'auto', paneKey: 't:1', autofill });
      byId('clear').click();
      expect(sent).toEqual([{ type: 'clear' }]);
    }
  });

  /** A pane of a host > repo > branch path, as the plugin lists it. */
  const pane = (path: string[], paneKey: string) => ({
    paneKey,
    state: 'done',
    agent: 'claude',
    tab: 'cli',
    title: 'review',
    host: path[0],
    repo: path[1],
    branch: path[2],
  });
  const LONG = ['local', 'orca-agent-deck', 'wip/20261128-agent-deck-v034'];
  /** The group labels of the list, after the inspector was told these panes. */
  const labels = (paths: string[][], o: NonNullable<Parameters<typeof inspector>[0]>) => {
    const i = inspector(o);
    i.state({
      panes: paths.map((p, n) => pane(p, `t:${n + 1}`)),
    });
    expect(i.canvas.font).toBe(o.measure ? 'bold 11px Fake' : ''); // measured with the list's font, bold
    return (i.byId('pane').children as { label: string }[]).map((g) => g.label);
  };
  /**
   * A stand-in for the browser's measureText: Arial-like bold 11 px, 6.1 px a digit or letter, 3.3 px
   * a space, 11 px a CJK character, 8 px an ellipsis. Close to what headless Chrome answered for the
   * real list (the long label below: 330 px whole, 0.3.11's cut of it 243 px against 235 px of room).
   */
  const arial = (t: string) =>
    [...t].reduce(
      (w, c) => w + (c.charCodeAt(0) > 0x2e7f ? 11 : c === ' ' ? 3.3 : c === '…' ? 8 : 6.1),
      0,
    );

  it('a long group label is cut from the middle with …, measured as the browser draws it, to the room the list has (0.3.12; low-1)', () => {
    // 0.3.11 guessed 24 ems; the real list (235 px of room) still lost the last character.
    const cut = labels([LONG], { measure: arial, clientWidth: 242 })[0]!;
    expect(cut).toContain('…');
    expect(arial(cut)).toBeLessThanOrEqual(242 - 14);
    // The branch name is whole: it is what the label is read for; the host keeps what is left.
    expect(cut.endsWith('wip/20261128-agent-deck-v034')).toBe(true);
    expect(cut.startsWith('local')).toBe(true);
    // The host keeps its 6 ems when the branch fits beside it.
    const [shorterBranch] = labels([['remote-host', 'a-rather-long-repo-name', 'feature/x']], {
      measure: arial,
      clientWidth: 242,
    });
    expect(shorterBranch).toBe('remote-host > a-rather-long…feature/x');
    // A label that fits is left alone.
    expect(labels([['local', 'tools', 'main']], { measure: arial, clientWidth: 242 })).toEqual([
      'local > tools > main',
    ]);
    // A CJK branch: cut too, the branch's end kept, the host's start kept.
    const cjk = labels([['remote-host', 'repo', 'ブランチ名がとても長い場合の表示の確認用']], {
      measure: arial,
      clientWidth: 242,
    })[0]!;
    expect(cjk).toContain('…');
    expect(arial(cjk)).toBeLessThanOrEqual(242 - 14);
    expect(cjk.endsWith('の確認用')).toBe(true);

    // A branch too long to keep whole: its end, and the host keeps its 6 ems.
    expect(cjk).toBe('remote-hos…とても長い場合の表示の確認用');
  });

  it("the room is the list's inner width less its inset: a narrower list cuts sooner, a wider one later", () => {
    const narrow = labels([LONG], { measure: arial, clientWidth: 160 })[0]!;
    const wide = labels([LONG], { measure: arial, clientWidth: 400 })[0]!;
    expect(arial(narrow)).toBeLessThanOrEqual(160 - 14);
    expect(narrow).not.toContain('wip/2026');
    expect(wide).toBe(LONG.join(' > ')); // 330 px, inside 386
  });

  it('without a canvas (the estimated widths), a long label is still cut to a 228 px list and keeps the branch', () => {
    const cut = labels([LONG], {})[0]!;
    expect(cut).toContain('…');
    expect(cut.endsWith('wip/20261128-agent-deck-v034')).toBe(true);
    expect(cut.startsWith('local')).toBe(true);
    // Estimated as the page estimates: 11 px a CJK character, 6.6 the rest.
    const est = [...cut].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e7f ? 11 : 6.6), 0);
    expect(est).toBeLessThanOrEqual(228);
  });

  it('the list cuts every group label with the measured budget', () => {
    expect(html).toContain('fitLabelsTo(sel);');
    expect(html).toContain("g.label = middleCut(path || 'Other', budget);");
    expect(html).not.toContain('middleCut(path, 24)');
  });
});
