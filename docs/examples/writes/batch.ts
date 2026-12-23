// #region imports
import { ref, requireEtag, type DataverseClient, type Guid } from 'dataverse-weave';
import { bulkOperations, createBatch, getBatchReport, type BatchReport } from 'dataverse-weave/batch';
import { Account, Contact, type Schema } from '../../dataverse.generated/index.js';
// #endregion imports

// #region atomic-staged
export async function createAccountWithContact(client: DataverseClient<Schema>) {
  const report = await createBatch(client).atomic((tx) => {
    const account = tx.create(Account, { newExternalref: 'SYN-010', name: 'Example Account' });
    // tx.ref(account) points at the account created earlier in this same changeset.
    tx.create(Contact, { lastname: 'Example', parentcustomerid: tx.ref(account) });
  });
  return report;
}
// #endregion atomic-staged

// #region atomic-staged-update
export async function createAndUpdateInChangeset(client: DataverseClient<Schema>) {
  const report = await createBatch(client).atomic((tx) => {
    const account = tx.create(Account, { newExternalref: 'SYN-013', name: 'Example Initial' });
    // Target the newly created record in the same changeset via Content-ID (PATCH $1 with If-Match: *).
    tx.update(Account, tx.ref(account), { name: 'Example Finalized' });
  });
  return report;
}
// #endregion atomic-staged-update

// #region atomic-staged-relationship
export async function createAccountWithLinkedContact(client: DataverseClient<Schema>) {
  const report = await createBatch(client).atomic((tx) => {
    const account = tx.create(Account, { newExternalref: 'SYN-030', name: 'Example Parent' });
    const contact = tx.create(Contact, { lastname: 'Example', emailaddress1: 'example@example.test' });
    // Both endpoints are staged: the link is POST $1/contact_customer_accounts/$ref with @odata.id $2.
    tx.associate(tx.ref(account), Account.Relationships.contact_customer_accounts, tx.ref(contact));
  });
  return report;
}
// #endregion atomic-staged-relationship

// #region read-report
export function createdIds(report: BatchReport) {
  const ids: Guid<string>[] = [];
  for (const operation of report.operations) {
    if (operation.outcome !== 'succeeded') continue;
    if (operation.resultStatus === 'unavailable') continue; // it committed, but no receipt could be mapped
    if ('receipt' in operation && operation.receipt.kind === 'created') ids.push(operation.receipt.id);
  }
  return ids;
}
// #endregion read-report

// #region atomic-mixed
export async function reviseAndLink(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId, (q) => q.select('name'));
  if (row === null) return undefined;
  return createBatch(client).atomic((tx) => {
    tx.update(Account, accountId, { name: 'Revised' }, { ifMatch: requireEtag(row) });
    tx.associate(ref(Account, accountId), Account.Relationships.contact_customer_accounts, ref(Contact, contactId));
    tx.create(Contact, { lastname: 'Example', emailaddress1: 'example@example.test' }, { duplicateDetection: 'prevent' });
  });
}
// #endregion atomic-mixed

// #region plan-execute
export async function readThenWrite(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const batch = createBatch(client);
  const plan = batch.plan((p) => {
    p.get(Account, accountId, (q) => q.select('name')); // reads are top level only
    p.update(Account, accountId, { description: 'Touched by a plan' }); // an independent request
    p.changeset((tx) => {
      // an explicit all-or-nothing section inside the plan
      const first = tx.create(Account, { newExternalref: 'SYN-011', name: 'Example A' });
      tx.update(Account, tx.ref(first), { name: 'Example A Updated' });
      tx.create(Account, { newExternalref: 'SYN-012', name: 'Example B' });
    });
  });
  return batch.execute(plan, { continueOnError: true });
}
// #endregion plan-execute

// #region batch-recovery
export async function createPairWithRecovery(client: DataverseClient<Schema>) {
  const batch = createBatch(client);
  try {
    const report = await batch.atomic((tx) => {
      const account = tx.create(Account, { newExternalref: 'SYN-020', name: 'Example Account' });
      tx.create(Contact, { lastname: 'Example', parentcustomerid: tx.ref(account) });
    });
    if (report.outcome === 'success') return { state: 'committed' as const, ids: createdIds(report) };
    // known-failure: Dataverse answered and the changeset was rolled back as a whole.
    const failed = report.operations.filter((operation) => operation.outcome === 'failed');
    return { state: 'rolled-back' as const, failed: failed.map((operation) => operation.operationId) };
  } catch (error) {
    // Thrown when the answer cannot be trusted: lost response, malformed or uncorrelated multipart reply.
    const evidence = getBatchReport(error);
    if (evidence !== undefined && evidence.outcome === 'unknown') {
      // Do not rerun the changeset. Reconcile with the business keys you chose for these records.
      const unknown = evidence.operations.filter((operation) => operation.outcome === 'unknown');
      return { state: 'unknown' as const, unknown: unknown.map((operation) => operation.operationId) };
    }
    throw error; // no evidence at all: configuration or preflight failures are raised before anything is sent
  }
}
// #endregion batch-recovery

// #region batch-caller
export function batchAsUser(client: DataverseClient<Schema>, systemUserId: Guid<'systemuser'>) {
  // Every embedded request of this batch carries the caller; the outer request carries authentication only.
  return createBatch(client.withCaller({ systemUserId }));
}
// #endregion batch-caller

// #region bulk
type BulkClient = DataverseClient<Schema, readonly [typeof bulkOperations]>;

export async function bulkWrites(client: BulkClient, accountId: Guid<'account'>) {
  const accounts = client.entity(Account);
  // Atomic (the default): one changeset, so every operation commits or none does. At most 1000 operations per call.
  const created = await accounts.createMany([{ newExternalref: 'SYN-020', name: 'Example Bulk' }]);
  // Best effort: chunks of non-changeset requests. The call must acknowledge that the chunks are not atomic together.
  const updated = await accounts.updateMany([{ id: accountId, patch: { name: 'Revised' } }], {
    mode: 'bestEffort',
    acknowledge: 'chunks-are-not-atomic',
    chunkSize: 50,
  });
  return { created, updated };
}
// #endregion bulk

// #region bulk-delete-where
export function deleteTemporaryAccounts(client: BulkClient) {
  // The filter is read first, then each matched record is deleted under its own ETag. No deleteAll exists.
  return client.entity(Account).deleteWhere((f) => f.eq('name', 'Example Temporary'), {
    acknowledge: 'non-atomic-discovery',
    maxRecords: 100,
  });
}
// #endregion bulk-delete-where

// #region bulk-delete-where-best-effort
export function deleteTemporaryAccountsBestEffort(client: BulkClient) {
  // Best effort also states that the discovered deletes are sent in chunks that are not atomic together.
  return client.entity(Account).deleteWhere((f) => f.eq('name', 'Example Temporary'), {
    mode: 'bestEffort',
    acknowledge: 'non-atomic-discovery',
    acknowledgeChunks: 'chunks-are-not-atomic',
    maxRecords: 100,
    chunkSize: 50,
  });
}
// #endregion bulk-delete-where-best-effort
