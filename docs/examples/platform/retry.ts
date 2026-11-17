// #region imports
import { isDataverseError, type Guid } from 'dataverse-weave';
import { Account, createClient } from '../../dataverse.generated/index.js';
type Client = ReturnType<typeof createClient>;
// #endregion imports

// #region retry-client-policy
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
// #endregion retry-client-policy

// #region retry-per-call
export async function readOnce(client: Client, id: Guid<'account'>) {
  // One attempt for this call, whatever the client policy says. Writes never need this: they are not retried anyway.
  return client.entity(Account).get(id, { retry: 'never' });
}
// #endregion retry-per-call

// #region throttled-surface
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
// #endregion throttled-surface

// #region replay-idempotent-upsert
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
// #endregion replay-idempotent-upsert

// #region create-is-not-replayed
export async function createExactlyOnce(client: Client, name: string) {
  // No replay option: a create is sent once. A 503 or a lost response surfaces as an error you must interpret.
  return client.entity(Account).create({ newExternalref: `ref-${name}`, name });
}
// #endregion create-is-not-replayed
