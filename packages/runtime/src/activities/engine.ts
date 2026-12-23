import { copyServerError } from '../internal/server-evidence.js';
/**
 * The Email / ActivityParty engine (planning/36 section 9.1): `client.activities.email`. It validates typed input, builds the documented Web API
 * requests, runs them through the one existing write pipeline (so authentication, caller context, limits, outcome classification and safe errors are
 * the ordinary ones) and maps each success strictly. Loaded lazily by the client facade; there is no `/activities` entry point.
 *
 * Contract: a mutation is never replayed (there is no retry or replay option here), a failure before the request leaves is `not-submitted`, a
 * success the SDK cannot map truthfully is a `mapping` error with outcome `succeeded`, and every error names the failing step in `details.operation`.
 * `send` reports that Dataverse accepted the operation, never that a message was delivered. Wire shapes are synthetically certified only.
 *
 * Eligible tables and bind navigations are never guessed: they come from the schema's email facet (`schema.facets.activities.email`, generated from metadata). A schema without
 * the facet refuses the operation (`SCHEMA_FACT_MISSING`, `not-submitted`) instead of falling back to "any table". The identity of a persisted draft that a failed step leaves
 * behind is kept apart from the error (see `rememberFailure`), reachable only through the explicit `draftEvidence` accessor.
 */
import { DataverseError, isDataverseError, type EntityRef } from '../index.js';
import { emailFacetOf } from '../schema/facts.js';
import type { ReadResponse, WriteContext } from '../internal/read-context.js';
import { blocksOf, validateUpload } from '../files/source.js';
import { asDescriptor, type DescriptorView } from '../read/descriptor.js';
import { mappingError, queryError } from '../read/errors.js';
import { validateExecutionOptions } from '../read/execution.js';
import { isPlainRecord } from '../read/mapping.js';
import type { ExecutionOptions } from '../read/types.js';
import { createdId } from '../write/receipts.js';
import { executeWrite, guarded } from '../write/execute.js';
import type { AttachmentReceipt, EmailDraftEvidence, EmailHandle, SendEmailReceipt } from './types.js';

const FEATURE = 'activity' as const;
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const EMAIL_LIMITS = Object.freeze({
  maxSubjectChars: 4_096,
  maxBodyChars: 4 * 1024 * 1024,
  maxPartiesPerRole: 250,
  /** Largest attachment this module buffers (the platform's own limit is an organization setting and stays runtime evidence). */
  maxAttachmentBytes: 32 * 1024 * 1024,
});
/** `participationtypemask`: the documented ActivityParty roles. */
const MASK = Object.freeze({ from: 1, to: 2, cc: 3, bcc: 4 } as const);
type Role = keyof typeof MASK;
const VIEW = (entitySetName: string): DescriptorView => ({ header: { entitySetName } }) as unknown as DescriptorView;

const invalid = (code: string, message: string, path: readonly string[]): never => { throw queryError(code, message, path, FEATURE); };
const plain = isPlainRecord;
const exactKeys = (value: Readonly<Record<string, unknown>>, allowed: readonly string[], path: readonly string[]): void => {
  for (const key of Reflect.ownKeys(value)) if (typeof key !== 'string' || !allowed.includes(key)) invalid('ACTIVITY_INPUT_INVALID', 'The input has a property this operation does not accept.', [...path, String(key)]);
};

/**
 * Evidence about the draft a failed step may have left, kept OUT of the error: in a registry keyed by the thrown error object (a `WeakMap` on `globalThis` under a registered symbol, so an ESM
 * and a CJS copy of the package share it). It is not a property, enumerable or not, of the error, so `toJSON`, `Object.keys`, `Reflect.ownKeys`, `util.inspect(..., { showHidden: true })`, structured
 * logging and APM walkers cannot see it; only `draftEvidence` reads it. The draft identity of a failed attach or send is known; a failed create or template send never has an identity to give.
 */
