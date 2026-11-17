import { DataverseError } from '../index.js';
import { queryError } from '../read/errors.js';

/** A pre-dispatch batch validation failure: kind `batch`, outcome `not-submitted` (nothing was sent). */
export function batchError(code: string, message: string): DataverseError {
  return new DataverseError(message, { kind: 'batch', feature: 'batch', code, outcome: 'not-submitted' });
}

/** Batch protocol rules are `batch` errors; entity, payload and address rules keep the `query` kind the ordinary mutations use. */
export function failure(code: string, message: string, path?: readonly string[]): never {
  throw code.startsWith('BATCH_') ? batchError(code, message) : queryError(code, message, path, 'batch');
}
