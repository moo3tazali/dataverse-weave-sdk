/**
 * Report evidence on errors. The report rides on the thrown error under a registered symbol, not an own enumerable property, so
 * `toJSON`, enumeration and safe logging never include it, and a CommonJS and an ESM copy of the package interoperate (planning/11).
 */
import { isDataverseError, type DataverseError } from '../index.js';
import type { Interpretation } from './outcomes.js';
import type { BatchReport } from './types.js';

const REPORT: unique symbol = Symbol.for('dataverse-weave.batch-report') as never;

export function makeReport(result: Pick<Interpretation, 'outcome' | 'operations' | 'groups'>): BatchReport {
  return Object.freeze({ outcome: result.outcome, operations: Object.freeze([...result.operations]), groups: Object.freeze(result.groups.map((group) => Object.freeze({ ...group }))) });
}

/** Attaches the best partial evidence to the very error that is being thrown; the original exception is never replaced. */
export function attachReport<Error extends DataverseError>(error: Error, report: BatchReport): Error {
  if (!Object.hasOwn(error, REPORT)) Object.defineProperty(error, REPORT, { value: report, enumerable: false });
  return error;
}

/**
 * Returns the evidence of a recognized batch failure: the `BatchReport` attached to a thrown `DataverseError`, or `undefined` for anything else (a non-Dataverse error, an error
 * without a report, or a malformed attachment). The report rides on the error under a registered symbol, so `toJSON`, enumeration and safe logging never include it. For an
 * `unknown` report the operations may have been applied: reconcile with your own business keys and do not rerun the batch. It never throws.
 * @param error - Any caught value; typically the error thrown by `atomic` or `execute`.
 * @returns The attached report, or `undefined` when there is none.
 * @example
 * ```ts
 * try {
 *   await batch.execute(plan);
 * } catch (error) {
 *   const evidence = getBatchReport(error);
 *   if (evidence?.outcome === 'unknown') {
 *     // Reconcile the operations whose outcome is 'unknown'; do not rerun the plan.
 *   }
 * }
 * ```
 */
export function getBatchReport(error: unknown): BatchReport | undefined {
  try {
    if (!isDataverseError(error)) return undefined;
    const candidate = (error as unknown as { readonly [REPORT]?: unknown })[REPORT] as Partial<BatchReport> | undefined;
    return typeof candidate === 'object' && candidate !== null && Array.isArray(candidate.operations) && Array.isArray(candidate.groups) && typeof candidate.outcome === 'string' ? candidate as BatchReport : undefined;
  } catch { return undefined; }
}
