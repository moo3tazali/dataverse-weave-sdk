// #region imports
import { getDuplicateKind, getServerErrorDetails, getTransportErrorCause, isDataverseError, requireEtag, type ErrorKind, type Guid } from 'dataverse-weave';
import { createBatch, getBatchReport } from 'dataverse-weave/batch';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region error-classify
export type NextStep = 'fix-the-call' | 'check-credentials' | 'ask-for-access' | 'reload-and-merge' | 'wait-then-try-again' | 'check-the-schema' | 'reconcile-first' | 'stop' | 'rethrow';
export function nextStep(error: unknown): NextStep {
  if (!isDataverseError(error)) return 'rethrow';
  const { kind, outcome, status } = error.details;
  // A write that may have committed is never decided by its kind alone.
  if (outcome === 'unknown') return 'reconcile-first';
  switch (kind) {
    case 'configuration':
    case 'query':
      return 'fix-the-call';
    case 'auth':
      return 'check-credentials';
    case 'concurrency':
      return 'reload-and-merge';
    case 'throttled':
    case 'transport':
      return 'wait-then-try-again';
    case 'http':
      // An HTTP rejection keeps its status: 401 is a rejected token, 403 a missing privilege, 5xx a server fault.
      if (status === 401) return 'check-credentials';
      if (status === 403) return 'ask-for-access';
      return status !== undefined && status >= 500 ? 'wait-then-try-again' : 'fix-the-call';
    case 'mapping':
      return 'check-the-schema';
    case 'cancelled':
      return 'stop';
    case 'batch':
      return 'reconcile-first';
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}
// #endregion error-classify

// #region kinds-are-closed
export function kindsAreClosed(kind: ErrorKind): boolean {
  // @ts-expect-error 'protocol' is not an ErrorKind; the ten kinds are a closed union, so a typo cannot silently never match.
  return kind === 'protocol';
}
// #endregion kinds-are-closed

// #region update-conflict
export async function renameAccount(client: Client, id: Guid<'account'>, name: string): Promise<'updated' | 'changed-by-someone-else' | 'missing'> {
  const accounts = client.entity(Account);
  const row = await accounts.get(id, (q) => q.select('name'));
  if (row === null) return 'missing';
  try {
    await accounts.update(id, { name }, { ifMatch: requireEtag(row) });
    return 'updated';
  } catch (error) {
    // 412: the row changed after it was read. Reload and merge; sending the same ETag again can only fail again.
    if (isDataverseError(error, 'concurrency')) return 'changed-by-someone-else';
    throw error;
  }
}
// #endregion update-conflict

// #region duplicate-kind
export async function createAccountOnce(client: Client, accountId: Guid<'account'>, reference: string): Promise<'created' | 'id-taken' | 'reference-taken'> {
  try {
    await client.entity(Account).create({ newExternalref: reference, name: 'Example Account' }, { id: accountId });
    return 'created';
  } catch (error) {
    const duplicate = getDuplicateKind(error); // undefined for a stale ETag and for every other error
    // Only an authoritative refusal: with an unknown outcome, an earlier attempt of this same call may have created the record.
    if (duplicate === undefined || !isDataverseError(error) || error.details.outcome !== 'failed') throw error;
    return duplicate === 'record' ? 'id-taken' : 'reference-taken';
  }
}
// #endregion duplicate-kind

// #region unknown-outcome
export async function createOnce(client: Client, reference: string): Promise<'created' | 'created-by-an-earlier-attempt' | 'not-created'> {
  const accounts = client.entity(Account);
  try {
    await accounts.create({ newExternalref: reference, name: 'Example Account' });
    return 'created';
  } catch (error) {
    if (!isDataverseError(error) || error.details.outcome !== 'unknown') throw error;
    // The request left this process and no authoritative answer came back, so the row may exist.
    // Look it up by its alternate key before deciding anything; do not simply call create again.
    const key = accounts.byKey(Account.Keys.new_externalref_key, { newExternalref: reference });
    const existing = await accounts.get(key, (q) => q.select('name'));
    return existing === null ? 'not-created' : 'created-by-an-earlier-attempt';
  }
}
// #endregion unknown-outcome

// #region mapping-drift
export async function accountNames(client: Client): Promise<readonly string[]> {
  try {
    const page = await client.entity(Account).query((q) => q.select('name').pageSize(50));
    // A selected nullable column that came back as null is null; a column that did not come back at all is an error below.
    return page.items.map((row) => row.name ?? '(no name)');
  } catch (error) {
    if (isDataverseError(error, 'mapping')) {
      // The server answered successfully (outcome "succeeded"), but the body no longer matches the generated schema.
      // details.code says what drifted (MAPPING_FIELD_MISSING, MAPPING_LOOKUP_TARGET_DRIFT, ...) and details.fieldPath where.
      throw new Error(`Regenerate or review the schema: ${error.details.code} at ${error.details.fieldPath?.join('.') ?? 'the row'}`);
    }
    throw error;
  }
}
// #endregion mapping-drift

// #region batch-evidence
export async function renameInBatch(client: Client, id: Guid<'account'>): Promise<string> {
  try {
    const report = await createBatch(client).atomic((tx) => {
      tx.update(Account, id, { name: 'Revised' });
    });
    // Operation-level failures are reported, not thrown: look at every operation, not only at "did it throw".
    return report.outcome;
  } catch (error) {
    // Envelope-level failures are thrown, and the best evidence rides on the error.
    const report = getBatchReport(error);
    return report === undefined ? 'not-a-batch-error' : `${report.outcome}: ${report.operations.map((operation) => operation.outcome).join(', ')}`;
  }
}
// #endregion batch-evidence

// #region safe-logging
export function describeError(error: unknown): string {
  if (!isDataverseError(error)) return 'unexpected error';
  // details is a closed set of safe fields: no token, URL, request body, record value or server message.
  const { kind, code, outcome, status, requestIds, retryAfterMs } = error.details;
  return JSON.stringify({ kind, code, outcome, status, requestIds, retryAfterMs });
}
// #endregion safe-logging

// #region server-evidence
export function inspectBusinessRejection(error: unknown): string | undefined {
  if (!isDataverseError(error) || error.details.outcome !== 'failed') return undefined;
  const server = getServerErrorDetails(error);
  // Apply the application's disclosure policy before showing server?.message.
  return server?.message;
}
// #endregion server-evidence

// #region server-update
export async function updateWithEvidence(client: Client, id: Guid<'account'>, name: string): Promise<void> {
  try {
    await client.entity(Account).update(id, { name });
  } catch (error) {
    if (isDataverseError(error)) {
      const server = getServerErrorDetails(error);
      // The application decides whether server?.message may be disclosed.
      void server;
    }
    throw error;
  }
}
// #endregion server-update

// #region transport-cause
export async function inspectTransportFailure(client: Client, id: Guid<'account'>): Promise<unknown> {
  try {
    await client.entity(Account).get(id, (q) => q.select('name'));
    return undefined;
  } catch (error) {
    if (isDataverseError(error)) {
      // Explicit opt-in diagnostic access; treat the returned value as untrusted and potentially sensitive.
      const cause = getTransportErrorCause(error);
      return cause;
    }
    throw error;
  }
}
// #endregion transport-cause
