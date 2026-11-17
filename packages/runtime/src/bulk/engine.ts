/**
 * Bulk convenience writes (BULK-01..29). Every call stages its operations through the batch builders and sends them with the batch executor: an atomic
 * call is one changeset, a best-effort call is ordered non-changeset `$batch` chunks. Nothing here builds OData by hand or calls a native bulk API.
 * Reached only through the `dataverse-weave/batch` entry (`bulkOperations`), so the root bundle does not grow.
 */

import type { ReadContext, WriteContext } from '../internal/read-context.js';
import { buildAtomic, buildPlan, planOf, type PlanData, type PlannedItem } from '../batch/plan.js';
import { executePlan } from '../batch/execute.js';
import { batchError } from '../batch/errors.js';
import { getBatchReport, makeReport } from '../batch/report.js';
import { uniformReport } from '../batch/outcomes.js';
import { MAX_OPERATIONS } from '../batch/mime-writer.js';
import { guarded } from '../write/execute.js';
import { asDescriptor, registryOf, type DescriptorView } from '../read/descriptor.js';
import { runPlan } from '../read/entity.js';
import { QueryBuilderImpl } from '../read/plan.js';
import type { BatchReport, OperationResult } from '../batch/types.js';
import type { Guid } from '../index.js';
import type { BulkDeleteWhereReport, BulkOperationResult, BulkReport } from './types.js';

type Bulk = Readonly<Record<string, unknown>>;
/** A staged operation: one builder call. Used for both the changeset builder and the top-level plan builder. */
interface Builder { create(d: unknown, input: unknown, options?: unknown): unknown; update(d: unknown, id: unknown, patch: unknown, options?: unknown): unknown; delete(d: unknown, id: unknown, options?: unknown): unknown }
type Step = (builder: Builder) => void;

const DEFAULT_CHUNK = 100;
const EXECUTION_KEYS = ['signal', 'timeoutMs', 'maxResponseBytes'];

function invalid(message: string): never { throw batchError('BULK_OPTION_INVALID', message); }

function objectOf(raw: unknown): Bulk {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) invalid('Bulk options must be an object.');
  return raw as Bulk;
}

interface Parsed { readonly mode: 'atomic' | 'bestEffort'; readonly chunkSize: number; readonly execution: Bulk }

/** Shared option parsing. `ackKey` names the chunk acknowledgement (`acknowledge` or `acknowledgeChunks`); `extra` lists the keys a call adds on top of the common ones. */
function parseOptions(raw: unknown, ackKey: string, ackValue: string, extra: readonly string[]): Parsed {
  const options = objectOf(raw);
  const allowed = [...EXECUTION_KEYS, 'mode', ackKey, 'chunkSize', ...extra];
  for (const key of Reflect.ownKeys(options)) if (typeof key !== 'string' || !allowed.includes(key)) invalid('A bulk option is not supported.');
  const execution: Bulk = Object.fromEntries(EXECUTION_KEYS.filter((key) => options[key] !== undefined).map((key) => [key, options[key]]));
  const mode = options.mode ?? 'atomic';
  if (mode === 'atomic') {
    if (options[ackKey] !== undefined || options.chunkSize !== undefined) invalid('An atomic call takes no acknowledgement or chunk size.');
    return { mode: 'atomic', chunkSize: MAX_OPERATIONS, execution };
  }
  if (mode !== 'bestEffort') invalid('mode must be atomic or bestEffort.');
  if (options[ackKey] !== ackValue) invalid(`A best-effort call requires ${ackKey}: '${ackValue}'.`);
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK;
  if (typeof chunkSize !== 'number' || !Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_OPERATIONS) invalid(`chunkSize must be an integer from 1 to ${MAX_OPERATIONS}.`);
  return { mode: 'bestEffort', chunkSize, execution };
}

/** A list of items: non-empty, at most one batch's worth of operations. Rejected before any staging, so nothing is sent. */
function requireItems(items: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(items)) throw batchError('BULK_ITEMS_INVALID', `${label} requires an array of items.`);
  if (items.length === 0) throw batchError('BULK_EMPTY', `${label} needs at least one item.`);
  if (items.length > MAX_OPERATIONS) throw batchError('BULK_TOO_MANY_ITEMS', `${label} accepts at most ${MAX_OPERATIONS} items.`);
  return items;
}

