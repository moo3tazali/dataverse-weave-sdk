import { DataverseError, type ErrorFeature } from '../index.js';

/** Pre-dispatch validation failure of a typed read: kind `query`, outcome `not-submitted`. */
export function queryError(code: string, message: string, fieldPath?: readonly string[], feature: ErrorFeature = 'odata'): DataverseError {
  return new DataverseError(message, { kind: 'query', feature, code, outcome: 'not-submitted', ...(fieldPath ? { fieldPath } : {}) });
}

/** A successful response that could not be mapped truthfully: kind `mapping`, outcome `succeeded`. */
export function mappingError(code: string, message: string, status?: number, fieldPath?: readonly string[], feature: ErrorFeature = 'odata'): DataverseError {
  return new DataverseError(message, { kind: 'mapping', feature, code, outcome: 'succeeded', ...(status === undefined ? {} : { status }), ...(fieldPath ? { fieldPath } : {}) });
}

export const RESERVED_KEYS: ReadonlySet<string> = new Set(['id', '$meta', '__proto__', 'constructor', 'prototype']);
export const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
