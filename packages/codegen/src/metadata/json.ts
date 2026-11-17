/** Private metadata admission. Mirrors the runtime G2 lexical limits without bundling a third-party parser into the Node CLI. */
const MAX_DEPTH = 64;
const MAX_NUMERIC_TOKEN = 256;
const MAX_EXPONENT = 1000;
type Reviver = (this: unknown, key: string, value: unknown, context?: { readonly source?: string }) => unknown;

/** Admits lexical safety before the one native parse; a reviver cannot recover overwritten duplicate keys. */
export function parseMetadataJson(source: string, maxSourceBytes: number, reviver: Reviver): unknown {
  if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1 || Buffer.byteLength(source, 'utf8') > maxSourceBytes) throw new RangeError('JSON source exceeds maxSourceBytes');
  const scopes: Array<Set<string> | null> = [];
  let quoted = false;
  let escaped = false;
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') {
        quoted = false;
        const keys = scopes.at(-1);
        let previous = start - 1;
        while (/\s/.test(source[previous] ?? '')) previous -= 1;
        if (keys && (source[previous] === '{' || source[previous] === ',')) {
          const key = JSON.parse(source.slice(start, index + 1)) as string;
          if (key === '__proto__' || key === 'constructor' || key === 'prototype' || keys.has(key)) throw new SyntaxError('Unsafe or duplicate JSON key');
          keys.add(key);
        }
      }
    } else if (character === '"') { quoted = true; start = index; }
    else if (character === '{' || character === '[') {
      scopes.push(character === '{' ? new Set<string>() : null);
      if (scopes.length > MAX_DEPTH) throw new RangeError('JSON nesting exceeds maxDepth');
    } else if (character === '}' || character === ']') scopes.pop();
    else if (character === '-' || /[0-9]/.test(character)) {
      const first = index;
      while (index + 1 < source.length && /[0-9eE+.\-]/.test(source[index + 1]!)) {
        index += 1;
        if (index - first + 1 > MAX_NUMERIC_TOKEN) throw new RangeError('JSON numeric token exceeds maxNumericTokenLength');
      }
      const exponent = /[eE]([+-]?\d+)$/.exec(source.slice(first, index + 1))?.[1];
      if (exponent !== undefined && Math.abs(Number(exponent)) > MAX_EXPONENT) throw new RangeError('JSON exponent exceeds maxExponent');
    }
  }
  // Native parsing owns JSON grammar validation and exactBounds receives the original numeric source on supported Node versions.
  return JSON.parse(source, reviver) as unknown;
}
