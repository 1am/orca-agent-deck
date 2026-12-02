// Pins the Classic look: every case must render byte-identical to the snapshot taken before the key themes.
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { attentionInfo, renderInfoKey, renderKey, statusInfo, type KeyModel } from './render.ts';
import { lineTwo, type DeckState } from './status.ts';

const STATES: DeckState[] = [
  'unmapped',
  'offline',
  'unreachable',
  'idle',
  'working',
  'needs_input',
  'awaiting_reply',
  'completed',
  'error',
  'cancelled',
];
const AGENTS = [null, 'claude', 'codex', 'pi', 'kimi', 'cursor', 'goose', 'amp', 'mystery-agent'];
const LABELS = ['main', 'agent-deck/feature/very-long-branch-name', 'word '.repeat(60), '<b>&"'];

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

function cases(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const hc of [false, true])
    for (const state of STATES)
      for (const focused of [false, true])
        for (const stale of [false, true]) {
          const m: KeyModel = {
            state,
            label: 'agent-deck/main',
            line2: lineTwo(state, { elapsedMs: 42000, agentName: 'claude' }),
            agent: state === 'unmapped' ? null : 'claude',
            host: stale ? 'devbox' : null,
            keyNumber: state === 'unmapped' ? null : '4',
            focused,
            stale,
          };
          for (const size of [72, 144] as const)
            out[`key ${state} hc=${hc} focused=${focused} stale=${stale} ${size}`] = renderKey(m, {
              size,
              highContrast: hc,
              spin: 3,
            });
        }
  for (const agent of AGENTS)
    for (const hc of [false, true])
      out[`agent ${agent} hc=${hc}`] = renderKey(
        { state: 'idle', label: 'x', line2: 'idle', agent, host: 'build-server-01' },
        { highContrast: hc },
      );
  for (const label of LABELS)
    out[`label ${label.slice(0, 24)}`] = renderKey({ state: 'working', label, line2: 'w' });
  for (let spin = 0; spin < 8; spin++)
    out[`spin ${spin}`] = renderKey({ state: 'working', label: 'a', line2: 'b' }, { spin });
  const infos = {
    down: statusInfo({ mode: 'down', version: null, unsupported: false, hostsDown: 0 }),
    old: statusInfo({ mode: 'live', version: '1.4.0', unsupported: true, hostsDown: 0 }),
    bad: statusInfo({
      mode: 'degraded',
      version: '1.4.2',
      unsupported: false,
      badResponse: true,
      hostsDown: 0,
    }),
    hosts: statusInfo({ mode: 'live', version: '1.4.2', unsupported: false, hostsDown: 2 }),
    live: statusInfo({ mode: 'live', version: '1.4.2', unsupported: false, hostsDown: 0 }),
    slow: statusInfo({ mode: 'degraded', version: '1.4.2', unsupported: false, hostsDown: 0 }),
    calm: attentionInfo(0, null),
    need: attentionInfo(3, 'needs_input', 1),
    errors: attentionInfo(2, 'error'),
    finished: attentionInfo(0, null, 0, { tier: 2, finished: 3, finishedOffDeck: 1 }),
    recent: attentionInfo(0, null, 0, { tier: 3 }),
    long: { tone: 'idle' as const, value: '1234', caption: 'a caption that wraps over lines' },
  };
  for (const [name, model] of Object.entries(infos))
    for (const hc of [false, true])
      for (const size of [72, 144] as const)
        out[`info ${name} hc=${hc} ${size}`] = renderInfoKey(model, { size, highContrast: hc });
  return out;
}

it('Classic renders byte-identical to the pinned snapshot', () => {
  const hashes = Object.fromEntries(Object.entries(cases()).map(([k, svg]) => [k, sha(svg)]));
  expect(hashes).toMatchSnapshot();
});
