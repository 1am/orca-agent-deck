import {
  SingletonAction,
  type KeyDownEvent,
  type KeyUpEvent,
  type TitleParametersDidChangeEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import { renderInfoKey, type DeckController, type InfoModel } from '@orca-agent-deck/core';
import { log, shortId } from '../log.ts';

const image = (svg: string) => `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;

interface Key {
  setImage(image: string): Promise<void>;
  setTitle(title: string): Promise<void>;
  showOk(): Promise<void>;
  showAlert(): Promise<void>;
  /** A key action's (the SDK's `KeyAction`); tested before use, as the other writes are. */
  setSettings?(settings: Record<string, unknown>): Promise<void>;
}

/**
 * What a press came to: it worked, it failed (the key shows the alert), there was nothing to do, or
 * the key keeps its previous answer: the read was not fresh (the shared pace was not due), so neither
 * an OK mark nor an alert would be true. Logged as `kept`, and shown for a moment (`keptMark`).
 */
export type PressResult = 'ok' | 'failed' | 'nothing' | 'kept';

/** How long a key says that a press had nothing to do. */
export const NOTHING_MS = 1200;
/** How long a key says that a press kept its previous answer (0.3.12). */
export const KEPT_MS = 1300;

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
  /** Keys whose keyDown was seen and whose keyUp is not in yet: their release is not a press. */
  private readonly down = new Set<string>();
  protected readonly create: () => Promise<DeckController>;

  constructor(create: () => Promise<DeckController>) {
    super();
    this.create = create;
    setInterval(() => {
      void this.repaint();
    }, 1000);
  }

  /** The key's name in the log (`press Attention key=ab6415 -> ok 12ms`). */
  protected abstract readonly kind: string;
  protected abstract model(c: DeckController, id: string): M;
  /** `id` is the key pressed (a key may act on its own settings). */
  /**
   * What the press did. `nothing` is not a failure: the key had nothing to act on (e.g. Attention with no
   * pane waiting); the key says so for a moment instead of the alert.
   */
  protected abstract press(c: DeckController, id: string): Promise<PressResult>;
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
    // Keys come and go with the profile and the page: logged (0.3.10).
    log(`appear ${this.kind} key=${shortId(ev.action.id)} (${this.keys.size} on the deck)`);
    await ev.action.setTitle('');
    await this.repaint();
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    log(`disappear ${this.kind} key=${shortId(ev.action.id)} (${this.keys.size - 1} left)`);
    this.keys.delete(ev.action.id);
    this.sent.delete(ev.action.id);
    this.marks.delete(ev.action.id);
    this.down.delete(ev.action.id);
  }

  /**
   * Every press is answered on the key and in the log: ok -> showOk, failed -> showAlert, nothing ->
   * the key's `nothing` image for a moment, kept -> the key's `keptMark` image for a moment (a neutral
   * mark: neither OK nor alert, since nothing new was read; 0.3.12. 0.3.11 showed nothing at all).
   * A key that gives no such image keeps its own. A press that throws is a failure too, and its error
   * name is logged (never its message: it may carry runtime text).
   */
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    const id = ev.action.id;
    this.down.add(id);
    log(`press ${this.kind} key=${shortId(id)}`);
    await this.answer(ev.action, id);
  }

  /**
   * These keys act on keyDown, so the release of a press that was seen does nothing. A release whose
   * press never reached the plugin (the host dropped the keyDown, seen on the device on a Pane key)
   * would be a press without any answer: it is taken as a tap and logged as such. These keys have no
   * hold, so a release is never a hold's.
   */
  override async onKeyUp(ev: KeyUpEvent): Promise<void> {
    const id = ev.action.id;
    if (this.down.delete(id)) return; // the press was seen: its release ends it
    log(`keyUp without keyDown ${this.kind} key=${shortId(id)}: taken as a tap`);
    log(`press ${this.kind} key=${shortId(id)}`);
    await this.answer(ev.action, id);
  }

  private async answer(k: Key, id: string): Promise<void> {
    const t0 = Date.now();
    let r: PressResult;
    try {
      const c = await this.create();
      r = await this.press(c, id);
    } catch (e) {
      r = 'failed';
      log(`press ${this.kind} key=${shortId(id)} error=${e instanceof Error ? e.name : 'error'}`);
    }
    log(`press ${this.kind} key=${shortId(id)} -> ${r} ${Date.now() - t0}ms`);
    try {
      if (r === 'ok') await k.showOk();
      else if (r === 'failed') await k.showAlert();
      else if (r === 'nothing' && this.nothing) await this.flash(id, this.nothing, NOTHING_MS);
      else if (r === 'kept' && this.keptMark(id)) await this.flash(id, this.keptMark(id)!, KEPT_MS);
    } catch {
      // The key is gone or the host is asleep: the log has the result.
    }
  }

  /** The image of a press with nothing to do; none by default (the key keeps its image). */
  protected get nothing(): string | undefined {
    return undefined;
  }

  /**
   * The image of a press that keeps the key's previous answer (nothing new was read), shown for
   * `KEPT_MS`; none by default (a key without a pace of its own never answers `kept`).
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- a key that draws its own mark needs the key's id
  protected keptMark(_id: string): string | undefined {
    return undefined;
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

  /**
   * Writes a key's settings where the app keeps them with the profile (0.3.16); false when the key is
   * not on the deck (nothing to write to). What is written is the caller's whole settings object.
   */
  protected async persistSettings(id: string, settings: Record<string, unknown>): Promise<boolean> {
    const k = this.keys.get(id);
    if (!k || !k.setSettings) return false;
    await k.setSettings(settings);
    return true;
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
