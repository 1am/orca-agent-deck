import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Every Property Inspector says what a press does, in one line (0.3.10). The Status and AI の残り
// inspectors here; the Pane and Bot ones in pane-html.test.ts and bot-html.test.ts.
const text = (s: string) => s.replace(/\s+/g, ' ').trim();
const ui = (f: string) =>
  readFileSync(new URL(`../pl.1am.orca-agent-deck.sdPlugin/ui/${f}`, import.meta.url), 'utf8');

describe('the Status inspector', () => {
  const html = ui('status.html');
  it('says a press reads again now, once, in one 10 px line below the button', () => {
    // Prettier may wrap the line's source; the browser collapses that whitespace.
    const press = text(/<div class="press">([^<]*)<\/div>/.exec(html)![1]!);
    expect(press).toBe('押すと今すぐ読み直します (Check again と同じ)。');
    expect((html.match(/押すと/g) ?? []).length).toBe(1);
    expect(/\.press\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    // Headless Chrome at 260 px wide (impl-preview-0310/pi/pi-status-ok.png): 199 px with two checks;
    // 0.3.9 was 183 px.
    expect(html.indexOf('class="press"')).toBeGreaterThan(html.indexOf('id="recheck"'));
  });
});

describe('the AI の残り inspector', () => {
  const html = ui('quota.html');
  it('says a press reads the numbers again, in one 10 px line above the long hint', () => {
    const press = text(/<div class="press">([^<]*)<\/div>/.exec(html)![1]!);
    expect(press).toBe(
      'キーを押すと数字を読み直します (OK の印)。アカウントの切り替えはしません (表示だけ)。',
    );
    expect((html.match(/キーを押すと/g) ?? []).length).toBe(1);
    expect(/\.press,\s*#hint\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    expect(html.indexOf('class="press"')).toBeLessThan(html.indexOf('id="hint"'));
    // The hint keeps the read rhythm; the sentence about switching accounts moved to the press line.
    expect(html).toContain('読み取りは 2 分に 1 回、すべてのキーで共有します。');
  });
});
