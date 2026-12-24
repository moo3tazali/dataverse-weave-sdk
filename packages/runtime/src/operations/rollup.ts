/**
 * `record.calculateRollup(field, options?)`: the official `CalculateRollupField` function, mapped to identity and the requested rollup field only.
 * It is a record method, not a generated operation, so it lives apart from the operation engine: a client without operations does not carry that engine.
 */
import type { WriteContext } from '../internal/read-context.js';
import { asDescriptor, type FieldView } from '../read/descriptor.js';
import { mappingError, queryError } from '../read/errors.js';
import { validateExecutionOptions } from '../read/execution.js';
import { odataString } from '../read/literal.js';
import { decodeScalar, isPlainRecord, type MapContext } from '../read/mapping.js';
import type { ExecutionOptions } from '../read/types.js';
import { guarded } from '../write/execute.js';
import { contextOfHandle } from '../internal/context-key.js';

const FEATURE = 'operation' as const;
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const invalid = (code: string, message: string, path: readonly string[]): never => { throw queryError(code, message, path, FEATURE); };

/** The execution options of an operation or a rollup calculation. */
export function executionOptions(value: unknown, kind: 'action' | 'function', retry: 'safe-read' | undefined): ExecutionOptions {
  const checked = validateExecutionOptions(value);
  if (checked.formatted !== undefined) invalid('OPERATION_OPTION_INVALID', 'The formatted option does not apply to an operation.', ['options', 'formatted']);
  if (checked.retry === 'safe-read' && (kind === 'action' || retry === undefined)) invalid('OPERATION_RETRY_UNSUPPORTED', 'This operation is never replayed; only a hand-authored Function may opt in to the safe-read profile.', ['options', 'retry']);
  return checked;
}

export function calculateRollup(handle: object, selector: unknown, options?: unknown): Promise<unknown> {
  const context = contextOfHandle(handle) as WriteContext | undefined;
  if (context === undefined) throw queryError('ROLLUP_HANDLE_INVALID', 'calculateRollup requires a record handle.', ['record'], FEATURE);
  return guarded(context, async () => {
    const { entity, id } = handle as unknown as { readonly entity: string; readonly id: string };
    const descriptor = asDescriptor(context.entities[entity]);
    // The selector is the property KEY or the generated field descriptor; the key is what the result exposes, the logical name is what the wire carries.
    const name = typeof selector === 'string' ? selector : Object.keys(descriptor.fields).find((candidate) => descriptor.fields[candidate] === selector);
    if (typeof name !== 'string' || !Object.hasOwn(descriptor.fields, name)) return invalid('ROLLUP_FIELD_UNKNOWN', 'The field is not part of the generated entity.', ['field']);
    const field = descriptor.fields[name] as FieldView & { readonly rollup?: true };
    if (typeof selector === 'object' && selector !== null && selector !== field) invalid('ROLLUP_FIELD_FOREIGN', 'The field descriptor does not belong to this entity.', ['field']);
    if (field.rollup !== true) invalid('ROLLUP_FIELD_INVALID', 'The field is not a generated rollup field.', ['field']);
    const wire = field.logicalName;
    const execution = executionOptions(options, 'function', undefined);
    // CalculateRollupField is an UNBOUND Function (Microsoft Learn: no "Bound entities", unbound in Xrm.WebApi): `Target` is the record as an entity reference and `FieldName` the rollup column's logical name.
    // The handle holds an id that was already validated and lower-cased.
    const target = JSON.stringify({ '@odata.id': `${descriptor.header.entitySetName}(${id})` });
    const url = context.webApiUrl('CalculateRollupField(Target=@p1,FieldName=@p2)', `@p1=${encodeURIComponent(target)}&@p2=${encodeURIComponent(odataString(wire))}`, FEATURE);
    const response = await context.execute({ profile: 'web-api', method: 'GET', url, options: { ...execution, retry: 'never' }, feature: FEATURE });
    const fail = (code: string, message: string, path: readonly string[]): never => { throw mappingError(code, message, response.status, path, FEATURE); };
    const body = response.body;
    if (!isPlainRecord(body)) return fail('MAPPING_ROW_INVALID', 'The rollup response is not an entity object.', ['result']);
    const returned = body[descriptor.header.primaryIdField];
    if (typeof returned !== 'string' || !GUID.test(returned)) return fail('MISSING_ENTITY_ID', 'The rollup response has no valid entity identifier.', ['result']);
    if (returned.toLowerCase() !== id) return fail('MAPPING_ENTITY_MISMATCH', 'The rollup response identifies a different record.', ['result']);
    if (!Object.hasOwn(body, wire)) return fail('MAPPING_FIELD_MISSING', 'The rollup field is missing from the response.', ['result', wire]);
    const ctx: MapContext = { status: response.status, feature: FEATURE, ...(response.requestId === undefined ? {} : { requestId: response.requestId }) };
    return Object.freeze({ id, field: name, value: decodeScalar(field, body[wire], ctx, ['result', wire]) });
  });
}
