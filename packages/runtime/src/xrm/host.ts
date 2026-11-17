/**
 * The only place that touches host members dynamically. A conditional host capability (side panes, Device, event arguments, Utility
 * helpers) can be absent at runtime although the TypeScript declaration exists, so every call checks presence first and a missing
 * member is the stable HOST_CAPABILITY_UNAVAILABLE error instead of a raw TypeError. Host exceptions and rejections are normalized
 * to HOST_OPERATION_FAILED without exposing the native error.
 */
import { isDataverseError } from '../index.js';
import { hostOutcome, xrmError, capabilityUnavailable, invalidResult, invalidArgument } from './errors.js';

/** Removes a handler that the SDK registered on the host. It removes that exact handler once; calling it again does nothing. */
export type Disposer = () => void;
/** Options accepted by SDK methods that wait for an asynchronous host call (navigation, app, utility and device calls, side panes). */
export interface HostExecutionOptions {
  /**
   * Cancels the wait. Anything other than `undefined` or an AbortSignal-shaped object (a boolean `aborted` plus `addEventListener` and
   * `removeEventListener`; a signal from another realm qualifies) fails with `XRM_ARGUMENT_INVALID` before the host is called. An already aborted
   * signal never reaches the host and fails with `REQUEST_ABORTED` and outcome `not-submitted`. A signal that fires after the host call started,
   * including one that fires while the call is still running synchronously, fails with `REQUEST_ABORTED` and outcome `unknown`: the host operation
   * is not undone and may have completed.
   */
  readonly signal?: AbortSignal;
}

export const isObject = (value: unknown): value is object => (typeof value === 'object' && value !== null) || typeof value === 'function';

/** A nested host namespace or object (for example `Xrm.Navigation`); absent is a capability error. */
export function part(owner: unknown, name: string): object {
  let value: unknown;
  try { value = isObject(owner) ? Reflect.get(owner, name) : undefined; } catch { throw capabilityUnavailable(name); }
  if (!isObject(value)) throw capabilityUnavailable(name);
  return value;
}

export function has(owner: unknown, name: string): boolean {
  try { return isObject(owner) && typeof Reflect.get(owner, name) === 'function'; } catch { throw capabilityUnavailable(name); }
}

/** One synchronous host call. The host decides what the return value means; callers validate it when the SDK gives it a typed meaning. */
export function call<Result = unknown>(owner: unknown, name: string, ...args: readonly unknown[]): Result {
  let target: unknown;
  try { target = isObject(owner) ? Reflect.get(owner, name) : undefined; }
  catch { throw capabilityUnavailable(name); }
  if (typeof target !== 'function') throw capabilityUnavailable(name);
  try { return Reflect.apply(target, owner, args) as Result; }
  catch { throw xrmError('HOST_OPERATION_FAILED', name, undefined, hostOutcome(name)); }
}

/**
 * A host result member read, guarded: the owner may be missing, a primitive, or an object whose accessor throws. Any of those is the stable
 * HOST_RESULT_INVALID error and never a raw TypeError or a host exception.
 */
export function read(owner: unknown, name: string, operation: string): unknown {
  if (!isObject(owner)) throw invalidResult(operation);
  try { return Reflect.get(owner, name); }
  catch { throw invalidResult(operation); }
}

/**
 * Validates the `signal` a caller supplied. Only `undefined` or an AbortSignal-shaped object is accepted: a boolean `aborted` plus
 * `addEventListener` and `removeEventListener` functions. The check is structural on purpose, so a genuine signal created in another realm
 * (an iframe or parent window) passes where `instanceof AbortSignal` would not. Anything else is rejected before the host is called.
 */
export function checkSignal(value: unknown, operation: string): AbortSignal | undefined {
  if (value === undefined) return undefined;
  try {
    if (isObject(value) && typeof Reflect.get(value, 'aborted') === 'boolean' && typeof Reflect.get(value, 'addEventListener') === 'function' && typeof Reflect.get(value, 'removeEventListener') === 'function') return value as AbortSignal;
  } catch { /* an accessor that throws is a malformed signal */ }
  throw invalidArgument(operation);
}

