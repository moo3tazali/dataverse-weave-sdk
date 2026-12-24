import { fail } from '../errors.js';

/** The checks every section of the config shares: one error shape with the path of the offending value, and no credentials anywhere. */
export type Rec = Record<string, unknown>;
const CREDENTIAL_KEY = /(secret|password|passwd|credential|authorization|bearer|apikey|api_key|accesstoken|access_token|refreshtoken|privatekey|certificate)|^token$/i;

export const invalid = (at: string, reason: string) => fail('configuration', 'CODEGEN_CONFIG_INVALID', `Config is invalid at ${at}: ${reason}.`);
export const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

export function checkKeys(value: Rec, allowed: readonly string[], at: string): void {
  for (const key of Object.keys(value)) {
    if (CREDENTIAL_KEY.test(key)) throw fail('configuration', 'CODEGEN_CONFIG_CREDENTIALS', `Config field ${at}${key} looks like a credential. Codegen config never holds credentials; use connection.fromEnv or an auth provider module instead.`);
    if (!allowed.includes(key)) throw invalid(`${at}${key}`, 'unknown field');
  }
}

/** A list of distinct names, sorted by code unit. */
export function readNames(value: unknown, at: string, pattern: RegExp, expected: string): string[] {
  if (!Array.isArray(value)) throw invalid(at, `expected an array of ${expected}s`);
  for (const [index, name] of value.entries()) {
    if (typeof name !== 'string' || name.length > 512 || !pattern.test(name)) throw invalid(`${at}[${index}]`, `expected ${/^[aeiou]/i.test(expected) ? 'an' : 'a'} ${expected}`);
    if (value.indexOf(name) !== index) throw invalid(`${at}[${index}]`, `duplicate ${expected} ${name}`);
  }
  return (value as string[]).slice().sort();
}
