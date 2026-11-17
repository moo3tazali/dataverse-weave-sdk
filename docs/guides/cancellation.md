# Cancellation and timeouts

Every network operation accepts an `AbortSignal` and a `timeoutMs`. The signal lets you abort a call from outside (a user typed another letter, a request handler was cancelled, a deadline expired). The timeout bounds a single HTTP attempt. This guide explains which one to use, and what an abort does and does not tell you about the server.

## What to use, and why

Use a signal for anything a person or a parent operation can walk away from. Use `AbortSignal.timeout(ms)` when you want one budget for the whole call, because a signal also covers the waits between retries, which `timeoutMs` does not. The per-attempt `timeoutMs` timer starts before the token is requested, so a slow token provider can consume it and fail the call with `REQUEST_TIMEOUT` and outcome `not-submitted`.

`timeoutMs` is per attempt. It defaults to 30 seconds and accepts at most 600 seconds. It exists so one stuck connection cannot hold a call forever; it is not a deadline for the whole operation. A call that retries can take several attempts, so a total deadline belongs in a signal.

A signal cancels what this process is waiting for. It cannot recall a request the server has already received. That is why a cancelled write carries an `outcome`, and why the safe response to an aborted write is to look, not to repeat.

## Reads

Aborting a read throws a `DataverseError` of kind `cancelled` with code `REQUEST_ABORTED`. Nothing was changed on the server, so the only decision is whether to start a new read. The search-as-you-type pattern aborts the previous request before starting the next:

<!-- snippet: examples/platform/cancellation.ts#imports -->
```ts
import { isDataverseError, type Guid } from 'dataverse-weave';
import { createBatch } from 'dataverse-weave/batch';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
```

<!-- snippet: examples/platform/cancellation.ts#abort-a-read -->
```ts
export async function searchAsYouType(client: Client, previous: AbortController | undefined, text: string) {
  previous?.abort();
  const controller = new AbortController();
  const page = await client.entity(Account).query((q) => q.select('name').where((f) => f.contains('name', text)).pageSize(20), { signal: controller.signal });
  return { controller, page };
}
```

For a hard limit on one call, combine a signal with a per-attempt timeout:

<!-- snippet: examples/platform/cancellation.ts#whole-operation-deadline -->
```ts
export async function readWithinFiveSeconds(client: Client, id: Guid<'account'>) {
  // timeoutMs bounds each HTTP attempt; a signal bounds the whole call, including the waits between retries.
  return client.entity(Account).get(id, { signal: AbortSignal.timeout(5_000), timeoutMs: 2_000 });
}
```

Iteration takes the same `signal`, and is also bounded by `maxItems` and `maxPages`. Without them the defaults are ceilings of 1,000 pages and 1,000,000 items, which exist to stop a runaway loop rather than to be a sensible limit for your screen. Set your own.

<!-- snippet: examples/platform/cancellation.ts#iterate-with-signal -->
```ts
export async function namesUntilStopped(client: Client, signal: AbortSignal): Promise<string[]> {
  const names: string[] = [];
  for await (const row of client.entity(Account).iterate((q) => q.select('name').pageSize(100), { signal, maxItems: 10_000 })) {
    names.push(row.name ?? '');
  }
  return names;
}
```

An iterator that is stopped by `break` simply stops fetching further pages. An iterator whose signal fires throws the `cancelled` error from the next `await`. Rows already yielded are valid, and the collection is partial, so do not present it as the full result. See [paging](paging.md) for how the cap and the page limits behave.

## Failure and recovery

### A timeout is not a cancellation

When `timeoutMs` elapses the error is not `cancelled`. It is kind `transport` with code `REQUEST_TIMEOUT`, because the SDK ended the attempt and not you. Its `outcome` is `not-submitted` if nothing had been sent, and `unknown` if the request had left the process. A read is repeated under the read policy (see [retry](retry.md)); a write is not. Treat a timeout on a write exactly like a lost connection.

### A cancelled write

The error carries the evidence of how far the request got. `not-submitted` means the signal fired before anything was sent, so it is safe to try again. Any other outcome means the server may have the request, so look before you write again.

<!-- snippet: examples/platform/cancellation.ts#cancelled-write -->
```ts
export async function createUnlessCancelled(client: Client, reference: string, signal: AbortSignal): Promise<'created' | 'never-sent' | 'check-the-row'> {
  try {
    await client.entity(Account).create({ newExternalref: reference, name: 'Example Account' }, { signal });
    return 'created';
  } catch (error) {
    if (!isDataverseError(error, 'cancelled')) throw error;
    // Cancelling stops this process from waiting. It does not undo a request the server already received.
    return error.details.outcome === 'not-submitted' ? 'never-sent' : 'check-the-row';
  }
}
```

The look is usually a read by a business key, as in the `unknown` outcome example in [errors and outcomes](errors.md). An [alternate key](alternate-keys.md) makes that read cheap, and an [upsert](writing-data.md) on the same key makes the repeat itself safe.

### A cancelled batch

A batch is sent as one request. If the signal fires before it is sent, nothing happened. If it fires afterwards, the SDK cannot know what the server did, so every operation in the report is `unknown`, and the changeset (if it was atomic) is either wholly applied or wholly absent. Read the report from the thrown error rather than assuming.

<!-- snippet: examples/platform/cancellation.ts#cancel-a-batch -->
```ts
export async function atomicRenameWithDeadline(client: Client, id: Guid<'account'>) {
  // A batch is sent as one request. If the signal fires after that, the thrown error carries a report whose operations are "unknown".
  return createBatch(client).atomic((tx) => {
    tx.update(Account, id, { name: 'Revised' });
  }, { signal: AbortSignal.timeout(10_000) });
}
```

The report, how to read it, and how to reconcile it are described in [batch](batch.md).

## What cancellation does not do

It does not roll back. It does not make an unknown outcome known. It does not shorten a `Retry-After` the server sent: a signal that fires while the SDK is waiting stops the wait at once and throws `cancelled`, but without a signal the SDK will wait for the time the server asked for, up to its budget. And it does not stop an `async` function you wrote around the call, so pass the same signal to everything in the chain.

## Platform references

- [Service protection API limits](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits) describes the request time limits and the 429 responses a long retry loop runs into.
- [Compose HTTP requests and handle errors](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors) explains why a lost response is ambiguous.

## Related guides

[Errors and outcomes](errors.md) defines `cancelled` and the four outcomes. [Retry](retry.md) covers what the SDK repeats between attempts. [Paging](paging.md) and [batch](batch.md) show the partial results a cancel can leave behind. [Testing](testing.md) shows how to produce a cancelled call without a network.
