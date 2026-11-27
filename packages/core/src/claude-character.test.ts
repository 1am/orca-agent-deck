import { describe, expect, it } from 'vitest';
import {
  CLAUDE_BODY,
  CLAUDE_EXPRESSIONS,
  CLAUDE_INK,
  claudeCells,
  claudeCharacter,
} from './claude-character.ts';

describe('claudeCells', () => {
  const cells = claudeCells('neutral');
  const at = (x: number, y: number) => cells.body.some(([bx, by]) => bx === x && by === y);

  it('is the 16 x 12 grid of the reference sheet', () => {
    expect(CLAUDE_BODY).toHaveLength(12);
    for (const row of CLAUDE_BODY) expect(row).toHaveLength(16);
    expect(CLAUDE_BODY.filter((r) => /^#{16}$/.test(r))).toHaveLength(3); // the arms
    expect(cells.body).toHaveLength(CLAUDE_BODY.join('').split('#').length - 1);
  });

  it('has a head, a body and four legs of three cells', () => {
    expect(at(0, 0)).toBe(false);
    expect(at(3, 0)).toBe(true);
    expect(at(15, 4)).toBe(true);
    const legs = [3, 6, 9, 12].map((x) =>
      [9, 10, 11].every((y) => at(x, y) && at(x + 1, y) && !at(x + 2, y)),
    );
    expect(legs).toEqual([true, true, true, true]);
  });

  it('eyes are 2 x 2, on the third row from the top', () => {
    expect(claudeCells('neutral').eyes).toEqual([
      [4, 2],
      [5, 2],
      [4, 3],
      [5, 3],
      [11, 2],
      [12, 2],
      [11, 3],
      [12, 3],
    ]);
  });

  it('the five expressions differ by the eyes only', () => {
    expect(CLAUDE_EXPRESSIONS).toEqual(['neutral', 'glance', 'happy', 'sleepy', 'surprised']);
    const eyes = CLAUDE_EXPRESSIONS.map((e) => JSON.stringify(claudeCells(e).eyes));
    expect(new Set(eyes).size).toBe(5);
    for (const e of CLAUDE_EXPRESSIONS) expect(claudeCells(e).body).toEqual(cells.body);
  });
});

describe('claudeCharacter', () => {
  it('draws the body from the grid, in the colours of the sheet, at the asked size', () => {
    const g = claudeCharacter('neutral', { size: 40 });
    expect(g).toContain('data-character="claude"');
    expect(g).toContain('data-expression="neutral"');
    expect(g).toContain(`scale(${(40 / 16).toFixed(4)})`);
    expect(claudeCharacter('neutral')).toContain(`scale(${(40 / 16).toFixed(4)})`);
    expect(g).toContain(CLAUDE_INK.main);
    expect(g).toContain(CLAUDE_INK.shade);
    expect(g).toContain(CLAUDE_INK.eye);
    expect(g).not.toContain('<image');
    expect(g).not.toContain('href');
  });

  it('shadow: the same drawing in black, offset, translucent; none by default', () => {
    const plain = claudeCharacter('neutral');
    expect(plain.match(/<g /g)).toHaveLength(1);
    const shadowed = claudeCharacter('neutral', { shadow: true });
    expect(shadowed.match(/<g /g)).toHaveLength(2);
    expect(shadowed).toContain('opacity=".28"');
    expect(shadowed).not.toContain('rgba(0,0,0,0)');
  });
});
