# Actions, functions and custom APIs

Use `client.operations.<name>(...)` to call a Dataverse action, function or custom API that your generated client knows about. Code generation reads the service's CSDL (`$metadata`) and emits one method per operation, with the parameter names, the value types and the result type taken from it. You pass an input object, not an operation name or parameter-name strings, and the result is typed.

Actions change data and are sent as POST. Functions are read-style calls sent as GET. A custom API follows whichever kind it was defined as. A bound operation takes the record it is bound to as its first argument, as a reference of exactly the right table.

<!-- snippet: examples/writes/operations.ts#imports -->
```ts
import { isDataverseError, ref, type DataverseClient, type Guid } from 'dataverse-weave';
import { createOperations, type OperationDescriptor } from 'dataverse-weave/operations';
import { Account, type Schema } from '../../dataverse.generated/index.js';
import { WhoAmIOperation } from '../../dataverse.generated/operations/index.js';
```

## Unbound operations

<!-- snippet: examples/writes/operations.ts#unbound-function -->
```ts
export async function currentUser(client: DataverseClient<Schema>) {
  // WhoAmI is a Function: it is sent as a GET and never retried by default.
  const who = await client.operations.whoAmI();
  return { userId: who.UserId, businessUnitId: who.BusinessUnitId };
}
```

An operation with no parameters takes only execution options (`signal`, `timeoutMs`, `maxResponseBytes`). An operation that declares parameters takes `(input, options?)`, and the input object is required even when every parameter is optional.

<!-- snippet: examples/writes/operations.ts#custom-api -->
```ts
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
```

The types follow the metadata. Required parameters are required keys and the rest are optional. An enum parameter takes the member's name. A table parameter takes a reference, typed to the declared table when the metadata names one. A complex parameter is an object whose nullable properties may be left out. Exact values stay exact: a bigint result is an `Int64String` and a decimal result is a `DecimalString`. Results mirror inputs: a nullable result may be `null`, an action that returns nothing resolves to `void`, and a table result is an `EntityRef`, not a row. If you need the row, read it with an ordinary query.

## Bound operations

<!-- snippet: examples/writes/operations.ts#bound-operations -->
```ts
export async function boundOperations(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  const account = ref(Account, accountId);
  // A bound operation takes the record it is bound to first.
  await client.operations.exampleBoundAction(account, { Reason: 'Quarterly review' });
  return client.operations.exampleBoundFunction(account); // DecimalString | null
}
```

### Operations bound to a collection

Some operations are bound to a table's whole collection rather than to one record (for example the Dataverse knowledge-article searches). A generated method for one of them takes **no record**: call it as `(input, options?)`, like an unbound operation, and the SDK addresses it as `<entity set>/<namespace>.<name>`. Passing a record to it is rejected before anything is sent (`OPERATION_TARGET_UNEXPECTED`). A descriptor marks this with `binding: { ...header, collection: true }`.

## Parameters, null and integer ranges

Whether a parameter may be left out and whether its value may be `null` are two separate facts, and the generated descriptor keeps both:

| Operation kind | Parameter | May be omitted | May be `null` |
| --- | --- | --- | --- |
| Function | not marked optional in the metadata | no (`OPERATION_INPUT_REQUIRED`) | if the metadata says it is nullable (the default) |
| Function | marked optional (`Core.OptionalParameter`) | yes | if nullable |
| Action | nullable (the default) or marked optional | yes | if nullable |
| Action | non-nullable and not marked optional | no | no |

A `null` that the parameter does not accept is `OPERATION_INPUT_INVALID`. In the generated types a required parameter is a required key, an optional one is an optional key, and `null` appears in the type only where it is valid.

An integer parameter or result keeps the width of its Edm type: `Edm.Byte` is 0 to 255, `Edm.SByte` -128 to 127, `Edm.Int16` and `Edm.Int32` their signed ranges. A value outside the range is rejected before sending (`OPERATION_INPUT_INVALID`), and a response outside it is a `mapping` error with outcome `succeeded`. A hand-written descriptor with no `edm` accepts any safe integer.

For a collection-valued result or complex-type property the metadata's `Nullable` facet applies to the **items**: null items are accepted only when the descriptor says `itemsNullable: true`, and the collection itself is never `null`. An empty result must be an explicit `value: []` envelope. Missing required result content, including an empty HTTP 200 or 204 response, is `MAPPING_RESULT_MISSING`; it preserves the observed HTTP success and never replays an action. An action with no result still accepts 204, and a metadata-declared nullable scalar or entity result may resolve to `null` on no content. The items of a collection **parameter** are never null.

## Composable collection Functions

Eligible generated composable collection Functions accept `{ query: q => ... }` in the existing execution-options position and return **projected readonly arrays**. The generator emits separate operation-scoped result facts bound to the exact operation and collection type; descriptor ABI v1 stays unchanged. A descriptor flag alone does not supply those facts. Entity composition requires its actual entity descriptor in the registered schema.

| Actual collection result | Approved query subset | Returned elements |
| --- | --- | --- |
| Registered entity | Typed select/where/orderBy/top | Real branded identity, selected fields with their actual categories, normal row metadata |
| CSDL complex type | Select actual properties; eq/ne on supported scalars, ordered comparisons on ordered scalars, bounded boolean predicates, scalar orderBy/top | Selected CSDL properties with their own codecs/nullability; no invented id, ETag or `$meta` |
| Primitive/enum | Top only | Exact scalar/member values, preserving declared item nullability |

