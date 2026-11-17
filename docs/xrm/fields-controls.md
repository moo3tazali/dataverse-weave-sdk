# Fields, controls, tabs and sections

A field is the form's handle on one attribute and its value. A control is one place that shows an attribute, or something that shows no attribute at all. One field can have several controls (a body control and a header control, for example), so the SDK keeps the two apart: `form.field(name)` for values, `form.control(name)` for presentation. Tabs and sections group controls, and a section belongs to its tab. All four come from the form descriptor, so a name outside it does not compile. Start with [typed forms](forms.md) if you have not bound a form yet.

Examples here use the generated account form and these imports:

<!-- snippet: examples/xrm/dom/fields.ts#fields-imports -->
```ts
import { choiceNumber, decimal, decimalToNumber, guid, isDataverseError, ref, type Guid } from 'dataverse-weave';
import type { FormHandle } from 'dataverse-weave/xrm';
import { AccountIndustry, AccountNewTags, AccountStatus } from '../../../dataverse.generated/index.js';
import { AccountMainForm } from '../../../dataverse.generated/forms/account-main.js';
// The handle type of one generated form: every method below is checked against its members.
type AccountForm = FormHandle<typeof AccountMainForm>;
```

## Field kinds and their values

The descriptor kind decides which handle you get and which values it accepts. The SDK validates a value before the host sees it and validates what the host returns before you do.

| Descriptor kind | Handle | `getValue()` | `setValue()` |
| --- | --- | --- | --- |
| Text, memo | `TextField` | `string \| null` | string within the generated maximum length |
| Boolean | `BooleanField` | `boolean \| null` | boolean |
| Integer, floating point | `NumberField` | `number \| null` | number; integers are checked against the 32-bit range |
| Money | `MoneyField` | `number \| null` | finite number |
| Decimal | `DecimalField` | `number \| null` | finite number |
| Date and time | `DateField` | `Date \| null` | `Date`; the handle also reports `behavior` |
| Choice | `ChoiceField` | known constant, `UnknownChoice` or `null` | constant of the field's own domain |
| Multi-select choice | `MultiChoiceField` | array of known or unknown values, or `null` | non-empty array without duplicates |
| Single lookup | `SingleLookupField` | `Guid<Target> \| null` | `Guid<Target>` or `null`, optional `{ name }` |
| Polymorphic lookup, owner, customer | `PolymorphicLookupField` | `EntityRef<Targets> \| null` | a reference naming one permitted target |
| Party list | `PartyListField` | every `EntityRef`, or `null` | permitted references, optional `{ names }` |

`null` clears every kind. Reading a single lookup yields the id, not a native array; the adapter builds the brace-delimited native value, never mutates what you pass, and rejects a host value with an unknown target or a nil id.

<!-- snippet: examples/xrm/dom/fields.ts#fields-scalars -->
```ts
export function fillScalars(form: AccountForm): void {
  form.field('name').setValue('Example Account'); // string | null, the generated maximum length is enforced
  form.field('numberofemployees').setValue(25); // integer: int32 range checked
  form.field('revenue').setValue(decimalToNumber(decimal('1250.25'))); // Money is a host number, not exact text
  form.field('newFoundeddate').setValue(new Date(2026, 0, 31)); // a native Date; the field reports its behavior
}
```

Host values stay native, which differs from the data client. Money and Decimal fields read and write JavaScript numbers, so the host form never claims exact arithmetic. Use the explicit `decimalToNumber` when you start from an exact value; it rejects an unsafe conversion unless you opt into loss. The [exact numerics guide](../guides/exact-numerics.md) explains the data-client side. Dates are native `Date` objects, and a `Date` created in another JavaScript realm (an iframe or a parent window, which `instanceof Date` rejects) is accepted because the check reads the internal date slot; an invalid `Date`, a lookalike object, a `Proxy` of a `Date` and a spoofed `Symbol.toStringTag` are rejected. The host's own `Date` object is passed through unchanged. The handle's `behavior` (`UserLocal`, `DateOnly` or `TimeZoneIndependent`) says how the platform interprets the value, and nothing converts it to another representation; see the [dates guide](../guides/dates-and-time.md).

<!-- snippet: examples/xrm/dom/fields.ts#fields-date-behavior -->
```ts
export function dateBehaviors(form: AccountForm): readonly string[] {
  return [form.field('newFoundeddate').behavior, form.field('newAlarm').behavior]; // 'DateOnly', 'TimeZoneIndependent'
}
```

