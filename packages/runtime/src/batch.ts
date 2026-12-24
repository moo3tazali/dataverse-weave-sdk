/**
 * `dataverse-weave/batch`: the opt-in multipart batch engine (planning/11, 36 section 10). It is isolated from the root client graph: the
 * root client has no `batch` member and never imports this module. A batch is bound to the one (possibly caller-bound) client it is
 * created from; every embedded request carries that client's caller header, the outer request carries authentication only.
 */
import type { CoreClient, DataverseClient } from './client-core.js';
import { DataverseError, isDataverseError } from './base.js';
import { CLIENT_CONTEXT } from './internal/context-key.js';
import type { ReadContext, WriteContext } from './internal/read-context.js';
import { guarded } from './write/execute.js';
import { batchError } from './batch/errors.js';
import { executePlan } from './batch/execute.js';
import { buildAtomic, buildPlan, planOf } from './batch/plan.js';
import type { BatchClient } from './batch/types.js';
import { createMany, deleteMany, deleteWhere, updateMany } from './bulk/engine.js';
import type { Capability } from './capability.js';

export { getBatchReport } from './batch/report.js';
export { createReadBatchExecutor } from './batch/read-executor.js';
export type {
  AtomicTransaction, BatchClient, BatchCreateOptions, BatchDeleteOptions, BatchExecutionOptions, BatchOutcome, BatchPlan, BatchReceipt, BatchReport,
  BatchUpdateOptions, ChangesetBuilder, CreateHandle, GroupOutcome, GroupResult, OperationHandle, OperationKind, OperationOutcome, OperationResult,
  PlanBuilder, PlanExecutionOptions, SafeOperationError, StagedRef,
} from './batch/types.js';
export type { Capability } from './capability.js';
export type { FilterBuilder } from './read/types.js';
export type { RelationshipDescriptor } from './schema/types.js';
export type { LongQueryExecutor } from './internal/long-query.js';
export type {
  AtomicBulkOptions, AtomicDeleteWhereOptions, BestEffortBulkOptions, BestEffortDeleteWhereOptions, BulkDelete, BulkDeleteOptions, BulkDeleteWhereReport,
  BulkExecutionOptions, BulkOperationOutcome, BulkOperationResult, BulkOptions, BulkReport, BulkUpdate, DeleteWhereOptions, EntityBulkWrites,
} from './bulk/types.js';

function contextOf(client: unknown): WriteContext {
  const context = typeof client === 'object' && client !== null ? (client as { readonly [CLIENT_CONTEXT]?: WriteContext })[CLIENT_CONTEXT] : undefined;
  if (context === undefined || typeof context.sendOuter !== 'function') throw new DataverseError('createBatch requires a Dataverse Weave client.', { kind: 'configuration', feature: 'batch', code: 'BATCH_CLIENT_INVALID', outcome: 'not-submitted' });
  return context;
}

/**
 * Binds a batch builder to `client`. A batch is opt-in: the root client has no `batch` member and never loads this engine. Every embedded request carries the client's caller header (including a `client.withCaller(...)` client); the outer request carries authentication only.
 * `atomic(build)` stages one all-or-nothing changeset and runs it, `plan(build)` composes ordered requests, reads and changesets without running anything, and `execute(plan)` runs a plan. A batch is sent once and never retried. Operation-level failures are reported, not thrown: inspect every operation of the returned report, and use `getBatchReport(error)` when the envelope itself fails.
 *
 * @example
 * ```ts
 * const report = await createBatch(client).atomic((tx) => {
 *   const account = tx.create(Account, { new_externalref: 'SYN-010', name: 'Example Account' });
 *   tx.create(Contact, { lastname: 'Example', parentcustomerid: tx.ref(account) });
 * });
 * if (report.outcome !== 'success') {
 *   for (const operation of report.operations) {
 *     if (operation.outcome !== 'succeeded') console.error(operation.index, operation.outcome);
 *   }
 * }
 * ```
 * @param client - A client created by `createDataverseClient`, `createCoreClient` or the generated `createClient`, or one derived with `withCaller`.
 * @returns A frozen batch client bound to `client`; a plan runs only on the batch client that built it.
 * @throws `DataverseError` of kind `configuration` with code `BATCH_CLIENT_INVALID` (outcome `not-submitted`) when `client` is not a Dataverse Weave client.
 */
export function createBatch<Schema>(client: DataverseClient<Schema> | CoreClient<Schema>): BatchClient<Schema> {
  const context = contextOf(client);
  const bound = (plan: unknown) => {
    const data = planOf(plan);
    if (data === undefined) throw batchError('BATCH_PLAN_INVALID', 'A plan built by createBatch(...).plan is required.');
    if (data.context !== context) throw batchError('BATCH_PLAN_FOREIGN', 'A plan runs only on the batch client that built it.');
    return data;
  };
  return Object.freeze({
    atomic: (build: unknown, execution?: unknown) => guarded(context, () => executePlan(context, bound(buildAtomic(context, build)), execution, false)),
    plan: (build: unknown) => {
      try { return buildPlan(context, build); }
      // The brand check (not instanceof) also recognizes a validation error thrown by the other ESM or CommonJS copy of the package.
      catch (error) { if (isDataverseError(error) && error.details.outcome === 'not-submitted') context.reportValidation(error); throw error; }
    },
    execute: (plan: unknown, execution?: unknown) => guarded(context, () => executePlan(context, bound(plan), execution, true)),
  }) as unknown as BatchClient<Schema>;
}

/**
 * The bulk capability: `createClient({ capabilities: [bulkOperations] })` adds `createMany`, `updateMany`, `deleteMany` and `deleteWhere` to every entity handle, for example
 * `client.entity(Account).createMany(rows)`. Each call stages its operations through the batch engine and reports every operation. The root client does not load this code.
 */
export const bulkOperations = /* @__PURE__ */ Object.freeze({
  name: 'bulk',
  entityMethods: (context: ReadContext & WriteContext, registered: unknown) => Object.freeze({
    createMany: (inputs: unknown, options?: unknown) => createMany(context, registered, inputs, options),
    updateMany: (items: unknown, options?: unknown) => updateMany(context, registered, items, options),
    deleteMany: (items: unknown, options?: unknown) => deleteMany(context, registered, items, options),
    deleteWhere: (where: unknown, options: unknown) => deleteWhere(context, registered, where, options),
  }),
}) as unknown as Capability<'bulk'>;
