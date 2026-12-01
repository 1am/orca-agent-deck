import { describe, expect, it, vi } from 'vitest';
import { KEY_THEMES } from '@orca-agent-deck/core';
import { keyTheme } from '@orca-agent-deck/adapter-bridge';
import { AppearanceState, GlobalSettings, parseAppearance } from './appearance.ts';

it('the bridge offers exactly the key themes the renderer draws', () => {
  expect(keyTheme.options).toEqual([...KEY_THEMES]);
});

describe('parseAppearance', () => {
  it('defaults to Graphite without high contrast: a new install, or an upgrade that never stored a theme', () => {
    expect(parseAppearance(undefined)).toEqual({ keyTheme: 'graphite', highContrast: false });
    expect(parseAppearance({ slots: { a: {} } })).toEqual({
      keyTheme: 'graphite',
      highContrast: false,
    });
  });

  it('keeps a stored Classic or Jewel', () => {
    expect(parseAppearance({ slots: {}, keyTheme: 'jewel' }).keyTheme).toBe('jewel');
    expect(parseAppearance({ slots: {}, keyTheme: 'classic' })).toEqual({
      keyTheme: 'classic',
      highContrast: false,
    });
  });

  it('reads known values and falls back to the default for unknown ones', () => {
    expect(parseAppearance({ keyTheme: 'jewel', highContrast: true })).toEqual({
      keyTheme: 'jewel',
      highContrast: true,
    });
    expect(parseAppearance({ keyTheme: 'neon', highContrast: 'yes' })).toEqual({
      keyTheme: 'graphite',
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
    await look.set({ keyTheme: 'jewel' });
    expect(write).toHaveBeenLastCalledWith({
      slots,
      hostAliases: { 'ssh:b': 'b' },
      keyTheme: 'jewel',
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

  it('the Orca panel gets no appearance before the stored one is read', () => {
    const look = new AppearanceState(new GlobalSettings());
    expect(look.forPanel()).toBeUndefined();
    const { look: loaded } = setup({ keyTheme: 'graphite' });
    expect(loaded.forPanel()).toEqual({ keyTheme: 'graphite', highContrast: false });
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
    expect(repaint).toHaveBeenCalledWith({ keyTheme: 'graphite', highContrast: true });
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
