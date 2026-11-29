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
  // 0.3.15: a Claude account key switches on the second press, so the press line is the switch
  // checkbox and a short sentence the script fills (on / off); Codex and Grok keys keep the old one.
  // Since verify-cd the sentence is the folded hint's summary (▸), so the line stays one line under the
  // confirmation.
  const pressLine = text(/<div class="press">([\s\S]*?)<details id="about">/.exec(html)![1]!);
  const pressText = text(/<summary id="pressText">([^<]*)<\/summary>/.exec(html)![1]!);
  it('has the switch checkbox on its press line, on by default, with a short sentence after it', () => {
    expect(pressLine).toMatch(/^<label id="switchRow" for="switch"/);
    // Prettier may break the label; the browser collapses that whitespace.
    expect(pressLine).toMatch(
      /<input id="switch" type="checkbox" \/>\s*このキーで切り替える\s*<\/label\s*>/,
    );
    expect(pressText).toBe('押すと「切替?」 ▸');
    expect(html).toContain(
      "? m.switchOn === false\n              ? '押すと読み直すだけ'\n              : '押すと「切替?」'\n            : '押すと数字を読み直します (OK の印)。切り替えはしません (表示だけ)。') + ' ▸';",
    );
    // The sentence says 押すと once per case (the static default, on, off, Codex/Grok); nowhere else.
    expect((html.match(/押すと/g) ?? []).length).toBe(4);
    expect(/\.press,\s*details\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    expect(html.indexOf('class="press"')).toBeLessThan(html.indexOf('id="hint"'));
    // The hint keeps the read rhythm, and (0.3.15) says how the switch works and what it does to
    // running Claude seats, folded.
    expect(html).toContain('読み取りは 2 分に 1 回、すべてのキーで共有します。');
    expect(html).toContain('切り替え (0.3.15、このキーで切り替えるが on のとき)');
    // The first press does not read new numbers inside the two-minute pace (verify-cd §1).
    expect(html).toContain('1 回目で「切替?」と 5 秒出し (数字は 2 分の間隔の内なら前の値のまま)');
    expect(html).not.toContain('1 回目で読み直して');
    expect(html).toContain('Never restart ならそのまま');
    expect(html).toContain('待機中の chat は次の turn から新しいアカウントです。');
    // 0.3.15 (verify-cd): the one confirmation, a checkbox on its own line with the setting's path on
    // the next; it is sent on its own (not saved on the key), shown for Claude only, off by default.
    expect(html).toContain(
      '<input id="confirm" type="checkbox" />Orca の設定を Never restart にした</label',
    );
    expect(text(/<div class="where">([^<]*)<\/div>/.exec(html)![1]!)).toBe(
      'Orca → Settings → AI Provider Accounts → Claude accounts → When you switch accounts while Claude is running in terminals → Never restart',
    );
    expect(html).toContain("$('confirm').checked = confirmed;");
    expect(html).toContain('const confirmed = m.switchConfirmed === true;');
    expect(html).toContain(
      "$('confirm').onchange = () => send({ type: 'confirm', on: $('confirm').checked });",
    );
    expect(html.indexOf('id="confirmRow"')).toBeGreaterThan(html.indexOf('id="about"'));
    // The hint says when the second press refuses, as the key does (verify-cf §5-1: "not readable"
    // with the confirmation switches, so the sentence must say "no confirmation" for that case).
    expect(html).toContain(
      'Orca が設定を教えない・失敗で印もない、または ask / restart のときは ✗「設定を確認 / Orca の設定」で切り替えません。',
    );
    expect(html).not.toContain('それ以外 (読めない・ask・restart)');
    expect(html).toContain('Orca を Ask に戻したら印も外してください');
    expect(/\.confirm\s*\{[^}]*font-size: 10px;/.test(html)).toBe(true);
    // The checkbox is saved as `switch` and is on when the plugin does not say (0.3.15).
    expect(html).toContain('switch: m.switchOn !== false,');
    expect(html).toContain("$('switch').onchange = () => {");
    expect(html).toContain("$('switch').checked = m.switchOn !== false;");
  });
  it('fits 200 px (0.3.11): no heading, one line per setting, the three windows on one line, the hint folded', () => {
    // Headless Chrome at 260 px wide: 198 px for Claude, 152 px for Codex; 0.3.10 was 436 / 321 px.
    // 0.3.15 (the switch checkbox on the press line, one line): 182 px for Claude, 146 for Codex,
    // 199 for Claude with a name-mismatch stamp. 0.3.15 verify-cd (the confirmation: checkbox + path,
    // the hint's summary on the press line, the windows on one line): 179 px for Claude, 179 with the
    // confirmation on, 88 for Codex, 192 for Claude with a name-mismatch stamp (work-0315/pi-height.mjs,
    // the pi-label-fit.mjs method).
    expect(html).not.toMatch(/<h\d/);
    expect(html).toMatch(/<div class="row">\s*<label for="provider">/);
    expect(html).toMatch(/<div class="row" id="accountRow">/);
    expect(html).toMatch(/<div class="row" id="nameRow">/);
    // The long hint is folded: one summary line, the text opens on a click.
    expect(html).toMatch(
      /<details id="about">[\s\S]*?<summary id="pressText">[\s\S]*?<div id="hint"><\/div>/,
    );
    // The windows share one table row; the footer is the row below it.
    expect(html).toContain("td.className = 'win';");
    expect(html).toContain('td1.colSpan = 2;');
    // Nothing is taken away: the name field keeps its explanation (as the box's tooltip).
    expect(html).toMatch(/<input\s+id="name"[\s\S]*?title="キーに出す短い名前/); // Prettier may wrap the tag
  });
});
