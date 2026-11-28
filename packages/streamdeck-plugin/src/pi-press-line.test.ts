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
  it('fits 200 px (0.3.11): one line per check, the reason and hint beside the label, the fix on that line', () => {
    // Headless Chrome at 260 px wide: 132 px with two checks, 181 px with a failed one (with its fix
    // button), a warning and an ok one; 0.3.10 was 199 / 308 px.
    expect(html).not.toMatch(/add\('reason'/); // the reason is no longer a line of its own
    expect(html).not.toMatch(/add\('hint'/);
    expect(html).toContain("add('why', why, head)");
    expect(html).toContain("b.className = 'fix';"); // the fix button sits on the check's line
    expect(html).toMatch(/-webkit-line-clamp: 2;/); // a long reason wraps to two lines at the most
  });
});

describe('the AI の残り inspector', () => {
  const html = ui('quota.html');
  it('says a press reads the numbers again, in one 10 px line above the folded hint', () => {
    const press = text(/<div class="press">([^<]*)<\/div>/.exec(html)![1]!);
    expect(press).toBe('押すと数字を読み直します (OK の印)。切り替えはしません (表示だけ)。');
    expect((html.match(/押すと/g) ?? []).length).toBe(1);
    expect(/\.press,\s*details\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    expect(html.indexOf('class="press"')).toBeLessThan(html.indexOf('id="hint"'));
    // The hint keeps the read rhythm; the sentence about switching accounts moved to the press line.
    expect(html).toContain('読み取りは 2 分に 1 回、すべてのキーで共有します。');
  });
  it('fits 200 px (0.3.11): no heading, one line per setting, the three windows on one line, the hint folded', () => {
    // Headless Chrome at 260 px wide: 198 px for Claude, 152 px for Codex; 0.3.10 was 436 / 321 px.
    expect(html).not.toMatch(/<h\d/);
    expect(html).toMatch(/<div class="row">\s*<label for="provider">/);
    expect(html).toMatch(/<div class="row" id="accountRow">/);
    expect(html).toMatch(/<div class="row" id="nameRow">/);
    // The long hint is folded: one summary line, the text opens on a click.
    expect(html).toMatch(/<details id="about">[\s\S]*?<summary>[\s\S]*?<div id="hint"><\/div>/);
    // The windows share one table row; the footer is the row below it.
    expect(html).toContain("td.className = 'win';");
    expect(html).toContain('td1.colSpan = 2;');
    // Nothing is taken away: the name field keeps its explanation (as the box's tooltip).
    expect(html).toMatch(/<input\s+id="name"[\s\S]*?title="キーに出す短い名前/); // Prettier may wrap the tag
  });
});
