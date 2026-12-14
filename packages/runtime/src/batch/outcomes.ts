import { copyServerError, hasServerCode } from '../internal/server-evidence.js';
/**
 * Correlation and truthful outcomes (planning/11, amendment 44). A response part is attributed to a planned item by its echoed Content-ID first.
 * A part without one is attributed by position ONLY when the structure proves it: the envelope is complete (as many anonymous parts as unanswered
 * items in an admissible envelope), or an authoritative stop proves the order (no continue-on-error, the earlier parts succeeded and the last one is a definite failure).
 * Anything else attributes nothing by position: the mutations it might belong to stay `unknown`, never a receipt on a guess. Nothing is inferred
 * beyond the evidence:
 *   - a succeeded operation is a 2xx part (a changeset commits only on a complete nested response with every member present);
 *   - a changeset answered by one definite failure part is rolled back (the identified member `failed`, its siblings `rolled-back`);
 *   - a gateway-class answer (502/504) or a timeout (408) to a write or changeset proves nothing: the operation (or group) is `unknown`, and it is not an authoritative stop;
 *   - after an authoritative top-level failure without continue-on-error the remaining items are `not-executed`;
 *   - everything else that the response does not prove is `unknown`, and the batch surfaces it as a structured protocol error.
 * The outer HTTP status is never proof of an inner operation.
 */
import { httpError } from '../internal/failures.js';
import { DataverseError, isDataverseError } from '../index.js';
import { parseExactJson } from '../internal/exact-json.js';
import type { ReadResponse } from '../internal/read-context.js';
import type { SensitiveParts } from '../internal/batch-sensitive.js';
import { classify, uncertainStatus } from '../write/execute.js';
import type { ParsedItem, ParsedPart } from './mime-reader.js';
import type { PlanData, PlannedOperation } from './plan.js';
import type { BatchOutcome, BatchReceipt, GroupOutcome, OperationResult, SafeOperationError } from './types.js';

const NOT_FOUND = '0x80040217';
type Result = OperationResult<string>;
export interface Interpretation {
  readonly operations: readonly Result[];
  readonly groups: readonly { readonly groupId: string; readonly outcome: GroupOutcome }[];
  readonly outcome: BatchOutcome;
  /** The first structural problem; when present the batch must surface an error carrying this (partial) report. */
  readonly problem: string | undefined;
}

const base = (operation: PlannedOperation) => ({
  operationId: operation.id,
  index: operation.index,
  ...(operation.groupId === undefined ? {} : { groupId: operation.groupId }),
  request: Object.freeze({ kind: operation.kind, entity: operation.entity }),
});

function safeError(part: ParsedPart, maxBytes: number, sensitiveParts?: SensitiveParts): SafeOperationError {
  let body: unknown;
  try { body = part.bodyText === '' ? undefined : parseExactJson(part.bodyText, { maxSourceBytes: maxBytes }); } catch { body = undefined; }
  const error = classify(httpError({ status: part.status, headers: part.headers, bodyText: '', finalUrl: '' }, body, 'batch', true, undefined, sensitiveParts?.get(part.bodyText)));
  const details = (error as DataverseError).details;
  const safe = copyServerError({ kind: details.kind, code: details.code, status: part.status, ...(details.odataCode === undefined ? {} : { odataCode: details.odataCode }) }, error);
  Object.defineProperty(safe, Symbol.for('dataverse-weave.batch-operation-error'), { value: true });
  return Object.freeze(safe);
}

function inner(part: ParsedPart, maxBytes: number, sensitiveParts?: SensitiveParts): { readonly response: ReadResponse; readonly bodyValid: boolean } {
  let body: unknown;
  let bodyValid = true;
  if (part.bodyText !== '') { try { body = parseExactJson(part.bodyText, { maxSourceBytes: maxBytes }); } catch { bodyValid = false; } }
  const requestId = sensitiveParts?.get(part.bodyText)?.requestId ? undefined : part.headers.req_id;
  return { response: { status: part.status, headers: part.headers, body, ...(requestId !== undefined && /^[0-9a-f-]{16,64}$/i.test(requestId) ? { requestId } : {}) }, bodyValid };
}

