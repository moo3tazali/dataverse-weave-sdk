# Testing

You can test code that uses the SDK without a network, without credentials and without a Dataverse environment. The client takes an `HttpTransport`, and `dataverse-weave/testing` provides a scripted one that replays responses you list. That is enough to test your success paths, and, more importantly, the failure paths that are hard to produce against a real organization: a stale ETag, a lost response, an aborted call, a column that has gone missing.

## What to use, and why

Use the scripted transport for most tests. It runs the real client code (validation, mapping, retry policy, error classification) over responses you control, so what you assert is the SDK's behavior with your code and not a mock of it. Do not mock the client's methods: a mock returns whatever you tell it to, including values the SDK could never return, such as a number for a Money column, and it cannot reproduce an `unknown` outcome.

For anything the scripted transport cannot express (checking which request was sent, or losing a response after it was sent), write a small `HttpTransport` yourself. The interface is short, and the examples below show a recorder and a failure injector in a few lines.

Keep a small number of tests against a real, disposable environment for the things only it can tell you, such as the server's response to a query you wrote or the precise duplicate rules. Do those outside your normal test run, and never with production credentials.

## Success

<!-- snippet: examples/platform/testing.ts#imports -->
```ts
import assert from 'node:assert/strict';
import { guid, isDataverseError, requireEtag, type HttpRequest, type HttpTransport } from 'dataverse-weave';
import { createScriptedTransport } from 'dataverse-weave/testing';
import { Account, createClient } from '../../dataverse.generated/index.js';
```

A scripted client needs only a URL, a session provider (so no token is requested) and the transport. Setting `maxAttempts: 1` keeps a scripted failure from being retried, which makes the number of responses you script equal the number of requests.

<!-- snippet: examples/platform/testing.ts#test-client -->
```ts
const accountId = guid(Account, '00000000-0000-0000-0000-000000000001');
function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return { status, headers: { 'content-type': 'application/json', ...headers }, bodyText: JSON.stringify(body) };
}
function clientOver(transport: HttpTransport) {
  // No network, no credentials: a session provider and a transport you control. maxAttempts 1 keeps a scripted failure from being retried.
  return createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, transport, retry: { maxAttempts: 1 } });
}
```

Script the responses a call should receive, and assert on the typed result:

<!-- snippet: examples/platform/testing.ts#scripted-read -->
```ts
export async function readsTheRowItWasGiven(): Promise<void> {
  const client = clientOver(createScriptedTransport([jsonResponse(200, { accountid: accountId, name: 'Example Account', '@odata.etag': 'W/"7"' })]));
  const row = await client.entity(Account).get(accountId, (q) => q.select('name'));
  assert.equal(row?.name, 'Example Account');
  assert.equal(row?.id, accountId);
}
```

The scripted transport hands out responses in order. It does not check what was requested, so to assert on the request itself, wrap it in a recorder:

<!-- snippet: examples/platform/testing.ts#recording-transport -->
```ts
export function recordRequests(inner: HttpTransport): { readonly transport: HttpTransport; readonly requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  const transport: HttpTransport = {
    capabilities: inner.capabilities,
    send: (request) => {
      requests.push(request);
      return inner.send(request);
    },
  };
  return { transport, requests };
}
export async function updateSendsTheEtagItWasGiven(): Promise<void> {
  const { transport, requests } = recordRequests(createScriptedTransport([jsonResponse(200, { accountid: accountId, name: 'Before', '@odata.etag': 'W/"7"' }), { status: 204, bodyText: '' }]));
  const accounts = clientOver(transport).entity(Account);
  const row = await accounts.get(accountId, (q) => q.select('name'));
  assert.ok(row);
  await accounts.update(accountId, { name: 'After' }, { ifMatch: requireEtag(row) });
  assert.equal(requests[1]?.method, 'PATCH');
  assert.equal(requests[1]?.headers['If-Match'], 'W/"7"');
}
```

## Failure and recovery

Test what your code does when a call fails, because those branches rarely run in development. Each of the following produces one of the failures described in [errors and outcomes](errors.md) deterministically.

A stale ETag is a `concurrency` error with outcome `failed`, and the server's own message is not copied into the error (the assertion checks that, so a change that leaked it would fail your test):

<!-- snippet: examples/platform/testing.ts#failure-conflict -->
```ts
export async function staleEtagIsAConcurrencyError(): Promise<void> {
  const client = clientOver(createScriptedTransport([jsonResponse(200, { accountid: accountId, name: 'Before', '@odata.etag': 'W/"7"' }), jsonResponse(412, { error: { code: '0x80060882', message: 'private text that must not leak' } })]));
  const accounts = client.entity(Account);
  const row = await accounts.get(accountId, (q) => q.select('name'));
  assert.ok(row);
  const error = await accounts.update(accountId, { name: 'After' }, { ifMatch: requireEtag(row) }).then(() => undefined, (caught: unknown) => caught);
  assert.ok(isDataverseError(error, 'concurrency'));
  assert.equal(error.details.outcome, 'failed');
  assert.equal(JSON.stringify(error).includes('private text'), false);
}
```

