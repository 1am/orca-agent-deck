import { describe, expect, it, vi } from 'vitest';
import { AppearanceState, GlobalSettings, parseAppearance } from './appearance.ts';

describe('parseAppearance', () => {
  it('defaults to Classic without high contrast', () => {
    expect(parseAppearance(undefined)).toEqual({ keyTheme: 'classic', highContrast: false });
    expect(parseAppearance({ slots: {} })).toEqual({ keyTheme: 'classic', highContrast: false });
  });

  it('reads known values and falls back to Classic for unknown ones', () => {
    expect(parseAppearance({ keyTheme: 'jewel', highContrast: true })).toEqual({
      keyTheme: 'jewel',
      highContrast: true,
    });
    expect(parseAppearance({ keyTheme: 'neon', highContrast: 'yes' })).toEqual({
      keyTheme: 'classic',
      highContrast: false,
    });
  });
});

describe('global settings', () => {
  const setup = (initial: Record<string, unknown>) => {
    const settings = new GlobalSettings();
    const write = vi.fn();
    settings.attach(initial, write);
    const look = new AppearanceState(settings);
    look.load();
    return { settings, write, look };
  };

  it('a theme write keeps the slots cache and host aliases', async () => {
    const slots = { a: { paneKey: 'p1' } };
    const { write, look } = setup({ slots, hostAliases: { 'ssh:b': 'b' } });
    await look.set({ keyTheme: 'graphite' });
    expect(write).toHaveBeenLastCalledWith({
      slots,
      hostAliases: { 'ssh:b': 'b' },
      keyTheme: 'graphite',
      highContrast: false,
    });
  });

  it('a slots write keeps the appearance', async () => {
    const { settings, write } = setup({ keyTheme: 'jewel', highContrast: true });
    await settings.update({ slots: { a: { paneKey: 'p2' } } });
    expect(write).toHaveBeenLastCalledWith({
      keyTheme: 'jewel',
      highContrast: true,
      slots: { a: { paneKey: 'p2' } },
    });
  });

  it('reads the stored appearance on load', () => {
    const { look } = setup({ keyTheme: 'jewel', highContrast: true });
    expect(look.options()).toEqual({ theme: 'jewel', highContrast: true });
  });

  it('a change tells the listeners (repaint); the same value again does nothing', async () => {
    const { write, look } = setup({});
    const repaint = vi.fn();
    look.onChange(repaint);
    await look.set({ highContrast: true });
    expect(repaint).toHaveBeenCalledWith({ keyTheme: 'classic', highContrast: true });
    await look.set({ highContrast: true });
    expect(repaint).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
  });

  it('a write before the settings were read waits for them', async () => {
    const settings = new GlobalSettings();
    const write = vi.fn();
    const pending = settings.update({ keyTheme: 'graphite' });
    expect(write).not.toHaveBeenCalled();
    settings.attach({ slots: { a: {} } }, write);
    await pending;
    expect(write).toHaveBeenCalledWith({ slots: { a: {} }, keyTheme: 'graphite' });
  });
});
