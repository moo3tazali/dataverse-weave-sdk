/**
 * Exact decimal text helpers for numeric column bounds. Bounds are never held as JavaScript numbers (an Int64 or Decimal bound would lose digits): they are canonical decimal text,
 * compared digit by digit. Canonical form: optional `-`, no leading zeros, no trailing fractional zeros, no exponent, `-0` is `0`.
 */
const TOKEN = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const MAX_EXPONENT = 400;

/** Canonical decimal text of a JSON number token or decimal string, or `undefined` when it is not one (or its exponent is unreasonable). */
export function canonicalDecimal(token: string): string | undefined {
  const match = TOKEN.exec(token);
  if (match === null) return undefined;
  const exponent = match[4] === undefined ? 0 : Number(match[4]);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXPONENT) return undefined;
  let digits = `${match[2]}${match[3] ?? ''}`;
  let point = (match[2] as string).length + exponent;
  if (point < 0) { digits = `${'0'.repeat(-point)}${digits}`; point = 0; }
  else if (point > digits.length) digits = digits.padEnd(point, '0');
  const whole = digits.slice(0, point).replace(/^0+(?=\d)/, '') || '0';
  const fraction = digits.slice(point).replace(/0+$/, '');
  const negative = match[1] === '-' && (/[1-9]/.test(whole) || fraction !== '');
  return `${negative ? '-' : ''}${whole}${fraction === '' ? '' : `.${fraction}`}`;
}

/** Orders two canonical decimal texts: -1, 0 or 1. */
export function compareDecimal(left: string, right: string): -1 | 0 | 1 {
  const negative = (text: string): boolean => text.startsWith('-');
  if (negative(left) !== negative(right)) return negative(left) ? -1 : 1;
  const [leftWhole = '0', leftFraction = ''] = (negative(left) ? left.slice(1) : left).split('.');
  const [rightWhole = '0', rightFraction = ''] = (negative(right) ? right.slice(1) : right).split('.');
  const width = Math.max(leftWhole.length, rightWhole.length);
  const length = Math.max(leftFraction.length, rightFraction.length);
  const a = `${leftWhole.padStart(width, '0')}${leftFraction.padEnd(length, '0')}`;
  const b = `${rightWhole.padStart(width, '0')}${rightFraction.padEnd(length, '0')}`;
  const order = a < b ? -1 : a > b ? 1 : 0;
  return (order === 0 ? 0 : negative(left) ? -order : order) as -1 | 0 | 1;
}

export const INT32 = Object.freeze({ min: '-2147483648', max: '2147483647' });
export const INT64 = Object.freeze({ min: '-9223372036854775808', max: '9223372036854775807' });