const REGISTRY: unique symbol = Symbol.for('dataverse-weave.activity-evidence') as never;
function registry(): WeakMap<object, EmailDraftEvidence> {
  const holder = globalThis as unknown as { [REGISTRY]?: WeakMap<object, EmailDraftEvidence> };
  return (holder[REGISTRY] ??= new WeakMap<object, EmailDraftEvidence>());
}
/** Internal: registers what a failed step leaves behind. Exported for the unit tests only; it is not part of the package surface. */
export function rememberFailure(error: DataverseError, operation: string, draft: string | undefined): void {
  const failedStep = operation.slice('email.'.length) as 'create' | 'attach' | 'send' | 'sendFromTemplate';
  const outcome = error.details.outcome;
  const held = registry();
  // Evidence only gets stronger: a step wrapper that sees the same error later without a draft (an inner request step) never replaces a known draft with `unknown`.
  if (draft === undefined && held.get(error)?.draft === 'known') return;
  held.set(error, Object.freeze(draft === undefined
    ? { draft: 'unknown', failedStep, outcome }
    : { draft: 'known', email: emailRef(draft), failedStep, outcome }) as unknown as EmailDraftEvidence);
}

/** Labels any DataverseError with the failing step and remembers what the step leaves behind; the message and every other detail are untouched. */
async function step<Value>(operation: string, work: () => Promise<Value>, draft?: string): Promise<Value> {
  try { return await work(); }
  catch (error) {
    if (!isDataverseError(error)) throw error;
    const labelled = error.details.operation === undefined ? copyServerError(new DataverseError(error.message, { ...error.details, operation }), error) : error;
    rememberFailure(labelled, operation, draft);
    throw labelled;
  }
}

/** `extra` names the keys this step accepts beyond the shared execution options: only the draft create takes `id`. */
function executionOf(options: unknown, extra: readonly string[] = []): ExecutionOptions {
  let checked: ExecutionOptions;
  try { checked = validateExecutionOptions(options, extra); } catch { return invalid('ACTIVITY_OPTION_INVALID', 'The options must be an object with signal, timeoutMs and maxResponseBytes only; the draft create also accepts id.', ['options']); }
  if (checked.retry !== undefined || checked.formatted !== undefined) invalid('ACTIVITY_OPTION_INVALID', 'An email workflow does not accept retry or formatted; it is never retried.', ['options']);
  // Keys this step owns (such as `id` of the draft create) are removed here, so only the shared execution options reach the write pipeline.
  const shared: Record<string, unknown> = { ...checked };
  for (const key of extra) delete shared[key];
  return shared as ExecutionOptions;
}

/* ---------- input validation ---------- */
function text(value: unknown, path: string, limit: number): string {
  if (typeof value !== 'string' || value.length > limit) return invalid('ACTIVITY_INPUT_INVALID', `${path} must be text within the supported size.`, [path]);
  return value;
}

function identity(value: unknown, path: readonly string[]): { readonly entity: string; readonly id: string } {
  if (!plain(value) || Reflect.ownKeys(value).length !== 2 || typeof value.entity !== 'string' || typeof value.id !== 'string' || !GUID.test(value.id)) return invalid('ACTIVITY_REFERENCE_INVALID', 'A reference must be an { entity, id } pair.', path);
  return { entity: value.entity, id: value.id.toLowerCase() };
}

/** A plain sender id: GUID text read as a systemuser. */
function plainSender(value: string, path: readonly string[]): { readonly entity: string; readonly id: string } {
  if (!GUID.test(value)) return invalid('ACTIVITY_REFERENCE_INVALID', 'A plain sender id must be a GUID.', path);
  return { entity: 'systemuser', id: value.toLowerCase() };
}