Choices accept only the generated, domain-branded constants. A constant from another field's domain does not compile even when the numbers match. If you must write a number the schema does not list, `choiceValue(domain, number, { allowUnknown: true })` produces an explicit `ChoiceWrite` that names its domain. Reading never throws on an unlisted number: it yields `UnknownChoice` evidence. See the [lookups and choices guide](../guides/lookups-and-choices.md).

<!-- snippet: examples/xrm/dom/fields.ts#fields-choice -->
```ts
export function chooseIndustry(form: AccountForm): number | null {
  const industry = form.field('industrycode');
  industry.setValue(AccountIndustry.Accounting); // only constants of this field's own domain
  form.field('newTags').setValue([AccountNewTags.Red, AccountNewTags.Blue]); // multi-select keeps every value
  const current = industry.getValue(); // known constant, UnknownChoice evidence or null
  return current === null ? null : choiceNumber(current);
}
```

<!-- snippet: examples/xrm/dom/fields.ts#fields-unknown-choice -->
```ts
export function describeIndustry(form: AccountForm): string {
  const value = form.field('industrycode').getValue();
  if (value === null) return 'empty';
  // A number the generated domain does not list is evidence to show, never a value to write back.
  return typeof value === 'object' ? `unlisted ${value.value}` : `known ${value}`;
}
```

A single lookup takes the target's `Guid`; a polymorphic lookup takes a reference that names its target; a party list takes every permitted reference and never reduces to the first. The optional display `name` is passed to the host as is and never triggers a hidden read. Microsoft does not specify how an omitted name is displayed, so check that on a real client.

<!-- snippet: examples/xrm/dom/fields.ts#fields-lookups -->
```ts
export function assignRelations(form: AccountForm, contactId: Guid<'contact'>, userId: Guid<'systemuser'>): void {
  form.field('primarycontactid').setValue(contactId, { name: 'Example Contact' }); // single target: a Guid
  form.field('ownerid').setValue(ref('systemuser', userId)); // polymorphic: a reference that names its target
  form.field('to').setValue([ref('contact', contactId)]); // party list: every permitted reference, never first-only
  form.field('primarycontactid').setValue(null); // null clears every kind of field
}
```

### Read-only fields

Whether the host accepts `setValue` is a host fact, independent of the Web API write flags. Declare it in the form with `settable: false`, and the handle has no `setValue` at all. `statecode` is read-only in the host whatever the descriptor says: its handle type still offers `setValue`, and a call throws `FIELD_READONLY`. Declare `{ settable: false }` for it if you want the compiler to enforce it as well.

<!-- snippet: examples/xrm/dom/fields.ts#fields-read-only -->
```ts
export function readOnlyStatus(form: AccountForm): number | null {
  const status = form.field('statuscode').getValue(); // reading is always available
  // @ts-expect-error statuscode is declared settable: false in this form, so the handle has no setValue.
  form.field('statuscode').setValue(AccountStatus.Active);
  return status === null ? null : choiceNumber(status);
}
```

### Requirement level and submit mode

<!-- snippet: examples/xrm/dom/fields.ts#fields-required-submit -->
```ts
export function requireName(form: AccountForm): void {
  const name = form.field('name');
  name.setRequiredLevel('required'); // 'none' | 'required' | 'recommended'
  name.setSubmitMode('always'); // 'always' | 'dirty' | 'never'
}
```

Both take and return the Client API's own strings. `onChange`, `fireOnChange` and notifications on a field are covered in [events](events.md).

## Controls

A control handle exposes `getVisible`, `setVisible`, `getDisabled`, `setDisabled`, `getLabel`, `setLabel`, `setFocus` and `notifications`. It has no value methods and no scalar setters; those belong to the field. Requesting a control checks the descriptor first, because a control is not assumed to exist just because its column does. A control with no attribute behind it, such as a timeline, a spacer or a custom control, is opaque: addressable by name, with only the common members.

<!-- snippet: examples/xrm/dom/fields.ts#controls-basic -->
```ts
export function lockNameControl(form: AccountForm): void {
  const control = form.control('name'); // a control, not a field: one attribute can have several controls
  control.setDisabled(true);
  control.setLabel('Account name');
  control.notifications.set({ id: 'name-hint', level: 'ERROR', message: 'The name is locked.' });
  form.field('name').notifications.set({ id: 'name-field', level: 'ERROR', message: 'Check the name.' }); // every control of the field
}
```

<!-- snippet: examples/xrm/dom/fields.ts#controls-opaque -->
```ts
export function hideTimeline(form: AccountForm): void {
  form.control('timeline').setVisible(false); // addressable by name, with no attribute behind it
}
```

