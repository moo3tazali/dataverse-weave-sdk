// #region imports
import { dateOnly, instant, wallClock, type DateOnlyString, type Guid, type InstantString, type WallClockString } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region write-each-behavior
export async function recordFounding(client: Client, id: Guid<'account'>) {
  return client.entity(Account).update(id, {
    // DateOnly column: a calendar date, no time and no zone.
    newFoundeddate: dateOnly('2026-10-03'),
    // TimeZoneIndependent column: local components that mean the same thing for every user.
    newAlarm: wallClock('2026-10-03T09:30:00'),
  });
}
// #endregion write-each-behavior

// #region read-each-behavior
export async function readDates(client: Client, id: Guid<'account'>) {
  const row = await client.entity(Account).get(id, (q) => q.select('createdon', 'newFoundeddate', 'newAlarm'));
  if (row === null) return undefined;
  // The column's behavior decides the type, not the value's shape: three different brands for three different meanings.
  const createdOn: InstantString | null = row.createdon;
  const founded: DateOnlyString | null = row.newFoundeddate;
  const alarm: WallClockString | null = row.newAlarm;
  return { createdOn, founded, alarm };
}
// #endregion read-each-behavior

// #region instant-to-date
export function showCreatedOn(createdOn: InstantString): string {
  // Only an instant names a point on the timeline, so only an instant converts to a Date, and you do it explicitly.
  // The machine's time zone affects only this display string. It is not the Dataverse user's time zone.
  return new Date(createdOn).toISOString();
}
// #endregion instant-to-date

// #region filter-by-instant
export async function createdThisYear(client: Client) {
  return client.entity(Account).query((q) => q.select('name', 'createdon').where((f) => f.ge('createdon', instant('2026-01-01T00:00:00Z'))).orderBy('createdon').pageSize(50));
}
// #endregion filter-by-instant

// #region categories-do-not-mix
export function categoriesDoNotMix(client: Client, id: Guid<'account'>) {
  const accounts = client.entity(Account);
  // @ts-expect-error newFoundeddate is a DateOnly column; an instant is a different category.
  void accounts.update(id, { newFoundeddate: instant('2026-10-03T06:30:00Z') });
  // @ts-expect-error newAlarm is a TimeZoneIndependent column; it takes wallClock(...), not dateOnly(...).
  void accounts.update(id, { newAlarm: dateOnly('2026-10-03') });
  // @ts-expect-error a JavaScript Date is never accepted: it would hide which of the three meanings you intended.
  void accounts.update(id, { newFoundeddate: new Date() });
}
// #endregion categories-do-not-mix

// #region invalid-date-text
export function parseUserDate(text: string): DateOnlyString | undefined {
  try {
    return dateOnly(text);
  } catch (error) {
    // 2026-02-30 is not a calendar date and "2026-10-03T09:30:00" has no zone, so instant() would throw for it as well.
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}
// #endregion invalid-date-text
