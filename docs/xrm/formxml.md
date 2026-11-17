# FormXML

FormXML is the XML definition of a model-driven form: its tabs, sections, controls, header, footer and subgrids. Codegen can read a FormXML file and produce the same typed form descriptor you would otherwise declare by hand, so the membership of a form is taken from the form itself instead of being copied into your config. Everything downstream is shared with manual forms: validation, emission, `defineForm` and the typed form handle described in [typed forms](forms.md).

FormXML is read at generation time only. The runtime package never parses XML, never fetches a form definition and never reads one from the server. What ships to the browser is the generated descriptor.

## The only source

The reader implements the official Microsoft FormXml schema and nothing else. It relies on the documented structure `form > tabs > tab > columns > column > sections > section > rows > row > cell > control`, plus `header`, `footer` and `hiddencontrols > data`; on the documented attributes `id`, `name`, `classid`, `datafieldname`, `isunbound` and `indicationOfSubgrid`; on the subgrid parameter `TargetEntityType`; and on the documented ClassId table of the `control` element. The FormXml schema and that table are published on Microsoft Learn (retrieved 2026-10-06), and the `FormXml` column belongs to the [systemform table](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform). There are no heuristics, no unofficial schemas and no guesses: what the schema does not state is not derived.

Export the form from your solution or read the `FormXml` column of the system form, and save the XML as a UTF-8 file in your workspace. A document whose root is `form`, or a `systemform` wrapper that contains a `form` and a `formid`, is accepted.

## Configure a form from FormXML

A form entry with a `formXml` key is derived from that file. Only these keys are allowed:

```json
{
  "output": "./src/dataverse.generated",
  "entities": ["account", "contact"],
  "forms": [
    {
      "name": "account-main",
      "entity": "account",
      "formXml": "forms/account-main.xml",
      "id": "00000000-0000-0000-0000-0000000000f1",
      "partyLists": { "to": ["account", "contact"] },
      "quickViews": { "PrimaryContact": { "entity": "contact", "fields": ["fullname", "emailaddress1"] } }
    }
  ]
}
```

`name` is the form's name: a letter followed by letters, digits, `_` or `-`, at most 64 characters, unique across all forms ignoring case. It becomes the file `forms/account-main.ts` and the export `AccountMainForm`. `entity` is the table's logical name and must be one of the selected `entities`. `formXml` is a path relative to the config file. `id` is optional; when the document carries a `formid` the two must agree, and the id is stored on the descriptor so the host form's identity is checked when you bind it. `partyLists` and `quickViews` carry what a single FormXML cannot express, as described below.

The keys a document already provides, `attributes`, `controls`, `tabs` and `subgrids`, cannot also be declared on a `formXml` entry, and an unknown key is refused (`CODEGEN_CONFIG_INVALID`). Manual forms stay fully supported next to FormXML forms in the same config, and the two share one name space, so a duplicate name is an error. Use a manual declaration when you have no FormXML file or want full control over a form's members.

```sh
npx dvwe generate
npx dvwe check
```

`generate --offline` reproduces the output from the stored metadata state, and `check` compares the generated files with what the current config and FormXML files would produce. See the [codegen guide](../guides/codegen.md) and the [schema drift guide](../guides/schema-drift.md).

## What is derived

The document below is trimmed to its structure. Controls are what the form shows; the `datafieldname` attribute binds a control to an attribute.

```xml
<systemform>
  <formid>{00000000-0000-0000-0000-0000000000f1}</formid>
  <form>
    <tabs>
      <tab name="SUMMARY" id="{00000000-0000-0000-0000-000000000003}">
        <columns><column width="100%"><sections>
          <section name="GENERAL" id="{00000000-0000-0000-0000-000000000002}">
            <rows>
              <row><cell id="{00000000-0000-0000-0000-000000000011}">
                <control id="name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" datafieldname="name" />
              </cell></row>
              <row><cell id="{00000000-0000-0000-0000-000000000012}">
                <control id="primarycontactid" classid="{270BD3DB-D9AF-4782-9025-509E298DEC0A}" datafieldname="primarycontactid" />
              </cell></row>
              <row><cell id="{00000000-0000-0000-0000-000000000013}">
                <control id="Contacts" classid="{E7A81278-8635-4D9E-8D4D-59480B391C5B}" indicationOfSubgrid="true">
                  <parameters><TargetEntityType>contact</TargetEntityType></parameters>
                </control>
              </cell></row>
              <row><cell id="{00000000-0000-0000-0000-000000000014}">
                <control id="to_field" classid="{CBFB742C-14E7-4A17-96BB-1A13F7F64AA2}" datafieldname="to" />
              </cell></row>
              <row><cell id="{00000000-0000-0000-0000-000000000015}">
                <control id="map" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_foundeddate" />
              </cell></row>
            </rows>
          </section>
        </sections></column></columns>
      </tab>
    </tabs>
    <header id="{00000000-0000-0000-0000-000000000004}">
      <rows><row><cell id="{00000000-0000-0000-0000-000000000016}">
        <control id="header_name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" datafieldname="name" />
      </cell></row></rows>
    </header>
    <hiddencontrols>
      <data id="new_tags" datafieldname="new_tags" />
    </hiddencontrols>
  </form>
</systemform>
```