/** The email facet of the schema, or a `not-submitted` configuration error: eligible tables and bind navigations are generated metadata, never a guess and never "any table". */
function facetOf(context: WriteContext): NonNullable<ReturnType<typeof emailFacetOf>> {
  const facet = emailFacetOf({ entities: context.entities, facets: context.schemaFacets });
  if (facet === undefined) throw new DataverseError('The schema has no email facet, so the tables an email may use are not established. Regenerate the schema with the email table selected.', { kind: 'configuration', feature: FEATURE, code: 'SCHEMA_FACT_MISSING', outcome: 'not-submitted' });
  return facet;
}

function partyList(context: WriteContext, facet: ReturnType<typeof facetOf>, role: Role, value: unknown, seen: Set<string>): readonly Readonly<Record<string, unknown>>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > EMAIL_LIMITS.maxPartiesPerRole) return invalid('ACTIVITY_PARTY_INVALID', 'A party list must be an array of references within the supported size.', [role]);
  // The sender is required and singular (planning/36 section 9.1); recipient lists may be empty, and the platform decides at send time.
  if (role === 'from' && value.length !== 1) invalid('ACTIVITY_PARTY_INVALID', 'An email needs exactly one sender.', [role]);
  const targets = facet.parties[role];
  if (value.length > 0 && targets === undefined) throw new DataverseError('The schema does not establish which tables may take this role; regenerate it.', { kind: 'configuration', feature: FEATURE, code: 'SCHEMA_FACT_MISSING', outcome: 'not-submitted', fieldPath: [role] });
  return value.map((entry, index) => {
    const path = [role, String(index)];
    // Owner amendment 48: in the sender role ONLY, a bare GUID string means a systemuser. The text is checked for GUID syntax here; whether it names a real systemuser is the platform's to say.
    if (typeof entry === 'string' && role !== 'from') invalid('ACTIVITY_REFERENCE_INVALID', 'Only the sender may be a plain id; a recipient is an { entity, id } reference.', path);
    const { entity, id } = typeof entry === 'string' ? plainSender(entry, path) : identity(entry, path);
    if (targets === undefined || !Object.hasOwn(targets, entity) || !Object.hasOwn(context.entities, entity)) invalid('ACTIVITY_PARTY_TARGET_UNSUPPORTED', 'This entity cannot take part in the email in this role.', path);
    const key = `${role}:${entity}:${id}`;
    if (seen.has(key)) invalid('ACTIVITY_PARTY_DUPLICATE', 'The same party appears twice in one role.', path);
    seen.add(key);
    return Object.freeze({ [`${(targets as Readonly<Record<string, string>>)[entity]}@odata.bind`]: `/${asDescriptor(context.entities[entity]).header.entitySetName}(${id})`, participationtypemask: MASK[role] });
  });
}

function partiesOf(context: WriteContext, facet: ReturnType<typeof facetOf>, input: Readonly<Record<string, unknown>>): readonly Readonly<Record<string, unknown>>[] {
  const seen = new Set<string>();
  return (['from', 'to', 'cc', 'bcc'] as const).flatMap((role) => partyList(context, facet, role, input[role], seen));
}

/** The record an email is about: only a table the facet lists, bound through the navigation the metadata names for it. */
function regardingBind(context: WriteContext, facet: ReturnType<typeof facetOf>, value: unknown, path: readonly string[]): { readonly name: string; readonly bind: string; readonly entity: string; readonly id: string; readonly primaryIdField: string } {
  const { entity, id } = identity(value, path);
  if (!Object.hasOwn(context.entities, entity)) return invalid('ACTIVITY_REGARDING_UNKNOWN', 'The regarding entity must be part of the client schema.', path);
  if (!Object.hasOwn(facet.regarding, entity)) return invalid('ACTIVITY_REGARDING_INELIGIBLE', 'An email cannot be about this table.', path);
  const header = asDescriptor(context.entities[entity]).header;
  return { name: `${facet.regarding[entity] as string}@odata.bind`, bind: `/${header.entitySetName}(${id})`, entity: header.logicalName, id, primaryIdField: header.primaryIdField };
}

