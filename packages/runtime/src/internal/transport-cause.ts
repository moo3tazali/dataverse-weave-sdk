export interface SafeFetchHead {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly finalUrl: string;
}

export interface FetchTransportFailure extends Error {
  readonly kind: 'transport-failure';
  readonly outcome: 'unknown';
  readonly phase: 'after-send' | 'body';
  readonly responseHead?: SafeFetchHead;
  readonly code: string;
}

function causeStore(): WeakMap<object, unknown> | undefined {
  try {
    const key = Symbol.for('dataverse-weave.transport-error-cause');
    const existing = Object.getOwnPropertyDescriptor(globalThis, key)?.value;
    if (existing instanceof WeakMap) return existing;
    const created = new WeakMap<object, unknown>();
    Object.defineProperty(globalThis, key, { value: created });
    return created;
  } catch {
    return undefined;
  }
}

export function attachTransportErrorCause<T extends object>(target: T, cause: unknown): T {
  try { causeStore()?.set(target, cause); } catch { /* Keep the safe error intact if storage is unavailable. */ }
  return target;
}

export function copyTransportErrorCause<T extends object>(target: T, source: unknown): T {
  try {
    if (typeof source !== 'object' || source === null) return target;
    const store = causeStore();
    if (store?.has(source)) store.set(target, store.get(source));
  } catch { /* Never fail error reconstruction. */ }
  return target;
}

function safeResponseHead(head: SafeFetchHead): SafeFetchHead {
  const allowed = new Set(['content-type', 'retry-after', 'req_id', 'x-ms-service-request-id']);
  const headers = Object.fromEntries(Object.entries(head.headers).filter(([name]) => allowed.has(name)).map(([name, value]) => [name, value.slice(0, 256)]));
  return Object.freeze({ status: head.status, finalUrl: head.finalUrl, headers: Object.freeze(headers) });
}

export function fetchTransportFailure(cause: unknown, head?: SafeFetchHead): FetchTransportFailure {
  const code = head && cause instanceof RangeError ? 'RESPONSE_LIMIT_EXCEEDED' : 'TRANSPORT_FAILURE';
  const phase: 'after-send' | 'body' = head ? 'body' : 'after-send';
  return attachTransportErrorCause(
    Object.assign(new Error('Transport request failed.'), {
      kind: 'transport-failure' as const,
      outcome: 'unknown' as const,
      phase,
      ...(head ? { responseHead: safeResponseHead(head) } : {}),
      code,
    }),
    cause,
  );
}
