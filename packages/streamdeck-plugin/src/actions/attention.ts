import { action } from '@elgato/streamdeck';
import {
  attentionInfo,
  renderInfoKey,
  statusInfo,
  type DeckController,
} from '@orca-agent-deck/core';
import type { PressResult } from './info-key.ts';
import { paneKeysNotInView } from '../presence.ts';
import { InfoKey } from './info-key.ts';

/** Number of panes that need you. Press = focus the most urgent, again = next. */
@action({ UUID: 'pl.1am.orca-agent-deck.attention' })
export class AttentionKey extends InfoKey {
  protected readonly kind = 'Attention';
  protected model(c: DeckController) {
    const o = c.overview();
    // A page may have no Status key: a failed setup check (Orca off or too old) takes over this one.
    if (o.mode === 'down' || o.unsupported || o.badResponse) return statusInfo(o);
    return attentionInfo(o.urgent, o.topState, o.offDeck);
  }
  /** The key's image with a note on top when the Pane keys are not in view (the profile is elsewhere). */
  protected override draw(_id: string, model: ReturnType<AttentionKey['model']>): string {
    const svg = renderInfoKey(model);
    return paneKeysNotInView() ? withNote(svg, PANE_KEYS_NOTE) : svg;
  }
  protected async press(c: DeckController): Promise<PressResult> {
    const r = await c.pressAttention();
    return r === 'failed' ? 'failed' : r === 'unmapped' ? 'nothing' : 'ok';
  }
  /** Nothing waits: a green OK over 待ちなし for a moment, so the press is seen to have arrived. */
  protected override get nothing(): string {
    return renderInfoKey({ tone: 'completed', value: 'OK', caption: '待ちなし' });
  }
}

/** The note an Attention key carries when no Pane key is in view (0.3.10). */
export const PANE_KEYS_NOTE = 'Pane キー不在 · 窓を閉じ/Orca を選ぶ';

/** `svg` with `note` in a strip over its top (the key's own image stays below it). */
export function withNote(svg: string, note: string): string {
  return svg.replace(
    '</svg>',
    `<rect x="4" y="4" width="136" height="22" rx="6" fill="#1c1b22" opacity=".94"/>` +
      `<text x="72" y="19" font-size="11" fill="#ffffff" text-anchor="middle">${note}</text></svg>`,
  );
}
