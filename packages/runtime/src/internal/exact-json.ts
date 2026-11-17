import { LosslessNumber, parse as parseLosslessJson } from 'lossless-json';
import type { DecimalString, Int64String } from '../index.js';

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function exactJsonNumberToken(value: DecimalString | Int64String): string {
  if (!DECIMAL.test(value) && !/^-?(?:0|[1-9]\d*)$/.test(value)) throw new TypeError('Invalid exact JSON number');
  return value;
}


export interface ExactJsonLimits { readonly maxSourceBytes: number; readonly maxDepth: number; readonly maxNumericTokenLength: number; readonly maxExponent: number }
const DEFAULT_JSON_LIMITS: ExactJsonLimits = { maxSourceBytes: 16 * 1024 * 1024, maxDepth: 64, maxNumericTokenLength: 256, maxExponent: 1000 };

function assertJsonSourceLimit(source: string, maxSourceBytes: number): void {
  let bytes = 0;
  for (const character of source) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes > maxSourceBytes) throw new RangeError('JSON source exceeds maxSourceBytes');
  }
}

function assertJsonDepth(source: string, maxDepth: number): void {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const character of source) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{' || character === '[') {
      depth += 1;
      if (depth > maxDepth) throw new RangeError('JSON nesting exceeds maxDepth');
    } else if (character === '}' || character === ']') depth -= 1;
  }
}

function assertSafeJsonKeys(source: string): void {
  const objects: Array<Set<string> | null> = [];
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') {
        inString = false;
        if (objects.at(-1) && keyExpected(source, stringStart, objects)) {
          const key = JSON.parse(source.slice(stringStart, index + 1)) as string;
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new SyntaxError('Prototype-sensitive JSON key is forbidden');
          const keys = objects.at(-1);
          if (keys?.has(key)) throw new SyntaxError('Duplicate JSON object key is forbidden');
          keys?.add(key);
        }
      }
      continue;
    }
    if (character === '"') { inString = true; stringStart = index; }
    else if (character === '{') objects.push(new Set<string>());
    else if (character === '[') objects.push(null);
    else if (character === '}' || character === ']') objects.pop();
  }
}

function keyExpected(source: string, stringStart: number, objects: Array<Set<string> | null>): boolean {
  if (objects.at(-1) === null) return false;
  let cursor = stringStart - 1;
  while (/\s/.test(source[cursor] ?? '')) cursor -= 1;
  return source[cursor] === '{' || source[cursor] === ',';
}

function parseExactNumber(token: string, limits: ExactJsonLimits): LosslessNumber {
  if (token.length > limits.maxNumericTokenLength) throw new RangeError('JSON numeric token exceeds maxNumericTokenLength');
  const exponent = /[eE]([+-]?\d+)$/.exec(token)?.[1];
  if (exponent !== undefined && Math.abs(Number(exponent)) > limits.maxExponent) throw new RangeError('JSON exponent exceeds maxExponent');
  return new LosslessNumber(token);
}

export function parseExactJson(source: string, providedLimits: Partial<ExactJsonLimits> = {}): unknown {
  const limits = { ...DEFAULT_JSON_LIMITS, ...providedLimits };
  if (!Number.isSafeInteger(limits.maxSourceBytes) || limits.maxSourceBytes < 1) throw new RangeError('maxSourceBytes must be a positive safe integer');
  if (!Number.isSafeInteger(limits.maxDepth) || limits.maxDepth < 1) throw new RangeError('maxDepth must be a positive safe integer');
  if (!Number.isSafeInteger(limits.maxNumericTokenLength) || limits.maxNumericTokenLength < 1) throw new RangeError('maxNumericTokenLength must be a positive safe integer');
  if (!Number.isSafeInteger(limits.maxExponent) || limits.maxExponent < 0) throw new RangeError('maxExponent must be a nonnegative safe integer');
  assertJsonSourceLimit(source, limits.maxSourceBytes);
  assertJsonDepth(source, limits.maxDepth);
  assertSafeJsonKeys(source);
  return parseLosslessJson(source, undefined, { parseNumber: (token) => parseExactNumber(token, limits) });
}

export function exactNumberText(value: unknown): string {
  if (!(value instanceof LosslessNumber)) throw new TypeError('Expected a lossless JSON number');
  return value.toString();
}
