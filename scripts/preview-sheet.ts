/**
 * Preview sheet of every key kind: 28 keys in the order of the design sheet's README
 * (7 rows x 4 columns, 150 px pitch on a #111 ground), as one SVG on stdout.
 *
 *   node --experimental-strip-types scripts/preview-sheet.ts > sheet.svg
 *   rsvg-convert sheet.svg -o sheet-1x.png && rsvg-convert -z 3 sheet.svg -o sheet-3x.png
 *
 * Order: 1-1 unmapped, 1-2 offline, 1-3 unreachable, 1-4 idle, 2-1 working, 2-2 needs_input,
 * 2-3 awaiting_reply, 2-4 completed, 3-1 error, 3-2 cancelled, 3-3 focused, 3-4 host,
 * 4-1 stale, 4-2 long pane name, 4-3 status live, 4-4 status degraded, 5-1 status down,
 * 5-2 attention 0, 5-3 attention 3, 5-4 attention 12, 6-1..7-4 quota keys.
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
    footer: { kind: 'reset', text: '12/1', letter: 'W' },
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
  renderInfoKey(statusInfo({ mode: 'live', version: '0.3.3', unsupported: false, hostsDown: 0 })),
  renderInfoKey(
    statusInfo({ mode: 'degraded', version: '0.3.3', unsupported: false, hostsDown: 0 }),
  ),
  renderInfoKey(statusInfo({ mode: 'down', version: null, unsupported: false, hostsDown: 0 })),
  renderInfoKey(attentionInfo(0, null)),
  renderInfoKey(attentionInfo(3, 'error', 2)),
  renderInfoKey(attentionInfo(12, 'awaiting_reply')),
  quota({}),
  quota({ level: 'warning', expression: 'surprised', weekly: w(12) }),
  quota({ level: 'critical', expression: 'surprised', weekly: w(3) }),
  quota({
    level: 'unknown',
    stale: true,
    waiting: true,
    expression: 'sleepy',
    footer: { kind: 'retry', text: '22:05' },
  }),
  quota({
    level: 'unknown',
    stale: true,
    expression: 'sleepy',
    footer: { kind: 'last', text: '19:50' },
  }),
  quota({
    active: false,
    level: 'unknown',
    expression: 'sleepy',
    session: null,
    weekly: null,
    fable: null,
    footer: { kind: 'none', text: '' },
  }),
  quota({ index: 2, name: 'A2', active: false }),
  quota({ name: '仕事' }),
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
  `<svg xmlns="http://www.w3.org/2000/svg" width="${COLS * PITCH}" height="${rows * PITCH}" viewBox="0 0 ${COLS * PITCH} ${rows * PITCH}"><rect width="100%" height="100%" fill="#111"/>${body}</svg>`,
);
