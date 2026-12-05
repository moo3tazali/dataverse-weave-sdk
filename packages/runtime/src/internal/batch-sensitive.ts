import { parseExactJson } from './exact-json.js';
import type { ParsedItem } from '../batch/mime-reader.js';

export type SensitiveParts = ReadonlyMap<string, { readonly code: boolean; readonly message: boolean; readonly subErrorCode: boolean; readonly requestId: boolean }>;
export type SensitiveSpan = Uint32Array;

/** Record positions only: neither the token nor matching text leaves the request decoder. */
export function findSensitiveSpans(text: string, token: string): readonly SensitiveSpan[] {
  const spans: SensitiveSpan[] = [];
  let block = new Uint32Array(4096);
  let used = 0;
  const add = (start: number, kind: number): void => {
    if (used === block.length) { spans.push(block); block = new Uint32Array(4096); used = 0; }
    block[used++] = (start * 2 + kind) >>> 0;
  };
  let previous = -1;
  let slashes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"' && slashes % 2 === 0) {
      if (previous >= 0) {
        try { const value: unknown = JSON.parse(text.slice(previous, i + 1)); if (typeof value === 'string' && value.includes(token)) add(previous, 0); } catch { /* Not a JSON string. */ }
      }
      previous = i;
    }
    slashes = char === '\\' ? slashes + 1 : 0;
  }
  for (const match of text.matchAll(/^req_id:[ \t]*([^\r\n]*)/gim)) {
    const raw = match[1]!;
    const value = raw.replace(/[ \t]+$/, '');
    if (value.includes(token)) { const start = match.index! + match[0].length - raw.length; add(start, 1); }
  }
  if (used) spans.push(block.subarray(0, used));
  return spans;
}

export function sensitiveParts(text: string, spans: readonly SensitiveSpan[] | undefined, items: readonly ParsedItem[], maxBytes: number): SensitiveParts | undefined {
  if (!spans?.length) return undefined;
  const values = new Set<string>();
  for (const block of spans) for (const encoded of block) {
    const start = encoded >>> 1;
    const kind = encoded & 1;
    if (kind) {
      const end = text.indexOf('\n', start);
      values.add(text.slice(start, end < 0 ? undefined : end).replace(/[ \t\r]+$/, ''));
      continue;
    }
    let backslashes = 0;
    for (let i = start + 1; i < text.length; i += 1) {
      const char = text[i];
      if (char === '"' && backslashes % 2 === 0) {
        try { const value: unknown = JSON.parse(text.slice(start, i + 1)); if (typeof value === 'string') values.add(value); } catch { /* Ignore malformed candidates. */ }
        break;
      }
      backslashes = char === '\\' ? backslashes + 1 : 0;
    }
  }
  const findings = new Map<string, { code: boolean; message: boolean; subErrorCode: boolean; requestId: boolean }>();
  for (const item of items) for (const part of item.kind === 'part' ? [item.part] : item.parts) {
    try {
      const decoded = (part.bodyText ? parseExactJson(part.bodyText, { maxSourceBytes: maxBytes }) : {}) as { error?: Record<string, unknown>; 'odata.error'?: unknown };
      const error = decoded?.error;
      const contains = (field: unknown): boolean => typeof field === 'string' && values.has(field);
      const flags = { code: contains(error?.code ?? decoded?.['odata.error']), message: contains(error?.message), subErrorCode: contains(error?.['@Microsoft.PowerApps.CDS.ErrorDetails.SubErrorCode']), requestId: contains(part.headers.req_id) };
      const prior = findings.get(part.bodyText);
      if (flags.code || flags.message || flags.subErrorCode || flags.requestId) findings.set(part.bodyText, {
        code: flags.code || Boolean(prior?.code), message: flags.message || Boolean(prior?.message),
        subErrorCode: flags.subErrorCode || Boolean(prior?.subErrorCode), requestId: flags.requestId || Boolean(prior?.requestId),
      });
    } catch { /* The normal parser reports malformed evidence. */ }
  }
  return findings.size ? findings : undefined;
}
