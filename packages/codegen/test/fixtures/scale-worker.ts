/** Bundled and run by scripts/p2-scale.mjs in a child process so peak memory is attributable to one generation. */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { buildDesiredState } from '../../src/emit/plan.js';
import { readScopes } from '../../src/emit/scopes.js';
import { resolveRoots } from '../../src/fs/safety.js';
import { acquireRawMetadata } from '../../src/metadata/client.js';
import { runtimeMetadataSource } from '../../src/metadata/source.js';
import { normalizeMetadata } from '../../src/normalize/entities.js';
import { withForms } from '../../src/forms/manual.js';
import { deriveFormFromXml } from '../../src/forms/formxml.js';
import { HOST_FORM_KINDS, type FormIr, type SchemaIr } from '../../src/ir/schema.js';
import { applyGeneration } from '../../src/ownership/apply.js';
import { operationsFromCsdl } from '../../src/operations/apply.js';
import { COMPOSABLE_OPERATIONS, OPERATIONS, OPERATION_TYPES, syntheticCsdl } from './csdl.js';
import { bearerAuth, documentedOwnerTenant, emailTenant, scaleEntityName, scaleTenant, syntheticTenant, tenantTransport } from './tenant.js';

const [countText, workspace, ...extras] = process.argv.slice(2);
const formsArgument = extras.includes('forms') ? 'forms' : undefined;
/** `operations` (synthetic tenant only) adds the P7 synthetic CSDL and selects the representative operations. */
const operationsArgument = extras.includes('operations');
/** `formxml` (synthetic tenant only, with `forms`) adds one form derived from a synthetic FormXML document. */
const formxmlArgument = extras.includes('formxml');
/** `synthetic` generates the account/contact fixture; a number generates that many scale entities. */
const synthetic = countText === 'synthetic';
const count = synthetic ? 2 : Number(countText);
if (!Number.isSafeInteger(count) || count < 1 || workspace === undefined) throw new Error('usage: scale-worker <count|synthetic> <workspace> [forms] [operations] [jsdoc] [scopes]');

/** `principals` (synthetic tenant only) also selects systemuser and team, the targets of the shared polymorphic `ownerid` navigation (OBS-10). */
const principalsArgument = extras.includes('principals');
/** `email` (synthetic tenant only) selects the email table with its party tables, so the generated schema carries the email facet the activities module requires. */
const emailArgument = extras.includes('email');
/** `owner` (synthetic tenant only) uses the owner metadata Microsoft documents (ownerid -> owner/principal, owninguser, owningteam) and selects systemuser, team and the owner table (OBS-10). */
const ownerArgument = extras.includes('owner');
const selection = synthetic ? [...new Set(['account', 'contact', ...(principalsArgument ? ['systemuser', 'team'] : []), ...(ownerArgument ? ['systemuser', 'team', 'owner'] : []), ...(emailArgument ? ['email', 'systemuser', 'lead', 'queue'] : [])])] : Array.from({ length: count }, (_, index) => scaleEntityName(index));
const marks: Record<string, number> = {};
const lap = (label: string, from: number) => { marks[label] = Math.round((performance.now() - from) * 10) / 10; };

await rm(workspace, { recursive: true, force: true });
const { mkdir } = await import('node:fs/promises');
await mkdir(workspace, { recursive: true });
const roots = await resolveRoots(workspace, path.join(workspace, 'generated'), path.join(workspace, 'state'));

const SYNTHETIC_FORMXML = `<form><tabs><tab name="SUMMARY" id="{00000000-0000-0000-0000-000000000010}"><columns><column width="100%"><sections>
<section name="GENERAL" id="{00000000-0000-0000-0000-000000000011}"><rows>
<row><cell><control id="name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" datafieldname="name"/></cell></row>
<row><cell><control id="industrycode" classid="{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}" datafieldname="industrycode"/></cell></row>
<row><cell><control id="new_foundeddate" classid="{5B773807-9FB2-42DB-97C3-7A91EFF8ADFF}" datafieldname="new_foundeddate"/></cell></row>
<row><cell><control id="primarycontactid" classid="{270BD3DB-D9AF-4782-9025-509E298DEC0A}" datafieldname="primarycontactid"/></cell></row>
<row><cell><control id="timeline" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}"/></cell></row>
<row><cell><control id="Contacts" classid="{E7A81278-8635-4D9E-8D4D-59480B391C5B}" indicationOfSubgrid="true"><parameters><TargetEntityType>contact</TargetEntityType></parameters></control></cell></row>
</rows></section></sections></column></columns></tab></tabs>
<header id="{00000000-0000-0000-0000-000000000012}"><rows><row><cell><control id="header_name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" datafieldname="name"/></cell></row></rows></header></form>`;

