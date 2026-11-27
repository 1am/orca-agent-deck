/**
 * Claude character for the quota keys: a small box-shaped body drawn as pixel art, an original
 * drawing after the design sheet `ref-claude-sheet.jpg`. The body is a 16 x 12 grid; four legs
 * three cells long; eyes 2 x 2 black, starting on the third row from the top. The picture is
 * produced from the grid in code (no image file is bundled or fetched).
 */

/** Body grid, 16 columns x 12 rows. `#` body, `.` empty; the eyes are drawn over it. */
export const CLAUDE_BODY: readonly string[] = [
  '...###########..',
  '...###########..',
  '...###########..',
  '################',
  '################',
  '################',
  '...###########..',
  '...###########..',
  '...###########..',
  '...##.##.##.##..',
  '...##.##.##.##..',
  '...##.##.##.##..',
];

/** Main colour and shadow of the reference sheet (section 5). */
export const CLAUDE_INK = { main: '#D26B4E', shade: '#A8583F', eye: '#000000' } as const;

/** The five expressions of the sheet. */
export type ClaudeExpression = 'neutral' | 'glance' | 'happy' | 'sleepy' | 'surprised';

/** Eyes as boxes on the body grid: `[column, row, width, height]`, drawn in the eye colour. */
const EYES: Record<ClaudeExpression, readonly (readonly [number, number, number, number])[]> = {
  // Two 2 x 2 squares, third row from the top.
  neutral: [
    [4, 2, 2, 2],
    [11, 2, 2, 2],
  ],
  // Both eyes look left.
  glance: [
    [3, 2, 2, 2],
    [10, 2, 2, 2],
  ],
  // Happy: each eye is a "^" of three pixels.
  happy: [
    [4, 3, 1, 1],
    [5, 2, 1, 1],
    [6, 3, 1, 1],
    [10, 3, 1, 1],
    [11, 2, 1, 1],
    [12, 3, 1, 1],
  ],
  // Sleepy: a line one cell high, low on the face.
  sleepy: [
    [4, 3, 2, 1],
    [11, 3, 2, 1],
  ],
  // Surprised: taller squares from the second row.
  surprised: [
    [4, 1, 2, 3],
    [11, 1, 2, 3],
  ],
};

export const CLAUDE_EXPRESSIONS = Object.keys(EYES) as ClaudeExpression[];

const rect = (x: number, y: number, w: number, h: number, fill: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;

/** The body cells as one rectangle per run of equal cells (fewer elements than one per pixel). */
function bodyRuns(): string {
  const out: string[] = [];
  CLAUDE_BODY.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== '#') {
        x++;
        continue;
      }
      let end = x;
      while (end < row.length && row[end] === '#') end++;
      out.push(rect(x, y, end - x, 1, CLAUDE_INK.main));
      x = end;
    }
  });
  // Shadow on the right side and the back of the body (sheet: one step darker, right side).
  for (let y = 0; y < CLAUDE_BODY.length; y++) {
    const last = CLUADE_RIGHT_EDGE[y] ?? 0;
    if (last > 0) out.push(rect(last, y, 1, 1, CLAUDE_INK.shade));
  }
  return out.join('');
}

/** Column of the rightmost body cell per row (0 where the row is empty). */
const CLUADE_RIGHT_EDGE: number[] = CLAUDE_BODY.map((row) => {
  let last = 0;
  for (let x = 0; x < row.length; x++) if (row[x] === '#') last = x;
  return last;
});

/** Cells (in grid units) that make the picture, for tests: body, shade and eyes. */
export function claudeCells(expression: ClaudeExpression): {
  body: [number, number][];
  eyes: [number, number][];
} {
  const body: [number, number][] = [];
  CLAUDE_BODY.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '#') body.push([x, y]);
  });
  const eyes: [number, number][] = [];
  for (const [cx, cy, w, h] of EYES[expression])
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) eyes.push([cx + x, cy + y]);
  return { body, eyes };
}

/**
 * The character as a `<g>` drawn in a box `size` wide at the origin (height `size * 12 / 16`).
 * `shadow` adds the deck's hard offset shadow behind it (A-neo style), `opacity` dims it.
 */
export function claudeCharacter(
  expression: ClaudeExpression,
  o: { size?: number; shadow?: boolean; opacity?: number } = {},
): string {
  const s = (o.size ?? 40) / 16;
  const eye = (e: readonly [number, number, number, number]) => rect(...e, CLAUDE_INK.eye);
  const art = bodyRuns() + EYES[expression].map(eye).join('');
  const shadow = o.shadow
    ? `<g transform="translate(${(2 / s).toFixed(2)} ${(2 / s).toFixed(2)})" opacity=".28">${art.replace(/#(D26B4E|A8583F|000000)/gi, '#000000')}</g>`
    : '';
  return (
    `<g transform="scale(${s.toFixed(4)})" data-character="claude" data-expression="${expression}"` +
    (o.opacity !== undefined ? ` opacity="${o.opacity}"` : '') +
    `>${shadow}${art}</g>`
  );
}
