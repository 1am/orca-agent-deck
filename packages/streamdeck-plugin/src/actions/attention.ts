import { action } from '@elgato/streamdeck';
import {
  attentionInfo,
  renderInfoKey,
  statusInfo,
  type DeckController,
} from '@orca-agent-deck/core';
import type { PressResult } from './info-key.ts';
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
  protected async press(c: DeckController): Promise<PressResult> {
    const r = await c.pressAttention();
    return r === 'failed' ? 'failed' : r === 'unmapped' ? 'nothing' : 'ok';
  }
  /** Nothing waits: a green OK over 待ちなし for a moment, so the press is seen to have arrived. */
  protected override get nothing(): string {
    return renderInfoKey({ tone: 'completed', value: 'OK', caption: '待ちなし' });
  }
}
