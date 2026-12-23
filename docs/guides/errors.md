# Errors and outcomes

Every asynchronous call in the SDK either resolves with a result or rejects with a `DataverseError`. There is one error class, not a family of subclasses, and it carries a small set of stable fields in `error.details`. This guide explains what those fields promise, and how to turn them into the right decision, because the most important question after a failure is not "what went wrong" but "did my write happen".

## What to use, and why

Use `isDataverseError(error, kind?)` to recognise an SDK error and read `error.details`. The guard works on the shape of the error rather than on `instanceof`, so it also recognises an error thrown by another copy of the package, for example when an application loads both the ESM and the CommonJS build.

Branch on `details.kind` for the family, on `details.code` for the exact condition, and on `details.outcome` for what you know about the server. Never branch on `error.message`: it is written by the SDK to be read by a person, it can change between releases, and it deliberately omits anything the server said.

The kind and the outcome are string-literal unions, exported as the types `ErrorKind` and `ErrorOutcome`, so a `switch` over them can be checked for exhaustiveness.

The other fields are optional evidence: `feature` (which part of the SDK raised it), `status` and `odataCode` (what Dataverse answered), `retryAfterMs`, `requestIds` (the `req_id` and `x-ms-service-request-id` values, when the service sent them), `fieldPath` (where a validation or mapping problem is) and, for token acquisition, `authErrorCode`.


## Original Dataverse error evidence

Two plug-ins can both return Dataverse code `0x80040265` while one says “Insufficient available stock.” and another says “Purchase request is already completed.” Both remain `HTTP_REJECTED`; `details.code` is the SDK code and `details.odataCode` is the safely shaped Dataverse code. A generic Dataverse code does not identify a business rule.

`getServerErrorDetails(error)` explicitly retrieves selected server `code`, `message`, and, when the documented annotation is actually present and valid, `subErrorCode`. A message must be valid Unicode and at most 4,096 UTF-16 code units; an invalid or longer message is omitted, never truncated. A selected field that contains the active bearer token is also omitted. A Retry-After hint containing that token is omitted as well. The response is untrusted and may contain sensitive data. It is not safe to log or display automatically, nor a stable machine-readable business identifier. Custom plug-in sub-error codes can help when actually supplied, but annotations are optional and this SDK does not request them just to recover a message.

<!-- snippet: examples/platform/errors.ts#server-evidence -->
```ts
export function inspectBusinessRejection(error: unknown): string | undefined {
  if (!isDataverseError(error) || error.details.outcome !== 'failed') return undefined;
  const server = getServerErrorDetails(error);
  // Apply the application's disclosure policy before showing server?.message.
  return server?.message;
}
```

A normal typed update uses the same accessor:

<!-- snippet: examples/platform/errors.ts#server-update -->
```ts
export async function updateWithEvidence(client: Client, id: Guid<'account'>, name: string): Promise<void> {
  try {
    await client.entity(Account).update(id, { name });
  } catch (error) {
    if (isDataverseError(error)) {
      const server = getServerErrorDetails(error);
      // The application decides whether server?.message may be disclosed.
      void server;
    }
    throw error;
  }
}
```

This example only retrieves text: the application must decide whether disclosure is appropriate. Check `details.outcome` first. A later failure does not rule out an earlier uncertain write; reconcile `unknown` outcomes. Standard error messages, safe details, JSON serialization, diagnostics and normal inspection omit server evidence. The non-enumerable registered symbol supports ESM/CommonJS copies, but reflection, debugger tools or inspection with hidden properties can reveal it; it is not a security boundary. The SDK retains no raw response, headers, inner error or plug-in trace through this accessor. Native XRM host exceptions and Search's separate HTTP-200 service error payload are not treated as Web API error evidence.

For a NestJS exception filter, keep safe logging separate from the application-owned disclosure decision. Supply the mapping below to `HttpException` only after choosing your policy; do not forward arbitrary server messages.

<!-- snippet: examples/start/hosts/nest.ts#nest-error-boundary -->
```ts
import { HttpException } from '@nestjs/common';
/** Application-owned policy: only approved text can cross the API boundary. */
export function mapErrorForHttp(error: unknown, approved: ReadonlySet<string>): { status: number; message: string } {
  // Log only verified SDK-safe fields; do not log arbitrary exceptions or server evidence.
  if (isDataverseError(error) && error.details.outcome === 'failed') {
    const message = getServerErrorDetails(error)?.message;
    if (message !== undefined && approved.has(message)) return { status: 400, message };
  }
  return { status: 500, message: 'The request could not be completed.' };
}
/** Call from a Nest exception filter after writing any safe diagnostic. */
export function throwMappedHttpError(error: unknown, approved: ReadonlySet<string>): never {
  const body = mapErrorForHttp(error, approved);
  throw new HttpException(body.message, body.status);
}
```

Render only the approved response message as text, never raw HTML:

<!-- snippet: examples/platform/dom/render-error.ts#render-approved-message -->
```ts
export function renderApprovedMessage(target: HTMLElement, approvedMessage: string): void {
  target.textContent = approvedMessage;
}
```

## Original transport error cause

When the built-in Fetch adapter, binary stream reader, or a custom transport throws or rejects, the SDK normalizes the failure into a safe `DataverseError` (`TRANSPORT_FAILURE`, `RESPONSE_LIMIT_EXCEEDED`, or an HTTP error when a non-2xx head arrived before the body failed). To keep ordinary logs safe, the original thrown value is never copied into `error.message`, `error.details`, `Error.cause`, `JSON.stringify(error)`, `util.inspect(error)`, or SDK diagnostics.

