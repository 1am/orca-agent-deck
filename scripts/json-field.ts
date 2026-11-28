/**
 * Sets one top-level string field in JSON text without re-serializing it, so the rest of the file keeps its
 * formatting (a JSON.stringify round trip expands arrays Prettier keeps on one line).
 */
export function setTopLevelString(text: string, key: string, value: string): string {
  const re = new RegExp(`^(  "${key}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'm');
  if (!re.test(text)) throw new Error(`no top-level "${key}" string field`);
  const out = text.replace(re, `$1${JSON.stringify(value)}`);
  if ((JSON.parse(out) as Record<string, unknown>)[key] !== value)
    throw new Error(`"${key}" was not set at the top level`);
  return out;
}
