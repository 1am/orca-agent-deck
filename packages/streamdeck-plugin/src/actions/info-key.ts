import {
  SingletonAction,
  type KeyDownEvent,
  type TitleParametersDidChangeEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import { renderInfoKey, type DeckController, type InfoModel } from '@orca-agent-deck/core';

const image = (svg: string) => `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;

interface Key {
  setImage(image: string): Promise<void>;
  setTitle(title: string): Promise<void>;
  showAlert(): Promise<void>;
}

/**
 * Base for the Status, Attention and Quota keys: shows `model()` on every key, redrawn every second.
 * A key may show its own model (`model(c, id)`), e.g. one account per key.
 */
export abstract class InfoKey<M = InfoModel> extends SingletonAction {
  private readonly keys = new Map<string, Key>();
  private readonly sent = new Map<string, string>();
  /** Keys showing a short mark: the mark and the read that put it there; a redraw in between leaves the mark alone. */
  private readonly marks = new Map<string, { svg: string; seq: number }>();
  private markSeq = 0;
  protected readonly create: () => Promise<DeckController>;

  constructor(create: () => Promise<DeckController>) {
    super();
    this.create = create;
    setInterval(() => {
      void this.repaint();
    }, 1000);
  }

  protected abstract model(c: DeckController, id: string): M;
  /** `id` is the key pressed (a key may act on its own settings). */
  protected abstract press(c: DeckController, id: string): Promise<'ok' | 'failed'>;
  /** The image of a key's model; the info key drawing unless a key has its own (`id` tells the keys apart). */
  protected draw(_id: string, model: M): string {
    return renderInfoKey(model as InfoModel);
  }

  /** The key image carries the whole label; a title set in the Stream Deck app is wiped at once. */
  override async onTitleParametersDidChange(ev: TitleParametersDidChangeEvent): Promise<void> {
    if (ev.payload.title && ev.action.isKey()) await ev.action.setTitle('');
  }

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    this.keys.set(ev.action.id, ev.action);
    await ev.action.setTitle('');
    await this.repaint();
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    this.keys.delete(ev.action.id);
    this.sent.delete(ev.action.id);
    this.marks.delete(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    const c = await this.create();
    if ((await this.press(c, ev.action.id)) === 'failed') await ev.action.showAlert();
  }

  /**
   * Shows `svg` on key `id` for `ms`, then the key's own image again. The periodic redraw does not
   * replace the mark; what changed meanwhile is drawn when the mark ends. A second mark on the same
   * key ends the first one: only the latest mark's timer puts the key's own image back.
   */
  protected async flash(id: string, svg: string, ms: number): Promise<void> {
    const k = this.keys.get(id);
    if (!k) return;
    const seq = ++this.markSeq;
    this.marks.set(id, { svg, seq });
    await this.send(k, image(svg));
    setTimeout(() => void this.endMark(id, seq), ms);
  }

  private async endMark(id: string, seq: number): Promise<void> {
    if (this.marks.get(id)?.seq !== seq) return;
    this.marks.delete(id);
    const k = this.keys.get(id);
    const img = this.sent.get(id);
    if (k && img) await this.send(k, img);
  }

  /** One image to one key; a key that takes no image (gone from the deck, the app asleep) keeps the one it had. */
  private async send(k: Key, img: string): Promise<void> {
    try {
      await k.setImage(img);
    } catch {
      // Stream Deck shows the last image it took.
    }
  }

  /** What the keys read before they are drawn: the deck's panes (a key that reads elsewhere overrides this). */
  protected async read(): Promise<DeckController> {
    const c = await this.create();
    await c.refresh([]);
    return c;
  }

  protected async repaint(): Promise<void> {
    if (this.keys.size === 0) return;
    const c = await this.read();
    // Redraws every visible key from its own model; only keys whose image changed are sent.
    await Promise.all(
      [...this.keys].map(async ([id, k]) => {
        const img = image(this.draw(id, this.model(c, id)));
        if (this.sent.get(id) === img || this.marks.has(id)) return;
        this.sent.set(id, img);
        await this.send(k, img);
      }),
    );
  }
}
