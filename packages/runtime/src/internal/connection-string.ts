// Connection-string grammar (DW-AUTH-001). Internal: used only by node.ts fromConnectionString and by the runtime probes. Not part of any package entry.
import { DataverseError as WeaveError } from '../index.js';

/** Placeholder-only shape of a connection string; never holds a real value. */
export const CONNECTION_STRING_EXAMPLE = 'Url=https://<org>.crm.dynamics.com;AuthType=ClientSecret;TenantId=<tenant-guid>;ClientId=<client-guid>;ClientSecret=<client-secret>';

export interface ConnectionStringValues {
  /** Organization origin, normalized: https, no path, query, fragment or credentials. */
  readonly url: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

type Canonical = 'url' | 'authType' | 'tenantId' | 'clientId' | 'clientSecret';
const KEY_NAMES: ReadonlyMap<string, Canonical> = new Map<string, Canonical>([
  ['url', 'url'], ['serviceuri', 'url'], ['authtype', 'authType'], ['tenantid', 'tenantId'],
  ['clientid', 'clientId'], ['appid', 'clientId'], ['clientsecret', 'clientSecret'], ['secret', 'clientSecret'],
]);
const DISPLAY: Readonly<Record<Canonical, string>> = { url: 'Url', authType: 'AuthType', tenantId: 'TenantId', clientId: 'ClientId', clientSecret: 'ClientSecret' };
const REQUIRED: readonly Canonical[] = ['url', 'authType', 'tenantId', 'clientId', 'clientSecret'];
const ACCEPTED_KEYS = REQUIRED.map((key) => DISPLAY[key]).join(', ');
const CONNECTION_GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** Keys whose values are masked in any diagnostic. */
const SECRET_KEY = /secret|password|pwd|token|key/i;
const MASK = '***';

/** One `;`-separated segment. `problem` names a structural fault and never carries a value. */
export interface Segment {
  readonly start: number;
  readonly end: number;
  readonly key?: string;
  readonly value?: string;
  /** Where the value (or, for a segment without `=`, the whole segment) begins. */
  readonly valueStart?: number;
  readonly problem?: string;
}

const isBlank = (text: string) => text.trim() === '';

function readSegment(text: string, start: number): Segment {
  const next = text.indexOf(';', start);
  const stop = next === -1 ? text.length : next;
  const equals = text.indexOf('=', start);
  if (equals === -1 || equals >= stop) {
    return isBlank(text.slice(start, stop)) ? { start, end: stop } : { start, end: stop, valueStart: start, problem: 'a segment has no Key=Value pair' };
  }
  const key = text.slice(start, equals).trim();
  const valueStart = equals + 1;
  if (key === '') return { start, end: stop, valueStart, problem: 'a segment has an empty key' };
  let at = valueStart;
  while (at < text.length && /\s/.test(text[at] as string)) at += 1;
  const quote = text[at];
  if (quote !== '"' && quote !== "'") return { start, end: stop, key, valueStart, value: text.slice(valueStart, stop).trim() };
  let value = '';
  let cursor = at + 1;
  while (cursor < text.length && !(text[cursor] === quote && text[cursor + 1] !== quote)) {
    if (text[cursor] === quote) { value += quote; cursor += 2; } else { value += text[cursor]; cursor += 1; }
  }
  if (cursor >= text.length) return { start, end: text.length, key, valueStart, value, problem: 'a quoted value is not terminated' };
  const after = cursor + 1;
  const close = text.indexOf(';', after);
  const end = close === -1 ? text.length : close;
  if (!isBlank(text.slice(after, end))) return { start, end, key, valueStart, value, problem: 'text follows a quoted value' };
  return { start, end, key, valueStart, value };
}

/** Splits the text into segments without failing: the parser reports problems, and redaction masks them. */
export function scanConnectionString(text: string): readonly Segment[] {
  const segments: Segment[] = [];
  let start = 0;
  for (;;) {
    const segment = readSegment(text, start);
    segments.push(segment);
    if (segment.end >= text.length) return segments;
    start = segment.end + 1;
  }
}

/** Every grammar failure is a configuration error that names the field and never a value. `variable` is set only when the caller read the text from a named environment variable. */
const invalid = (variable: string | undefined, reason: string) => new WeaveError(
  `Connection string${variable === undefined ? '' : ` in ${variable}`} is invalid: ${reason}. Expected ${CONNECTION_STRING_EXAMPLE}`,
  { kind: 'configuration', code: 'CONFIG_INVALID', outcome: 'not-submitted' },
);

/** Normalizes Url to its https origin; returns undefined for anything that is not an origin-only https URL. */
function originOf(value: string): string | undefined {
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  // An empty user name or password (`https://@host`, `https://:@host`) parses as no credentials, so any `@` or encoded `@` is rejected here.
  if (value.includes('@') || /%40/i.test(value)) return undefined;
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined;
  if (url.search !== '' || url.hash !== '' || value.includes('?') || value.includes('#')) return undefined;
  if (url.pathname !== '/') return undefined;
  return url.origin;
}

/**
 * Parses a `Key=Value;...` connection string. Errors name the key, the problem and, when given, the variable, never a value.
 * `variable` is the environment-variable name the text came from; omit it when the caller holds the text directly.
 * @throws `DataverseError` of kind `configuration` with code `CONFIG_INVALID` (outcome `not-submitted`).
 */
export function parseConnectionString(text: string, variable?: string): ConnectionStringValues {
  const found = new Map<Canonical, string>();
  for (const segment of scanConnectionString(text)) {
    if (segment.problem !== undefined) throw invalid(variable, segment.problem);
    if (segment.key === undefined) continue;
    const canonical = KEY_NAMES.get(segment.key.toLowerCase());
    // An unknown key is never named: a secret containing an unquoted `;` puts part of the secret into a segment that looks like a key.
    if (canonical === undefined) throw invalid(variable, `an unknown key; the accepted keys are ${ACCEPTED_KEYS}`);
    if (found.has(canonical)) throw invalid(variable, `duplicate key ${DISPLAY[canonical]}`);
    if ((segment.value ?? '').trim() === '') throw invalid(variable, `key ${DISPLAY[canonical]} has an empty value`);
    found.set(canonical, segment.value ?? '');
  }
  for (const key of REQUIRED) if (!found.has(key)) throw invalid(variable, `missing required key ${DISPLAY[key]}`);
  const authType = found.get('authType') as string;
  if (authType.toLowerCase() !== 'clientsecret') throw invalid(variable, 'unsupported AuthType; the only supported value is ClientSecret. Other credentials are not read from a connection string');
  const url = originOf(found.get('url') as string);
  if (url === undefined) throw invalid(variable, 'Url must be an absolute https URL with an origin only (no path other than /, query, fragment or user information)');
  const tenantId = found.get('tenantId') as string;
  const clientId = found.get('clientId') as string;
  if (!CONNECTION_GUID.test(tenantId)) throw invalid(variable, 'TenantId must be a GUID');
  if (!CONNECTION_GUID.test(clientId)) throw invalid(variable, 'ClientId must be a GUID');
  return { url, tenantId, clientId, clientSecret: found.get('clientSecret') as string };
}

/**
 * Masks the value of every secret-bearing key, and any segment with a structural problem, so the text can be shown
 * in a diagnostic. Keys and separators are kept; masked values become `***`.
 */
export function redactConnectionString(text: string): string {
  let out = '';
  let at = 0;
  for (const segment of scanConnectionString(text)) {
    const redact = segment.problem !== undefined || (segment.key !== undefined && SECRET_KEY.test(segment.key));
    if (!redact || segment.valueStart === undefined || segment.valueStart < at) continue;
    out += `${text.slice(at, segment.valueStart)}${MASK}`;
    at = segment.end;
  }
  return out + text.slice(at);
}

