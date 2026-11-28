import { readFileSync } from 'node:fs';
import { BOT_DEFINITIONS } from '@orca-agent-deck/core';
import { describe, expect, it } from 'vitest';

// The Orca Bot slot's property inspector (ui/bot.html): one select for the Bots, then the state
// line and the hint. Nothing else, so it fits a Stream Deck + settings pane of about 200 px
// (impl-preview-036/pi-bot-*.png: 180 px at 260 px wide).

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
    // The list of ids in document order: select, state line, hint.
    expect([...html.matchAll(/<\w+ id="([^"]+)"/g)].map((m) => m[1])).toEqual([
      'bot',
      'stamp',
      'hint',
    ]);
  });
});