A lost response is the case the `unknown` outcome exists for. The transport below accepts the request and then fails, so the SDK cannot know whether the write was applied. The test confirms the call was sent exactly once, which is the property that stops a duplicate create:

<!-- snippet: examples/platform/testing.ts#failure-lost-response -->
```ts
// A transport that accepts the request and then loses the connection: the situation the "unknown" outcome exists for.
const lostResponse: HttpTransport = {
  capabilities: { rawText: true, abort: true, headers: true, redirects: 'reject' },
  send: () => Promise.reject(new Error('connection reset')),
};
export async function lostCreateIsUnknownAndSentOnce(): Promise<void> {
  const { transport, requests } = recordRequests(lostResponse);
  const error = await clientOver(transport).entity(Account).create({ newExternalref: 'SYN-200', name: 'Example Account' }).then(() => undefined, (caught: unknown) => caught);
  assert.ok(isDataverseError(error, 'transport'));
  assert.equal(error.details.outcome, 'unknown');
  assert.equal(requests.length, 1);
}
```

A call that is already aborted never reaches the transport. This shows the `not-submitted` outcome, and that the transport saw no request:

<!-- snippet: examples/platform/testing.ts#failure-aborted-before-send -->
```ts
export async function abortedCallNeverReachesTheTransport(): Promise<void> {
  const { transport, requests } = recordRequests(createScriptedTransport([]));
  const controller = new AbortController();
  controller.abort();
  const error = await clientOver(transport).entity(Account).get(accountId, { signal: controller.signal }).then(() => undefined, (caught: unknown) => caught);
  assert.ok(isDataverseError(error, 'cancelled'));
  assert.equal(error.details.outcome, 'not-submitted');
  assert.equal(requests.length, 0);
}
```

A response that is missing a selected column is a `mapping` error, not a `null`. Missing and null are different facts, and an administrator removing a column is how this happens in practice; see [schema drift](schema-drift.md):

<!-- snippet: examples/platform/testing.ts#failure-schema-drift -->
```ts
export async function missingColumnIsMappingDriftNotNull(): Promise<void> {
  const client = clientOver(createScriptedTransport([jsonResponse(200, { accountid: accountId })]));
  const error = await client.entity(Account).get(accountId, (q) => q.select('name')).then(() => undefined, (caught: unknown) => caught);
  assert.ok(isDataverseError(error, 'mapping'));
  assert.equal(error.details.code, 'MAPPING_FIELD_MISSING');
  assert.equal(error.details.outcome, 'succeeded');
}
```

Reads recover from a gateway error under the default policy. This test allows a second attempt and scripts a 503 followed by success. The backoff delay is real, up to 500 ms for the first retry, so keep tests like this few. See [retry](retry.md).

<!-- snippet: examples/platform/testing.ts#retry-with-scripted-statuses -->
```ts
export async function readRecoversFromAGatewayError(): Promise<void> {
  const { transport, requests } = recordRequests(createScriptedTransport([{ status: 503, bodyText: '' }, jsonResponse(200, { accountid: accountId, name: 'Example Account' })]));
  // Allow a second attempt. The backoff delay is real (up to 500 ms for the first retry), so keep such tests few.
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, transport, retry: { maxAttempts: 2 } });
  const row = await client.entity(Account).get(accountId, (q) => q.select('name'));
  assert.equal(row?.name, 'Example Account');
  assert.equal(requests.length, 2);
}
```

## What the scripted transport does not do

It returns the responses in the order you gave them, regardless of the method or URL requested. When the script runs out, the transport throws a `RangeError` (`Scripted transport exhausted`), which the client reports as a transport failure, not as a test failure of its own: if you see an unexpected `transport` error in a test, check that you scripted enough responses. It refuses a body larger than the request's `maxResponseBytes`, as a real transport would. It follows no redirects. It has no clock: it does not simulate latency, so use a custom transport that waits, together with an `AbortSignal`, to test cancellation after a request is sent (see [cancellation](cancellation.md)).

It also cannot tell you that your OData is valid. The query and filter builders validate against your generated schema, so what you build is checked for shape locally, but only a real environment can say that the server accepts it.

## Testing code that runs in a form

Model-driven app code gets its own test host. `createXrmTestHost` from `dataverse-weave/testing/xrm` provides a fake `Xrm` object with forms, fields, controls and navigation that you can drive and inspect. See the [XRM host guide](../xrm/host-guide.md). It is for tests only, and it is not part of any production bundle; the size of its closure is in [performance and bundles](performance-and-bundles.md).

## Platform references

- [Compose HTTP requests and handle errors](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors) lists the status codes and error body to script.
- [Perform conditional operations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api) explains the 412 you script to test concurrency.
- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) describes the 429 and `Retry-After` behavior.

## Related guides

[Errors and outcomes](errors.md) defines what each test asserts. [Retry](retry.md) and [cancellation](cancellation.md) cover the policies under test. [Concurrency and ETags](concurrency-etags.md) explains the stale-ETag case. [Schema drift](schema-drift.md) explains the missing-column case. [Security](security.md) explains why tests need no credentials.
