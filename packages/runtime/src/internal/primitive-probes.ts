import type { Money } from '../index.js';

export type MoneyPrecision =
  | { readonly source: 'fixed'; readonly scale: number }
  | { readonly source: 'organization-known'; readonly scale: number }
  | { readonly source: 'organization-unknown' }
  | { readonly source: 'currency-dependent'; readonly scales: Readonly<Record<string, number>> };

export function validateMoneyWrite(value: Money, precision: MoneyPrecision, currency?: string): Money {
  if (precision.source === 'organization-unknown') return value;
  const scale = precision.source === 'currency-dependent' ? precision.scales[currency ?? ''] : precision.scale;
  if (scale === undefined) throw new TypeError('Authoritative currency precision is unavailable');
  const fraction = value.split('.')[1] ?? '';
  if (fraction.length > scale) throw new RangeError('Money exceeds authoritative write precision');
  return value;
}

export type DateBehavior = 'UserLocal' | 'DateOnly' | 'TimeZoneIndependent';
function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= (days[month - 1] ?? 0);
}

export function validateDateText(value: string, behavior: DateBehavior): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
  const wallClock = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
  const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  const valid = isValidCalendarDate(value) && (behavior === 'DateOnly' ? dateOnly.test(value) : behavior === 'TimeZoneIndependent' ? wallClock.test(value) : instant.test(value));
  if (!valid) throw new TypeError(`Date text does not match ${behavior} behavior`);
  return value;
}
