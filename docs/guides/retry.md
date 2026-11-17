# Retry

The SDK retries a small, fixed set of failures and only for requests that cannot change anything. Reads are retried a bounded number of times. Writes, actions, batches and file transfers are never repeated unless you explicitly say, for one call, that repeating it is safe. This guide explains the defaults, how to tighten them, and what to do with the failures the SDK deliberately hands back to you.

## What to use, and why

Leave the defaults alone for reads. A transient gateway error or a throttling response during a read is the one case where repeating is both safe and usually what you want, and the SDK honors the server's `Retry-After` instead of inventing its own pace.

Do not build a retry loop around a write. A write that fails after it was sent might have been applied, and repeating it can create a second record or apply a change twice. The SDK therefore sends every write once and gives you the evidence (`kind`, `status`, `outcome`) to decide. When a write is genuinely idempotent, `replay: 'caller-asserted-idempotent'` lets the SDK repeat it under the same bounded policy, with your assertion recorded in the call.

## What is retried

| Request | Default | Repeated on |
| --- | --- | --- |
| Typed reads: `get`, `list`, `query`, `iterate`, `next`, `count`, `aggregate`, and the Search, SQL, views and FetchXML reads | Up to 3 attempts in 120 seconds | A lost connection (`TRANSPORT_FAILURE`), 429, 502, 503, 504 |
| Create, update, delete, upsert, relationship writes | Sent once | Only with `replay: 'caller-asserted-idempotent'`, on the same statuses |
| Actions, Custom APIs, generated Functions (including rollup calculation), email workflows, file and image transfers | Sent once | Never. A hand-authored Function descriptor can opt in to the read policy with `retry: 'safe-read'`; actions cannot |
| Batches and changesets | Sent once | Never; there is no replay option |
| `client.raw.request` | Sent once | Never |

An HTTP GET is not evidence of safety. Some Functions change server state (calculating a rollup column is one), so the generated operations do not inherit the read policy.

A raw request (`client.raw.request`) is sent once and never replayed. For a raw POST, PATCH, PUT or DELETE, a 408, 502 or 504 response has outcome `unknown`, because the server may already have processed it; reconcile before retrying. Nothing else is repeated: not a 400, 401, 403, 404, 409 or 412, not a request timeout, not an abort, not a validation, configuration or token error, and not a response that could not be mapped. A 401 invalidates the rejected token in the provider (so the next, separate call can obtain a fresh one) but the request that received it is never replayed, even a read.

Token acquisition is never part of this replay. If your bearer provider (or the built-in `clientCredentialsAuth`) fails, the provider was asked once, nothing was sent, and the failure is reported as a `kind: 'auth'` error with `outcome: 'not-submitted'`; a provider that throws something other than a `DataverseError` becomes `AUTH_TOKEN_UNAVAILABLE`. The same holds for an asserted-idempotent write. Retrying acquisition is the provider's own policy: the built-in provider makes one attempt and honours `Retry-After` through its cooldown.

## The default policy

The first retry waits a random time up to 500 ms, the second up to 1,000 ms, and so on, each capped at 30 seconds (exponential backoff with full jitter). If the server sent `Retry-After`, as seconds or as an HTTP date, that exact delay is used. The SDK never shortens a server's instruction to fit its budget: if `Retry-After` is longer than the time left in the 120-second budget, it stops and raises the `throttled` error with `retryAfterMs` set. These are SDK defaults, not Microsoft recommendations.

You can only tighten the policy: `maxAttempts` accepts 1 to 3 and `totalDeadlineMs` accepts at most 120,000. Any other value is rejected when the client is created.

