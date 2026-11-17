// #region imports
import { isDataverseError, type Guid } from 'dataverse-weave';
import { createBatch } from 'dataverse-weave/batch';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region abort-a-read
export async function searchAsYouType(client: Client, previous: AbortController | undefined, text: string) {
  previous?.abort();
  const controller = new AbortController();
  const page = await client.entity(Account).query((q) => q.select('name').where((f) => f.contains('name', text)).pageSize(20), { signal: controller.signal });
  return { controller, page };
}
// #endregion abort-a-read

// #region whole-operation-deadline
export async function readWithinFiveSeconds(client: Client, id: Guid<'account'>) {
  // timeoutMs bounds each HTTP attempt; a signal bounds the whole call, including the waits between retries.
  return client.entity(Account).get(id, { signal: AbortSignal.timeout(5_000), timeoutMs: 2_000 });
}
// #endregion whole-operation-deadline

// #region iterate-with-signal
export async function namesUntilStopped(client: Client, signal: AbortSignal): Promise<string[]> {
  const names: string[] = [];
  for await (const row of client.entity(Account).iterate((q) => q.select('name').pageSize(100), { signal, maxItems: 10_000 })) {
    names.push(row.name ?? '');
  }
  return names;
}
// #endregion iterate-with-signal

// #region cancelled-write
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
// #endregion cancelled-write

// #region cancel-a-batch
export async function atomicRenameWithDeadline(client: Client, id: Guid<'account'>) {
  // A batch is sent as one request. If the signal fires after that, the thrown error carries a report whose operations are "unknown".
  return createBatch(client).atomic((tx) => {
    tx.update(Account, id, { name: 'Revised' });
  }, { signal: AbortSignal.timeout(10_000) });
}
// #endregion cancel-a-batch