`getTransportErrorCause(error)` explicitly retrieves the original thrown value when one was recorded. It is stored in a WeakMap outside the error object's own properties, preserves object identity and stack traces when applicable, supports non-`Error` thrown values, and remains independent of `getServerErrorDetails(error)` and `getBatchReport(error)`. It returns `undefined` when no transport cause exists (for example, ordinary HTTP rejections, validation errors, timeouts, or cancellations) or when the original thrown value itself was `undefined`.

<!-- snippet: examples/platform/errors.ts#transport-cause -->
```ts
export async function inspectTransportFailure(client: Client, id: Guid<'account'>): Promise<unknown> {
  try {
    await client.entity(Account).get(id, (q) => q.select('name'));
    return undefined;
  } catch (error) {
    if (isDataverseError(error)) {
      // Explicit opt-in diagnostic access; treat the returned value as untrusted and potentially sensitive.
      const cause = getTransportErrorCause(error);
      return cause;
    }
    throw error;
  }
}
```

Treat the returned value as untrusted and potentially sensitive: a host or runtime exception can contain tokens, URLs, cookies, or record data. Your application owns the decision of whether and how to log or disclose it. An original transport exception does not establish mutation outcome certainty: a failed write with `details.outcome === 'unknown'` may still have been processed by Dataverse and must be reconciled before retrying.

## The four outcomes

The outcome is the part of the model that prevents duplicate writes. It is assigned from what the SDK actually observed, never guessed.

| Outcome | What you know | What to do |
| --- | --- | --- |
| `not-submitted` | Nothing was sent: validation failed, the call was already aborted, or no token could be obtained. | Fix the cause and call again. Nothing can be duplicated. |
| `failed` | Dataverse answered and rejected the request. | Read `status` and `odataCode`; decide per kind. The write did not happen. |
| `succeeded` | Dataverse accepted the request, but the SDK could not use the response: the body did not match the schema, a create returned no identifier, or the response exceeded its size limit. | Do not repeat the write. The change exists; deal with the response. |
| `unknown` | The request may or may not have been processed: the connection was lost after sending, a timeout or abort fired after sending, or a gateway answered 502 or 504, or a timeout answered 408, to a write (a typed write, or a `client.raw.request` call whose method is not GET or HEAD). A raw GET or HEAD with the same status stays `failed`. | Reconcile before doing anything else. |

A batch is the clearest example. Its envelope can come back with HTTP 200 while individual operations failed, and an envelope that is lost leaves every operation `unknown`. Batches report this per operation: see [batch](batch.md).

## The ten kinds

| Kind | Raised when | Typical outcome |
| --- | --- | --- |
| `configuration` | A client option, URL, header or execution option is invalid, or a feature is unsupported for the configured client (for example Search on an impersonating client). | `not-submitted` |
| `auth` | A token could not be obtained: provider failure, rejected credentials, timeout. A Dataverse 401 is not this kind. | `not-submitted` |
| `query` | A query, filter, projection, key, payload or option failed local validation: unknown field, read-only field, URL too long. | `not-submitted` |
| `http` | Dataverse answered with an error status. `status` and `odataCode` hold the evidence; a 401 and a 403 are here. | `failed` |
| `concurrency` | The service answered 412: a specific ETag no longer matches, or a record with the same id or alternate key exists. `getDuplicateKind` tells them apart. | `failed` |
| `throttled` | The service answered 429. `retryAfterMs` holds the requested wait when it sent one. | `failed` |
| `transport` | No usable response: connection lost, timeout, response over the size limit, redirect outside the organization. | `unknown`, or `succeeded` when a successful head was seen |
| `mapping` | The call worked, but the answer could not be turned into a truthful result. | `succeeded` |
| `batch` | A batch envelope could not be correlated with its operations. | `unknown` |
| `cancelled` | The caller's `AbortSignal` fired. | `not-submitted` before sending, otherwise `unknown` |

The kind list is closed. The compiler rejects a comparison with a kind that does not exist, which makes a typo visible instead of silently never matching:

<!-- snippet: examples/platform/errors.ts#kinds-are-closed -->
```ts
export function kindsAreClosed(kind: ErrorKind): boolean {
  // @ts-expect-error 'protocol' is not an ErrorKind; the ten kinds are a closed union, so a typo cannot silently never match.
  return kind === 'protocol';
}
```

## Turning an error into a decision

The function below is a complete, exhaustive classification. It checks the outcome first, because a write that may have committed is never decided by its kind alone, and it keeps the HTTP status for the `http` kind, where a 401, a 403 and a 5xx need different handling.