<!-- snippet: examples/platform/retry.ts#imports -->
```ts
import { isDataverseError, type Guid } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

<!-- snippet: examples/platform/retry.ts#retry-client-policy -->
```ts
export function createObservedClient(): Client {
  return createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    // The defaults are 3 attempts within 120 seconds. You can only tighten them: 3 and 120_000 are the ceilings.
    retry: { maxAttempts: 2, totalDeadlineMs: 20_000 },
    diagnostics: (event) => {
      // Every event is safe to log: it carries counts, delays and statuses, never URLs, bodies or tokens.
      if (event.type === 'retry') console.warn(`retry #${event.attempt} in ${event.delayMs} ms (HTTP ${event.status ?? 'transport failure'})`);
    },
  });
}
```

The `diagnostics` callback receives a `retry` event for each repeat, with the attempt number, the delay and the status. The events are safe to log.

To turn retries off for one call, pass `retry: 'never'`:

<!-- snippet: examples/platform/retry.ts#retry-per-call -->
```ts
export async function readOnce(client: Client, id: Guid<'account'>) {
  // One attempt for this call, whatever the client policy says. Writes never need this: they are not retried anyway.
  return client.entity(Account).get(id, { retry: 'never' });
}
```

## Failure and recovery

### Throttling that outlasts the budget

A 429 whose `Retry-After` does not fit the remaining budget ends the read with a `throttled` error. The wait is now your decision. The example waits the time the server asked for and reads again once.

<!-- snippet: examples/platform/retry.ts#throttled-surface -->
```ts
export async function readWithOwnBackoff(client: Client, id: Guid<'account'>) {
  try {
    return await client.entity(Account).get(id);
  } catch (error) {
    // The SDK stops retrying when the server's Retry-After is longer than the time left in the retry budget.
    // It never shortens the wait: the decision, and the delay, are handed to you.
    if (isDataverseError(error, 'throttled')) {
      const waitMs = error.details.retryAfterMs ?? 30_000;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return client.entity(Account).get(id);
    }
    throw error;
  }
}
```

Service protection limits are per user and per time window, so the better fix for repeated 429s is usually to reduce concurrency or batch the work. See the Microsoft guidance below.

### A write is not retried

A create that receives a 503 fails with outcome `failed` and is not sent again. A create whose connection is lost fails with outcome `unknown`. In both cases the call returns control to you immediately, which is the point.

<!-- snippet: examples/platform/retry.ts#create-is-not-replayed -->
```ts
export async function createExactlyOnce(client: Client, name: string) {
  // No replay option: a create is sent once. A 503 or a lost response surfaces as an error you must interpret.
  return client.entity(Account).create({ newExternalref: `ref-${name}`, name });
}
```

If the failure is `unknown`, reconcile before you do anything else: the pattern is in [errors and outcomes](errors.md).

### Asserting that a replay is safe

`replay: 'caller-asserted-idempotent'` is available on the entity write options (create, update, delete, upsert) and on relationship writes. It uses the same attempts, backoff and deadline as reads. It is a statement about your data, not something the SDK can verify: an upsert by alternate key is a reasonable candidate, because running it twice leaves one record with the same values, while a plain create is not.

Replay never hides uncertainty. Once an attempt may have been applied, any later failure is reported with outcome `unknown`, even if a later attempt received a clean rejection, because the earlier attempt could still have committed. A 502, 504 or 408 answer to a write is treated the same way even without replay, since a gateway or a timed-out origin cannot prove the request was not processed.

<!-- snippet: examples/platform/retry.ts#replay-idempotent-upsert -->
```ts
export async function upsertWithReplay(client: Client, reference: string) {
  const accounts = client.entity(Account);
  const key = accounts.byKey(Account.Keys.new_externalref_key, { newExternalref: reference });
  try {
    // An upsert by alternate key writes the same values however many times it runs, so you may assert that replaying it is safe.
    // The assertion is yours: the SDK cannot verify it, and plug-ins on the table can still make a repeat observable.
    return await accounts.upsert(key, { name: 'Example Account' }, { replay: 'caller-asserted-idempotent' });
  } catch (error) {
    // After a replay an earlier attempt may have committed, so a later "rejected" answer is reported as outcome "unknown".
    if (isDataverseError(error) && error.details.outcome === 'unknown') {
      const current = await accounts.get(key, (q) => q.select('name'));
      if (current !== null) return { kind: 'found-after-unknown-outcome' as const, name: current.name };
    }
    throw error;
  }
}
```

### Timeouts are not retried

A request that exceeds `timeoutMs` fails with `REQUEST_TIMEOUT` and is not repeated: the SDK cannot tell a slow server from a lost one, and for a write the outcome is `unknown`. Raise `timeoutMs` for a deliberately long call instead. Timeouts and cancellation are covered in [cancellation](cancellation.md).

## Retrying a long read: what you keep

Each page is its own request with its own retry budget. If a later page fails after its retries, the earlier pages are still valid, and the page you were on can call `next()` again. Do not assume that a retried page is a complete result: check `hasNext` and the count's `certainty` as described in [paging and counts](paging.md).

## Platform references

- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) describes the 429 responses and the `Retry-After` header the SDK honors.
- [Perform conditional operations](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api) explains why a 412 is never retried: the condition has to change first.

## Related guides

[Errors and outcomes](errors.md) defines `outcome`. [Cancellation](cancellation.md) covers timeouts and aborting a wait between attempts. [Batch](batch.md) shows how a batch reports uncertainty instead of retrying. [Testing](testing.md) shows a scripted transport that produces a 503 followed by a 200.
