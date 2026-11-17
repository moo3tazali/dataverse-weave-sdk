// #region imports
import assert from 'node:assert/strict';
import { guid, isDataverseError, requireEtag, type HttpRequest, type HttpTransport } from 'dataverse-weave';
import { createScriptedTransport } from 'dataverse-weave/testing';
import { Account, createClient } from '../../dataverse.generated/index.js';
// #endregion imports

// #region test-client
const accountId = guid(Account, '00000000-0000-0000-0000-000000000001');
function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return { status, headers: { 'content-type': 'application/json', ...headers }, bodyText: JSON.stringify(body) };
}
function clientOver(transport: HttpTransport) {
  // No network, no credentials: a session provider and a transport you control. maxAttempts 1 keeps a scripted failure from being retried.
  return createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, transport, retry: { maxAttempts: 1 } });
}
// #endregion test-client

// #region scripted-read
export async function readsTheRowItWasGiven(): Promise<void> {
  const client = clientOver(createScriptedTransport([jsonResponse(200, { accountid: accountId, name: 'Example Account', '@odata.etag': 'W/"7"' })]));
  const row = await client.entity(Account).get(accountId, (q) => q.select('name'));
  assert.equal(row?.name, 'Example Account');
  assert.equal(row?.id, accountId);
}
// #endregion scripted-read

// #region recording-transport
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
// #endregion recording-transport

// #region failure-conflict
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
// #endregion failure-conflict

// #region failure-lost-response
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
// #endregion failure-lost-response

// #region failure-aborted-before-send
export async function abortedCallNeverReachesTheTransport(): Promise<void> {
  const { transport, requests } = recordRequests(createScriptedTransport([]));
  const controller = new AbortController();
  controller.abort();
  const error = await clientOver(transport).entity(Account).get(accountId, { signal: controller.signal }).then(() => undefined, (caught: unknown) => caught);
  assert.ok(isDataverseError(error, 'cancelled'));
  assert.equal(error.details.outcome, 'not-submitted');
  assert.equal(requests.length, 0);
}
// #endregion failure-aborted-before-send

// #region failure-schema-drift
export async function missingColumnIsMappingDriftNotNull(): Promise<void> {
  const client = clientOver(createScriptedTransport([jsonResponse(200, { accountid: accountId })]));
  const error = await client.entity(Account).get(accountId, (q) => q.select('name')).then(() => undefined, (caught: unknown) => caught);
  assert.ok(isDataverseError(error, 'mapping'));
  assert.equal(error.details.code, 'MAPPING_FIELD_MISSING');
  assert.equal(error.details.outcome, 'succeeded');
}
// #endregion failure-schema-drift

// #region retry-with-scripted-statuses
export async function readRecoversFromAGatewayError(): Promise<void> {
  const { transport, requests } = recordRequests(createScriptedTransport([{ status: 503, bodyText: '' }, jsonResponse(200, { accountid: accountId, name: 'Example Account' })]));
  // Allow a second attempt. The backoff delay is real (up to 500 ms for the first retry), so keep such tests few.
  const client = createClient({ url: 'https://example.crm.dynamics.com', auth: { kind: 'session' }, transport, retry: { maxAttempts: 2 } });
  const row = await client.entity(Account).get(accountId, (q) => q.select('name'));
  assert.equal(row?.name, 'Example Account');
  assert.equal(requests.length, 2);
}
// #endregion retry-with-scripted-statuses