/** `prioritycode` of the documented email priorities. */
const PRIORITY: Readonly<Record<string, number>> = Object.freeze({ low: 0, normal: 1, high: 2 });

/** The caller-assigned identifier of the draft: a GUID, lower-cased; `undefined` when not given. Malformed text is `ADDRESS_INVALID` before anything is sent. */
function requestedEmailId(options: unknown): string | undefined {
  const value = typeof options === 'object' && options !== null ? (options as { readonly id?: unknown }).id : undefined;
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !GUID.test(value)) return invalid('ADDRESS_INVALID', 'id must be a GUID.', ['id']);
  return value.toLowerCase();
}

function emailBody(context: WriteContext, input: unknown, template: boolean): Record<string, unknown> {
  if (!plain(input)) return invalid('ACTIVITY_INPUT_INVALID', 'The email input must be an object.', ['input']);
  exactKeys(input, template ? ['subject', 'body', 'from', 'to', 'cc', 'bcc'] : ['subject', 'body', 'from', 'to', 'cc', 'bcc', 'regarding', 'priority'], ['input']);
  const body: Record<string, unknown> = {};
  if (!template || input.subject !== undefined) body.subject = text(input.subject, 'subject', EMAIL_LIMITS.maxSubjectChars);
  if (!template || input.body !== undefined) body.description = text(input.body, 'body', EMAIL_LIMITS.maxBodyChars);
  // The SDK owns the direction of this flow: an outbound email.
  body.directioncode = true;
  if (input.from === undefined || input.to === undefined) invalid('ACTIVITY_PARTY_INVALID', 'An email needs from and to party lists.', [input.from === undefined ? 'from' : 'to']);
  const facet = facetOf(context);
  body.email_activity_parties = partiesOf(context, facet, input);
  if (!template && input.regarding !== undefined) {
    const regarding = regardingBind(context, facet, input.regarding, ['regarding']);
    body[regarding.name] = regarding.bind;
  }
  // Omitted, no prioritycode property is written at all, so the body stays byte-identical to a draft without a priority.
  if (!template && input.priority !== undefined) {
    if (typeof input.priority !== 'string' || !Object.hasOwn(PRIORITY, input.priority)) invalid('ACTIVITY_INPUT_INVALID', 'priority must be low, normal or high.', ['priority']);
    body.prioritycode = PRIORITY[input.priority as string];
  }
  return body;
}

/* ---------- requests ---------- */
async function post(context: WriteContext, path: string, body: unknown, options: ExecutionOptions, operation: string): Promise<ReadResponse> {
  const url = context.webApiUrl(path, undefined, FEATURE);
  return step(operation, () => executeWrite(context, { method: 'POST', url, bodyText: JSON.stringify(body), options, replay: false, feature: FEATURE }));
}

function expectCreated(response: ReadResponse): void {
  if (response.status !== 204 && response.status !== 201) throw mappingError('RESPONSE_STATUS_UNEXPECTED', 'The success response status is not one this operation maps.', response.status, undefined, FEATURE);
}

/** The identity of the record a create answered with; a failure to read it keeps its code but belongs to this feature. */
function identityOf(context: WriteContext, entitySetName: string, response: ReadResponse): string {
  try { return createdId(context.origin, VIEW(entitySetName), response); }
  catch (error) {
    if (isDataverseError(error)) throw mappingError(error.details.code, error.message, response.status, undefined, FEATURE);
    throw error;
  }
}

const emailRef = (id: string): EntityRef<'email'> => Object.freeze({ entity: 'email', id }) as unknown as EntityRef<'email'>;

/** 200 and 204 are the documented success statuses of the send operations; any other 2xx proves only that the request was received. */
function receipt(email: string, response: ReadResponse): SendEmailReceipt {
  return Object.freeze({
    kind: 'send-requested',
    email: emailRef(email),
    status: response.status === 200 || response.status === 204 ? 'accepted' : 'unknown',
    ...(response.requestId === undefined ? {} : { requestId: response.requestId }),
  }) as SendEmailReceipt;
}

