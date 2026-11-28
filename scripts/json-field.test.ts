import { expect, it } from 'vitest';
import { setTopLevelString } from './json-field.ts';

const text = `{
  "Name": "x",
  "Actions": [{ "Version": "inner", "Controllers": ["Keypad"] }],
  "Version": "0.3.2.0"
}
`;

it('changes only the top-level field and keeps the formatting', () => {
  expect(setTopLevelString(text, 'Version', '0.4.0.0')).toBe(text.replace('0.3.2.0', '0.4.0.0'));
});

it('setting the same value leaves the text as it was', () => {
  expect(setTopLevelString(text, 'Version', '0.3.2.0')).toBe(text);
});

it('refuses a field that is missing at the top level', () => {
  expect(() => setTopLevelString(text, 'version', '1.0.0')).toThrow(/no top-level/);
});
