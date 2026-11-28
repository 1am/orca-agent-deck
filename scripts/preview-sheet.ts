/**
 * Preview sheet of every key kind: 31 keys in the order of the design sheet's README
 * (8 rows x 4 columns, 150 px pitch on a #111 ground), then a row with the three Bot keys in
 * their states, as one SVG on stdout.
 *
 *   node --experimental-strip-types scripts/preview-sheet.ts > sheet.svg
 *   rsvg-convert sheet.svg -o sheet-1x.png && rsvg-convert -z 3 sheet.svg -o sheet-3x.png
 *
 * Order: 1-1 unmapped, 1-2 offline, 1-3 unreachable, 1-4 idle, 2-1 working, 2-2 needs_input,
 * 2-3 awaiting_reply, 2-4 completed, 3-1 error, 3-2 cancelled, 3-3 focused, 3-4 host,
 * 4-1 stale, 4-2 long pane name, 4-3 status live, 4-4 status degraded, 5-1 status down,
 * 5-2 attention 0, 5-3 attention 3, 5-4 attention 12, 6-1..8-3 quota keys (refine-3 states).
 */
import {
  attentionInfo,
  renderInfoKey,
  renderKey,
  renderQuotaKey,
  statusInfo,
  type KeyModel,
} from '../packages/core/src/render.ts';
import type { QuotaView } from '../packages/core/src/quota.ts';
import { BOT_DEFINITIONS, type BotVisualState } from '../packages/core/src/bots.ts';
import { renderBotKey } from '../packages/core/src/bot-render.ts';

const pane = (state: KeyModel['state'], label: string, extra: Partial<KeyModel> = {}): string =>
  renderKey({ state, label, line2: '', ...extra });

const w = (remaining: number, resetsAt = Date.UTC(2026, 10, 30, 15, 0)) => ({
  remaining,
  resetsAt,
});
const quota = (o: Partial<QuotaView>): string =>
  renderQuotaKey({
    index: 1,
    name: 'A1',
    active: true,
    level: 'normal',
    session: w(84),
    weekly: w(60),
    fable: w(85),
    stale: false,
    waiting: false,
    footer: { kind: 'reset', text: 'あと3日', letter: '週' },
    expression: 'neutral',
    ...o,
  });

const keys: string[] = [
  pane('unmapped', ''),
  pane('offline', '5: main', { agent: 'shell' }),
  pane('unreachable', '5: main', { agent: 'shell' }),
  pane('idle', '5: main', { agent: 'shell' }),
  pane('working', '5: main', { agent: 'shell' }),
  pane('needs_input', '5: main', { agent: 'shell' }),
  pane('awaiting_reply', '5: main', { agent: 'shell' }),
  pane('completed', '5: main', { agent: 'shell' }),
  pane('error', '5: main', { agent: 'shell' }),
  pane('cancelled', '5: main', { agent: 'shell' }),
  pane('working', '12: build', { agent: 'claude', keyNumber: '12', focused: true }),
  pane('needs_input', '3: agent', { agent: 'claude', keyNumber: '3', host: 'host-a1' }),
  pane('error', '7: main', { agent: 'shell', keyNumber: '7', stale: true }),
  pane('idle', '日本語の長い名前のペイン', { agent: 'pi' }),
  renderInfoKey(statusInfo({ mode: 'live', version: '0.3.4', unsupported: false, hostsDown: 0 })),
  renderInfoKey(
    statusInfo({ mode: 'degraded', version: '0.3.4', unsupported: false, hostsDown: 0 }),
  ),
  renderInfoKey(statusInfo({ mode: 'down', version: null, unsupported: false, hostsDown: 0 })),
  renderInfoKey(attentionInfo(0, null)),
  renderInfoKey(attentionInfo(3, 'error', 2)),
  renderInfoKey(attentionInfo(12, 'awaiting_reply')),
  quota({ name: 'flux' }),
  quota({
    name: 'dev',
    active: false,
    level: 'warning',
    expression: 'surprised',
    session: w(70),
    weekly: w(12),
    fable: w(35),
    footer: { kind: 'reset', text: 'あと5時間', letter: '週' },
  }),
  quota({
    name: 'masa',
    active: false,
    level: 'critical',
    expression: 'surprised',
    session: w(90),
    weekly: w(3),
    fable: w(18),
    footer: { kind: 'reset', text: 'あと40分', letter: '週' },
  }),
  quota({
    name: 'renota',
    active: false,
    level: 'critical',
    waiting: true,
    expression: 'surprised',
    session: w(4),
    weekly: w(0),
    fable: w(8),
    footer: { kind: 'reset', text: 'あと40分', letter: '週' },
  }),
  quota({
    name: 'flux',
    active: false,
    level: 'unknown',
    stale: true,
    expression: 'sleepy',
    session: w(70),
    weekly: w(55),
    fable: w(42),
    footer: { kind: 'last', text: '19:50' },
  }),
  quota({
    name: 'masa',
    active: false,
    level: 'unknown',
    expression: 'sleepy',
    session: null,
    weekly: null,
    fable: null,
    footer: { kind: 'none', text: '未取得' },
  }),
  quota({
    index: 2,
    name: 'dev',
    session: w(35),
    weekly: w(45),
    fable: w(58),
    footer: { kind: 'reset', text: 'あと2日', letter: '5時間' },
  }),
  quota({ index: 3, name: 'renotaa', active: false }),
  // The three Bot keys (page 2, top row): working, needs (with a count) and idle. A separate
  // sheet (impl-preview-036/bot-states) shows every state of each.
  ...[
    ['orca', 'working'],
    ['cursorvers', 'needs'],
    ['kyorin', 'idle'],
  ].map(([key, state]) =>
    renderBotKey({
      key: key as (typeof BOT_DEFINITIONS)[number]['key'],
      name: BOT_DEFINITIONS.find((b) => b.key === key)!.displayName,
      color: BOT_DEFINITIONS.find((b) => b.key === key)!.color,
      state: state as BotVisualState,
      needs: state === 'needs' ? 3 : null,
      stale: false,
    }),
  ),
];

const COLS = 4;
const PITCH = 150;
const rows = Math.ceil(keys.length / COLS);
const body = keys
  .map(
    (svg, i) =>
      `<g transform="translate(${(i % COLS) * PITCH} ${Math.floor(i / COLS) * PITCH})">${svg.replace(/id="ga-/g, `id="g${i}ga-`).replace(/url\(#ga-/g, `url(#g${i}ga-`)}</g>`,
  )
  .join('');

process.stdout.write(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${COLS * PITCH}" height="${rows * PITCH}" viewBox="0 0 ${COLS * PITCH} ${rows * PITCH}"><rect width="100%" height="100%" fill="#050607"/>${body}</svg>`,
);