`top` accepts 1–5,000; filters retain the existing 1,000-created/500-submitted-condition and depth bounds, selection is bounded and ordering admits at most 16 terms. Complex filters cannot compare nested objects, collections or binary values. Scalar collections have no `value` field, select or where. No composed result exposes Page/count/expand/page-size/continuation methods or proves completeness. Unsupported or foreign query plans reject before submission. GET composition does not enable retries.

In the synthetic generated fixture, `client.operations.exampleEntityCollection({ query: q => q.select('name').top(2) })` projects registered rows; `exampleComplexCollection({ query: q => q.select('City').where(f => f.eq('City', 'Synthetic')) })` returns the structural City projection; `exampleScalarCollection({ query: q => q.top(2) })` returns exact DecimalString elements. These illustrate actual CSDL-derived generated names, not dynamic string dispatch. Calls without `query` preserve their original signatures and results, including EntityRef collections. Parameterized or record-bound methods keep input/target before the options object. Synthetic fixtures do not certify a real service's operation availability or composability.

The generated descriptors live in `operations/index.ts` of the generated folder, not in the folder's main `index.ts`: import `WhoAmIOperation` from `dataverse.generated/operations/index.js`. The `client.operations` methods do not need them.

## What the types reject

<!-- snippet: examples/writes/operations-negative.ts#operations-rejected -->
```ts
export function operationsRejected(client: DataverseClient<Schema>, accountId: Guid<'account'>, contactId: Guid<'contact'>) {
  // @ts-expect-error Target is required by the custom API.
  void client.operations.newExampleCustomApi({ Mode: 'Fast' });
  // @ts-expect-error Slow is not a member of the example_mode enum.
  void client.operations.newExampleCustomApi({ Target: 'x', Mode: 'Slow' });
  // @ts-expect-error a bound operation takes the record it is bound to first.
  void client.operations.exampleBoundAction({ Reason: 'x' });
  // @ts-expect-error this operation is bound to account, so a contact reference is rejected.
  void client.operations.exampleBoundAction(ref(Contact, contactId), {});
  void accountId;
}
```

## Advanced: descriptors and raw operations

`createOperations(client)` from `dataverse-weave/operations` runs an operation from a descriptor you hold, which suits dynamic or hand-written cases. A bound descriptor requires `boundTo` in its options. A hand-written Function descriptor can declare `retry: 'safe-read'` when you know it only reads; generated descriptors never carry it, because metadata cannot prove that repeating a call is safe.

<!-- snippet: examples/writes/operations.ts#ping-descriptor -->
```ts
export const PingFunction = {
  kind: 'function',
  name: 'new_Ping',
  parameters: {},
  result: { type: { kind: 'primitive', primitive: 'string' } },
  retry: 'safe-read', // a hand-written Function you know only reads; generated descriptors never carry this
} as const satisfies OperationDescriptor;
```

<!-- snippet: examples/writes/operations.ts#advanced-execute -->
```ts
export async function advancedExecute(client: DataverseClient<Schema>) {
  const operations = createOperations(client);
  const who = await operations.execute(WhoAmIOperation); // a generated descriptor, called dynamically
  const pong = await operations.execute(PingFunction, undefined, { retry: 'safe-read' });
  return { userId: who.UserId, pong };
}
```

For an operation that is not in your metadata at all, `executeRaw` takes a name and plain parameter values and gives your `decode` function the exact-parsed response. Only the decoder's output is returned.

<!-- snippet: examples/writes/operations.ts#raw-operation -->
```ts
export async function rawOperation(client: DataverseClient<Schema>, accountId: Guid<'account'>) {
  // No descriptor: you name the operation and decode the response yourself. Never retried.
  return createOperations(client).executeRaw(
    { kind: 'action', name: 'new_RawExample', parameters: { Target: 'SYN-001', Customer: ref(Account, accountId) } },
    { decode: (response) => ({ status: response.status, body: response.body }) },
  );
}
```

Raw names follow the Dataverse addressing rule: an **unbound** function or action is addressed by its bare name (`WhoAmI()`, `POST new_RawExample`), and a function with no arguments still carries its parentheses. An operation **bound** to a record (`boundTo`) is addressed with its full name, which defaults to the `Microsoft.Dynamics.CRM` namespace; pass `namespace` only for a bound operation or an action from another namespace. An unbound function must not be namespace-qualified (Microsoft Learn, "Use Web API functions"), so `executeRaw` refuses a `namespace` on an unbound function with `OPERATION_REQUEST_INVALID` before anything is sent.

## Failure and recovery

Operations are not retried by default and actions are never retried. A GET function is not "safe to repeat" just because it is a GET: a function can change state (for example the rollup calculation in [rollups](rollups.md)). Errors carry `feature: 'operation'`.

Invalid input or an invalid descriptor is rejected before sending (`not-submitted`, for example `OPERATION_INPUT_INVALID`, and the message never echoes your values). A server rejection is `failed`. A lost response after the request left is `unknown`: an action may have run and you must check its effects before calling it again. A success the SDK cannot map to the declared result shape is a `mapping` error with `outcome: 'succeeded'`: the operation ran.

<!-- snippet: examples/writes/operations.ts#operation-recovery -->
```ts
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
```

Operations are not available as batch operations in V1; call them outside a [batch](batch.md). When a custom API changes in Dataverse, regenerate your client so the method and its types follow; see [schema drift](schema-drift.md) and [code generation](codegen.md).

## Verification status

The URLs, bodies and result mapping for actions, functions and custom APIs follow Microsoft's documentation and are verified against synthetic protocol tests. They have not yet been certified against a live Dataverse environment.

## Platform references

- [Use Web API actions](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-actions)
- [Use Web API functions](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-functions)

## Related guides

[Writing data](writing-data.md), [rollups](rollups.md), [errors](errors.md), [retries](retry.md), [generated client](generated-client.md).
