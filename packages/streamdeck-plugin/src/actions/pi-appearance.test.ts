import { expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
  action: { id: 'A' } as { id: string } | undefined,
  sendToPropertyInspector: vi.fn<(payload: unknown) => Promise<void>>(async () => {}),
}));
vi.mock('./pi-send.ts', () => ({ sendToInspectorOf: vi.fn() }));
vi.mock('@elgato/streamdeck', () => ({ default: { ui, logger: { info: vi.fn() } } }));

const { replyAppearance } = await import('./pi.ts');
const { appearance, globalSettings } = await import('../appearance.ts');

it('an inspector opened before the settings are read gets the stored choice, and keeps it on its next change', async () => {
  // The inspector asks before the plugin has read its global settings: it gets no defaults to send back.
  const opened = replyAppearance('A');
  await new Promise((r) => setTimeout(r, 10));
  expect(ui.sendToPropertyInspector).not.toHaveBeenCalled();
  const write = vi.fn();
  globalSettings.attach({ slots: { s: {} }, keyTheme: 'jewel' }, write);
  await opened;
  expect(ui.sendToPropertyInspector).toHaveBeenCalledWith({
    type: 'appearance',
    keyTheme: 'jewel',
    highContrast: false,
    context: 'A',
  });
  // Its next change carries what it was shown: the stored theme survives.
  await appearance.set({ keyTheme: 'jewel', highContrast: true });
  expect(write).toHaveBeenLastCalledWith({
    slots: { s: {} },
    keyTheme: 'jewel',
    highContrast: true,
  });
});
