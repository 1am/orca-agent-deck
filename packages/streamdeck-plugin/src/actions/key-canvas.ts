import type { TitleParametersDidChangeEvent } from '@elgato/streamdeck';

/** The part of a key action that we draw on. */
export interface Key {
  setImage(image: string): Promise<void>;
  setTitle(title: string): Promise<void>;
}

/**
 * The keys of one action and the image each was last sent: an unchanged image is not sent again (Stream Deck Mobile
 * runs over Wi-Fi). The image carries the whole label, so a title set in the Stream Deck app is wiped.
 */
export class KeyCanvas<K extends Key = Key> {
  readonly keys = new Map<string, K>();
  private readonly sent = new Map<string, string>();

  add(id: string, key: K): void {
    this.keys.set(id, key);
  }

  remove(id: string): void {
    this.keys.delete(id);
    this.sent.delete(id);
  }

  /** Shows `svg` on the key unless it already does. */
  async draw(id: string, key: K, svg: string): Promise<void> {
    const img = `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
    if (this.sent.get(id) === img) return;
    this.sent.set(id, img);
    await key.setImage(img);
  }

  /** For `onTitleParametersDidChange`: a title set in the Stream Deck app is wiped at once. */
  static async wipeTitle(ev: TitleParametersDidChangeEvent): Promise<void> {
    if (ev.payload.title && ev.action.isKey()) await ev.action.setTitle('');
  }
}