function requireUniqueIds(ids: readonly unknown[]): void {
  const seen = new Set<unknown>();
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0) throw batchError('BULK_ID_INVALID', 'Every item needs a non-empty record identifier.');
    if (seen.has(id)) throw batchError('BULK_DUPLICATE_ID', 'Each record may appear at most once in a bulk call.');
    seen.add(id);
  }
}

/**
 * Per-row options a create or update passes to its batch builder. `duplicateDetection` maps to the same builder option a single create or update uses, so the
 * batch engine attaches the same header to every operation. Returns `undefined` when there is nothing to pass.
 */
function rowOptions(raw: unknown, extra: Bulk = {}): Bulk | undefined {
  const value = objectOf(raw).duplicateDetection;
  if (value !== undefined && value !== 'prevent') invalid("duplicateDetection accepts only 'prevent'.");
  const merged: Bulk = value === undefined ? { ...extra } : { ...extra, duplicateDetection: 'prevent' };
  return Object.keys(merged).length === 0 ? undefined : merged;
}

/** Sends the staged steps. Atomic: one changeset, resolves with its report. Best-effort: every chunk is planned before the first send, then sent in order. */
async function send(context: WriteContext, steps: readonly Step[], parsed: Parsed): Promise<BulkReport> {
  if (parsed.mode === 'atomic') {
    const plan = planOf(buildAtomic(context, (tx: Builder) => { for (const step of steps) step(tx); })) as PlanData;
    const report = await settle(() => executePlan(context, plan, parsed.execution, false));
    return toBulk('atomic', report.outcome, report.operations);
  }
  const whole = planOf(buildPlan(context, (builder: Builder) => { for (const step of steps) step(builder); })) as PlanData;
  const signal = parsed.execution.signal as AbortSignal | undefined;
  const reports: BatchReport[] = [];
  let stopped = false;
  for (let start = 0; start < whole.items.length; start += parsed.chunkSize) {
    const items: readonly PlannedItem[] = whole.items.slice(start, start + parsed.chunkSize);
    const chunk: PlanData = { context, items, operations: items.flatMap((item) => (item.kind === 'request' ? [item.operation] : [])) };
    // A chunk after an abort or an unknown chunk is never sent, so it provably did not run.
    if (stopped || signal?.aborted === true) { reports.push(makeReport(uniformReport(chunk, 'not-executed'))); continue; }
    const report = await settle(() => executePlan(context, chunk, { ...parsed.execution, continueOnError: true }, true));
    reports.push(report);
    if (report.outcome === 'unknown') stopped = true;
  }
  const operations = reports.flatMap((report) => report.operations);
  return toBulk('bestEffort', combine(operations), operations);
}

/** Maps the batch operations to the public result shape. Only the proven facts a caller needs are copied; the batch evidence stays internal. */
function toOperation(operation: OperationResult): BulkOperationResult {
  const detail = operation as { readonly status?: number; readonly receipt?: BulkOperationResult['receipt']; readonly error?: { readonly code: string } };
  return {
    index: operation.index,
    outcome: operation.outcome,
    ...(detail.status === undefined ? {} : { status: detail.status }),
    ...(detail.receipt === undefined ? {} : { receipt: detail.receipt }),
    ...(detail.error === undefined ? {} : { errorCode: detail.error.code }),
  };
}

function toBulk(mode: BulkReport['mode'], outcome: BulkReport['outcome'], operations: readonly OperationResult[]): BulkReport {
  return Object.freeze({ mode, outcome, operations: Object.freeze(operations.map((operation) => Object.freeze(toOperation(operation)))) });
}

/** Reports the batch executor returns, and the evidence of a failure it attached to the error it threw. A failure without evidence is not swallowed. */
async function settle(work: () => Promise<BatchReport>): Promise<BatchReport> {
  try { return await work(); }
  catch (error) {
    const report = getBatchReport(error);
    if (report !== undefined) return report;
    throw error;
  }
}

/** The overall verdict over every operation: unknown if any is unknown, known-failure if any did not succeed, else success. */
function combine(operations: readonly { readonly outcome: string }[]): BatchReport['outcome'] {
  if (operations.some((operation) => operation.outcome === 'unknown')) return 'unknown';
  if (operations.some((operation) => operation.outcome !== 'succeeded')) return 'known-failure';
  return 'success';
}

export async function createMany(context: WriteContext, registered: unknown, inputs: unknown, options: unknown): Promise<BulkReport> {
  return guarded(context, async () => {
    const rows = requireItems(inputs, 'createMany');
    const parsed = parseOptions(options, 'acknowledge', 'chunks-are-not-atomic', ['duplicateDetection']);
    const row = rowOptions(options);
    return send(context, rows.map((input) => (builder: Builder) => { builder.create(registered, input, row); }), parsed);
  });
}

