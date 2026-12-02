/** The key look: today's flat keys (classic) or one of the framed themes. */
export const KeyTheme = { Classic: 'classic', Graphite: 'graphite', Jewel: 'jewel' } as const;
export type KeyTheme = (typeof KeyTheme)[keyof typeof KeyTheme];
export const KEY_THEMES = [KeyTheme.Classic, KeyTheme.Graphite, KeyTheme.Jewel] as const;
