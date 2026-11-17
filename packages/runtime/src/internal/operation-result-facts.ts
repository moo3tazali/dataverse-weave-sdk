/** Generated companion facts; descriptor ABI 1 itself remains unchanged. */
import { dataGraph } from '../schema/validate.js';
import { queryError } from '../read/errors.js';
import type { OperationDescriptor, OperationType } from '../operations/types.js';

/** Operation-scoped result facts emitted beside an eligible generated Function. */
export interface OperationResultFacts {
  /** Exact descriptor object of the generated composable Function. */
  readonly operation: OperationDescriptor;
  /** Exact collection result type object from that descriptor. */
  readonly result: OperationType;
  /** Actual registered descriptor for an entity result; absent for complex and scalar results. */
  readonly entity?: object;
}
declare const KEY: unique symbol;
function facts(): WeakMap<object, OperationResultFacts> {
  const key: typeof KEY = Symbol.for('dataverse-weave.operation-result-facts.v1') as typeof KEY;
  const holder = globalThis as typeof globalThis & { [KEY]?: WeakMap<object, OperationResultFacts> };
  return holder[key] ??= new WeakMap();
}

/**
 * Registers the generated companion without adding metadata to descriptor ABI 1. The operation and result remain the original objects.
 * @param value - Generated companion bound to the exact operation and its collection result.
 * @returns Nothing; facts are retained privately by descriptor identity.
 * @throws A query error before submission when the companion is not a composable collection Function or does not reference its exact result.
 */
export function registerOperationResultFacts(value: OperationResultFacts): void {
  dataGraph(value, true);
  const operation = value?.operation;
  if (operation?.kind !== 'function' || operation.composable !== true || value.result?.kind !== 'collection' || operation.result?.type !== value.result) {
    throw queryError('OPERATION_RESULT_FACTS_INVALID', 'Result facts must reference their composable collection Function.', undefined, 'operation');
  }
  const previous = facts().get(operation);
  if (previous !== undefined && (previous.result !== value.result || previous.entity !== value.entity)) throw queryError('OPERATION_RESULT_FACTS_INVALID', 'Result facts cannot be replaced.', undefined, 'operation');
  facts().set(operation, value);
}
export const resultFactsOf = (operation: OperationDescriptor): OperationResultFacts | undefined => facts().get(operation);
