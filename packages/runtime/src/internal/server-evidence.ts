import type { ServerErrorDetails } from '../server-error.js';
import { copyTransportErrorCause } from './transport-cause.js';

export function attachServerError<T extends object>(target: T, evidence: ServerErrorDetails | undefined): T {
  if (evidence !== undefined) Object.defineProperty(target, Symbol.for('dataverse-weave.server-error-details'), { value: evidence, enumerable: false });
  return target;
}

export function copyServerError<T extends object>(target: T, source: unknown): T {
  try {
    if (typeof source !== 'object' || source === null) return target;
    copyTransportErrorCause(target, source);
    const marker = Object.getOwnPropertyDescriptor(source, Symbol.for('dataverse-weave.server-code-class'))?.value;
    if (marker === 1 || marker === 2 || marker === 3) Object.defineProperty(target, Symbol.for('dataverse-weave.server-code-class'), { value: marker });
    const evidence = Object.getOwnPropertyDescriptor(source, Symbol.for('dataverse-weave.server-error-details'));
    const payload: unknown = evidence?.value;
    if (evidence?.enumerable !== false || typeof payload !== 'object' || payload === null || !Object.isFrozen(payload)) return target;
    const prototype = Object.getPrototypeOf(payload);
    if (prototype !== Object.prototype && prototype !== null) return target;
    const keys = Reflect.ownKeys(payload);
    if (keys.some((key) => key !== 'code' && key !== 'message' && key !== 'subErrorCode')) return target;
    const descriptors = Object.getOwnPropertyDescriptors(payload);
    if (keys.some((key) => !('value' in descriptors[key as keyof typeof descriptors]!))) return target;
    const code: unknown = descriptors.code?.value;
    const message: unknown = descriptors.message?.value;
    const subErrorCode: unknown = descriptors.subErrorCode?.value;
    if ((code !== undefined && (typeof code !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(code))) ||
        (message !== undefined && (typeof message !== 'string' || message.length > 4096 || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(message))) ||
        (subErrorCode !== undefined && (typeof subErrorCode !== 'number' || !Number.isInteger(subErrorCode) || subErrorCode < -2147483648 || subErrorCode > 2147483647))) return target;
    return attachServerError(target, payload as ServerErrorDetails);
  } catch { return target; }
}

// Non-secret classification markers preserve existing control flow when a code matches the bearer token.
function knownCode(code: string | undefined): number {
  return code === '0x80040333' ? 1 : code === '0x80040217' ? 2 : code === '0x80060891' ? 3 : 0;
}
export function markSensitiveCode<T extends object>(target: T, code: string | undefined): T {
  const marker = knownCode(code);
  if (marker) Object.defineProperty(target, Symbol.for('dataverse-weave.server-code-class'), { value: marker });
  return target;
}
export function hasServerCode(error: object, code: string): boolean {
  try {
    const fields = error as { readonly details?: { readonly odataCode?: string }; readonly odataCode?: string };
    const marker = Object.getOwnPropertyDescriptor(error, Symbol.for('dataverse-weave.server-code-class'))?.value;
    return (fields.details?.odataCode ?? fields.odataCode) === code || (knownCode(code) !== 0 && marker === knownCode(code));
  } catch { return false; }
}
