# Dates and time

Dataverse has three kinds of date column, and they mean different things. The SDK gives each its own type, so you cannot send a calendar date where a point in time was meant. A JavaScript `Date` is never accepted, because it hides which of the three you intended.

## What to use, and why

Use `dateOnly(text)` for a calendar date with no time and no zone (a birthday, a due date). Use `instant(text)` for a point on the timeline, written in UTC or with an offset (when a record was created). Use `wallClock(text)` for local date and time components that mean the same thing to every user (a 09:30 alarm that is 09:30 wherever it is read). The column's behavior decides which one applies, and the generated client types each column accordingly.

The reason to keep them apart is that the same text can mean three things. `2026-10-03T09:30:00` is a time on someone's wall, not a moment; treating it as an instant shifts it by the offset of whoever reads it. By making the column's behavior part of the type, the compiler catches that before it reaches data.

## Success

<!-- snippet: examples/platform/dates-and-time.ts#imports -->
```ts
import { dateOnly, instant, wallClock, type DateOnlyString, type Guid, type InstantString, type WallClockString } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

Write each behavior with its own helper:

<!-- snippet: examples/platform/dates-and-time.ts#write-each-behavior -->
```ts
export async function recordFounding(client: Client, id: Guid<'account'>) {
  return client.entity(Account).update(id, {
    // DateOnly column: a calendar date, no time and no zone.
    newFoundeddate: dateOnly('2026-10-03'),
    // TimeZoneIndependent column: local components that mean the same thing for every user.
    newAlarm: wallClock('2026-10-03T09:30:00'),
  });
}
```

The wire format for a wall-clock column carries a `Z` suffix, because Dataverse stores it that way, but the value is not an instant. The SDK hides this: you write and read `2026-10-03T09:30:00`, with no zone, and it handles the wire form.

Reading returns three different brands for three different meanings, selected by the column's behavior and not by how the value looks:

<!-- snippet: examples/platform/dates-and-time.ts#read-each-behavior -->
```ts
export async function readDates(client: Client, id: Guid<'account'>) {
  const row = await client.entity(Account).get(id, (q) => q.select('createdon', 'newFoundeddate', 'newAlarm'));
  if (row === null) return undefined;
  // The column's behavior decides the type, not the value's shape: three different brands for three different meanings.
  const createdOn: InstantString | null = row.createdon;
  const founded: DateOnlyString | null = row.newFoundeddate;
  const alarm: WallClockString | null = row.newAlarm;
  return { createdOn, founded, alarm };
}
```

Only an instant converts to a `Date`, and you do it explicitly. The machine's time zone affects only how you display it; it is not the Dataverse user's time zone.

<!-- snippet: examples/platform/dates-and-time.ts#instant-to-date -->
```ts
export function showCreatedOn(createdOn: InstantString): string {
  // Only an instant names a point on the timeline, so only an instant converts to a Date, and you do it explicitly.
  // The machine's time zone affects only this display string. It is not the Dataverse user's time zone.
  return new Date(createdOn).toISOString();
}
```

Filters take the same typed values, so a range over an instant column is exact:

<!-- snippet: examples/platform/dates-and-time.ts#filter-by-instant -->
```ts
export async function createdThisYear(client: Client) {
  return client.entity(Account).query((q) => q.select('name', 'createdon').where((f) => f.ge('createdon', instant('2026-01-01T00:00:00Z'))).orderBy('createdon').pageSize(50));
}
```

## The categories do not mix

Passing an instant to a date-only column, a date-only value to a wall-clock column, or a `Date` to either is a compile error. If you reach the same mistake through an untyped path, the write fails before it is sent with `PAYLOAD_VALUE_INVALID` (kind `query`, outcome `not-submitted`, with `fieldPath` naming the field).

<!-- snippet: examples/platform/dates-and-time.ts#categories-do-not-mix -->
```ts
export function categoriesDoNotMix(client: Client, id: Guid<'account'>) {
  const accounts = client.entity(Account);
  // @ts-expect-error newFoundeddate is a DateOnly column; an instant is a different category.
  void accounts.update(id, { newFoundeddate: instant('2026-10-03T06:30:00Z') });
  // @ts-expect-error newAlarm is a TimeZoneIndependent column; it takes wallClock(...), not dateOnly(...).
  void accounts.update(id, { newAlarm: dateOnly('2026-10-03') });
  // @ts-expect-error a JavaScript Date is never accepted: it would hide which of the three meanings you intended.
  void accounts.update(id, { newFoundeddate: new Date() });
}
```

## Failure and recovery

The helpers validate text immediately and throw a `TypeError` for anything malformed: `2026-02-30` is not a calendar date, an `instant` needs an explicit zone, and a `wallClock` must not have one. They are synchronous guards for values you construct, not network operations, so they do not throw a `DataverseError`. Catch the `TypeError` where user input enters your program and turn it into a validation message.

<!-- snippet: examples/platform/dates-and-time.ts#invalid-date-text -->
```ts
export function parseUserDate(text: string): DateOnlyString | undefined {
  try {
    return dateOnly(text);
  } catch (error) {
    // 2026-02-30 is not a calendar date and "2026-10-03T09:30:00" has no zone, so instant() would throw for it as well.
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}
```

A rejected write is not applied, so there is nothing to reconcile: fix the value and write again.

## Things to know

A column's behavior is a property of the column in the environment, and an administrator can change some of them. If it changes after you generated the client, the typed value no longer matches what the server holds; regenerate and review the diff. See [schema drift](schema-drift.md) and [codegen](codegen.md). The Microsoft page below describes which behavior changes are allowed and what they do to existing data.

User-local columns store and return UTC instants; the user's time zone matters only when someone displays them. Do your own display conversion and keep the stored value as the instant.

## Platform references

- [Behavior and format of the date and time column](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/behavior-format-date-time-attribute) defines the User Local, Date Only and Time-Zone Independent behaviors.
- [Filter rows](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/filter-rows) lists the date filter operators.

## Related guides

[Exact numerics](exact-numerics.md) applies the same idea to money, decimals and 64-bit integers. [Filters](filters.md) shows the typed comparison operators. [Writing data](writing-data.md) covers the calls these values go into. [Errors and outcomes](errors.md) explains `not-submitted`.