function fromPart(operation: PlannedOperation, part: ParsedPart, maxBytes: number, sensitiveParts?: SensitiveParts, resolvedAddress?: string): Result {
  const { response, bodyValid } = inner(part, maxBytes, sensitiveParts);
  if (part.status >= 200 && part.status < 300) {
    if (!bodyValid) return Object.freeze({ ...base(operation), outcome: 'succeeded', resultStatus: 'unavailable', status: part.status, errorCode: 'RESPONSE_JSON_INVALID' });
    try {
      const mapped = operation.map(response, resolvedAddress);
      return Object.freeze(operation.kind === 'get'
        ? { ...base(operation), outcome: 'succeeded', resultStatus: 'decoded', status: part.status, data: mapped }
        : { ...base(operation), outcome: 'succeeded', resultStatus: 'decoded', status: part.status, receipt: mapped as BatchReceipt }) as Result;
    } catch (error) {
      return Object.freeze({ ...base(operation), outcome: 'succeeded', resultStatus: 'unavailable', status: part.status, errorCode: isDataverseError(error) ? error.details.code : 'MAPPING_FAILED' });
    }
  }
  // A gateway answer to a mutation cannot prove the server did not run it; a read has no effect to be unsure about.
  if (operation.kind !== 'get' && uncertainStatus(part.status)) return plain(operation, 'unknown');
  const error = safeError(part, maxBytes, sensitiveParts);
  // The ordinary read maps a missing record to null; a batch GET reports the same truth.
  if (operation.kind === 'get' && part.status === 404 && hasServerCode(error, NOT_FOUND)) return Object.freeze({ ...base(operation), outcome: 'succeeded', resultStatus: 'decoded', status: 404, data: null });
  return Object.freeze({ ...base(operation), outcome: 'failed', status: part.status, error });
}

const plain = (operation: PlannedOperation, outcome: 'unknown' | 'not-executed'): Result => Object.freeze({ ...base(operation), outcome });

/** Every planned operation `unknown` (or `not-executed`): the report attached to an error raised before any response could be read. */
export function uniformReport(plan: PlanData, outcome: 'unknown' | 'not-executed'): Interpretation {
  const operations = plan.operations.map((operation) => plain(operation, outcome));
  const groups = plan.items.flatMap((item) => (item.kind === 'changeset' ? [{ groupId: item.group.id, outcome: (outcome === 'unknown' ? 'unknown' : 'rolled-back') as GroupOutcome }] : []));
  return { operations, groups, outcome: outcome === 'unknown' ? 'unknown' : 'known-failure', problem: undefined };
}

function shapeProblem(planned: PlanData['items'][number], item: ParsedItem): string | undefined {
  if (planned.kind === 'request') return item.kind === 'part' ? undefined : 'BATCH_RESPONSE_INCONSISTENT';
  if (item.kind === 'part') return item.part.status >= 400 ? undefined : 'BATCH_RESPONSE_INCONSISTENT';
  const operations = planned.group.operations;
  if (item.parts.length === 1 && item.parts[0]!.status >= 400) return undefined;
  if (item.parts.length !== operations.length || operations.some(operation => !item.parts.some(part => part.contentId === operation.id))) return 'BATCH_CHANGESET_INCOMPLETE';
  return item.parts.some(part => part.status < 200 || part.status >= 300) ? 'BATCH_RESPONSE_INCONSISTENT' : undefined;
}