/** `forms` adds P6 form declarations: a fixed set for the synthetic tenant, or one form per entity (up to 20) holding every host-form field, a control per field, one section, a quick view and a subgrid at scale. */
function formsFor(ir: SchemaIr): readonly FormIr[] {
  if (synthetic) {
    return [{
      name: 'account-main', entity: 'account',
      attributes: ['creditlimit', 'industrycode', 'name', 'new_alarm', 'new_category', 'new_foundeddate', 'new_tags', 'numberofemployees', 'ownerid', 'parentcustomerid', 'primarycontactid', 'revenue', 'statecode', { name: 'statuscode', settable: false as const }].map((entry) => (typeof entry === 'string' ? { name: entry } : entry)),
      partyLists: [{ name: 'to', targets: ['account', 'contact'] }],
      controls: [{ name: 'name', attribute: 'name' }, { name: 'name_header', attribute: 'name' }, { name: 'primarycontactid', attribute: 'primarycontactid' }, { name: 'timeline' }],
      tabs: [{ name: 'DETAILS', sections: [] }, { name: 'SUMMARY', sections: [{ name: 'CONTACT', controls: ['primarycontactid'] }, { name: 'GENERAL', controls: ['name', 'name_header'] }] }],
      quickViews: [{ name: 'PrimaryContact', entity: 'contact', fields: ['emailaddress1', 'fullname'] }],
      subgrids: [{ name: 'Anything' }, { name: 'Contacts', target: 'contact' }],
    }];
  }
  return ir.entities.slice(0, 20).map((entity, index): FormIr => {
    const fields = entity.attributes.filter((attribute) => HOST_FORM_KINDS.has(attribute.kind));
    const next = ir.entities[(index + 1) % ir.entities.length]!;
    return {
      name: `${entity.logicalName}-main`, entity: entity.logicalName,
      attributes: fields.map((field) => ({ name: field.logicalName })),
      partyLists: [],
      controls: fields.map((field) => ({ name: `c_${field.logicalName}`, attribute: field.logicalName })),
      tabs: [{ name: 'MAIN', sections: [{ name: 'ALL', controls: fields.map((field) => `c_${field.logicalName}`) }] }],
      quickViews: [{ name: 'Related', entity: next.logicalName, fields: ['new_name'] }],
      subgrids: [{ name: 'Related', target: next.logicalName }],
    };
  });
}

let started = performance.now();
const source = runtimeMetadataSource('https://example.crm.dynamics.com', bearerAuth, tenantTransport(synthetic ? (emailArgument ? emailTenant() : ownerArgument ? documentedOwnerTenant() : syntheticTenant()) : scaleTenant(count)));
const metadata = normalizeMetadata(await acquireRawMetadata(source, selection, 'strip'), selection, 'strip');
const OPERATION_ENTRIES = ['ExampleBoundAction@account', 'ExampleBoundFunction@account', 'ExampleDynamicResult', 'WhoAmI', 'new_ExampleCustomApi', 'ExampleEntityCollection', 'ExampleComplexCollection', 'ExampleScalarCollection'];
if (operationsArgument && !synthetic) throw new Error('operations needs the synthetic tenant');
const withOperationIr = operationsArgument ? operationsFromCsdl(metadata, OPERATION_ENTRIES, syntheticCsdl(metadata, { types: OPERATION_TYPES, operations: OPERATIONS + COMPOSABLE_OPERATIONS })) : metadata;
const derivedForms = formxmlArgument && synthetic
  ? [deriveFormFromXml({ name: 'account-formxml', entity: 'account', file: 'forms/account.xml', xml: SYNTHETIC_FORMXML, partyLists: [], quickViews: [] }, new Map(withOperationIr.entities.map((entity) => [entity.logicalName, entity]))).form]
  : [];
const ir = formsArgument === 'forms' ? withForms(withOperationIr, [...formsFor(withOperationIr), ...derivedForms]) : withOperationIr;
lap('acquireAndNormalizeMs', started);
const heapAfterIr = process.memoryUsage().heapUsed;

started = performance.now();
/** `scopes` adds feature scopes with core clients: `units` (one table) and, on the scale tenant, `stockout` (twelve tables); on the synthetic tenant `accounts` and, with `forms`, `account-form` (one form script). */
const narrow = (name: string, columns: string[], relationships: string[] = []) => ({ name, columns, relationships });
const scopes = extras.includes('scopes') ? readScopes(synthetic ? {
  accounts: { entities: [narrow('account', ['revenue'], ['primarycontactid'])], engines: [] },
  ...(formsArgument === 'forms' ? { 'account-form': { entities: [narrow('account', [])], forms: ['account-main'], engines: [] } } : {}),
} : {
  units: { entities: [narrow(scaleEntityName(0), [])], engines: [] },
  ...(count >= 12 ? { stockout: { entities: Array.from({ length: 12 }, (_, index) => narrow(scaleEntityName(index), ['new_s0', 'new_money'])), engines: [] } } : {}),
}) : undefined;
const desired = buildDesiredState(ir, [], undefined, { jsdoc: extras.includes('jsdoc'), scopes });
lap('buildDesiredStateMs', started);

started = performance.now();
await applyGeneration(roots, desired);
lap('writeMs', started);

const bytes = [...desired.files.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
const usage = process.resourceUsage();
process.stdout.write(`${JSON.stringify({
  entities: count,
  files: desired.files.size,
  generatedBytes: bytes,
  ...marks,
  emissionMs: Math.round((marks.buildDesiredStateMs! + marks.writeMs!) * 10) / 10,
  peakRssMiB: Math.round(usage.maxRSS / 1024),
  heapAfterIrMiB: Math.round(heapAfterIr / 1048576),
  fingerprint: desired.generationFingerprint,
})}\n`);