Notification scopes never share a registry: form notifications (`form.notifications`), field notifications (`field.notifications`, applied to every control bound to the attribute and answered with one `{ applied }` per control), control notifications (`control.notifications`) and global app notifications (`xrm.app.notifications`, in the [app page](app-utility-device-execution.md)). Use level `ERROR` for an error. A `RECOMMENDATION` is always sent through the host's `addNotification` call at the recommendation level, with its action buttons when you give `actions` and without them when you do not, so it is advisory and never blocks a save. Only `ERROR` uses the host's `setNotification`, which Microsoft documents as blocking the form from saving. `applied` is the host's own answer: the documented calls return a boolean, and only `true` is reported as applied (`false`, nothing or any other value is `applied: false`, so a rejected notification is not reported as shown). Whether a real host renders a recommendation without buttons is for a real-browser check; see the [XRM host guide](../xrm/host-guide.md).

## Tabs and sections

A tab handle controls visibility and expansion and gives access to its sections; a section handle controls visibility and lists its controls. A section name is looked up through its tab, so two tabs may each have a `GENERAL` section without ambiguity.

<!-- snippet: examples/xrm/dom/fields.ts#tabs-sections -->
```ts
export function revealContact(form: AccountForm): readonly string[] {
  const tab = form.tab('SUMMARY');
  tab.setVisible(true);
  tab.setExpanded(true);
  const section = tab.section('CONTACT'); // section names belong to their tab
  section.setVisible(true);
  return section.controls().map((control) => control.name);
}
```

<!-- snippet: examples/xrm/dom/fields.ts#tabs-optional -->
```ts
export function collapseDetails(form: AccountForm): boolean {
  const tab = form.tryTab('DETAILS'); // undefined when the host form has no such tab
  if (tab === undefined) return false;
  tab.setExpanded(false);
  return true;
}
```

## Failure and recovery

Rejected input never reaches the host. The error says which member failed in `details.fieldPath` and never includes the value.

| Code | Cause | Recovery |
| --- | --- | --- |
| `FIELD_VALUE_INVALID` | wrong kind of value, out of range, too long, duplicate multi-select value | validate or correct the value |
| `CHOICE_DOMAIN_INVALID` | a number outside the field's domain, or another field's constant | use the generated constant, or an explicit `ChoiceWrite` |
| `LOOKUP_TARGET_INVALID` | a table the lookup does not allow | use a permitted target |
| `FIELD_READONLY` | the host does not allow setting this field | stop writing it |
| `FORM_ATTRIBUTE_MISMATCH` | the host attribute type contradicts the descriptor | regenerate the form |
| `FORM_*_MISSING` | the host form lacks the member | use `try*`, or regenerate |

Most mistakes are caught earlier, by the compiler, before any host is involved. A control, tab or section name that the generated form does not list is reported against a short list of the valid names. A mistyped field name is reported against `FieldKey<DefinedForm<...>>`, followed by a second error on the next call in the chain (for example `setValue` does not exist on a union of every field type): read the first error, which names the offending string, and compare it with the names in the generated form file. A value of the wrong kind (a string for a money field, a bare number for a choice, a lookup target the field does not allow, any write to a field generated as not settable) is reported at the value. If a field you expect is missing, the form was generated before the field was added to it: regenerate.

<!-- snippet: examples/xrm/dom/fields.ts#fields-failure -->
```ts
export function trySetName(form: AccountForm, value: string): boolean {
  try {
    form.field('name').setValue(value);
    return true;
  } catch (error) {
    // FIELD_VALUE_INVALID: longer than the generated maximum length. The host was never called.
    if (isDataverseError(error) && error.details.code === 'FIELD_VALUE_INVALID') return false;
    throw error;
  }
}
```

<!-- snippet: examples/xrm/dom/fields.ts#fields-failure-test -->
```ts
export function fieldFailuresInTest(): readonly (boolean | string)[] {
  const host = createXrmTestHost({ schema, form: AccountMainForm });
  const form = host.context.form(host.form.context, AccountMainForm);
  host.form.userEdit('industrycode', 99); // a value this schema does not list
  return [trySetName(form, 'Example Account'), trySetName(form, 'x'.repeat(161)), describeIndustry(form)]; // [true, false, 'unlisted 99']
}
```

Missing members and the full code list are described in the [XRM host guide](host-guide.md). Microsoft documents the host side of values in the Client API references for [getValue](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/getvalue) and [setValue](https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/clientapi/reference/attributes/setvalue).