export function interpret(plan: PlanData, response: readonly ParsedItem[], maxBytes: number, continueOnError: boolean, sensitiveParts?: SensitiveParts): Interpretation {
  let problem: string | undefined;
  const note = (code: string): void => { problem ??= code; };
  const owner = new Map<string, number>();
  plan.items.forEach((item, index) => { for (const operation of item.kind === 'request' ? [item.operation] : item.group.operations) owner.set(operation.id, index); });

  // 1. Attribute each response item to one planned item: by echoed Content-ID first, then by position only where the structure proves it.
  const answered = new Map<number, ParsedItem>();
  const anonymous: ParsedItem[] = [];
  for (const item of response) {
    const parts = item.kind === 'part' ? [item.part] : item.parts;
    const ids = parts.map((part) => part.contentId);
    if (!ids.some((id) => id !== undefined)) { anonymous.push(item); continue; }
    const owners = new Set(ids.map((id) => (id === undefined ? undefined : owner.get(id))));
    if (owners.has(undefined) || owners.size !== 1) { note(ids.includes(undefined) ? 'BATCH_CONTENT_ID_MISSING' : 'BATCH_CONTENT_ID_UNKNOWN'); continue; }
    const target = [...owners][0] as number;
    if (answered.has(target)) { note('BATCH_RESPONSE_DUPLICATE'); continue; }
    const invalidShape = shapeProblem(plan.items[target]!, item);
    if (invalidShape) note(invalidShape);
    answered.set(target, item);
  }
  if (response.length > plan.items.length) note('BATCH_RESPONSE_EXTRA');
  // Dropped foreign or inconsistent items cannot disappear from the completeness/stop proof.
  if (anonymous.length > 0 && problem === undefined) {
    const open = plan.items.map((_, index) => index).filter((index) => !answered.has(index));
    const definiteFailure = (item: ParsedItem): boolean => item.kind === 'part' && item.part.status >= 400 && !uncertainStatus(item.part.status);
    const succeeded = (item: ParsedItem): boolean => (item.kind === 'part' ? [item.part] : item.parts).every((part) => part.status >= 200 && part.status < 300);
    const invalidShape = anonymous.map((item, position) => open[position] === undefined ? 'BATCH_RESPONSE_EXTRA' : shapeProblem(plan.items[open[position]!]!, item)).find(code => code !== undefined);
    if (invalidShape) note(invalidShape);
    else if (anonymous.length === open.length) anonymous.forEach((item, position) => answered.set(open[position] as number, item));
    else if (!continueOnError && definiteFailure(anonymous[anonymous.length - 1] as ParsedItem) && anonymous.slice(0, -1).every(succeeded) && [...answered.keys()].every((index) => index < (open[anonymous.length - 1] as number))) {
      // An authoritative stop proves the order of the parts that came back; the items after it never ran.
      anonymous.forEach((item, position) => answered.set(open[position] as number, item));
    } else note('BATCH_RESPONSE_MISSING'); // fewer parts than items and no authoritative stop: nothing is attributed by position
  }

  // 2. Interpret every planned item.
  const results = new Map<number, Result>();
  const groupOutcome = new Map<string, GroupOutcome>();
  let lastFailure = -1;
  let lastAnswered = -1;
  plan.items.forEach((planned, index) => {
    const item = answered.get(index);
    if (item === undefined) return;
    lastAnswered = index;
    if (planned.kind === 'request') {
      if (item.kind !== 'part') { note('BATCH_RESPONSE_INCONSISTENT'); results.set(planned.operation.ordinal, plain(planned.operation, 'unknown')); return; }
      const result = fromPart(planned.operation, item.part, maxBytes, sensitiveParts);
      if (result.outcome === 'failed') lastFailure = index;
      else if (result.outcome === 'unknown') note('BATCH_PART_OUTCOME_UNKNOWN');
      results.set(planned.operation.ordinal, result);
      return;
    }
    const operations = planned.group.operations;
    const unknownGroup = (code: string): void => { note(code); groupOutcome.set(planned.group.id, 'unknown'); for (const operation of operations) results.set(operation.ordinal, plain(operation, 'unknown')); };
    const invalidShape = shapeProblem(planned, item);
    if (invalidShape) { unknownGroup(invalidShape); return; }
    if (item.kind === 'changeset') {
      if (item.parts.length === 1 && item.parts[0]!.status >= 400) {
        const part = item.parts[0]!;
        if (uncertainStatus(part.status)) { unknownGroup('BATCH_PART_OUTCOME_UNKNOWN'); return; }
        lastFailure = index;
        groupOutcome.set(planned.group.id, 'rolled-back');
        const cause = safeError(part, maxBytes, sensitiveParts);
        for (const operation of operations) {
          results.set(operation.ordinal, operation.id === part.contentId
            ? Object.freeze({ ...base(operation), outcome: 'failed', status: part.status, error: cause }) as Result
            : Object.freeze({ ...base(operation), outcome: 'rolled-back', cause: Object.freeze({ ...cause }) }) as Result);
        }
        return;
      }
      const byId = new Map(item.parts.map((part) => [part.contentId, part] as const));
      groupOutcome.set(planned.group.id, 'committed');
      const createdIds = new Map<number, string>();
      for (const operation of operations) {
        const resolvedAddress = operation.targetOrdinal === undefined ? undefined : createdIds.get(operation.targetOrdinal);
        const result = fromPart(operation, byId.get(operation.id) as ParsedPart, maxBytes, sensitiveParts, resolvedAddress);
        if (operation.kind === 'create' && result.outcome === 'succeeded' && result.resultStatus === 'decoded' && 'receipt' in result && result.receipt.kind === 'created') {
          createdIds.set(operation.ordinal, result.receipt.id);
        }
        results.set(operation.ordinal, result);
      }
      return;
    }
    // One response part for a changeset: the authoritative failure of the whole group.
    if (uncertainStatus(item.part.status)) { unknownGroup('BATCH_PART_OUTCOME_UNKNOWN'); return; }
    lastFailure = index;
    groupOutcome.set(planned.group.id, 'rolled-back');
    const cause = safeError(item.part, maxBytes, sensitiveParts);
    for (const operation of operations) {
      results.set(operation.ordinal, operation.id === item.part.contentId
        ? Object.freeze({ ...base(operation), outcome: 'failed', status: item.part.status, error: cause }) as Result
        : Object.freeze({ ...base(operation), outcome: 'rolled-back', cause: Object.freeze({ ...cause }) }) as Result);
    }
  });

  // 3. Items without a response: not executed only behind an authoritative stop; otherwise unproven.
  const unanswered = plan.items.map((_, index) => index).filter((index) => !answered.has(index));
  const stopped = problem === undefined && !continueOnError && lastFailure >= 0 && lastFailure === lastAnswered && unanswered.every((index) => index > lastAnswered);
  if (unanswered.length > 0 && !stopped) note('BATCH_RESPONSE_MISSING');
  for (const index of unanswered) {
    const planned = plan.items[index]!;
    if (planned.kind === 'request') { results.set(planned.operation.ordinal, plain(planned.operation, stopped ? 'not-executed' : 'unknown')); continue; }
    groupOutcome.set(planned.group.id, stopped ? 'rolled-back' : 'unknown');
    for (const operation of planned.group.operations) results.set(operation.ordinal, plain(operation, stopped ? 'not-executed' : 'unknown'));
  }

  const operations = plan.operations.map((operation) => results.get(operation.ordinal) as Result);
  const groups = plan.items.flatMap((item) => (item.kind === 'changeset' ? [Object.freeze({ groupId: item.group.id, outcome: groupOutcome.get(item.group.id) as GroupOutcome })] : []));
  const unknown = operations.some((operation) => operation.outcome === 'unknown') || groups.some((group) => group.outcome === 'unknown');
  const failure = operations.some((operation) => operation.outcome !== 'succeeded') || groups.some((group) => group.outcome !== 'committed');
  return { operations, groups, outcome: problem !== undefined || unknown ? 'unknown' : failure ? 'known-failure' : 'success', problem };
}
