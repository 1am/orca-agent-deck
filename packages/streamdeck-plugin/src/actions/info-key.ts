import {
  SingletonAction,
  type KeyDownEvent,
  type TitleParametersDidChangeEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import {
  driftClock,
  driftSeed,
  renderInfoKey,
  type DeckController,
  type InfoModel,
} from '@orca-agent-deck/core';

import { appearance } from '../appearance.ts';
import { KeyCanvas } from './key-canvas.ts';

/** Base for the Status and Attention keys: shows `model()` of the shared controller, redrawn on change. */
export abstract class InfoKey extends SingletonAction {
  private readonly canvas = new KeyCanvas();
  protected readonly create: () => Promise<DeckController>;

  constructor(create: () => Promise<DeckController>) {
    super();
    this.create = create;
    setInterval(() => {
      void this.repaint();
    }, 1000);
  }

  protected abstract model(c: DeckController): InfoModel;
  protected abstract press(c: DeckController): Promise<'ok' | 'failed'>;

  override onTitleParametersDidChange(ev: TitleParametersDidChangeEvent): Promise<void> {
    return KeyCanvas.wipeTitle(ev);
  }

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    this.canvas.add(ev.action.id, ev.action);
    await ev.action.setTitle('');
    await this.repaint();
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    this.canvas.remove(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    const c = await this.create();
    if ((await this.press(c)) === 'failed') await ev.action.showAlert();
  }

  /** Draws the current model on every key of this action. */
  async repaint(): Promise<void> {
    if (this.canvas.keys.size === 0) return;
    const c = await this.create();
    await c.refresh([]);
    const model = this.model(c);
    // Each key drifts at its own pace (Jewel); the clock steps once a second at the most, with the repaint.
    const t = driftClock(Date.now(), this.canvas.keys.size);
    await Promise.all(
      [...this.canvas.keys].map(([id, k]) =>
        this.canvas.draw(
          id,
          k,
          renderInfoKey(model, {
            size: 144,
            drift: { t, seed: driftSeed(id) },
            ...appearance.options(),
          }),
        ),
      ),
    );
  }
}