/** A guarded host member write: a host that refuses the write (read-only member, throwing setter) is HOST_OPERATION_FAILED, never a silent no-op or a raw exception. */
export function write(owner: unknown, name: string, value: unknown, operation: string): void {
  if (!isObject(owner)) throw capabilityUnavailable(operation);
  let accepted = false;
  try { accepted = isObject(owner) && Reflect.set(owner, name, value); } catch { /* reported below */ }
  if (!accepted) throw xrmError('HOST_OPERATION_FAILED', operation, undefined, 'unknown');
}

const isAborted = (signal: AbortSignal): boolean => { try { return signal.aborted === true; } catch { return false; } };
const ignore = (): void => undefined;

/**
 * One asynchronous host call. A signal that is already aborted never reaches the host. Abort handling is registered before the host is invoked,
 * so an abort raised while the host call is still running synchronously is seen at once; either way a signal that fires after the call started
 * rejects with a cancelled error whose outcome stays `unknown`, because aborting the wait does not undo what the host may already have done.
 */
export function callAsync<Result = unknown>(signal: AbortSignal | undefined, owner: unknown, name: string, ...args: readonly unknown[]): Promise<Result> {
  return settle<Result>(signal, name, () => call<PromiseLike<Result> | Result>(owner, name, ...args));
}

/**
 * A host call whose result arrives through a callback passed as its last argument (process `moveNext(callback)` and its siblings). The callback
 * resolves the wait with the value the host delivers; the caller validates that value.
 */
export function callbackAsync<Result = unknown>(signal: AbortSignal | undefined, owner: unknown, name: string, ...args: readonly unknown[]): Promise<Result> {
  let deliver: (value: Result) => void = ignore;
  const delivered = new Promise<Result>((resolve) => { deliver = resolve; });
  return settle<Result>(signal, name, () => { call(owner, name, ...args, (value: Result) => deliver(value)); return delivered; });
}

async function settle<Result>(signal: AbortSignal | undefined, name: string, invoke: () => PromiseLike<Result> | Result): Promise<Result> {
  if (signal !== undefined && isAborted(signal)) throw xrmError('REQUEST_ABORTED', name);
  let onAbort: (() => void) | undefined;
  let aborted: Promise<never> | undefined;
  if (signal !== undefined) {
    aborted = new Promise<never>((_, reject) => { onAbort = () => reject(xrmError('REQUEST_ABORTED', name, undefined, 'unknown')); });
    aborted.catch(ignore);
    try { signal.addEventListener('abort', onAbort!, { once: true }); }
    catch { throw invalidArgument(name); }
  }
  try {
    const returned = invoke();
    /* The call has been made. A result whose `then` cannot even be read is a malformed result of an operation that may have run: unknown, not failed. */
    try { if (isObject(returned)) void Reflect.get(returned, 'then'); }
    catch { throw invalidResult(name); }
    const pending = Promise.resolve(returned).catch(() => { throw xrmError('HOST_OPERATION_FAILED', name, undefined, hostOutcome(name)); });
    if (aborted === undefined) return await pending;
    if (isAborted(signal!)) { pending.catch(ignore); throw xrmError('REQUEST_ABORTED', name, undefined, 'unknown'); }
    return await Promise.race([pending, aborted]);
  }
  catch (error) { throw isDataverseError(error) ? error : xrmError('HOST_OPERATION_FAILED', name, undefined, hostOutcome(name)); }
  finally { if (onAbort) try { signal!.removeEventListener('abort', onAbort); } catch { /* the listener is gone with the signal */ } }
}

/** An exact-reference disposer: removal runs once, later calls are no-ops. */
export function disposer(remove: () => void): Disposer {
  let active = true;
  return () => { if (active) { active = false; remove(); } };
}

/** Registers a handler through a host add method; the disposer removes that exact handler once. A non-function handler is XRM_ARGUMENT_INVALID. */
export function registration(operation: string, owner: () => unknown, add: string, remove: string): (handler: unknown) => Disposer {
  return (handler) => {
    if (typeof handler !== 'function') throw invalidArgument(operation);
    const target = owner();
    call(target, add, handler);
    return disposer(() => { call(target, remove, handler); });
  };
}

export function applied(value: unknown, operation: string): boolean {
  if (typeof value !== 'boolean') throw invalidResult(operation);
  return value;
}
