import { action } from '@elgato/streamdeck';
import { attentionInfo, statusInfo, type DeckController } from '@orca-agent-deck/core';
import { InfoKey } from './info-key.ts';

/**
 * Number of panes that need you, else of finished panes not read yet, else calm. Press = focus the first pane of that
 * tier (with none, the most recently active pane), again = next.
 */
@action({ UUID: 'pl.1am.orca-agent-deck.attention' })
export class AttentionKey extends InfoKey {
  protected model(c: DeckController) {
    const o = c.overview();
    // A page may have no Status key: a failed setup check (Orca off or too old) takes over this one.
    if (o.mode === 'down' || o.unsupported || o.badResponse)
      return { ...statusInfo(o), heading: 'ATTENTION' };
    return attentionInfo(o.urgent, o.topState, o.offDeck, {
      tier: o.attentionTier,
      finished: o.finished,
      finishedOffDeck: o.finishedOffDeck,
    });
  }
  protected async press(c: DeckController) {
    return (await c.pressAttention()) === 'failed' ? ('failed' as const) : ('ok' as const);
  }
}
