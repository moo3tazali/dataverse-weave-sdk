import type { Outcome, SafeResponseHead } from '../index.js';

export type MutationProbeEvent = 'before-send-abort' | 'after-send-loss' | 'success-head' | 'http-failure' | 'body-failure-after-success-head';
export function probeMutationOutcome(event: MutationProbeEvent): Outcome {
  if (event === 'before-send-abort') return 'not-submitted';
  if (event === 'after-send-loss') return 'unknown';
  if (event === 'success-head' || event === 'body-failure-after-success-head') return 'succeeded';
  return 'failed';
}

export function safeResponseHead(status: number, rawUrl: string, rawHeaders: Readonly<Record<string, string>>): SafeResponseHead {
  if (!Number.isInteger(status) || status < 100 || status > 599) throw new RangeError('Invalid HTTP response status');
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new TypeError('Invalid response-head URL');
  const safeHeaders: Record<string, string> = {};
  const allowedHeaders = new Set(['content-type', 'retry-after', 'req_id', 'x-ms-service-request-id']);
  for (const [name, value] of Object.entries(rawHeaders)) {
    const key = name.toLowerCase();
    if (!allowedHeaders.has(key) || /[\r\n]/.test(name) || /[\r\n]/.test(value)) continue;
    safeHeaders[key] = value.slice(0, 256);
  }
  return Object.freeze({ status, finalUrl: `${url.origin}${url.pathname}`, headers: Object.freeze(safeHeaders) });
}