| In the document | In the descriptor |
| --- | --- |
| A control bound by `datafieldname` to a selected field a host form can expose | an attribute of that name |
| A control whose `classid` is a documented field control, bound to such a field | a control that names its attribute (`name`, `header_name`) |
| Every control with a usable `id`, in a tab, section, `header` or `footer` | an addressable control, so header and footer controls are controls too |
| A `tab` with a `name`, and its `section`s with names | a tab and its sections, with the section's controls in document order |
| A control with the grid `classid` or `indicationOfSubgrid="true"` | a subgrid; its target is the `TargetEntityType` table when it is selected |
| `hiddencontrols > data` bound to a selected field | an attribute, with no control |
| The `formid` of a `systemform` wrapper | the form id |

Reading a form this way gives header, footer and hidden controls without any special code in your scripts: a header control is `form.control('header_name')` and a hidden attribute is `form.field('new_tags')`. Output is sorted by code unit, so the same document produces the same descriptor whatever the order of its tabs and sections, and the notes below are sorted too.

## What cannot be derived

A single FormXML does not hold everything a typed form needs, and the reader never invents it.

Quick view fields are not in the form. A quick view control names a quick view form, and the fields it shows belong to that other form. Party list targets are not in the form either: they come from the attribute's metadata. Declare both under `quickViews` and `partyLists` in the config. Until you do, the quick view control and the party list control stay opaque: addressable by `id`, bound to no field.

A control whose `classid` is not in the documented field-control table, such as a custom or PCF control, is opaque as well. It stays addressable and is bound to no attribute; if it names a selected field, that field still becomes an attribute of the form. Controls bound to a field that is not selected or not exposable on a host form, and unbound controls (`isunbound`), are opaque. A subgrid whose target is not a selected table stays untyped. Events, navigation, display conditions, form libraries and custom control parameters are not interpreted at all.

Controls with no usable `id`, and tabs or sections with no usable name, are skipped or left out of the structure, never guessed. Each decision is reported when you generate, as a sorted, deterministic note on standard output:

```text
note: form account-main: control map (F9A8A302-114E-466A-B582-6771B2AE0D92) is not a documented field control; it stays opaque
note: form account-main: party list control to_field (to) stays opaque; declare partyLists in the config to type it
```

## Use the derived form

A derived form is as typed as a manual one. Its opaque controls are addressable but have no value methods, and everything the document did not declare is a compile error.

<!-- snippet: examples/xrm/dom/formxml.ts#formxml-imports -->
```ts
import type { FormHandle, XrmContext } from 'dataverse-weave/xrm';
import type { Schema } from '../../../dataverse.generated/index.js';
import { AccountFormxmlForm } from '../../../dataverse.generated/forms/account-formxml.js';
```

<!-- snippet: examples/xrm/dom/formxml.ts#formxml-use -->
```ts
export function useDerivedForm(xrm: XrmContext<Schema>, executionContext: Xrm.Events.EventContext): number {
  const form = xrm.form(executionContext, AccountFormxmlForm); // generated from a FormXML file, used like any other form
  form.field('name').setValue('Example Account');
  form.control('header_name').setDisabled(true); // a control read from the form's header
  form.control('timeline').setVisible(false); // an opaque control: addressable by id, bound to no field
  form.tab('SUMMARY').section('GENERAL').setVisible(true); // tab and section names come from the document
  return form.subgrid('Contacts').selectedCount(); // the subgrid target (contact) came from TargetEntityType
}
```

<!-- snippet: examples/xrm/dom/formxml.ts#formxml-test -->
```ts
export function derivedFormInTest(): number {
  const host = createXrmTestHost({ schema, form: AccountFormxmlForm });
  const form = host.context.form(host.form.context, AccountFormxmlForm);
  form.control('timeline').setVisible(false);
  return host.form.subgrid('Contacts').handlers; // 0: the derived form is usable with the fake host, no document is read
}
```

