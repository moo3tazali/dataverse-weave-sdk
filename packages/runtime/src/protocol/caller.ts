import { DataverseError, type CallerIdentity, type EntraObjectId, type Guid } from '../index.js';

/** `batch` is the outer multipart request: it carries authentication only. Every embedded request receives the caller header itself (planning/39). */
export type CallerRouteProfile = 'raw' | 'web-api' | 'search' | 'batch';
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function validateCaller(caller: CallerIdentity): CallerIdentity {
  if (!caller || typeof caller !== 'object' || Array.isArray(caller)) throw invalidCallerError();
  if (Object.getPrototypeOf(caller) !== Object.prototype && Object.getPrototypeOf(caller) !== null) throw invalidCallerError();
  const keys = Reflect.ownKeys(caller);
  if (keys.length !== 1) throw invalidCallerError();
  if (keys[0] === 'entraObjectId' && typeof caller.entraObjectId === 'string' && GUID.test(caller.entraObjectId)) return Object.freeze({ entraObjectId: caller.entraObjectId as EntraObjectId });
  if (keys[0] === 'systemUserId' && typeof caller.systemUserId === 'string' && GUID.test(caller.systemUserId)) return Object.freeze({ systemUserId: caller.systemUserId as Guid<'systemuser'> });
  throw invalidCallerError();
}

export function callerHeaders(caller: CallerIdentity | undefined, profile: CallerRouteProfile): Readonly<Record<string, string>> {
  if (!caller || profile === 'batch') return Object.freeze({});
  if (profile === 'search') throw new DataverseError('Caller context is unsupported for this request profile.', { kind: 'configuration', code: 'CALLER_CONTEXT_UNSUPPORTED', outcome: 'not-submitted' });
  const identity = validateCaller(caller);
  if ('entraObjectId' in identity) return Object.freeze({ CallerObjectId: identity.entraObjectId });
  return Object.freeze({ MSCRMCallerID: identity.systemUserId });
}

function invalidCallerError(): DataverseError {
  return new DataverseError('Caller identity is invalid.', { kind: 'configuration', code: 'CALLER_IDENTITY_INVALID', outcome: 'not-submitted' });
}
