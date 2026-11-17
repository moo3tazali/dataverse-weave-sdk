# Exact numerics: decimal, money and int64

JavaScript numbers are binary floating point. They cannot hold `0.1` exactly, and they silently lose integers above 9,007,199,254,740,991. Dataverse Money and Decimal columns, and its 64-bit integer columns, do not tolerate that. The SDK therefore never gives you a `number` for them, and never accepts one.

## What to use, and why

Read Money and Decimal columns as `DecimalString` and 64-bit integer columns as `Int64String`. Both are plain strings with a type-level brand, taken from the response text before JavaScript could round them. Money and Decimal share `DecimalString` on purpose: the column's currency belongs to the record, not to the value, so the type does not pretend to know it.

Create values with `decimal(text)`, `money(text)` and `int64(text)`. They validate the text immediately and return the branded string. Compare with `decimalCompare`, normalise with `decimalText`, and do arithmetic in a library that is exact for your case (for 64-bit integers, `BigInt` is enough). Convert to a `number` only for display, and say so at the call site.

All three can be `null`, because the column can be empty. A missing column in a response is a different thing again; see [errors and outcomes](errors.md) for how a response that does not match the schema is reported.

## Success

<!-- snippet: examples/platform/exact-numerics.ts#imports -->
```ts
import { decimal, decimalCompare, decimalText, decimalToNumber, int64, isDataverseError, money, type DecimalString, type Guid, type Int64String } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

Reading returns the exact text:

<!-- snippet: examples/platform/exact-numerics.ts#read-exact-values -->
```ts
export async function readAmounts(client: Client, id: Guid<'account'>) {
  const row = await client.entity(Account).get(id, (q) => q.select('revenue', 'creditlimit', 'exchangerate', 'versionnumber'));
  if (row === null) return undefined;
  // Money and Decimal columns arrive as DecimalString, a bigint column as Int64String. All three are strings branded at the type level,
  // taken from the response text before JavaScript could round them. Every one of them can also be null.
  const revenue: DecimalString | null = row.revenue;
  const rate: DecimalString | null = row.exchangerate;
  const version: Int64String | null = row.versionnumber;
  return { revenue, rate, version, overLimit: revenue !== null && row.creditlimit !== null && decimalCompare(revenue, row.creditlimit) === 1 };
}
```

Writing sends the validated text as an unquoted JSON number, so the digits you wrote are the digits Dataverse parses. The wire form drops trailing zeros (`10.500` goes out as `10.5`), which is the same value.

<!-- snippet: examples/platform/exact-numerics.ts#write-money -->
```ts
export async function createWithCredit(client: Client) {
  return client.entity(Account).create({
    newExternalref: 'SYN-100',
    name: 'Example Account',
    // The text is validated and sent as an unquoted JSON number, never as a JavaScript number that could round it.
    revenue: money('1250.25'),
    // creditlimit is generated with a fixed scale of 3, so "10.500" and "10.5" are both fine and "10.5001" is not.
    creditlimit: money('10.500'),
  });
}
```

Compare and convert with the helpers. `decimalToNumber(value)` succeeds only when a JavaScript number represents the value exactly, and throws a `RangeError` otherwise. Pass exactly `true` as the second argument to accept a rounded result (any other second argument, even a truthy one a script could pass, keeps the conversion exact), which is a decision for display code and nowhere else.

<!-- snippet: examples/platform/exact-numerics.ts#compare-and-convert -->
```ts
export function describeAmount(amount: DecimalString): string {
  // decimalText normalizes the text (no leading or trailing zeros); it never goes through a number.
  const text = decimalText(amount);
  if (decimalCompare(amount, decimal('0')) === -1) return `${text} is negative`;
  try {
    // The exact conversion succeeds only when a binary64 number represents the value exactly: 1250.5 yes, 0.1 no.
    return `${text} is ${decimalToNumber(amount)} as a number`;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // Opting in to loss is a visible decision at the call site, for display code only.
    return `${text} is about ${decimalToNumber(amount, true)} as a number`;
  }
}
```

For 64-bit integers such as `versionnumber`, go through `BigInt`:

<!-- snippet: examples/platform/exact-numerics.ts#int64-beyond-safe-integers -->
```ts
export function nextVersion(version: Int64String): Int64String {
  // 9007199254740993 is not representable as a JavaScript number, but BigInt keeps it exact.
  return int64((BigInt(version) + 1n).toString());
}
```

## Numbers are rejected on purpose

Passing a `number` to a Money, Decimal or Int64 position is a compile error, and the helpers themselves refuse numbers. This is a feature: the moment a value passes through a `number` the damage is already done, even when it looks correct in a test.

<!-- snippet: examples/platform/exact-numerics.ts#numbers-are-rejected -->
```ts
export function numbersAreRejected(): void {
  // @ts-expect-error money() takes decimal text, never a number: 1250.25 is not exactly representable in binary.
  money(1250.25);
}
export function numberFieldRejected(client: Client) {
  // @ts-expect-error revenue is a Money column and accepts only money(...) / decimal(...) text.
  return client.entity(Account).create({ newExternalref: 'SYN-101', revenue: 1250.25 });
}
```

## Failure and recovery

Two things can go wrong with an exact value, and both are caught before any request is sent.

Malformed text makes the synchronous helpers throw a `TypeError`. They are guards for values you construct, not network operations, so they do not throw a `DataverseError`. Catch the `TypeError` where you parse user input, and report it as a validation message.

Text with more decimal places than the column allows fails the write with `PAYLOAD_PRECISION_EXCEEDED`, kind `query`, outcome `not-submitted`. The SDK checks against the scale in your generated client. Nothing is rounded for you, because rounding someone's money silently is not a recovery. Decide the rounding rule in your code, apply it, and write again.

<!-- snippet: examples/platform/exact-numerics.ts#precision-failure -->
```ts
export async function createWithTooManyDecimals(client: Client): Promise<'created' | 'too-precise' | 'invalid-text'> {
  try {
    await client.entity(Account).create({ newExternalref: 'SYN-102', creditlimit: money('10.5001') });
    return 'created';
  } catch (error) {
    // Checked against the generated scale before anything is sent: kind "query", outcome "not-submitted".
    if (isDataverseError(error) && error.details.code === 'PAYLOAD_PRECISION_EXCEEDED') return 'too-precise';
    throw error;
  }
}
export function parseUserInput(text: string): DecimalString | undefined {
  try {
    return decimal(text);
  } catch (error) {
    // The helpers are synchronous and throw TypeError for malformed text. They are not DataverseErrors: a bad literal is a programming or input error.
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}
```

If the schema changes after you generate the client (for example, an administrator raises the column's precision), regenerate; see [schema drift](schema-drift.md) and [codegen](codegen.md).

## Bounds and scale come from the metadata

The generated descriptor carries what the metadata established, and the write path enforces exactly that and nothing more:

- **Bounds.** A column's `MinValue` and `MaxValue` become `min` and `max` on its descriptor, as numbers for whole-number and floating-point columns and as exact text for Int64, decimal and money columns, so no digit is lost. They are compared exactly. A value outside them fails with `PAYLOAD_VALUE_INVALID` before sending. A bound equal to the type's own range (a 32-bit integer, an Int64) is not repeated, and a column with no stated bound has none locally: Dataverse decides.
- **Scale of money.** A money column's `PrecisionSource` is kept as `attribute`, `organization` or `currency`. Only `attribute` fixes the number of decimal places locally. For the other two the scale depends on your organization's pricing precision or the record's currency, so the SDK does not check it and does not invent one; Dataverse rounds or rejects.
- **Status and state.** When the metadata gives the state each status belongs to, writing a status together with a state that does not match fails with `PAYLOAD_VALUE_INVALID`. A status written alone is not checked (Dataverse selects its state).

An absent fact means "not established", never "allowed" or "default". Regenerate after your table's metadata changes.

## Numeric precision on reads (JavaScript numbers)

Responses are parsed exactly, and every path that turns a JSON number into a JavaScript `number` follows one rule: an integer is returned exactly or refused with a typed error, never rounded.

- **Integers in a safe-integer column** (`Integer`, `BigInt`-free whole-number fields) are returned as `number` only when they are within -9007199254740991 to 9007199254740991. Outside that range the read fails with `MAPPING_FIELD_TYPE`. The message names the property and says to read the column as an `Int64 (bigint)` field, which returns the exact digits as `Int64String`.
- **Doubles** (`Float`, search `score`, search `storagesizeinmb`, SQL aggregates that produce a double) are approximate by type: each token becomes the nearest binary64 value, as `JSON.parse` does (`0.1` becomes the nearest double, and `9007199254740993` becomes `9007199254740992`). Only a non-finite token is refused, with `MAPPING_FIELD_TYPE`. For exact values, use a `decimal` field or an `Int64 (bigint)` field.
- **Search statistics** return `storageSizeInBytes` only as a safe integer; an unsafe byte count fails with `SEARCH_RESPONSE_INVALID`. The megabyte value follows the double rule above.
- **SQL `count`** and an integer-valued SQL aggregate must be exact safe integers. A fraction or an unsafe integer fails with `MAPPING_FIELD_TYPE`; it is never truncated to the nearest value. **View codes** (`querytype`, `statecode`) follow the same rule and fail with `VIEW_DEFINITION_INVALID`.
- **Raw operation parameters** that are JavaScript integers outside the safe range are refused before sending with `OPERATION_INPUT_INVALID`, naming `request.parameters.<name>`. Send the value as an Int64 string (`'9007199254740993'`) to transmit it exactly.
- **`client.raw`** returns the parsed body with JSON numbers as lossless number objects, so every digit is kept. Their `toString()` is the exact source text. Their `valueOf()` (used by `+value`, `value * 1` and comparisons with a number) returns the nearest double and loses digits. Use `toString()` and the exact-text helpers, and convert only at the edge where rounding is acceptable.

The guide's bigint and decimal rules above still apply: when a column is typed `Int64` or `decimal`, the SDK returns text, so no conversion decision arises.

## Things to know

The scale is per column, and Money columns can take their precision from the currency or from the organization, so a value that fit yesterday can fail after a settings change. See the Microsoft reference below. A value that fails `decimalToNumber` is not corrupt: the string is still exact. Keep the string and convert at the edge.

Filters accept the same text, so `f.gt('revenue', money('1000'))` compares exactly, not through a double. See [filters](filters.md).

## Platform references

- [MoneyAttributeMetadata.PrecisionSource](https://learn.microsoft.com/en-us/dotnet/api/microsoft.xrm.sdk.metadata.moneyattributemetadata.precisionsource?view=dataverse-sdk-latest) explains where a Money column's precision comes from.
- [Filter rows](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/filter-rows) lists the comparison operators the filters compile to.

## Related guides

[Writing data](writing-data.md) shows the create, update and upsert calls these values go into. [Reading data](reading-data.md) shows how selections give you typed rows. [Dates and time](dates-and-time.md) applies the same idea (a distinct type per meaning) to dates. [Troubleshooting](troubleshooting.md) lists the payload error codes.
