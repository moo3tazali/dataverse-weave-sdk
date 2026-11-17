import type { DateOnlyString, InstantString, WallClockString } from '../index.js';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,7})?$/;

function validCalendarDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= (days[month - 1] ?? 0);
}

function validTime(text: string): boolean {
  const match = TIME.exec(text);
  return !!match && Number(match[1]) <= 23 && Number(match[2]) <= 59 && Number(match[3]) <= 59;
}

function splitDateTime(value: string): [string, string] | undefined {
  const index = value.indexOf('T');
  return index < 0 ? undefined : [value.slice(0, index), value.slice(index + 1)];
}

/**
 * Validates a calendar date for a DateOnly column: `YYYY-MM-DD` with a real month and day (leap years respected), no time and no zone.
 *
 * @param value - Date text such as `2026-10-03`.
 * @returns The same string, typed as `DateOnlyString`.
 * @throws TypeError with message `Invalid DateOnly text` when `value` is not a string in `YYYY-MM-DD` form naming a real calendar date.
 */
export function dateOnly(value: string): DateOnlyString {
  if (typeof value !== 'string' || !validCalendarDate(value)) throw new TypeError('Invalid DateOnly text');
  return value as DateOnlyString;
}

/**
 * Validates zone-independent local date-time components for a TimeZoneIndependent column: `YYYY-MM-DDTHH:mm:ss` with an optional fraction of 1 to 7 digits and no offset or `Z`. It reads the same for every user and is not an instant.
 *
 * @param value - Wall-clock text such as `2026-10-03T09:30:00`.
 * @returns The same string, typed as `WallClockString`.
 * @throws TypeError when `value` is not a valid date followed by `T` and a valid time of day.
 */
export function wallClock(value: string): WallClockString {
  const parts = typeof value === 'string' ? splitDateTime(value) : undefined;
  if (!parts || !validCalendarDate(parts[0]) || !validTime(parts[1])) throw new TypeError('Invalid wall-clock text');
  return value as WallClockString;
}

/**
 * Validates an absolute point in time for a UserLocal date-time column: `YYYY-MM-DDTHH:mm:ss` with an optional fraction of 1 to 7 digits and a required `Z` or numeric `+hh:mm` / `-hh:mm` offset. A JavaScript `Date` is never accepted.
 *
 * @param value - Instant text such as `2026-10-03T09:30:00Z`.
 * @returns The same string, typed as `InstantString`.
 * @throws TypeError when the date or time is invalid, the offset is missing, or the offset is out of range (hours up to 23, minutes up to 59).
 */
export function instant(value: string): InstantString {
  const parts = typeof value === 'string' ? splitDateTime(value) : undefined;
  if (!parts || !validCalendarDate(parts[0])) throw new TypeError('Invalid instant text');
  const match = /^(.*?)(Z|[+-]\d{2}:\d{2})$/.exec(parts[1]);
  if (!match || !validTime(match[1] ?? '')) throw new TypeError('Invalid instant text');
  const offset = match[2] ?? '';
  if (offset !== 'Z' && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) throw new TypeError('Invalid instant offset');
  return value as InstantString;
}

/** Non-throwing check for the text {@link dateOnly} accepts. */
export const isDateOnlyText = (value: string): boolean => validCalendarDate(value);
/** Non-throwing check for the text {@link wallClock} accepts. */
export function isWallClockText(value: string): boolean { const parts = splitDateTime(value); return !!parts && validCalendarDate(parts[0]) && validTime(parts[1]); }
/** Non-throwing check for the text {@link instant} accepts. */
export function isInstantText(value: string): boolean { try { instant(value); return true; } catch { return false; } }