/* ---------- attachments ---------- */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000) as unknown as number[]);
  return btoa(binary);
}

/** The whole attachment as base64. Blocks are a multiple of three bytes, so each encodes independently and the pieces concatenate to the exact encoding. Reading the source is cancellation-aware and its release is bounded. */
async function encode(data: unknown, signal: AbortSignal | undefined): Promise<{ readonly base64: string; readonly sizeBytes: number }> {
  // A signal that is already aborted never starts consuming the caller's source.
  if (signal?.aborted) throw new DataverseError('The attachment step was cancelled.', { kind: 'cancelled', feature: FEATURE, code: 'REQUEST_ABORTED', outcome: 'not-submitted' });
  const pieces: string[] = [];
  let sizeBytes = 0;
  const blocks = blocksOf(data, FEATURE, 3 * 1024 * 1024, signal);
  try {
    for (let block = await blocks.next(); !block.done; block = await blocks.next()) {
      sizeBytes += block.value.byteLength;
      if (sizeBytes > EMAIL_LIMITS.maxAttachmentBytes) invalid('ATTACHMENT_TOO_LARGE', 'The attachment exceeds the size this module buffers; larger content needs a File column.', ['data']);
      pieces.push(toBase64(block.value));
    }
  } finally { await blocks.return(); }
  if (sizeBytes === 0) invalid('ATTACHMENT_EMPTY', 'An attachment needs content.', ['data']);
  return { base64: pieces.join(''), sizeBytes };
}

function attach(context: WriteContext, email: string, input: unknown, options: unknown): Promise<AttachmentReceipt> {
  return guarded(context, () => step('email.attach', async () => {
    const execution = executionOf(options);
    const upload = validateUpload(input, FEATURE);
    const { base64, sizeBytes } = await encode(upload.data, execution.signal);
    const contentType = upload.contentType ?? 'application/octet-stream';
    const response = await post(context, 'activitymimeattachments', {
      subject: upload.name, filename: upload.name, mimetype: contentType, body: base64,
      objecttypecode: 'email', 'objectid_activitypointer@odata.bind': `/activitypointers(${email})`,
    }, execution, 'email.attach');
    expectCreated(response);
    const id = identityOf(context, 'activitymimeattachments', response);
    return Object.freeze({
      kind: 'created', id, recordRef: Object.freeze({ entity: 'activitymimeattachment', id }), email: emailRef(email),
      name: upload.name, contentType, sizeBytes, status: 'created',
    }) as unknown as AttachmentReceipt;
  }, email));
}

function send(context: WriteContext, email: string, options: unknown): Promise<SendEmailReceipt> {
  return guarded(context, () => step('email.send', async () => {
    const execution = executionOf(options);
    return receipt(email, await post(context, `emails(${email})/Microsoft.Dynamics.CRM.SendEmail`, { IssueSend: true }, execution, 'email.send'));
  }, email));
}

/* ---------- the module ---------- */
/** A handle over an existing draft. It holds no row data and sends nothing by itself. */
function handleOf(context: WriteContext, id: string): EmailHandle {
  return Object.freeze({
    id, recordRef: emailRef(id),
    attach: (attachment: unknown, attachOptions?: unknown) => attach(context, id, attachment, attachOptions),
    send: (sendOptions?: unknown) => send(context, id, sendOptions),
  }) as unknown as EmailHandle;
}

/** `client.activities.email.create(input, options?)`: persists a draft (the email and its parties in one deep insert) and returns its handle. */
export function emailCreate(context: WriteContext, input: unknown, options?: unknown): Promise<EmailHandle> {
  return guarded(context, () => step('email.create', async () => {
    const execution = executionOf(options, ['id']);
    const requested = requestedEmailId(options);
    const body = emailBody(context, input, false);
    // The email's primary key is `activityid`; it is written only when the caller named the draft.
    if (requested !== undefined) body.activityid = requested;
    const response = await post(context, 'emails', body, execution, 'email.create');
    expectCreated(response);
    const created = identityOf(context, 'emails', response);
    // The draft exists under the identity the response reports; when that is not the requested one the handle is not returned, and the evidence stays `unknown`.
    if (requested !== undefined && created !== requested) throw mappingError('MUTATION_IDENTITY_INVALID', 'The created email is not the one requested.', response.status, undefined, FEATURE);
    return handleOf(context, created);
  }));
}

