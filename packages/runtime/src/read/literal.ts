/**
 * The single canonical OData literal serializer. Every value that reaches a URL passes through here exactly once,
 * after category validation against the generated field descriptor. Nothing else may build literal text.
 */
import { decimal, int64 } from '../index.js';
import { isDateOnlyText, isInstantText, isWallClockText } from '../internal/temporal.js';
import { queryError } from './errors.js';

export interface FieldLike {
  readonly kind: string;
  readonly logicalName: string;
  readonly behavior?: string;
  readonly domain?: { readonly id: string; readonly values: readonly number[]; readonly states?: unknown };
  readonly lookup?: { readonly kind: 'single' | 'polymorphic' };
}

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAX_STRING_CHARS = 4_000;

export function lookupWireName(logicalName: string): string { return `_${logicalName}_value`; }
export function comparisonName(field: FieldLike): string { return field.kind === 'lookup' ? lookupWireName(field.logicalName) : field.logicalName; }

export function odataString(value: string): string {
  if (value.length > MAX_STRING_CHARS) throw new RangeError('string literal too long');
  // A lone surrogate cannot be percent-encoded as UTF-8; NUL is never a legal literal character.
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit === 0) throw new TypeError('NUL is not allowed');
    if (unit >= 0xd800 && unit <= 0xdbff) { const next = value.charCodeAt(index + 1); if (!(next >= 0xdc00 && next <= 0xdfff)) throw new TypeError('lone surrogate'); index += 1; }
    else if (unit >= 0xdc00 && unit <= 0xdfff) throw new TypeError('lone surrogate');
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** Canonical (unquoted, unescaped) text of one validated operand; the caller decides how to quote it for its wire position. */
export interface Serialized { readonly text: string; readonly quoted: boolean }

/** Validates `value` against `field` and returns its literal. Throws a plain Error; callers add the field path. */
export function serializeLiteral(field: FieldLike, value: unknown): Serialized {
  switch (field.kind) {
    case 'string': case 'memo':
      if (typeof value !== 'string') throw new TypeError('expected a string');
      return { text: odataString(value), quoted: true };
    case 'boolean':
      if (typeof value !== 'boolean') throw new TypeError('expected a boolean');
      return { text: value ? 'true' : 'false', quoted: false };
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new TypeError('expected a safe integer');
      return { text: String(Object.is(value, -0) ? 0 : value), quoted: false };
    case 'double':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('expected a finite number');
      return { text: String(Object.is(value, -0) ? 0 : value), quoted: false };
    case 'bigint':
      if (typeof value !== 'string') throw new TypeError('expected an Int64 string');
      return { text: int64(value), quoted: false };
    case 'decimal': case 'money':
      if (typeof value !== 'string') throw new TypeError('expected a decimal string');
      return { text: decimal(value), quoted: false };
    case 'guid':
      return { text: guidText(value), quoted: false };
    case 'datetime': return { text: temporalText(field, value), quoted: false };
    case 'choice': return { text: String(choiceNumberFor(field, value, 'filter')), quoted: false };
    case 'lookup': return { text: guidText(value), quoted: false };
    default:
      throw new TypeError('field kind is not comparable');
  }
}

function guidText(value: unknown): string {
  if (typeof value !== 'string' || !GUID.test(value)) throw new TypeError('expected a GUID');
  return value.toLowerCase();
}

function temporalText(field: FieldLike, value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('expected temporal text');
  if (field.behavior === 'DateOnly') { if (!isDateOnlyText(value)) throw new TypeError('expected a DateOnly value'); return value; }
  if (field.behavior === 'TimeZoneIndependent') { if (!isWallClockText(value)) throw new TypeError('expected a wall-clock value'); return `${value}Z`; }
  if (!isInstantText(value)) throw new TypeError('expected an instant');
  return value;
}

/** Accepts a known member or an explicit `ChoiceWrite` of the same domain; a read-only `unknown-choice` value is never accepted. */
export function choiceNumberFor(field: FieldLike, value: unknown, use: 'filter' | 'write'): number {
  const domain = field.domain;
  if (!domain) throw new TypeError('choice domain missing');
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('expected an integer choice value');
    if (!domain.values.includes(value)) throw new RangeError('choice value is not registered; use choiceValue(domain, n, { allowUnknown: true })');
    return value;
  }
  if (typeof value === 'object' && value !== null) {
    const candidate = value as { readonly kind?: unknown; readonly domain?: unknown; readonly value?: unknown };
    if (candidate.kind === 'choice-write') {
      if (candidate.domain !== domain.id) throw new RangeError('choice write belongs to a different domain');
      if (typeof candidate.value !== 'number' || !Number.isSafeInteger(candidate.value)) throw new TypeError('expected an integer choice value');
      return candidate.value;
    }
    if (candidate.kind === 'unknown-choice') throw new TypeError(`an unknown-choice read value is not a ${use} value`);
  }
  throw new TypeError('expected a choice value');
}

/** `PropertyValues` array elements are JSON strings of the canonical text. */
export function arrayElementText(serialized: Serialized, raw: unknown, field: FieldLike): string {
  if (field.kind === 'string' || field.kind === 'memo') return JSON.stringify(raw as string);
  return JSON.stringify(serialized.text);
}

export function canonicalDecimalFromToken(token: string): string | undefined {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!match) return undefined;
  const sign = match[1] ?? '';
  const integer = match[2] ?? '0';
  const fraction = match[3] ?? '';
  const exponent = match[4] === undefined ? 0 : Number(match[4]);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return undefined;
  let digits = integer + fraction;
  let point = integer.length + exponent;
  if (point <= 0) { digits = '0'.repeat(1 - point) + digits; point = 1; }
  else if (point > digits.length) digits += '0'.repeat(point - digits.length);
  let whole = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const rest = digits.slice(point);
  if (whole === '') whole = '0';
  const text = rest.length > 0 ? `${whole}.${rest}` : whole;
  return `${sign}${text}`;
}