<!-- snippet: examples/platform/errors.ts#imports -->
```ts
import { getDuplicateKind, getServerErrorDetails, getTransportErrorCause, isDataverseError, requireEtag, type ErrorKind, type Guid } from 'dataverse-weave';
import { createBatch, getBatchReport } from 'dataverse-weave/batch';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

<!-- snippet: examples/platform/errors.ts#error-classify -->
```ts
export type NextStep = 'fix-the-call' | 'check-credentials' | 'ask-for-access' | 'reload-and-merge' | 'wait-then-try-again' | 'check-the-schema' | 'reconcile-first' | 'stop' | 'rethrow';
export function nextStep(error: unknown): NextStep {
  if (!isDataverseError(error)) return 'rethrow';
  const { kind, outcome, status } = error.details;
  // A write that may have committed is never decided by its kind alone.
  if (outcome === 'unknown') return 'reconcile-first';
  switch (kind) {
    case 'configuration':
    case 'query':
      return 'fix-the-call';
    case 'auth':
      return 'check-credentials';
    case 'concurrency':
      return 'reload-and-merge';
    case 'throttled':
    case 'transport':
      return 'wait-then-try-again';
    case 'http':
      // An HTTP rejection keeps its status: 401 is a rejected token, 403 a missing privilege, 5xx a server fault.
      if (status === 401) return 'check-credentials';
      if (status === 403) return 'ask-for-access';
      return status !== undefined && status >= 500 ? 'wait-then-try-again' : 'fix-the-call';
    case 'mapping':
      return 'check-the-schema';
    case 'cancelled':
      return 'stop';
    case 'batch':
      return 'reconcile-first';
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}
```

Not every miss is an error. `get` resolves `null` when Dataverse reports that the record does not exist: a GUID with no record (`0x80040217`), or an alternate-key address that matches no row (`0x80060891`). A conditional `get` resolves `{ kind: 'not-found' }` in the same two cases. Any other 404, such as a missing parent in a related read, is an error, and so is a key that is not defined, a key that matches several records, a 403 or a 401.

## Failure and recovery

### A version conflict

When you pass `ifMatch: requireEtag(row)` and the row changed in the meantime, Dataverse answers 412 and the SDK raises a `concurrency` error with outcome `failed`. The SDK never retries a 412, because the same ETag can only fail again. Reload, merge, and decide. The concurrency recipe is in [concurrency and ETags](concurrency-etags.md).

<!-- snippet: examples/platform/errors.ts#update-conflict -->
```ts
export async function renameAccount(client: Client, id: Guid<'account'>, name: string): Promise<'updated' | 'changed-by-someone-else' | 'missing'> {
  const accounts = client.entity(Account);
  const row = await accounts.get(id, (q) => q.select('name'));
  if (row === null) return 'missing';
  try {
    await accounts.update(id, { name }, { ifMatch: requireEtag(row) });
    return 'updated';
  } catch (error) {
    // 412: the row changed after it was read. Reload and merge; sending the same ETag again can only fail again.
    if (isDataverseError(error, 'concurrency')) return 'changed-by-someone-else';
    throw error;
  }
}
```

### A duplicate or a stale ETag?

Dataverse answers 412 to three different refusals: a stale ETag, a primary id that is already taken, and an alternate key that is already taken. All three are `kind: 'concurrency'` with `code: 'PRECONDITION_FAILED'`, because nothing was written in any of them. `getDuplicateKind(error)` reads the server's own code and separates them.

| Refusal | `odataCode` | `getDuplicateKind` |
| --- | --- | --- |
| A record with this primary id exists | `0x80040237` | `'record'` |
| Another record holds these alternate key values | `0x80060892` | `'alternate-key'` |
| The ETag no longer matches | `0x80060882` | `undefined` |

<!-- snippet: examples/platform/errors.ts#duplicate-kind -->
```ts
export async function createAccountOnce(client: Client, accountId: Guid<'account'>, reference: string): Promise<'created' | 'id-taken' | 'reference-taken'> {
  try {
    await client.entity(Account).create({ newExternalref: reference, name: 'Example Account' }, { id: accountId });
    return 'created';
  } catch (error) {
    const duplicate = getDuplicateKind(error); // undefined for a stale ETag and for every other error
    // Only an authoritative refusal: with an unknown outcome, an earlier attempt of this same call may have created the record.
    if (duplicate === undefined || !isDataverseError(error) || error.details.outcome !== 'failed') throw error;
    return duplicate === 'record' ? 'id-taken' : 'reference-taken';
  }
}
```

When a create collides on both, Dataverse reports the primary id, so an exact repeat of a create that already succeeded is `'record'`. A match of a duplicate detection rule is a different refusal, `DUPLICATE_DETECTED`; see [duplicate detection](duplicate-detection.md).

The function also accepts the `error` of one operation of a [batch report](batch.md#reading-the-report), and it returns `undefined` for anything else you pass.

### An unknown outcome is not "catch and retry"

If a create is sent and the connection drops, the row may exist. Calling `create` again can produce a duplicate. The only safe sequence is to find out what happened first: look the row up by a key you control, and only create it if it is genuinely absent. The example uses an alternate key; see [alternate keys](alternate-keys.md).

<!-- snippet: examples/platform/errors.ts#unknown-outcome -->
```ts
export async function createOnce(client: Client, reference: string): Promise<'created' | 'created-by-an-earlier-attempt' | 'not-created'> {
  const accounts = client.entity(Account);
  try {
    await accounts.create({ newExternalref: reference, name: 'Example Account' });
    return 'created';
  } catch (error) {
    if (!isDataverseError(error) || error.details.outcome !== 'unknown') throw error;
    // The request left this process and no authoritative answer came back, so the row may exist.
    // Look it up by its alternate key before deciding anything; do not simply call create again.
    const key = accounts.byKey(Account.Keys.new_externalref_key, { newExternalref: reference });
    const existing = await accounts.get(key, (q) => q.select('name'));
    return existing === null ? 'not-created' : 'created-by-an-earlier-attempt';
  }
}
```

The same rule applies after a cancel or a timeout that fired once the request had been sent, and after a replayed write that finally failed: all of them report `unknown`.

### Missing is different from null

For an ordinary read, a selected column whose value is `null` maps to `null`. A selected column that is absent from the response is not `null`: it means the response no longer matches the generated schema, and the SDK raises a `mapping` error with code `MAPPING_FIELD_MISSING` and a `fieldPath` pointing at the row and column. The same family covers a lookup that points at a table outside the generated metadata (`MAPPING_LOOKUP_TARGET_DRIFT`) and a row without a usable identifier (`MISSING_ENTITY_ID`). A choice value that the generated code has never seen is not an error: it is returned as an `UnknownChoice` that keeps its number.

The outcome of a mapping error is `succeeded`. The request worked. Your choices are to regenerate the client against the current environment, narrow the `select`, or, for a column you deliberately treat as optional, read it through a decoder-based surface such as [FetchXML](fetchxml.md). The decision framework is in [schema drift](schema-drift.md).

<!-- snippet: examples/platform/errors.ts#mapping-drift -->
```ts
export async function accountNames(client: Client): Promise<readonly string[]> {
  try {
    const page = await client.entity(Account).query((q) => q.select('name').pageSize(50));
    // A selected nullable column that came back as null is null; a column that did not come back at all is an error below.
    return page.items.map((row) => row.name ?? '(no name)');
  } catch (error) {
    if (isDataverseError(error, 'mapping')) {
      // The server answered successfully (outcome "succeeded"), but the body no longer matches the generated schema.
      // details.code says what drifted (MAPPING_FIELD_MISSING, MAPPING_LOOKUP_TARGET_DRIFT, ...) and details.fieldPath where.
      throw new Error(`Regenerate or review the schema: ${error.details.code} at ${error.details.fieldPath?.join('.') ?? 'the row'}`);
    }
    throw error;
  }
}
```

### Batches report and throw

A batch whose operations fail individually still resolves with a report whose `outcome` is `known-failure` and whose operations say which one `failed`, which were `rolled-back` and which were `not-executed`. A batch whose envelope cannot be interpreted rejects with a `batch` or `transport` error that carries the best known evidence, which `getBatchReport(error)` retrieves. The evidence is deliberately not part of `toJSON()`, because it can contain identifiers and selected values.

<!-- snippet: examples/platform/errors.ts#batch-evidence -->
```ts
export async function renameInBatch(client: Client, id: Guid<'account'>): Promise<string> {
  try {
    const report = await createBatch(client).atomic((tx) => {
      tx.update(Account, id, { name: 'Revised' });
    });
    // Operation-level failures are reported, not thrown: look at every operation, not only at "did it throw".
    return report.outcome;
  } catch (error) {
    // Envelope-level failures are thrown, and the best evidence rides on the error.
    const report = getBatchReport(error);
    return report === undefined ? 'not-a-batch-error' : `${report.outcome}: ${report.operations.map((operation) => operation.outcome).join(', ')}`;
  }
}
```

### Partial collections and capped counts

A failure in the middle of a long read does not invalidate the pages you already have. The page whose `next()` failed is still usable, and calling `next()` again repeats that request. A page also tells you honestly how much it has: `hasNext` says more exists, and a count is a `CountResult` whose `certainty` is `exact`, `capped` (Dataverse stops counting at its documented limit of 5,000 and the SDK reports that limit) or `unknown`. A loop that stops early, or a capped count, must be reported as partial. See [paging and counts](paging.md).

## Logging safely

`error.details` is a closed set of safe fields, and `JSON.stringify(error)` serialises only the name, the SDK-written message and those details. The server's message may contain personal data and is omitted from those safe fields and serialization; it is available only through the explicit accessor described above. Raw requests, URLs, headers, bodies and tokens are not attached. Keep the `requestIds` when you have them: they are what Microsoft support asks for.

<!-- snippet: examples/platform/errors.ts#safe-logging -->
```ts
export function describeError(error: unknown): string {
  if (!isDataverseError(error)) return 'unexpected error';
  // details is a closed set of safe fields: no token, URL, request body, record value or server message.
  const { kind, code, outcome, status, requestIds, retryAfterMs } = error.details;
  return JSON.stringify({ kind, code, outcome, status, requestIds, retryAfterMs });
}
```

## Where the SDK throws something else

The small synchronous helpers (`guid`, `dateOnly`, `instant`, `wallClock`, `decimal`, `money`, `int64`, `requireEtag`, `entraObjectId`) validate their text immediately and throw a `TypeError` or `RangeError`. They are guards for values you construct, not network operations, so a bad literal is a programming or input error and not a `DataverseError`. `decimalToNumber` throws a `RangeError` when a conversion would lose precision. See [exact numerics](exact-numerics.md) and [dates and time](dates-and-time.md).

## Error codes

`details.code` is part of the public contract and is stable; the message is not. The tables below list every code the runtime throws, grouped by family, with the `details.kind` and `details.outcome` each one carries. Outcomes are defined in the four outcomes table above. Where a row lists two kinds or outcomes, the path that raises the code decides which applies. Codes named only in doc comments are not listed. The [troubleshooting guide](troubleshooting.md) maps the codes you are most likely to meet to a cause and a fix.

### Configuration and client setup

| Codes | Kind | Outcome |
|---|---|---|
| `CONFIG_INVALID`, `CONFIG_INVALID_URL`, `HEADER_INVALID`, `HEADER_PROTECTED`, `RAW_BODY_INVALID`, `RAW_BATCH_UNSUPPORTED`, `RETRY_POLICY_INVALID`, `LONG_QUERY_EXECUTOR_INVALID`, `CALLER_CONTEXT_UNSUPPORTED`, `CALLER_IDENTITY_INVALID`, `EXECUTION_OPTION_INVALID`, `TRANSFER_OPTION_INVALID`, `TRANSPORT_CAPABILITY_INVALID`, `MODULE_LOAD_FAILED`, `BATCH_CLIENT_INVALID`, `FETCHXML_CLIENT_INVALID`, `OPERATIONS_CLIENT_INVALID`, `BINARY_TRANSPORT_UNAVAILABLE` | `configuration` | `not-submitted` |
| `SCHEMA_INVALID`, `SCHEMA_ABI_UNSUPPORTED`, `SCHEMA_FACET_UNSUPPORTED`, `SCHEMA_FACT_MISSING` | `configuration` | `not-submitted` |
| `TABLE_ATOMIC_UNSUPPORTED`, `TABLE_UPSERT_UNSUPPORTED`, `TABLE_VERSION_CHECK_UNSUPPORTED` | `configuration` | `not-submitted` |
| `MUTATION_OPTION_INVALID`, `MUTATION_CONDITION_CONFLICT`, `DUPLICATE_DETECTION_INVALID` | `configuration` | `not-submitted` |
| `HOST_CAPABILITY_UNAVAILABLE`, `HOST_ORIGIN_MISMATCH`, `HOST_CONTEXT_INVALID` | `configuration` | `not-submitted` |
| `FORM_DESCRIPTOR_INVALID`, `FORM_ENTITY_MISMATCH`, `FORM_SCHEMA_MISMATCH`, `FORM_ATTRIBUTE_MISMATCH`, `FORM_ATTRIBUTE_MISSING`, `FORM_CONTROL_MISSING`, `FORM_NAVIGATION_ITEM_MISSING`, `FORM_TAB_MISSING`, `FORM_SECTION_MISSING`, `FORM_QUICKVIEW_MISSING`, `FORM_QUICKVIEW_NOT_LOADED`, `FORM_SUBGRID_MISSING` | `configuration` | `not-submitted` |

### Authentication

Token acquisition runs before the Dataverse request is sent, so these codes carry `not-submitted`.

| Codes | Kind | Outcome |
|---|---|---|
| `AUTH_CONFIG_INVALID`, `AUTH_CREDENTIALS_REJECTED`, `AUTH_TOKEN_REJECTED`, `AUTH_AUTHORITY_REJECTED`, `AUTH_TOKEN_RESPONSE_INVALID`, `AUTH_TOKEN_RESPONSE_LIMIT`, `AUTH_TOKEN_TRANSPORT`, `AUTH_TOKEN_TIMEOUT`, `AUTH_TOKEN_UNAVAILABLE` | `auth` | `not-submitted` |
| `AUTH_TOKEN_THROTTLED` | `throttled` | `not-submitted` |

### Local validation

Each row is raised before anything is sent, so the outcome is `not-submitted`.

| Family | Codes | Kind |
|---|---|---|
| Activities | `ACTIVITY_INPUT_INVALID`, `ACTIVITY_OPTION_INVALID`, `ACTIVITY_PARTY_DUPLICATE`, `ACTIVITY_PARTY_INVALID`, `ACTIVITY_PARTY_TARGET_UNSUPPORTED`, `ACTIVITY_REFERENCE_INVALID`, `ACTIVITY_REGARDING_INELIGIBLE`, `ACTIVITY_REGARDING_UNKNOWN`, `ACTIVITY_TEMPLATE_INVALID`, `ATTACHMENT_EMPTY`, `ATTACHMENT_TOO_LARGE` | `query` |
| Aggregates | `AGGREGATE_ALIAS_CONFLICT`, `AGGREGATE_ALIAS_DUPLICATE`, `AGGREGATE_ALIAS_INVALID`, `AGGREGATE_BUILDER_INVALID`, `AGGREGATE_COUNT_FIELD_INVALID`, `AGGREGATE_EMPTY`, `AGGREGATE_FIELD_UNSUPPORTED`, `AGGREGATE_GROUP_DUPLICATE`, `AGGREGATE_GROUP_UNSUPPORTED` | `query` |
| Aliases | `ALIAS_CONFLICT`, `ALIAS_DUPLICATE`, `ALIAS_FOREIGN_SCOPE`, `ALIAS_NAME_INVALID`, `ALIAS_NOT_ALLOWED` | `query` |
| Expansion | `EXPAND_ALIAS_CONFLICT`, `EXPAND_ALIAS_DUPLICATE`, `EXPAND_ALIAS_INVALID`, `EXPAND_BUILDER_INVALID`, `EXPAND_DEPTH_EXCEEDED`, `EXPAND_NAVIGATION_DUPLICATE`, `EXPAND_NESTED_COLLECTION_OPTIONS`, `EXPAND_NESTED_MANY_TO_MANY`, `EXPAND_OPTIONS_INVALID`, `EXPAND_TOO_MANY` | `query` |
| Filters | `FILTER_BUILDER_INVALID`, `FILTER_COLUMN_INCOMPATIBLE`, `FILTER_FUNCTION_FIELD_INVALID`, `FILTER_FUNCTION_INVALID`, `FILTER_FUNCTION_VALUE_INVALID`, `FILTER_LAMBDA_UNSUPPORTED`, `FILTER_LIST_EMPTY`, `FILTER_LIST_TOO_LONG`, `FILTER_NEGATION_UNSUPPORTED`, `FILTER_NULL_VALUE`, `FILTER_OPERATOR_UNSUPPORTED`, `FILTER_PREDICATE_FOREIGN`, `FILTER_PREDICATE_INVALID`, `FILTER_TOO_COMPLEX`, `FILTER_TOO_MANY_CONDITIONS`, `FILTER_VALUE_INVALID` | `query` |
| Fields | `FIELD_DESCRIPTOR_FOREIGN`, `FIELD_NOT_FILTERABLE`, `FIELD_NOT_READABLE`, `FIELD_UNKNOWN`, `FIELD_READONLY`, `FIELD_VALUE_INVALID`, `XRM_ARGUMENT_INVALID`, `FORM_MEMBER_UNKNOWN` | `query` |
| Keys and etags | `ADDRESS_INVALID`, `ETAG_INVALID`, `KEY_ADDRESS_REQUIRED`, `KEY_AMBIGUOUS`, `KEY_DESCRIPTOR_FOREIGN`, `KEY_MEMBER_MISSING`, `KEY_MEMBER_UNKNOWN`, `KEY_MEMBER_UNSUPPORTED`, `KEY_UNKNOWN`, `KEY_VALUE_CHARACTER_UNSUPPORTED`, `KEY_VALUE_INVALID` | `query` |
| Payloads and lookups | `ALTERNATE_KEY_PAYLOAD_MEMBER`, `CHOICE_DOMAIN_INVALID`, `LOOKUP_CLEAR_UNSUPPORTED`, `LOOKUP_NAVIGATION_MISSING`, `LOOKUP_REFERENCE_INVALID`, `LOOKUP_TARGET_INVALID`, `LOOKUP_TARGET_REQUIRED`, `PAYLOAD_EMPTY`, `PAYLOAD_FIELD_BINARY`, `PAYLOAD_FIELD_READONLY`, `PAYLOAD_FIELD_UNKNOWN`, `PAYLOAD_INVALID`, `PAYLOAD_NULL_NOT_ALLOWED`, `PAYLOAD_PRECISION_EXCEEDED`, `PAYLOAD_REQUIRED_MISSING`, `PAYLOAD_VALUE_INVALID`, `UPSERT_BRANCH_INVALID` | `query` |
| Relationships | `RELATIONSHIP_CARDINALITY_INVALID`, `RELATIONSHIP_CLEAR_UNSUPPORTED`, `RELATIONSHIP_TARGET_INVALID`, `RELATIONSHIP_TARGET_MISMATCH`, `RELATIONSHIP_TARGET_UNREGISTERED`, `RELATIONSHIP_UNKNOWN` | `query` |
| Definitions, entities and ordering | `DEFINITION_ENTITY_MISMATCH`, `DEFINITION_INVALID`, `ENTITY_DESCRIPTOR_INVALID`, `ENTITY_DESCRIPTOR_MISMATCH`, `ENTITY_UNKNOWN`, `CONDITIONAL_READ_CONFLICT`, `ORDER_DUPLICATE`, `ORDER_FIELD_UNSUPPORTED`, `ORDER_OPTIONS_INVALID`, `ROLLUP_FIELD_FOREIGN`, `ROLLUP_FIELD_INVALID`, `ROLLUP_FIELD_UNKNOWN`, `ROLLUP_HANDLE_INVALID`, `DUPLICATE_DETECTION_UNSUPPORTED` | `query` |
| Queries and iteration | `QUERY_BUILDER_INVALID`, `QUERY_OPTION_UNSUPPORTED`, `QUERY_PAGESIZE_INVALID`, `QUERY_TEXT_INVALID`, `QUERY_TOO_COMPLEX`, `QUERY_TOP_INVALID`, `QUERY_TOP_PAGESIZE_CONFLICT`, `ITERATE_OPTIONS_INVALID`, `ITERATION_LIMIT_EXCEEDED`, `IMAGE_FULL_UNAVAILABLE`, `IMAGE_SIZE_INVALID` | `query` |
| Binary sources | `BINARY_COLUMN_FOREIGN`, `BINARY_COLUMN_UNKNOWN`, `BINARY_CONTENT_TYPE_INVALID`, `BINARY_NAME_INVALID`, `BINARY_SOURCE_EMPTY`, `BINARY_SOURCE_INVALID`, `BINARY_SOURCE_TOO_LARGE`, `BINARY_UPLOAD_INVALID` | `query` |
| FetchXML | `FETCHXML_AGGREGATE_PAGING`, `FETCHXML_COUNT_INVALID`, `FETCHXML_DECODER_REQUIRED`, `FETCHXML_ENTITY_INVALID`, `FETCHXML_ENTITY_MISMATCH`, `FETCHXML_ENTITY_UNKNOWN`, `FETCHXML_OPTIONS_INVALID`, `FETCHXML_PAGE_SIZE_INVALID`, `FETCHXML_PAGING_LIMIT_EXCEEDED`, `FETCHXML_PAGING_OWNED`, `FETCHXML_ROOT_INVALID`, `FETCHXML_TOP_INVALID`, `FETCHXML_TOP_WITH_PAGING`, `FETCHXML_XML_FORBIDDEN`, `FETCHXML_XML_INVALID`, `FETCHXML_XML_REQUIRED`, `FETCHXML_XML_TOO_LARGE` | `query` |
| SQL | `SQL_AGGREGATE_KIND`, `SQL_ALIAS_DUPLICATE`, `SQL_ALIAS_INVALID`, `SQL_BUILDER_INVALID`, `SQL_BUILD_INVALID`, `SQL_COLUMN_INVALID`, `SQL_COLUMN_UNSUPPORTED`, `SQL_COUNT_NULLABLE`, `SQL_DECODER_REQUIRED`, `SQL_ENTITY_REQUIRED`, `SQL_ENTITY_UNKNOWN`, `SQL_ENTITY_UNREGISTERED`, `SQL_GROUP_BY_REQUIRED`, `SQL_JOIN_METADATA_MISSING`, `SQL_LIST_INVALID`, `SQL_OPERATOR_INVALID`, `SQL_OPTIONS_INVALID`, `SQL_OPTION_UNSUPPORTED`, `SQL_ORDER_INVALID`, `SQL_PAGE_SIZE_INVALID`, `SQL_PREDICATE_EMPTY`, `SQL_PREDICATE_INVALID`, `SQL_PREDICATE_TOO_LARGE`, `SQL_RAW_COLUMN_UNKNOWN`, `SQL_RAW_ENTITY_UNKNOWN`, `SQL_RAW_INVALID`, `SQL_RAW_JOIN_INVALID`, `SQL_RAW_REJECTED`, `SQL_RAW_ROOT_MISMATCH`, `SQL_RELATIONSHIP_FOREIGN`, `SQL_ROOT_DUPLICATE`, `SQL_ROOT_MISSING`, `SQL_SCOPE_SEALED`, `SQL_SELECT_INVALID`, `SQL_SELECT_MISSING`, `SQL_SOURCE_FOREIGN`, `SQL_SOURCE_INVALID`, `SQL_TOO_LARGE`, `SQL_TOO_MANY_SOURCES`, `SQL_VALUE_INVALID` | `query` |
| Search requests | `SEARCH_COLUMNS_INVALID`, `SEARCH_COLUMN_DUPLICATE`, `SEARCH_COLUMN_UNSUPPORTED`, `SEARCH_ENTITIES_INVALID`, `SEARCH_ENTITY_DUPLICATE`, `SEARCH_ENTITY_UNKNOWN`, `SEARCH_FACETS_INVALID`, `SEARCH_FACET_FIELD_UNSUPPORTED`, `SEARCH_FACET_FORM`, `SEARCH_FACET_INTERVAL`, `SEARCH_FACET_SORT`, `SEARCH_FACET_TIME_OFFSET`, `SEARCH_FACET_VALUES`, `SEARCH_FIELD_FOREIGN`, `SEARCH_FIELD_INVALID`, `SEARCH_FIELD_NOT_COMMON`, `SEARCH_FIELD_OUTSIDE_SELECTION`, `SEARCH_FILTER_EMPTY`, `SEARCH_FILTER_FIELD_UNSUPPORTED`, `SEARCH_FILTER_INVALID`, `SEARCH_FILTER_OPERATOR`, `SEARCH_FILTER_SCOPE`, `SEARCH_FILTER_TOO_LARGE`, `SEARCH_FILTER_VALUE`, `SEARCH_OPTION_INVALID`, `SEARCH_ORDER_INVALID`, `SEARCH_ORDER_REQUIRES_LUCENE`, `SEARCH_REQUEST_INVALID`, `SEARCH_REQUEST_RANGE`, `SEARCH_REQUEST_UNKNOWN_KEY`, `SEARCH_SKIP_LIMIT`, `SEARCH_TEXT_INVALID` | `query` |
| Views | `VIEW_DECODER_REQUIRED`, `VIEW_ENTITY_REQUIRED`, `VIEW_ENTITY_UNKNOWN`, `VIEW_ENTITY_UNREGISTERED`, `VIEW_ID_INVALID`, `VIEW_NOT_FOUND`, `VIEW_OPTIONS_INVALID`, `VIEW_TARGET_INVALID` | `query` |
| Operations | `OPERATION_ARGUMENTS_INVALID`, `OPERATION_DESCRIPTOR_INVALID`, `OPERATION_ENTITY_UNKNOWN`, `OPERATION_INPUT_INVALID`, `OPERATION_INPUT_REQUIRED`, `OPERATION_INPUT_UNEXPECTED`, `OPERATION_INPUT_UNKNOWN`, `OPERATION_OPTION_INVALID`, `OPERATION_QUERY_INVALID`, `OPERATION_REQUEST_INVALID`, `OPERATION_RESULT_FACTS_INVALID`, `OPERATION_RETRY_UNSUPPORTED`, `OPERATION_TARGET_UNEXPECTED` | `query` |

### Responses that do not match the schema

Each row is raised after a successful response, so the outcome is `succeeded`. The row for `MISSING_ENTITY_ID` shows where it is raised.

| Codes | Kind | Outcome |
|---|---|---|
| `MAPPING_ALIAS_RESERVED`, `MAPPING_ENTITY_MISMATCH`, `MAPPING_ENTITY_UNKNOWN`, `MAPPING_EXPANSION_CARDINALITY`, `MAPPING_EXPANSION_MISSING`, `MAPPING_FIELD_KIND`, `MAPPING_FIELD_MISSING`, `MAPPING_FIELD_TYPE`, `MAPPING_LOOKUP_ANNOTATION`, `MAPPING_LOOKUP_TARGET_DRIFT`, `MAPPING_LOOKUP_TARGET_MISMATCH`, `MAPPING_RESULT_INVALID`, `MAPPING_RESULT_MISSING`, `MAPPING_ROW_INVALID` | `mapping` | `succeeded` |
| `CONTINUATION_INVALID`, `MISSING_ENTITY_ID`, `BINARY_CONTINUATION_INVALID`, `BINARY_RESPONSE_INVALID`, `BINARY_SIZE_MISMATCH`, `FETCHXML_COOKIE_INVALID`, `FETCHXML_DECODE_FAILED`, `FETCHXML_ROW_INVALID`, `MUTATION_IDENTITY_INVALID`, `OPERATION_DECODE_FAILED`, `RESPONSE_STATUS_UNEXPECTED`, `SQL_DECODE_FAILED`, `SEARCH_ENTITY_UNEXPECTED`, `SEARCH_FACET_INVALID`, `SEARCH_HIT_INVALID`, `SEARCH_RESPONSE_INVALID`, `VIEW_DECODE_FAILED`, `VIEW_DEFINITION_INVALID`, `VIEW_NOT_FOUND_UNCONFIRMED`, `VIEW_ROW_INVALID` | `mapping` | `succeeded` |

### Transport, service and HTTP

| Code | Kind | Outcome |
|---|---|---|
| `HTTP_REJECTED` | `http` | `failed` |
| `SEARCH_SERVICE_ERROR` | `http` | `failed` |
| `DUPLICATE_DETECTED` | `http` | `failed` |
| `PRECONDITION_FAILED` | `concurrency` | `failed` |
| `RATE_LIMITED` | `throttled` | `failed` |
| `TRANSPORT_REDIRECT_REJECTED`, `TRANSPORT_RESPONSE_INVALID` | `transport` | `unknown` |
| `TRANSPORT_FAILURE` | `transport` | `unknown` (reported by the binary path) |
| `BINARY_SOURCE_FAILED` | `transport` | `unknown` |
| `BINARY_CONTENT_RANGE_INVALID`, `BINARY_DOWNLOAD_OVERRUN` | `transport` | `failed` |
| `BINARY_DOWNLOAD_TRUNCATED`, `RESPONSE_LIMIT_EXCEEDED` | `transport` | `succeeded` (the response arrived; the SDK refused its size or length) |
| `HOST_OFFLINE`, `HOST_OPERATION_FAILED` | `transport` | `not-submitted` unless the caller passes an outcome |

### Cancellation and timeouts

| Code | Kind | Outcome |
|---|---|---|
| `REQUEST_ABORTED` | `cancelled` | `not-submitted` before dispatch, `unknown` after |
| `REQUEST_TIMEOUT` | `transport` | `not-submitted` before dispatch, `unknown` after |

### Batch and bulk

Pre-dispatch batch validation is raised with kind `batch` and outcome `not-submitted`. Response-side codes are raised when the response cannot be read or correlated, so the outcome is `unknown`.

| Codes | Kind | Outcome |
|---|---|---|
| `BATCH_BODY_INVALID`, `BATCH_BOUNDARY_COLLISION`, `BATCH_BOUNDARY_INVALID`, `BATCH_BUILDER_BUSY`, `BATCH_BUILDER_CLOSED`, `BATCH_BUILDER_INVALID`, `BATCH_BUILDER_RETURN_INVALID`, `BATCH_CHANGESET_EMPTY`, `BATCH_CRYPTO_UNAVAILABLE`, `BATCH_EMPTY`, `BATCH_GET_IN_CHANGESET`, `BATCH_HEADER_INVALID`, `BATCH_HEADER_PROTECTED`, `BATCH_METHOD_INVALID`, `BATCH_OPTION_INVALID`, `BATCH_PLAN_FOREIGN`, `BATCH_PLAN_INVALID`, `BATCH_REF_ENTITY_MISMATCH`, `BATCH_REF_FOREIGN`, `BATCH_REF_FORWARD`, `BATCH_REF_INVALID`, `BATCH_REF_UNSUPPORTED`, `BATCH_RELATIONSHIP_PARENT_INVALID`, `BATCH_TOO_LARGE`, `BATCH_TOO_MANY_OPERATIONS`, `BATCH_URL_INVALID` | `batch` | `not-submitted` |
| `BATCH_MIME_BOUNDARY_DUPLICATE`, `BATCH_MIME_BOUNDARY_INVALID`, `BATCH_MIME_CONTENT_TYPE_INVALID`, `BATCH_MIME_EMPTY`, `BATCH_MIME_EMPTY_CHANGESET`, `BATCH_MIME_ENCODING_INVALID`, `BATCH_MIME_EPILOGUE_INVALID`, `BATCH_MIME_HEADER_DUPLICATE`, `BATCH_MIME_HEADER_INVALID`, `BATCH_MIME_NO_DELIMITER`, `BATCH_MIME_PART_INVALID`, `BATCH_MIME_PART_TYPE_INVALID`, `BATCH_MIME_PREAMBLE_INVALID`, `BATCH_MIME_TOO_LARGE`, `BATCH_MIME_TOO_MANY_HEADERS`, `BATCH_MIME_TOO_MANY_PARTS`, `BATCH_MIME_TRUNCATED`, `BATCH_CONTENT_ID_DUPLICATE`, `BATCH_CONTENT_ID_INVALID`, `BATCH_PART_FRAMING_AMBIGUOUS`, `BATCH_PART_LENGTH_MISMATCH`, `BATCH_STATUS_LINE_INVALID`, `BATCH_RESPONSE_INVALID`, `BATCH_CHANGESET_INCOMPLETE` | `batch` | `unknown` |
| `BULK_DUPLICATE_ID`, `BULK_EMPTY`, `BULK_ETAG_MISSING`, `BULK_FILTER_INVALID`, `BULK_ID_INVALID`, `BULK_ITEMS_INVALID`, `BULK_OPTION_INVALID`, `BULK_SCOPE_EXCEEDED`, `BULK_TOO_MANY_ITEMS` | `batch` | `not-submitted` |

Per-operation outcomes inside a batch are recorded on the batch report and do not throw on their own: `BATCH_RESPONSE_DUPLICATE`, `BATCH_RESPONSE_EXTRA`, `BATCH_RESPONSE_MISSING`, `BATCH_RESPONSE_INCONSISTENT`, `BATCH_CONTENT_ID_MISSING`, `BATCH_CONTENT_ID_UNKNOWN`, `BATCH_PART_OUTCOME_UNKNOWN`, `MAPPING_FAILED` (outcome `succeeded`) and `RESPONSE_JSON_INVALID` (outcome `succeeded`). A batch throws `BATCH_RESPONSE_INCONSISTENT` or `BATCH_CHANGESET_INCOMPLETE` only when the response cannot be correlated with the requests.

### Mixed kinds

| Code | Rows |
|---|---|
| `HOST_RESULT_INVALID` | `mapping`. Outcome is `failed` for read operations and for `user`, `organization` and `environment` operations, otherwise `unknown`. |
| `RESPONSE_SHAPE_INVALID` | `query` and `not-submitted` when raised while planning a batch; `mapping` and `succeeded` when raised for a FetchXML collection result. |
| `QUERY_URL_TOO_LONG` | `query` and `not-submitted` for typed reads; `configuration` and `not-submitted` for raw requests. |
| `REQUEST_ABORTED`, `REQUEST_TIMEOUT` | See the cancellation table above. |
| `HEADER_PROTECTED` | `configuration` on the client; `batch` inside a batch. |
| `XRM_ARGUMENT_INVALID`, `FIELD_READONLY`, `FIELD_VALUE_INVALID` | `query` and `not-submitted` in the XRM host as in the feature families. |

## Platform references

- [Compose HTTP requests and handle errors](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors) describes the error body, status codes and the request identifiers the SDK preserves.
- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) explains the 429 responses and `Retry-After`.
- [Count rows](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/count-rows) documents the capped count behind `CountResult`.
- [Perform conditional operations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api) explains the 412 behavior behind `concurrency` errors.

## Related guides

[Retry](retry.md) says which failures the SDK repeats for you and which it never will. [Cancellation](cancellation.md) covers the `cancelled` kind and timeouts. [Testing](testing.md) shows how to produce each of these errors deterministically. [Troubleshooting](troubleshooting.md) works from a symptom back to a cause.
