/**
 * `dataverse-weave/operations`: the advanced operation adapter (planning/36 section 8.5). Normal applications call the generated
 * `client.operations.<name>(...)`; this subpath is for a hand-authored or dynamically chosen descriptor and for a deliberately raw operation.
 * Like `/batch`, it reaches the client only through its package-private context and is never part of the root graph.
 */
import type { CoreClient, DataverseClient } from './client-core.js';
import { DataverseError } from './base.js';
import { CLIENT_CONTEXT } from './internal/context-key.js';
import type { WriteContext } from './internal/read-context.js';
import { loadEngine } from './internal/lazy.js';
import type { OperationDescriptor, OperationsAdapter, OperationRawOptions, OperationRawRequest } from './operations/types.js';

export type { FilterBuilder } from './read/types.js';
export type {
  AnyOperationDescriptor, OperationCallOptions, OperationDescriptor, OperationExecuteOptions, OperationInput, OperationMethod, OperationParameter, OperationPrimitive, OperationProperty,
  OperationRawOptions, OperationRawRequest, OperationRawResponse, OperationResultOf, OperationResultShape, OperationType, OperationsAdapter, OperationsModule,
} from './operations/types.js';

function contextOf(client: unknown): WriteContext {
  const context = typeof client === 'object' && client !== null ? (client as { readonly [CLIENT_CONTEXT]?: WriteContext })[CLIENT_CONTEXT] : undefined;
  if (context === undefined || typeof context.dispatchWrite !== 'function') throw new DataverseError('createOperations requires a Dataverse Weave client.', { kind: 'configuration', feature: 'operation', code: 'OPERATIONS_CLIENT_INVALID', outcome: 'not-submitted' });
  return context;
}

/**
 * Binds the operation adapter to a client, for a hand-authored or dynamically chosen descriptor and for a deliberately raw operation. Normal applications call the generated `client.operations.<name>(...)` instead.
 * A client derived with `withCaller` keeps its caller. Actions and custom APIs are sent once and never retried; the engine loads on first use.
 *
 * @param client - A client created by `createDataverseClient`, `createCoreClient` or the generated `createClient`.
 * @returns A frozen adapter with `execute` (a descriptor and its input) and `executeRaw` (an explicit request and decoder).
 * @throws `DataverseError` of kind `configuration` with code `OPERATIONS_CLIENT_INVALID` (outcome `not-submitted`) when `client` is not a Dataverse Weave client.
 */
export function createOperations<Schema>(client: DataverseClient<Schema> | CoreClient<Schema>): OperationsAdapter {
  const context = contextOf(client);
  const engine = () => loadEngine(() => import('./operations/engine.js'), 'operation');
  return Object.freeze({
    execute: async (descriptor: OperationDescriptor, input?: unknown, options?: unknown) => (await engine()).executeDescriptor(context, descriptor, input, options),
    executeRaw: async (request: OperationRawRequest, options: OperationRawOptions<unknown>) => (await engine()).executeRaw(context, request, options),
  }) as unknown as OperationsAdapter;
}

export { registerOperationResultFacts, type OperationResultFacts } from './internal/operation-result-facts.js';
export type { OperationProjection, OperationScalarQuery, OperationEntityQuery, OperationComplexQuery, OperationComplexFilter, OperationPredicate, OperationQueryOf } from './operations/query-types.js';