export async function updateMany(context: WriteContext, registered: unknown, items: unknown, options: unknown): Promise<BulkReport> {
  return guarded(context, async () => {
    const rows = requireItems(items, 'updateMany') as readonly { readonly id: unknown; readonly patch: unknown; readonly ifMatch?: unknown }[];
    requireUniqueIds(rows.map((row) => (typeof row === 'object' && row !== null ? row.id : undefined)));
    const parsed = parseOptions(options, 'acknowledge', 'chunks-are-not-atomic', ['duplicateDetection']);
    return send(context, rows.map((row) => (builder: Builder) => { builder.update(registered, row.id, row.patch, rowOptions(options, row.ifMatch === undefined ? {} : { ifMatch: row.ifMatch })); }), parsed);
  });
}

export async function deleteMany(context: WriteContext, registered: unknown, items: unknown, options: unknown): Promise<BulkReport> {
  return guarded(context, async () => {
    const rows = requireItems(items, 'deleteMany') as readonly { readonly id: unknown; readonly ifMatch?: unknown }[];
    requireUniqueIds(rows.map((row) => (typeof row === 'object' && row !== null ? row.id : undefined)));
    const parsed = parseOptions(options, 'acknowledge', 'chunks-are-not-atomic', []);
    return send(context, rows.map((row) => (builder: Builder) => { builder.delete(registered, row.id, row.ifMatch === undefined ? undefined : { ifMatch: row.ifMatch }); }), parsed);
  });
}

/**
 * Discovery: reads the matching records (identifier and ETag) page by page. Stops with an error as soon as more than `max` records match, before any
 * delete is sent.
 */
async function discover(context: ReadContext, descriptor: DescriptorView, registry: ReturnType<typeof registryOf>, where: unknown, execution: Bulk, max: number): Promise<readonly { readonly id: string; readonly etag: string }[]> {
  if (typeof where !== 'function') throw batchError('BULK_FILTER_INVALID', 'deleteWhere requires a filter callback.');
  const builder = (QueryBuilderImpl.root(descriptor, registry).select() as QueryBuilderImpl).where(where);
  const found: { id: string; etag: string }[] = [];
  let page = await runPlan(context, builder.build(), execution);
  for (;;) {
    for (const row of page.items as readonly { readonly id: unknown; readonly $meta?: { readonly etag?: unknown } }[]) {
      if (found.length >= max) throw batchError('BULK_SCOPE_EXCEEDED', `deleteWhere matched more than ${max} records; nothing was deleted.`);
      const etag = row.$meta?.etag;
      if (typeof row.id !== 'string' || typeof etag !== 'string') throw batchError('BULK_ETAG_MISSING', 'A matched record did not carry its identifier and ETag; nothing was deleted.');
      found.push({ id: row.id, etag });
    }
    const next = page.hasNext ? await page.next() : undefined;
    if (next === undefined) return found;
    page = next;
  }
}

export async function deleteWhere(context: ReadContext & WriteContext, registered: unknown, where: unknown, options: unknown): Promise<BulkDeleteWhereReport> {
  return guarded(context, async () => {
    const parsed = parseOptions(options, 'acknowledgeChunks', 'chunks-are-not-atomic', ['acknowledge', 'maxRecords']);
    const raw = objectOf(options);
    if (raw.acknowledge !== 'non-atomic-discovery') invalid("deleteWhere requires acknowledge: 'non-atomic-discovery'.");
    const max = raw.maxRecords;
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_OPERATIONS) invalid(`maxRecords must be an integer from 1 to ${MAX_OPERATIONS}.`);
    const descriptor = asDescriptor(registered);
    const matches = await discover(context, descriptor, registryOf(context.entities), where, parsed.execution, max);
    const discovered = Object.freeze(matches.map((match) => match.id as Guid<string>));
    if (matches.length === 0) return Object.freeze({ mode: parsed.mode, outcome: 'success' as const, operations: Object.freeze([]), matched: 0, discovered });
    requireUniqueIds(matches.map((match) => match.id));
    const steps = matches.map((match) => (builder: Builder) => { builder.delete(registered, match.id, { ifMatch: match.etag }); });
    const report = await send(context, steps, parsed);
    return Object.freeze({ mode: report.mode, outcome: report.outcome, operations: report.operations, matched: matches.length, discovered });
  });
}

