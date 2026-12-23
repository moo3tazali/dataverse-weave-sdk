import { LosslessNumber } from 'lossless-json';
import type { DecimalString, Int64String } from '../index.js';

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function exactJsonNumberToken(value: DecimalString | Int64String): string {
  if (!DECIMAL.test(value) && !/^-?(?:0|[1-9]\d*)$/.test(value)) throw new TypeError('Invalid exact JSON number');
  return value;
}


export interface ExactJsonLimits { readonly maxSourceBytes: number; readonly maxDepth: number; readonly maxNumericTokenLength: number; readonly maxExponent: number }
const DEFAULT_JSON_LIMITS: ExactJsonLimits = { maxSourceBytes: 16 * 1024 * 1024, maxDepth: 64, maxNumericTokenLength: 256, maxExponent: 1000 };

function assertJsonSourceLimit(source: string, maxSourceBytes: number): void {
  // A UTF-16 unit is at most three UTF-8 bytes, so most sources are within the limit without being counted.
  if (source.length * 3 <= maxSourceBytes) return;
  let bytes = 0;
  for (const character of source) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes > maxSourceBytes) throw new RangeError('JSON source exceeds maxSourceBytes');
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE]([+-]?\d+))?/y;
const KEYWORDS = [['null', null], ['true', true], ['false', false]] as const;

/**
 * Strict RFC 8259 parser in one pass. It differs from `JSON.parse` in three ways: a number becomes a `LosslessNumber` with its exact source text, a repeated or
 * prototype-sensitive key is refused, and nesting is bounded before it recurses. Every string is decoded by `JSON.parse`, which also keeps it from retaining the source.
 */
function parseSource(source: string, limits: ExactJsonLimits): unknown {
  let at = 0;
  const invalid = () => new SyntaxError('Invalid JSON');
  const next = (): string | undefined => {
    for (let code = source.charCodeAt(at); code === 32 || code === 10 || code === 13 || code === 9; code = source.charCodeAt(at)) at += 1;
    return source[at];
  };
  const string = (): string => {
    const start = at;
    let slash: number;
    do {
      at = source.indexOf('"', at + 1);
      if (at < 0) throw invalid();
      slash = at;
      while (source[slash - 1] === '\\') slash -= 1;
    } while ((at - slash) % 2 === 1); // an odd run of backslashes escapes the quote
    at += 1;
    return JSON.parse(source.slice(start, at)) as string;
  };
  const value = (depth: number): unknown => {
    const open = next();
    if (open === '"') return string();
    if (open === '{' || open === '[') {
      if (depth === limits.maxDepth) throw new RangeError('JSON nesting exceeds maxDepth');
      const array: unknown[] | undefined = open === '[' ? [] : undefined;
      const object: Record<string, unknown> = {};
      const close = array ? ']' : '}';
      at += 1;
      let separator = next();
      if (separator === close) at += 1;
      else do {
        if (array) array.push(value(depth + 1));
        else {
          if (next() !== '"') throw invalid();
          const key = string();
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new SyntaxError('Prototype-sensitive JSON key is forbidden');
          if (Object.hasOwn(object, key)) throw new SyntaxError('Duplicate JSON object key is forbidden');
          if (next() !== ':') throw invalid();
          at += 1;
          object[key] = value(depth + 1);
        }
        separator = next();
        at += 1;
        if (separator !== close && separator !== ',') throw invalid();
      } while (separator !== close);
      return array ?? object;
    }
    for (const [text, literal] of KEYWORDS) if (source.startsWith(text, at)) { at += text.length; return literal; }
    NUMBER.lastIndex = at;
    const [token, exponent] = NUMBER.exec(source) ?? [];
    if (token === undefined) throw invalid();
    if (token.length > limits.maxNumericTokenLength) throw new RangeError('JSON numeric token exceeds maxNumericTokenLength');
    if (exponent !== undefined && Math.abs(Number(exponent)) > limits.maxExponent) throw new RangeError('JSON exponent exceeds maxExponent');
    at += token.length;
    return new LosslessNumber(token);
  };
  const result = value(0);
  if (next() !== undefined) throw invalid();
  return result;
}

export function parseExactJson(source: string, providedLimits: Partial<ExactJsonLimits> = {}): unknown {
  const limits = { ...DEFAULT_JSON_LIMITS, ...providedLimits };
  if (!Number.isSafeInteger(limits.maxSourceBytes) || limits.maxSourceBytes < 1) throw new RangeError('maxSourceBytes must be a positive safe integer');
  if (!Number.isSafeInteger(limits.maxDepth) || limits.maxDepth < 1) throw new RangeError('maxDepth must be a positive safe integer');
  if (!Number.isSafeInteger(limits.maxNumericTokenLength) || limits.maxNumericTokenLength < 1) throw new RangeError('maxNumericTokenLength must be a positive safe integer');
  if (!Number.isSafeInteger(limits.maxExponent) || limits.maxExponent < 0) throw new RangeError('maxExponent must be a nonnegative safe integer');
  assertJsonSourceLimit(source, limits.maxSourceBytes);
  return parseSource(source, limits);
}

export function exactNumberText(value: unknown): string {
  if (!(value instanceof LosslessNumber)) throw new TypeError('Expected a lossless JSON number');
  return value.toString();
}
