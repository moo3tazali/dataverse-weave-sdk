# Schema drift

Drift is any difference between the schema your code was generated from and the environment it runs against. A column is removed, an option is added, a lookup gains a target table, or a column changes type. Dataverse environments change independently of your repository, so drift is a normal event rather than an exceptional one. The SDK's position is simple: detect it early, never repair it silently, and make every runtime consequence visible in the types.

## What to use and why

You have four choices, and they combine. Detect drift in CI with `check` or `diff` from [codegen](codegen.md). Accept it by regenerating and reviewing the diff, so the compiler shows every call site that changed. Tolerate the harmless kinds at runtime, because the runtime types already model them. Stop on the harmful kinds, because a mapping error is evidence, not noise.

The SDK never rewrites your schema at runtime, never downloads metadata at startup and never maps an unfamiliar value onto a familiar one. A guess that hides drift would corrupt data in a way no one notices.

## Detect and accept

`diff` marks each change as breaking or not. Removing a field, table, option, key or operation, or changing a field's type, writability, requiredness, lookup targets, precision or option domain, is breaking and will usually surface as a compile error after you regenerate. Added tables, fields and options are not breaking, but a new option still matters to code that handles every option explicitly. Regenerate with `generate`, read the diff of the committed folder and snapshot in your pull request, run the compiler, then deploy. `--offline` checks only that committed output reproduces from the committed snapshot. It cannot tell you whether an environment still matches.

## Tolerate: values newer than your code

An option added in the environment after generation is not in your generated constants. Reading such a row does not fail and does not pick a wrong member. The field type is a union of the known members, the explicit `unknown-choice` shape and `null`, so the compiler makes you decide what an unfamiliar value means.

<!-- snippet: examples/start/schema-drift.ts#drift-unknown-choice -->
```ts
/** A choice value added in the environment after generation arrives as an unknown choice, never as a wrong known member. */
export function industryLabel(row: Pick<AccountRow, 'industrycode'>): string {
  const value = row.industrycode;
  if (value === null) return 'no industry';
  if (typeof value === 'number') return `known industry ${value}`;
  return `industry ${choiceNumber(value)} is newer than the generated code`;
}
export async function readNewerChoice(): Promise<string> {
  const client = clientAnswering({ value: [{ accountid: ACCOUNT_ID, industrycode: 99 }] });
  const page = await client.entity(Account).query((q) => q.select('industrycode'));
  const row = page.items[0];
  return row === undefined ? 'no rows' : industryLabel(row);
}
```

Writing an unfamiliar value is a separate, deliberate step. A read-only unknown choice can never be passed back as a write. To store a number the generated code does not know, call `choiceValue` with the generated domain and `allowUnknown: true`. You accept the risk that the service rejects it.

<!-- snippet: examples/start/schema-drift.ts#drift-write-unknown-choice -->
```ts
/** Writing a choice value the generated code does not know is an explicit, domain-checked opt-in; the service still validates it. */
export function setNewerIndustry(client: ReturnType<typeof createClient>, value: number) {
  const industry = choiceValue(AccountIndustryDomain, value, { allowUnknown: true });
  return client.entity(Account).update(guid(Account, ACCOUNT_ID), { industrycode: industry });
}
```

## Missing is not null

A column that is present and empty reads as `null`. A column you selected that is absent from the response is a different fact: the schema and the service disagree. The SDK reports it as a mapping error instead of turning it into `null`, which would be indistinguishable from real empty data.

<!-- snippet: examples/start/schema-drift.ts#drift-missing-vs-null -->
```ts
export async function missingIsNotNull() {
  // The column is present and empty: the value is null.
  const present = clientAnswering({ value: [{ accountid: ACCOUNT_ID, name: null }] });
  const emptyRow = (await present.entity(Account).query((q) => q.select('name'))).items[0];
  // The column is absent although the projection asked for it: the schema and the service disagree.
  const absent = clientAnswering({ value: [{ accountid: ACCOUNT_ID }] });
  try {
    await absent.entity(Account).query((q) => q.select('name'));
    return { emptyName: emptyRow?.name, drift: undefined };
  } catch (error) {
    if (!isDataverseError(error, 'mapping')) throw error;
    const { code, outcome, fieldPath } = error.details; // MAPPING_FIELD_MISSING, 'succeeded', ['0', 'name'] (row index, then field)
    return { emptyName: emptyRow?.name, drift: { code, outcome, fieldPath } };
  }
}
```

The same rule covers other disagreements, each with a stable code in `details.code`: `MAPPING_FIELD_TYPE` when a value has the wrong kind, `MAPPING_LOOKUP_TARGET_MISMATCH` and `MAPPING_LOOKUP_TARGET_DRIFT` when a lookup names a table the metadata does not allow, and `MAPPING_EXPANSION_MISSING` or `MAPPING_EXPANSION_CARDINALITY` when an expanded relationship has a different shape. `details.fieldPath` names the row and field, and carries no data.

## Lookups that gain a target

A polymorphic lookup such as an owner or customer can come to point at a table you did not select. Lookups to a table outside the registry map to a mapping error with `MAPPING_LOOKUP_TARGET_DRIFT` rather than a made-up reference. Select the new table in `dataverse.config.json` and regenerate.

<!-- snippet: examples/start/schema-drift.ts#drift-lookup-target -->
```ts
export async function lookupTargetOutsideTheRegistry(): Promise<string> {
  const client = clientAnswering({
    value: [
      {
        accountid: ACCOUNT_ID,
        _parentcustomerid_value: '00000000-0000-0000-0000-0000000000b1',
        '_parentcustomerid_value@Microsoft.Dynamics.CRM.lookuplogicalname': 'lead',
      },
    ],
  });
  try {
    await client.entity(Account).query((q) => q.select('parentcustomerid'));
    return 'mapped';
  } catch (error) {
    if (!isDataverseError(error, 'mapping')) throw error;
    return error.details.code; // MAPPING_LOOKUP_TARGET_DRIFT: regenerate with the new target table selected
  }
}
```

## What drift does not break

Columns added to a table are invisible to your code until you regenerate, because the SDK only requests and maps the columns it knows about. Removed or renamed columns are the dangerous direction. A projection that names one is usually refused by the service, and that arrives as an HTTP error, while a default projection that expects it can end in `MAPPING_FIELD_MISSING`.

## Schema changes in generated code

Regeneration reflects the changed metadata exactly, whether you run a full generation or a targeted one with `--entity`. A removed attribute removes its field. A changed attribute type updates the field's type. A choice option that is added, relabelled or removed changes only the choice file. A removed relationship removes its navigation. A renamed schema name changes the exported name in the same file.

Generated files you edited by hand, and files the generator does not own, are never overwritten. The run stops with `CODEGEN_OWNERSHIP_CONFLICT` and leaves the edited file as it was. Restore the file from version control, or choose a fresh output root.

## Failure and recovery

A mapping error carries outcome `succeeded`. For a read, that means the service answered and the SDK refused to hand you a row it could not trust, so there is nothing to undo. For a write that asked for a returned row, it means the write was applied and only the result could not be mapped, so repeating the write is wrong. Read the record back by its key instead, and regenerate before the next release. Recovery follows the same order every time: stop on the code, run `diff` to find the change, regenerate, review, deploy. Never loosen your own types to make the error disappear.

Related guides: [generated client](generated-client.md) for what the types promise, [errors](errors.md) for the full vocabulary, [lookups and choices](lookups-and-choices.md) for writing them, and [troubleshooting](troubleshooting.md) for symptoms. Microsoft documents how [multi-select choice columns](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/multi-select-picklist) and [table metadata](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api) evolve.
