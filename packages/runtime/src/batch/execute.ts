import { sensitiveParts } from '../internal/batch-sensitive.js';
import { copyServerError } from '../internal/server-evidence.js';
/**
 * Runs one plan: serialize once, send the single outer request, parse and interpret the response, and return the report or raise a
 * `batch` error that carries the best partial evidence. Nothing is replayed (an atomic or mixed batch is never retried, and a lost
 * response stays `unknown`). Configuration and preflight failures happen before anything is sent.
 */
import { DataverseError, isDataverseError } from '../index.js';
import { MimeText } from '../internal/json-body.js';
import type { OuterResult, WriteContext } from '../internal/read-context.js';
import { validateExecutionOptions } from '../read/execution.js';
import { batchError } from './errors.js';
import { MimeParseError, parseBatchResponse, type ParsedItem } from './mime-reader.js';
import { randomBoundary, serializeBatch, type WireItem, type WireOperation } from './mime-writer.js';
import { interpret, uniformReport } from './outcomes.js';
import type { PlanData, PlannedOperation } from './plan.js';
import { attachReport, makeReport } from './report.js';
import type { BatchReport } from './types.js';

const wireOf = (operation: PlannedOperation): WireOperation => ({ contentId: operation.id, ...operation.wire });

export function batchExecution(raw: unknown, allowContinue: boolean): { readonly execution: ReturnType<typeof validateExecutionOptions>; readonly continueOnError: boolean } {
  const execution = validateExecutionOptions(raw, allowContinue ? ['continueOnError'] : []);
  const continueOnError = (raw as { readonly continueOnError?: unknown } | undefined)?.continueOnError;
  if (execution.formatted !== undefined || execution.retry !== undefined || (continueOnError !== undefined && typeof continueOnError !== 'boolean')) throw batchError('BATCH_OPTION_INVALID', 'Batch execution accepts signal, timeoutMs, maxResponseBytes and (for a plan) continueOnError only.');
  const { signal, timeoutMs, maxResponseBytes } = execution;
  return { execution: Object.freeze({ ...(signal ? { signal } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }) }), continueOnError: continueOnError === true };
}

/** Evidence for an error raised while sending: proof that nothing ran gives `not-executed`; anything the response did not settle is `unknown`. */
function dispatchFailure(plan: PlanData, error: unknown): unknown {
  if (!isDataverseError(error)) return error;
  const { outcome, status } = error.details;
  const rejected = outcome === 'not-submitted' || (outcome === 'failed' && status !== undefined && status < 500 && status !== 408);
  // A gateway or server fault on the envelope cannot prove the server did not run part of it, and a 2xx envelope head whose body was lost proves nothing about any inner operation:
  // the outer status is never proof, so the error says `unknown` exactly like the report it carries.
  const adjusted = outcome === 'succeeded' || (outcome === 'failed' && !rejected) ? copyServerError(new DataverseError(error.message, { ...error.details, outcome: 'unknown' }), error) : error;
  return attachReport(adjusted, makeReport(uniformReport(plan, rejected ? 'not-executed' : 'unknown')));
}

function uncertain(plan: PlanData, code: string, status: number | undefined, report: BatchReport): DataverseError {
  return attachReport(new DataverseError('The batch response could not be fully correlated; some operation outcomes are unknown.', { kind: 'batch', feature: 'batch', code, outcome: 'unknown', ...(status === undefined ? {} : { status }) }), report);
}

export async function executePlan(context: WriteContext, plan: PlanData, rawExecution: unknown, allowContinue: boolean): Promise<BatchReport> {
  const { execution, continueOnError } = batchExecution(rawExecution, allowContinue);
  const changesets = plan.items.filter((item) => item.kind === 'changeset').length;
  const tokens = Array.from({ length: changesets }, () => randomBoundary('changeset'));
  const boundary = randomBoundary('batch');
  const items: WireItem[] = plan.items.map((item) => (item.kind === 'request' ? { kind: 'request', operation: wireOf(item.operation) } : { kind: 'changeset', operations: item.group.operations.map(wireOf) }));
  const text = serializeBatch(items, { batch: boundary, changeset: (ordinal) => tokens[ordinal - 1] as string });

  let outer: OuterResult;
  try { outer = await context.sendOuter({ body: new MimeText(text, boundary), intent: 'write', continueOnError, options: execution, feature: 'batch' }); }
  catch (error) { throw dispatchFailure(plan, error); }

  const maxBytes = execution.maxResponseBytes ?? context.maxResponseBytes;
  let parsed: readonly ParsedItem[];
  try { parsed = parseBatchResponse(outer.text, outer.headers['content-type'], maxBytes); }
  catch (error) {
    const code = error instanceof MimeParseError ? error.code : 'BATCH_RESPONSE_INVALID';
    throw uncertain(plan, code, outer.status, makeReport(uniformReport(plan, 'unknown')));
  }
  const result = interpret(plan, parsed, maxBytes, continueOnError, sensitiveParts(outer.text, outer.sensitiveSpans, parsed, maxBytes));
  const report = makeReport(result);
  if (result.problem !== undefined) throw uncertain(plan, result.problem, outer.status, report);
  return report;
}
