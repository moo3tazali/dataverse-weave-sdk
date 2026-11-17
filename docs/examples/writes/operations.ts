// #region imports
import { isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { createOperations, type OperationDescriptor } from 'dataverse-weave/operations';
import { Account, type Schema } from '../../dataverse.generated/index.js';
import { WhoAmIOperation } from '../../dataverse.generated/operations/index.js';
// #endregion imports

// #region unbound-function
export async function currentUser(client: DataverseClient<Schema>) {
  // WhoAmI is a Function: it is sent as a GET and never retried by default.
  const who = await client.operations.whoAmI();
  return { userId: who.UserId, businessUnitId: who.BusinessUnitId };
}
// #endregion unbound-function

// #region custom-api
export async function runCustomApi(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const result = await client.operations.newExampleCustomApi(
    {
      Target: 'SYN-001', // required by the API
      Mode: 'Fast', // an enum member name from the metadata
      Tags: ['a', 'b'],
      Customer: ref(Account, accountId),
      Address: { City: 'Example' }, // a complex type: Zip is nullable, so it can be left out
    },
    { timeoutMs: 60_000 },
  );
  return { message: result.Message, total: result.Total }; // Total is an exact Int64 string or null
}
// #endregion custom-api

// #region bound-operations
export async function boundOperations(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const account = ref(Account, accountId);
  // A bound operation takes the record it is bound to first.
  await client.operations.exampleBoundAction(account, { Reason: 'Quarterly review' });
  return client.operations.exampleBoundFunction(account); // DecimalString | null
}
// #endregion bound-operations

// #region ping-descriptor
export const PingFunction = {
  kind: 'function',
  name: 'new_Ping',
  parameters: {},
  result: { type: { kind: 'primitive', primitive: 'string' } },
  retry: 'safe-read', // a hand-written Function you know only reads; generated descriptors never carry this
} as const satisfies OperationDescriptor;
// #endregion ping-descriptor

// #region advanced-execute
export async function advancedExecute(client: DataverseClient<Schema>) {
  const operations = createOperations(client);
  const who = await operations.execute(WhoAmIOperation); // a generated descriptor, called dynamically
  const pong = await operations.execute(PingFunction, undefined, { retry: 'safe-read' });
  return { userId: who.UserId, pong };
}
// #endregion advanced-execute

// #region raw-operation
export async function rawOperation(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  // No descriptor: you name the operation and decode the response yourself. Never retried.
  return createOperations(client).executeRaw(
    { kind: 'action', name: 'new_RawExample', parameters: { Target: 'SYN-001', Customer: ref(Account, accountId) } },
    { decode: (response) => ({ status: response.status, body: response.body }) },
  );
}
// #endregion raw-operation

// #region operation-recovery
export async function runWithRecovery(client: DataverseClient<Schema>) {
  try {
    const result = await client.operations.newExampleCustomApi({ Target: 'SYN-001' });
    return { state: 'done' as const, message: result.Message };
  } catch (error) {
    if (!isDataverseError(error) || error.details.feature !== 'operation') throw error;
    switch (error.details.outcome) {
      case 'unknown':
        // The action may have run. It is never replayed for you: check its effects first.
        return { state: 'reconcile' as const };
      case 'succeeded':
        // The action ran, but its response did not match the generated shape.
        return { state: 'ran-unmapped' as const, code: error.details.code };
      case 'failed':
      case 'not-submitted':
        throw error;
    }
  }
}
// #endregion operation-recovery
