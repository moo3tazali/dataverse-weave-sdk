// #region imports
import { decimal, decimalCompare, decimalText, decimalToNumber, int64, isDataverseError, money, type DecimalString, type Guid, type Int64String } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region read-exact-values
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
// #endregion read-exact-values

// #region write-money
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
// #endregion write-money

// #region compare-and-convert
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
// #endregion compare-and-convert

// #region int64-beyond-safe-integers
export function nextVersion(version: Int64String): Int64String {
  // 9007199254740993 is not representable as a JavaScript number, but BigInt keeps it exact.
  return int64((BigInt(version) + 1n).toString());
}
// #endregion int64-beyond-safe-integers

// #region numbers-are-rejected
export function numbersAreRejected(): void {
  // @ts-expect-error money() takes decimal text, never a number: 1250.25 is not exactly representable in binary.
  money(1250.25);
}
export function numberFieldRejected(client: Client) {
  // @ts-expect-error revenue is a Money column and accepts only money(...) / decimal(...) text.
  return client.entity(Account).create({ newExternalref: 'SYN-101', revenue: 1250.25 });
}
// #endregion numbers-are-rejected

// #region precision-failure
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
// #endregion precision-failure
