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
  /**
   * Focuses the most urgent pane. The answer is read from a fresh listing first (`force`), so that
   * 「待ちなし」is only said when Orca was read and nothing waits: when Orca is down, its reply did not
   * parse or the read gave up, the press is the alert (0.3.10 said「待ちなし」for Orca down too, since
   * an unreadable Orca lists no urgent panes).
   */
  protected async press(c: DeckController): Promise<PressResult> {
    await c.refresh([], { force: true });
    const read = c.readOutcome();
    if (read !== 'ok') return 'failed';
    const r = await c.pressAttention();
    return r === 'failed' ? 'failed' : r === 'unmapped' ? 'nothing' : 'ok';
  }
  /** Nothing waits (read from Orca just now): a green OK over 待ちなし for a moment. */
  protected override get nothing(): string {
    return renderInfoKey({ tone: 'completed', value: 'OK', caption: '待ちなし' });
  }
}

/** The note an Attention key carries when no Pane key is in view (0.3.10). */
export const PANE_KEYS_NOTE = 'Pane キー不在 · 窓を閉じ/Orca を選ぶ';

/** `svg` with `note` in a strip over its top (the key's own image stays below it). */
export function withNote(svg: string, note: string): string {
  // Two short lines (what · what to do), 11 px: one line of this does not fit a key's width.
  const [what, todo] = note.split(' · ');
  const text = todo
    ? `<text x="72" y="17" font-size="11" fill="#ffffff" text-anchor="middle">${what}</text>` +
      `<text x="72" y="30" font-size="11" fill="#c9ced6" text-anchor="middle">${todo}</text>`
    : `<text x="72" y="24" font-size="11" fill="#ffffff" text-anchor="middle">${what}</text>`;
  return svg.replace(
    '</svg>',
    `<rect x="4" y="4" width="136" height="${todo ? 34 : 22}" rx="6" fill="#1c1b22" opacity=".94"/>${text}</svg>`,
  );
}
