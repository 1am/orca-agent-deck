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

function inspector() {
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
  runInNewContext(script, {
    document: { getElementById: byId, createElement: el },
    connectPi,
    Map,
    Set,
    String,
  });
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
  return { byId: (id: string) => byId(id)!, order, sent, state };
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

  /** The page's `middleCut`, run from its own source (not a copy). */
  const middleCut = (() => {
    const src = html.slice(html.indexOf('function middleCut'), html.indexOf('function render()'));
    return new Function(`${src}\nreturn middleCut;`)() as (s: string, max: number) => string;
  })();

  it('a long group label is cut from the middle, so the end of the branch name stays readable (0.3.11; low-1)', () => {
    // A native list cut the label at its right edge with no sign; the branch's end was lost.
    const long = 'local > orca-agent-deck > wip/20261128-agent-deck-v034';
    const cut = middleCut(long, 24);
    expect(cut.length).toBeLessThan(long.length);
    expect(cut).toContain('…');
    // The end is kept whole, and the host at the start too.
    expect(cut.endsWith('wip/20261128-agent-deck-v034')).toBe(true);
    expect(cut.startsWith('local > ')).toBe(true);
    // Never wider than the maximum (CJK is a full em, the rest .6).
    const width = [...cut].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.6), 0);
    expect(width).toBeLessThanOrEqual(24);
    // A label that fits is left alone.
    expect(middleCut('local > tools > main', 24)).toBe('local > tools > main');
    // A CJK branch: cut too, and both ends kept.
    const cjk = middleCut('remote-host > repo > ブランチ名がとても長い場合の表示の確認用', 24);
    expect(cjk).toContain('…');
    expect(cjk.endsWith('の確認用')).toBe(true);
    expect(cjk.startsWith('remote-hos')).toBe(true); // the host's start, 6 ems at the least
  });

  it('the list uses middleCut for its group labels', () => {
    expect(html).toContain("g.label = middleCut(path || 'Other', 24);");
  });
});