## Bounded and hardened parsing

FormXML is untrusted input, so it is read by a deliberately narrow scanner, the same one codegen uses for service metadata, and never by a regular expression over the document. It is iterative, so nesting cannot exhaust the stack, and it is deterministic.

It rejects a DOCTYPE or any DTD, entity declarations, every entity reference except the five predefined ones and numeric character references, and processing instructions other than a leading XML declaration. Nothing is expanded, and nothing resolves a URL, reads another file or touches the network. Only UTF-8 is accepted, and namespace prefixes must be declared.

The bounds are fixed:

| Bound | Limit |
| --- | --- |
| FormXML file size, checked before reading | 4 MiB (4,194,304 bytes) |
| Document text | 8,388,608 characters |
| Element nesting depth | 64 |
| Elements | 200,000 |
| Attributes on one element | 64 |
| One attribute value | 16,384 characters |
| Members of one kind in a form | 2,000 |
| Forms in a config | 500 |

The file itself is read defensively. The `formXml` path is resolved relative to the config and must lie inside the workspace root after resolving real paths. A symbolic link, a missing file, a directory, a file over the limit and bytes that are not valid UTF-8 are all refused before any XML is parsed.

## No leakage into runtime code

Generated form files contain only membership: names, attribute bindings, tab and section structure and subgrid targets, in a `defineForm` call. They contain no XML, no ClassIds, no `datafieldname` values and no brace-delimited GUIDs. The only identifier that can reach a generated form is the form's own id, as a plain lowercase GUID, when the document or the config supplies one. The XML reader belongs to the separate codegen package, which a form script never imports; the bundle-closure checks in the authoritative certification pipeline verify that no codegen, Node built-in, or XML reader appears in the `/xrm` runtime closure.

## Failure and recovery

A FormXML problem stops generation before anything is written, with exit code 2 and the code on standard error. A hostile document leaves the output directory empty.

| Code | Meaning | Recovery |
| --- | --- | --- |
| `CODEGEN_CONFIG_INVALID` | a derived key (`attributes`, `controls`, `tabs`, `subgrids`) or an unknown key on a `formXml` entry, or a duplicate form name | remove the key; derive it or declare it manually, not both |
| `CODEGEN_FORMXML_PATH_UNSAFE` | the path leaves the workspace or is a symbolic link | keep the file inside the workspace as a regular file |
| `CODEGEN_FORMXML_UNREADABLE` | missing, a directory, over 4 MiB or not UTF-8 | re-export the form as UTF-8 and check the size |
| `CODEGEN_FORMXML_MALFORMED` | not well-formed XML, an unsupported construct or a bad encoding declaration | re-export; do not edit the XML by hand |
| `CODEGEN_FORMXML_DOCTYPE_REJECTED`, `CODEGEN_FORMXML_ENTITY_REJECTED` | a DTD, an entity declaration or an unknown entity reference | remove it; a real form export has none |
| `CODEGEN_FORMXML_TOO_LARGE` | text, depth, element or attribute bounds exceeded | split the form or re-export |
| `CODEGEN_FORMXML_INVALID` | wrong root, a `formid` that is not a GUID or disagrees with the configured `id`, a repeated control id, tab name or section name, an unselected `entity` or a bad form name | fix the document or the config |
| `CODEGEN_FORM_INVALID` | the derived form fails the shared form validation, for example a party list target that is not a selected table | add the table to `entities` or correct the declaration |

When the form changes in the designer, export it again and regenerate; `check` tells you the generated files are out of date. At runtime a form that no longer matches its descriptor fails with `FORM_ATTRIBUTE_MISSING` and its siblings, which [typed forms](forms.md#failure-and-recovery) shows how to handle. Whatever the document did not declare is a compile error, so a script cannot use a member the form does not have:

<!-- snippet: examples/xrm/dom/formxml.ts#formxml-negative -->
```ts
export function whatTheDocumentDidNotDeclare(form: FormHandle<typeof AccountFormxmlForm>): void {
  // @ts-expect-error revenue is bound by no control of this FormXML, so the derived form has no such field.
  form.field('revenue');
  // @ts-expect-error quick views cannot be derived from one FormXML; declare them under quickViews in the config.
  form.quickView('PrimaryContact');
  // @ts-expect-error the document has no section named NOPE.
  form.tab('SUMMARY').section('NOPE');
}
```