/**
 * `client.activities.email.draft(ref)`: a handle over a draft that already exists (for example one a failed workflow reported through `draftEvidence`), so attaching and sending stay independent
 * operations. It performs no request and does not check that the draft exists; the first `attach` or `send` does.
 */
export function emailDraft(context: WriteContext, reference: unknown): Promise<EmailHandle> {
  return guarded(context, async () => {
    const { entity, id } = identity(reference, ['draft']);
    if (entity !== 'email') invalid('ACTIVITY_REFERENCE_INVALID', 'A draft reference names an email.', ['draft']);
    return handleOf(context, id);
  });
}

/**
 * `client.activities.email.draftEvidence(error)`: the explicit, read-only recovery accessor. For an error thrown by an email step it returns what the step left behind: the identity of the persisted
 * draft when it is known (a failed `attach` or `send`), otherwise `draft: 'unknown'` (a failed `create` or `sendFromTemplate` never has an identity to give, and none is invented).
 * It never throws and returns `undefined` for anything else. The evidence is never part of the error, its details, `toJSON` or logs; it reveals a record id, so keep it out of them yourself.
 */
export function emailDraftEvidence(_context: WriteContext, error: unknown): Promise<EmailDraftEvidence | undefined> {
  try { return Promise.resolve(typeof error === 'object' && error !== null && isDataverseError(error) ? registry().get(error) : undefined); }
  catch { return Promise.resolve(undefined); }
}

/** `client.activities.email.sendFromTemplate({ template, regarding, target }, options?)`: the documented `SendEmailFromTemplate` action. */
export function emailSendFromTemplate(context: WriteContext, input: unknown, options?: unknown): Promise<SendEmailReceipt> {
  return guarded(context, () => step('email.sendFromTemplate', async () => {
    const execution = executionOf(options);
    if (!plain(input)) return invalid('ACTIVITY_INPUT_INVALID', 'The input must be { template, regarding, target }.', ['input']);
    exactKeys(input, ['template', 'regarding', 'target'], ['input']);
    if (typeof input.template !== 'string' || !GUID.test(input.template)) invalid('ACTIVITY_TEMPLATE_INVALID', 'template must be the identifier of an email template.', ['template']);
    const regarding = regardingBind(context, facetOf(context), input.regarding, ['regarding']);
    const target = emailBody(context, input.target, true);
    // Microsoft Learn (SendEmailFromTemplate): the unbound action takes TemplateId (Edm.Guid), Regarding (a crmbaseentity) and Target (a crmbaseentity) and returns the email. Entity-typed parameters
    // carry their `@odata.type`; the regarding record is named by its primary key.
    const response = await post(context, 'SendEmailFromTemplate', {
      TemplateId: (input.template as string).toLowerCase(),
      Regarding: { '@odata.type': `Microsoft.Dynamics.CRM.${regarding.entity}`, [regarding.primaryIdField]: regarding.id },
      Target: { '@odata.type': 'Microsoft.Dynamics.CRM.email', ...target },
    }, execution, 'email.sendFromTemplate');
    const body = response.body;
    const id = isPlainRecord(body) && typeof body.activityid === 'string' && GUID.test(body.activityid) ? body.activityid.toLowerCase() : undefined;
    if (id === undefined) throw mappingError('MISSING_ENTITY_ID', 'The response did not identify the email the template action produced.', response.status, ['result'], FEATURE);
    return receipt(id, response);
  }));
}
