import { readFileSync } from 'node:fs';
import { BOT_DEFINITIONS } from '@orca-agent-deck/core';
import { describe, expect, it } from 'vitest';

// The Orca Bot slot's property inspector (ui/bot.html): one select for the Bots, one row for the
// key's picture (a path box and a file picker), then the state line and the hint. Nothing else, so
// it fits a Stream Deck + settings pane of about 200 px (measured in headless Chrome at 260 px wide:
// 181 px, 198 px in the longest state; 0.3.7's pictures impl-preview-037/pi/pi-bot-*.png were 196 px).

const html = readFileSync(
  new URL('../pl.1am.orca-agent-deck.sdPlugin/ui/bot.html', import.meta.url),
  'utf8',
);

describe('the Orca Bot inspector', () => {
  it('offers exactly the three Bots, by key and short name', () => {
    const options = [...html.matchAll(/<option value="([^"]+)">([^<]*)<\/option>/g)];
    expect(options.map((m) => [m[1], m[2]])).toEqual(
      BOT_DEFINITIONS.map((b) => [b.key, b.displayName]),
    );
  });

  it('has no heading above the select, and says what a press does and does not do', () => {
    expect(html).not.toMatch(/<h\d/);
    expect(html).not.toMatch(/<div[^>]*id="[^"]*"[^>]*hidden/);
    // What a press does (0.3.14): Orca comes forward, the Bot's workspace is shown (through plugin A
    // 0.3.14+) and the open Home Chat is selected; the key says ✓ when Orca accepted both — not a
    // confirmation that the window showed it (0.3.14 verify, 中-1).
    const flat = (id: string) =>
      /<div id="id">([\s\S]*?)<\/div>/
        .exec(html.replace(`id="${id}"`, 'id="id"'))![1]!
        .replace(/\s+/g, ' ');
    // What a press does is its own line (0.3.10: every inspector starts with 押すと …).
    const press = flat('press');
    expect(press).toContain('押すと Orca を前に出し');
    expect(press).toContain('その Bot の作業場所に切り替えて、開いている Home Chat を選びます');
    expect(press).toContain('0.3.14 以降であること');
    expect(press).toContain('✓ は Orca が両方受け付けたとき (画面まで確認したわけではない)');
    expect(press).not.toContain('切り替わったときだけ ✓'); // 0.3.14 as first written: not guaranteed (duplicate id, remote host)
    expect(press).toContain('chat は開きません');
    expect(press).not.toContain('表示しているときだけ'); // the 0.3.9 text: a possibility, not what happened
    const hint = flat('hint');
    expect(hint).toContain('「見つからない」');
    expect(hint).not.toContain('押すと'); // one place says it
    expect(html).not.toContain('前に出すだけ (chat は開きません'); // the 0.3.7 text: a press did only raise Orca
    // The list of ids in document order: select, picture row, state line, press line, hint.
    expect([...html.matchAll(/<\w+ id="([^"]+)"/g)].map((m) => m[1])).toEqual([
      'bot',
      'row',
      'image',
      'pick',
      'stamp',
      'press',
      'hint',
    ]);
  });

  it('takes a picture as a path (typed, or from a file picker) and saves the path, never the image', () => {
    const input = /<input id="image"[^>]*>/.exec(html)![0];
    expect(input).toContain('type="text"');
    expect(html).toMatch(/<button id="pick"[^>]*>選ぶ…<\/button>/);
    const picker = /f\.accept = '([^']+)'/;
    expect(html).toMatch(picker);
    // What goes to the plugin is the path: `settings.image` is set from the box and from the picker's path.
    expect(html).toContain("settings.image = $('image').value.trim();");
    expect(html).toContain("$('image').value = path;");
    // ... and never the file itself.
    expect(html).not.toContain('file://');
    expect(html).not.toMatch(/FileReader|readAsDataURL/);
    // Enter or leaving the box saves; a poll from the plugin does not overwrite the box while typing.
    expect(html).toContain("$('image').onkeydown = (e) => e.key === 'Enter' && e.target.blur();");
    expect(html).toContain("$('image').onblur = saveImage;");
    expect(html).toContain('if (!typingImage) {');
  });

  it('tells when the picture could not be read', () => {
    expect(html).toContain("failed: ' · 絵を読めない (今までの印)'");
    expect(html).toContain("'この host は path を渡しません: 欄に書いてください'");
  });

  // Measured in headless Chrome at 260 px wide (the wrapper page of impl-preview-037/pi/page, the
  // four states idle / needs / missing / failed = needs 12 + stale + 絵を読めない): 181 / 181 / 181 /
  // 198 px. 0.3.8's page with its longer hint was 213 / 230 (its hint at 11 px took one line more);
  // the hint is set to 10 px so that the whole page stays within 200 px in every state. 0.3.10 adds
  // the press line (same text, its own line, 10 px): 197 / 197 / 197 / 197 px (impl-preview-0310/pi).
  it('keeps the whole page within 200 px: press line and hint are 10 px and short', () => {
    const hint = /<div id="hint">([\s\S]*?)<\/div>/.exec(html)![1]!;
    expect(/#hint\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    expect((hint.match(/\S+/g) ?? []).length).toBeLessThan(40);
  });

  /** The picker's path function, run as the page would run it (the page's own source, not a copy). */
  const pickedPath = (() => {
    const src = html.slice(html.indexOf('const isAbsolute'), html.indexOf("$('pick').onclick"));
    return new Function(`${src}\nreturn pickedPath;`)() as (f: unknown) => string;
  })();

  it("takes the picker's path the sdpi way: the input's value after `C:\\fakepath\\`, decoded, only when absolute", () => {
    // Stream Deck's PI (sdpi-components src/core/file.ts) puts the absolute path URL-encoded after the fake prefix.
    expect(
      pickedPath({
        value: 'C:\\fakepath\\%2FUsers%2Fx%2Fmy%20mark.png',
        files: [{}],
      }),
    ).toBe('/Users/x/my mark.png');
    expect(pickedPath({ value: 'C:\\fakepath\\C%3A%5CUsers%2Fx%2Fmark.png', files: [{}] })).toBe(
      'C:\\Users/x/mark.png',
    );
    // Not encoded: still a path when absolute.
    expect(pickedPath({ value: 'C:\\fakepath\\/Users/x/mark.png', files: [{}] })).toBe(
      '/Users/x/mark.png',
    );
    // A bare file name, a relative path, or a value that is not a path: no path (the box keeps its text).
    expect(pickedPath({ value: 'C:\\fakepath\\mark.png', files: [{}] })).toBe('');
    expect(pickedPath({ value: 'C:\\fakepath\\..%2Fmark.png', files: [{}] })).toBe('');
    expect(pickedPath({ value: '%E0%A4%A', files: [{}] })).toBe(''); // broken encoding
    expect(pickedPath({ value: '', files: [] })).toBe('');
    expect(pickedPath({ files: [{}] })).toBe('');
    // Older hosts (Electron's File.path, or webkitRelativePath) still work.
    expect(
      pickedPath({ value: 'C:\\fakepath\\mark.png', files: [{ path: '/Users/x/a.png' }] }),
    ).toBe('/Users/x/a.png');
    expect(pickedPath({ value: '', files: [{ webkitRelativePath: '/Users/x/b.png' }] })).toBe(
      '/Users/x/b.png',
    );
    expect(pickedPath({ value: 'mark.png', files: [{ path: 'relative.png' }] })).toBe('');
    // The page saves what the function found, through the same box as a typed path.
    expect(html).toContain('const path = pickedPath(f);');
  });
});
