import { readFileSync } from 'node:fs';
import { BOT_DEFINITIONS } from '@orca-agent-deck/core';
import { describe, expect, it } from 'vitest';

// The Orca Bot slot's property inspector (ui/bot.html): one select for the Bots, one row for the
// key's picture (a path box and a file picker), then the state line and the hint. Nothing else, so
// it fits a Stream Deck + settings pane of about 200 px (impl-preview-037/pi/pi-bot-*.png: 196 px
// at 260 px wide).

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
    const hint = /<div id="hint">([\s\S]*?)<\/div>/.exec(html)![1]!;
    expect(hint).toContain('Orca を前に出すだけ');
    expect(hint).toContain('chat は開きません');
    expect(hint).toContain('「見つからない」');
    // The list of ids in document order: select, picture row, state line, hint.
    expect([...html.matchAll(/<\w+ id="([^"]+)"/g)].map((m) => m[1])).toEqual([
      'bot',
      'row',
      'image',
      'pick',
      'stamp',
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
    expect(html).not.toMatch(/FileReader|readAsDataURL/);
    // Enter or leaving the box saves; a poll from the plugin does not overwrite the box while typing.
    expect(html).toContain("$('image').onkeydown = (e) => e.key === 'Enter' && e.target.blur();");
    expect(html).toContain("$('image').onblur = saveImage;");
    expect(html).toContain('if (!typingImage) {');
  });

  it('tells when the picture could not be read, and keeps the whole page within 200 px (measured in headless Chrome)', () => {
    expect(html).toContain("failed: ' · 絵を読めない (今までの印)'");
    expect(html).toContain("'この host は path を渡しません: 欄に書いてください'");
    // The hint is three short lines at 260 px wide; the measured heights are in
    // impl-preview-037/pi/heights (bot: 196 px for all four states).
    expect(
      (/<div id="hint">([\s\S]*?)<\/div>/.exec(html)![1]!.match(/\S+/g) ?? []).length,
    ).toBeLessThan(40);
  });
});
