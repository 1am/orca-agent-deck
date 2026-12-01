// The key look the user picked (Property Inspector, Appearance) and the global settings it is stored in.
import { KEY_THEMES, KeyTheme, type RenderOptions } from '@orca-agent-deck/core';

export interface Appearance {
  keyTheme: KeyTheme;
  highContrast: boolean;
}

/**
 * Graphite for new installs and for upgrades that never stored a theme; a stored choice (Classic and Jewel included) is
 * kept.
 * Core's `renderKey` still defaults to classic: the plugin always passes the theme.
 */
export const DEFAULT_APPEARANCE: Appearance = { keyTheme: KeyTheme.Graphite, highContrast: false };

/** The appearance in global settings (or a PI message); a missing or unknown value falls back to the default. */
export function parseAppearance(raw: unknown): Appearance {
  const o = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const theme = KEY_THEMES.find((t) => t === o['keyTheme']);
  return {
    keyTheme: theme ?? DEFAULT_APPEARANCE.keyTheme,
    highContrast: o['highContrast'] === true,
  };
}

type Settings = Record<string, unknown>;

/**
 * The plugin's global settings: the slots cache, host aliases and the appearance share one object, and the host only
 * stores it whole. Every write here merges into the last known copy, so writing one key never drops the others.
 * Writes wait until the settings were read once (they can only be read after connect).
 */
export class GlobalSettings {
  private data: Settings = {};
  private write: (all: Settings) => unknown = () => undefined;
  private loaded!: () => void;
  readonly ready = new Promise<void>((resolve) => (this.loaded = resolve));

  /** Takes the settings as read from the host and the function that stores them. */
  attach(initial: Settings, write: (all: Settings) => unknown): void {
    this.data = { ...initial };
    this.write = write;
    this.loaded();
  }

  get(): Readonly<Settings> {
    return this.data;
  }

  /** Merges `patch` into the settings and stores the whole object. */
  async update(patch: Settings): Promise<void> {
    await this.ready;
    this.data = { ...this.data, ...patch };
    await this.write(structuredClone(this.data));
  }
}

/** The current appearance: read from the global settings, changed from a Property Inspector, repainted by listeners. */
export class AppearanceState {
  current: Appearance = DEFAULT_APPEARANCE;
  private readonly listeners = new Set<(a: Appearance) => void>();
  private readonly settings: GlobalSettings;

  constructor(settings: GlobalSettings) {
    this.settings = settings;
  }

  private loaded = false;

  /** Reads the appearance from the global settings (once they are attached). */
  load(): void {
    this.current = parseAppearance(this.settings.get());
    this.loaded = true;
  }

  /** The appearance for the Orca panel's Theme select: undefined until the stored one is read (no default to show). */
  forPanel(): Appearance | undefined {
    return this.loaded ? { ...this.current } : undefined;
  }

  /** Resolves once the stored appearance is read. */
  async ready(): Promise<void> {
    await this.settings.ready;
    if (!this.loaded) this.load();
  }

  /** A change from a Property Inspector: stored (merged) and every listener told, when it differs. */
  async set(patch: unknown): Promise<void> {
    await this.ready();
    const p = patch !== null && typeof patch === 'object' ? patch : {};
    const next = parseAppearance({ ...this.current, ...p });
    if (next.keyTheme === this.current.keyTheme && next.highContrast === this.current.highContrast)
      return;
    this.current = next;
    for (const l of this.listeners) l(next);
    await this.settings.update({ ...next });
  }

  onChange(listener: (a: Appearance) => void): void {
    this.listeners.add(listener);
  }

  /** The render options for the keys. */
  options(): Pick<RenderOptions, 'theme' | 'highContrast'> {
    return { theme: this.current.keyTheme, highContrast: this.current.highContrast };
  }
}

/** The plugin's one copy, shared by the actions; plugin.ts attaches it to the host's settings after connect. */
export const globalSettings = new GlobalSettings();
export const appearance = new AppearanceState(globalSettings);
