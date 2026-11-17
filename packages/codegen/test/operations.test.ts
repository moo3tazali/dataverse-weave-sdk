import { afterEach, describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { parseCsdl } from '../src/csdl/parse.js';
import { crossValidate } from '../src/csdl/cross.js';
import { readXml } from '../src/csdl/xml.js';
import { operationsFromCsdl } from '../src/operations/apply.js';
import { normalizeOperations, parseSelection } from '../src/operations/normalize.js';
import { operationKey, type OperationIr } from '../src/operations/ir.js';
import { buildDesiredState } from '../src/emit/plan.js';
import { parseSnapshot, serializeSnapshot, type SchemaIr } from '../src/ir/schema.js';
import { planNames } from '../src/emit/names.js';
import { semanticDiff } from '../src/diff/semantic.js';
import { cli, irFor, makeWorkspace, snapshotTree, ORG, type Workspace } from './helpers.js';
import { bearerAuth, syntheticTenant, tenantTransport } from './fixtures/tenant.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { OPERATIONS, OPERATION_TYPES, syntheticCsdl } from './fixtures/csdl.js';

const ENTRIES = ['WhoAmI', 'new_ExampleCustomApi', 'ExampleBoundAction@account', 'ExampleBoundFunction@account', 'ExampleDynamicResult'] as const;
const entityIr = () => irFor(syntheticTenant(), ['account', 'contact']);
const csdlFor = (ir: SchemaIr, extra: Partial<Parameters<typeof syntheticCsdl>[1]> = {}) => syntheticCsdl(ir, { types: OPERATION_TYPES, operations: OPERATIONS, ...extra });
const codeOf = (action: () => unknown): string => { try { action(); } catch (error) { return (error as { code?: string }).code ?? 'NO_CODE'; } return 'NO_THROW'; };
const messageOf = (action: () => unknown): string => { try { action(); } catch (error) { return (error as Error).message; } return ''; };
const NAMES = new Set(['account', 'contact']);

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });

describe('CSDL reader', () => {
  it('parses the entity, complex, enum, action and function facts and resolves aliases', async () => {
    const ir = await entityIr();
    const model = parseCsdl(csdlFor(ir));
    expect(model.entityTypes.get('Microsoft.Dynamics.CRM.account')?.baseType).toBe('Microsoft.Dynamics.CRM.crmbaseentity');
    expect(model.entitySets.get('accounts')).toBe('Microsoft.Dynamics.CRM.account');
    expect(model.enumTypes.get('Microsoft.Dynamics.CRM.example_mode')?.members).toEqual([{ name: 'Fast', value: 1 }, { name: 'Safe', value: 2 }]);
    const bound = model.operations.find((operation) => operation.name === 'ExampleBoundAction');
    expect(bound).toMatchObject({ kind: 'action', isBound: true });
    expect(bound?.parameters[0]).toEqual({ name: 'entity', type: 'Microsoft.Dynamics.CRM.account', nullable: false, optional: false });
  });

  it('does not depend on declaration order', async () => {
    const ir = await entityIr();
    const forward = normalizeOperations(parseCsdl(csdlFor(ir)), ENTRIES.map(parseSelection), NAMES);
    const backward = normalizeOperations(parseCsdl(csdlFor(ir, { reverse: true })), [...ENTRIES].reverse().map(parseSelection), NAMES);
    expect(backward).toEqual(forward);
  });

  it.each([
    ['a DOCTYPE', '<?xml version="1.0"?><!DOCTYPE edmx [<!ENTITY x "y">]><edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"/>', 'CODEGEN_CSDL_DOCTYPE_REJECTED'],
    ['an undeclared entity reference', '<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">&xxe;</edmx:Edmx>', 'CODEGEN_CSDL_ENTITY_REJECTED'],
    ['a user entity reference', '<a>&custom;</a>', 'CODEGEN_CSDL_ENTITY_REJECTED'],
    ['an unclosed element', '<a><b></a>', 'CODEGEN_CSDL_MALFORMED'],
    ['an unbound prefix', '<x:a/>', 'CODEGEN_CSDL_MALFORMED'],
    ['a processing instruction after the root', '<a/><?pi x?>', 'CODEGEN_CSDL_MALFORMED'],
    ['trailing content', '<a/><b/>', 'CODEGEN_CSDL_MALFORMED'],
    ['empty input', '', 'CODEGEN_CSDL_MALFORMED'],
  ])('rejects %s', (_label, text, code) => {
    expect(codeOf(() => readXml(text))).toBe(code);
  });

  it('rejects a document beyond the size bound before scanning it', () => {
    expect(codeOf(() => readXml('x'.repeat(97 * 1024 * 1024)))).toBe('CODEGEN_CSDL_TOO_LARGE');
  });

  it('rejects a wrong root, a duplicate entity type and malformed operations', () => {
    const edmx = (inner: string) => `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices>${inner}</edmx:DataServices></edmx:Edmx>`;
    const schema = (inner: string) => `<Schema Namespace="N" xmlns="http://docs.oasis-open.org/odata/ns/edm">${inner}</Schema>`;
    expect(codeOf(() => parseCsdl('<a/>'))).toBe('CODEGEN_CSDL_INVALID');
    expect(codeOf(() => parseCsdl(edmx(schema('<EntityType Name="a"/><EntityType Name="a"/>'))))).toBe('CODEGEN_CSDL_INVALID');
    expect(codeOf(() => parseCsdl(edmx(schema('<Function Name="f"/>'))))).toBe('CODEGEN_CSDL_INVALID');
    expect(codeOf(() => parseCsdl(edmx(schema('<Action Name="a" IsBound="true"/>'))))).toBe('CODEGEN_CSDL_INVALID');
    expect(codeOf(() => parseCsdl(edmx('')))).toBe('CODEGEN_CSDL_INVALID');
  });

  it('never echoes document content in an error', () => {
    expect(messageOf(() => readXml('<a>&secret_value_xyz;</a>'))).not.toContain('secret_value_xyz');
  });
});

describe('metadata / CSDL cross-validation', () => {
  it('accepts a document that agrees with the entity metadata', async () => {
    const ir = await entityIr();
    expect(() => crossValidate(parseCsdl(csdlFor(ir)), ir)).not.toThrow();
  });

  it('fails with one sorted, bounded line per disagreement and never reconciles', async () => {
    const ir = await entityIr();
    const model = parseCsdl(csdlFor(ir, { omitProperties: ['account.name', 'contact.contactid'], entitySets: { account: 'organizations' } }));
    const message = messageOf(() => crossValidate(model, ir));
    expect(codeOf(() => crossValidate(model, ir))).toBe('CODEGEN_CSDL_MISMATCH');
    expect(message).toContain('account.name: the property is not exposed');
    expect(message).toContain('contact.contactid: the primary id property is not exposed');
    expect(message).toContain('account: entity set accounts is not exposed by the CSDL document');
  });

  // Finding M5: facts that change how a value is held or which URL is built must not contradict the document, not merely exist in it.
  it.each([
    ['an integer column typed Int64', { 'account.numberofemployees': 'Edm.Int64' }, 'account.numberofemployees: its integer column is typed Edm.Int64'],
    ['a bigint column typed Int32', { 'account.versionnumber': 'Edm.Int32' }, 'account.versionnumber: its bigint column is typed Edm.Int32'],
    ['a decimal column typed Double', { 'account.exchangerate': 'Edm.Double' }, 'account.exchangerate: its decimal column is typed Edm.Double'],
    ['a money column typed String', { 'account.revenue': 'Edm.String' }, 'account.revenue: its money column is typed Edm.String'],
    ['a string column typed Boolean', { 'account.name': 'Edm.Boolean' }, 'account.name: its string column is typed Edm.Boolean'],
    ['a boolean column typed String', { 'account.donotemail': 'Edm.String' }, 'account.donotemail: its boolean column is typed Edm.String'],
    ['a guid column typed String', { 'account.new_correlation': 'Edm.String' }, 'account.new_correlation: its guid column is typed Edm.String'],
    ['a date-time column typed String', { 'account.createdon': 'Edm.String' }, 'account.createdon: its date-time column is typed Edm.String'],
    ['a choice column typed String', { 'account.industrycode': 'Edm.String' }, 'account.industrycode: its choice column is typed Edm.String'],
    ['a lookup value property typed String', { 'account._primarycontactid_value': 'Edm.String' }, 'account.primarycontactid: the lookup value property is typed Edm.String, not Edm.Guid'],
  ])('fails for %s', async (_label, propertyTypes, expected) => {
    const ir = await entityIr();
    const message = messageOf(() => crossValidate(parseCsdl(csdlFor(ir, { propertyTypes })), ir));
    expect(codeOf(() => crossValidate(parseCsdl(csdlFor(ir, { propertyTypes })), ir))).toBe('CODEGEN_CSDL_MISMATCH');
    expect(message).toContain(expected);
  });

  it('accepts a DateOnly column typed Date and the matching Int32 integer width', async () => {
    const ir = await entityIr();
    expect(() => crossValidate(parseCsdl(csdlFor(ir, { propertyTypes: { 'account.new_foundeddate': 'Edm.Date', 'account.numberofemployees': 'Edm.Int32' } })), ir)).not.toThrow();
  });

  it('fails when a navigation property contradicts the relationship it was generated from: cardinality or target', async () => {
    const ir = await entityIr();
    const relationship = ir.entities.find((entity) => entity.logicalName === 'account')!.relationships.find((item) => item.kind !== 'many-to-one')!;
    const lookup = ir.entities.find((entity) => entity.logicalName === 'account')!.attributes.find((item) => item.logicalName === 'primarycontactid')!.targets![0]!;
    const asSingle = messageOf(() => crossValidate(parseCsdl(csdlFor(ir, { navigationTypes: { [`account.${relationship.navigation}`]: `mscrm.${relationship.target}` } })), ir));
    expect(asSingle).toContain(`account.${relationship.navigation}: it is single-valued in the document but collection-valued in the metadata`);
    const other = relationship.target === 'account' ? 'contact' : 'account';
    const wrongTarget = messageOf(() => crossValidate(parseCsdl(csdlFor(ir, { navigationTypes: { [`account.${relationship.navigation}`]: `Collection(mscrm.${other})` } })), ir));
    expect(wrongTarget).toContain(`account.${relationship.navigation}: it targets Microsoft.Dynamics.CRM.${other}, not ${relationship.target}`);
    const lookupAsCollection = messageOf(() => crossValidate(parseCsdl(csdlFor(ir, { navigationTypes: { [`account.${lookup.navigation}`]: `Collection(mscrm.${lookup.entity})` } })), ir));
    expect(lookupAsCollection).toContain(`account.primarycontactid: the lookup navigation property ${lookup.navigation} is invalid: it is a collection in the document but single-valued in the metadata`);
    const lookupWrongTarget = messageOf(() => crossValidate(parseCsdl(csdlFor(ir, { navigationTypes: { [`account.${lookup.navigation}`]: 'mscrm.account' } })), ir));
    expect(lookupWrongTarget).toContain('it targets Microsoft.Dynamics.CRM.account, not contact');
  });

  it('accepts a navigation declared with a base type of its target (an owner lookup is a principal)', async () => {
    const ir = await entityIr();
    const lookup = ir.entities.find((entity) => entity.logicalName === 'account')!.attributes.find((item) => item.logicalName === 'primarycontactid')!.targets![0]!;
    expect(() => crossValidate(parseCsdl(csdlFor(ir, { navigationTypes: { [`account.${lookup.navigation}`]: 'mscrm.crmbaseentity' } })), ir)).not.toThrow();
  });

  it('reports every contradiction in one sorted error and never echoes document content', async () => {
    const ir = await entityIr();
    const propertyTypes = { 'account.numberofemployees': 'Edm.Int64', 'account.name': 'Edm.Boolean' };
    const message = messageOf(() => crossValidate(parseCsdl(csdlFor(ir, { propertyTypes })), ir));
    expect(message.indexOf('account.name')).toBeLessThan(message.indexOf('account.numberofemployees'));
    expect(message).toMatch(/2 facts/);
  });

  it('fails when a selected entity type is missing from the document', async () => {
    const ir = await entityIr();
    const partial = { ...ir, entities: ir.entities.filter((entity) => entity.logicalName === 'account') };
    expect(codeOf(() => crossValidate(parseCsdl(syntheticCsdl(partial)), ir))).toBe('CODEGEN_CSDL_MISMATCH');
  });
});

describe('operation normalization', () => {
  it('builds the canonical IR with every referenced type inlined', async () => {
    const ir = await entityIr();
    const withOps = operationsFromCsdl(ir, ENTRIES, csdlFor(ir));
    const byKey = new Map((withOps.operations ?? []).map((operation) => [operationKey(operation), operation]));
    expect([...byKey.keys()]).toEqual([...byKey.keys()].sort());
    const api = byKey.get('Microsoft.Dynamics.CRM.new_ExampleCustomApi@') as OperationIr;
    expect(api.kind).toBe('action');
    expect(api.parameters.map((parameter) => [parameter.name, parameter.required])).toEqual([['Target', true], ['Count', false], ['Mode', false], ['Customer', false], ['Tags', false], ['Address', false]]);
    expect(api.parameters[1]?.type).toEqual({ kind: 'primitive', primitive: 'integer', edm: 'Int32' });
    expect(api.parameters[2]?.type).toMatchObject({ kind: 'enum', members: [{ name: 'Fast', value: 1 }, { name: 'Safe', value: 2 }] });
    expect(api.parameters[3]?.type).toEqual({ kind: 'entity', entity: 'account' });
    expect(api.parameters[4]?.type).toEqual({ kind: 'collection', of: { kind: 'primitive', primitive: 'string' }, itemsNullable: false });
    expect(api.parameters[5]?.type).toMatchObject({ kind: 'complex', properties: [{ name: 'City', nullable: true }, { name: 'Zip', nullable: true }] });
    expect(api.result).toMatchObject({ nullable: false, type: { kind: 'complex', properties: [{ name: 'Message', nullable: false }, { name: 'Total', nullable: true, type: { kind: 'primitive', primitive: 'bigint' } }] } });
    const bound = byKey.get('Microsoft.Dynamics.CRM.ExampleBoundAction@account') as OperationIr;
    expect(bound.binding).toEqual({ entity: 'account' });
    expect(bound.parameters.map((parameter) => parameter.name)).toEqual(['Reason']);
    expect(bound.result).toBeUndefined();
    expect(byKey.get('Microsoft.Dynamics.CRM.ExampleDynamicResult@')?.result).toEqual({ type: { kind: 'entity' }, nullable: true });
    expect(byKey.get('Microsoft.Dynamics.CRM.WhoAmI@')?.kind).toBe('function');
  });

  it('is stable across input order and survives a snapshot round trip', async () => {
    const ir = await entityIr();
    const one = operationsFromCsdl(ir, ENTRIES, csdlFor(ir));
    const two = operationsFromCsdl(ir, [...ENTRIES].reverse(), csdlFor(ir, { reverse: true }));
    expect(serializeSnapshot(two)).toBe(serializeSnapshot(one));
    expect(parseSnapshot(serializeSnapshot(one))).toEqual(one);
  });

  it.each([
    ['an entry that matches nothing', ['NoSuchOperation'], 'CODEGEN_OPERATION_NOT_FOUND'],
    ['a bound entry used unbound', ['ExampleBoundAction'], 'CODEGEN_OPERATION_NOT_FOUND'],
    ['an unbound entry used bound', ['WhoAmI@account'], 'CODEGEN_OPERATION_NOT_FOUND'],
    ['a binding entity outside the selection', ['ExampleBoundAction@systemuser'], 'CODEGEN_OPERATION_ENTITY_NOT_SELECTED'],
    ['the same operation twice', ['WhoAmI', 'Microsoft.Dynamics.CRM.WhoAmI'], 'CODEGEN_CONFIG_INVALID'],
  ])('fails for %s', async (_label, entries, code) => {
    const ir = await entityIr();
    expect(codeOf(() => operationsFromCsdl(ir, entries, csdlFor(ir)))).toBe(code);
  });

  it('fails instead of choosing when two namespaces define one name', async () => {
    const ir = await entityIr();
    const document = csdlFor(ir).replace('</edmx:DataServices>', '<Schema Namespace="Other" xmlns="http://docs.oasis-open.org/odata/ns/edm"><Function Name="Twin"><ReturnType Type="Edm.String"/></Function></Schema></edmx:DataServices>')
      .replace('<Function Name="WhoAmI">', '<Function Name="Twin"><ReturnType Type="Edm.String"/></Function>\n    <Function Name="WhoAmI">');
    expect(codeOf(() => operationsFromCsdl(ir, ['Twin'], document))).toBe('CODEGEN_OPERATION_AMBIGUOUS');
    expect(codeOf(() => operationsFromCsdl(ir, ['Other.Twin'], document))).toBe('NO_THROW');
  });

  it.each([
    ['a Function with a binary parameter', '<Function Name="Up"><Parameter Name="Payload" Type="Edm.Binary"/><ReturnType Type="Edm.String"/></Function>'],
    ['a Function with a nested binary property', '<ComplexType Name="blob"><Property Name="Data" Type="Edm.Binary"/></ComplexType><Function Name="Up"><Parameter Name="Payload" Type="mscrm.blob"/><ReturnType Type="Edm.String"/></Function>'],
    ['a flags enum', '<EnumType Name="flags" IsFlags="true"><Member Name="A" Value="1"/></EnumType><Action Name="Up"><Parameter Name="F" Type="mscrm.flags"/></Action>'],
    ['an unsupported primitive', '<Action Name="Up"><Parameter Name="G" Type="Edm.Geography"/></Action>'],
    ['a collection of collections', '<Action Name="Up"><Parameter Name="G" Type="Collection(Collection(Edm.String))"/></Action>'],
    ['an unselected entity reference', '<Action Name="Up"><Parameter Name="G" Type="mscrm.systemuser"/></Action><EntityType Name="systemuser" BaseType="mscrm.crmbaseentity"/>'],
    ['a recursive complex type', '<ComplexType Name="loop"><Property Name="Next" Type="mscrm.loop"/></ComplexType><Action Name="Up"><Parameter Name="G" Type="mscrm.loop"/></Action>'],
    ['an undefined type', '<Action Name="Up"><Parameter Name="G" Type="mscrm.nothing"/></Action>'],
  ])('rejects %s with a stable code', async (_label, xml) => {
    const ir = await entityIr();
    expect(codeOf(() => operationsFromCsdl(ir, ['Up'], syntheticCsdl(ir, { operations: xml })))).toBe('CODEGEN_OPERATION_TYPE_UNSUPPORTED');
  });

  it('includes no retry classification', async () => {
    const ir = await entityIr();
    expect(serializeSnapshot(operationsFromCsdl(ir, ENTRIES, csdlFor(ir)))).not.toMatch(/retry|safe-read|idempotent/i);
  });
});

describe('operation emission', () => {
  const build = async (entries: readonly string[] = ENTRIES, options: Parameters<typeof csdlFor>[1] = {}) => {
    const ir = await entityIr();
    return buildDesiredState(operationsFromCsdl(ir, entries, csdlFor(ir, options)));
  };

  it('emits one descriptor file per operation, a registry, an operations barrel and no operation exports in the default index', async () => {
    const state = await build();
    expect([...state.files.keys()].filter((file) => file.startsWith('operations/')).sort()).toEqual(['operations/example-bound-action.ts', 'operations/example-bound-function.ts', 'operations/example-dynamic-result.ts', 'operations/index.ts', 'operations/new-example-custom-api.ts', 'operations/who-am-i.ts']);
    const schema = state.files.get('schema.ts') as string;
    expect(schema).toContain("import { WhoAmIOperation } from './operations/who-am-i.js';");
    expect(schema).toContain('  operations: {\n    exampleBoundAction: ExampleBoundActionOperation,\n    exampleBoundFunction: ExampleBoundFunctionOperation,\n    exampleDynamicResult: ExampleDynamicResultOperation,\n    newExampleCustomApi: NewExampleCustomApiOperation,\n    whoAmI: WhoAmIOperation,\n  },');
    // Finding N28 / planning/36 section 2: the default barrel never exports operation descriptors; `operations/index.ts` does, explicitly.
    const index = state.files.get('index.ts') as string;
    expect(index).not.toContain('Operation');
    expect(index).not.toContain('operations/');
    expect(index).not.toMatch(/export \*/);
    const barrel = state.files.get('operations/index.ts') as string;
    expect(barrel).toContain("export { WhoAmIOperation } from './who-am-i.js';");
    expect(barrel.match(/^export \{/gm)).toHaveLength(5);
    expect(barrel).not.toMatch(/export \*/);
  });

  it('emits the descriptor ABI the runtime validates, with no retry and no placeholder', async () => {
    const state = await build();
    const api = state.files.get('operations/new-example-custom-api.ts') as string;
    expect(api).toContain("import type { OperationDescriptor } from 'dataverse-weave/operations';");
    expect(api).toContain("kind: 'action'");
    expect(api).toContain("namespace: 'Microsoft.Dynamics.CRM'");
    expect(api).toContain("Target: { type: { kind: 'primitive', primitive: 'string' }, required: true }");
    expect(api).toContain("Customer: { type: { kind: 'entity', entity: { logicalName: 'account', entitySetName: 'accounts', primaryIdField: 'accountid' } } }");
    expect(api).toContain('as const satisfies OperationDescriptor');
    expect(state.files.get('operations/example-bound-function.ts')).toContain("binding: { logicalName: 'account', entitySetName: 'accounts', primaryIdField: 'accountid' }");
    for (const [, text] of state.files) expect(text).not.toMatch(/retry|TODO|throw new Error/);
  });

  it('is byte-for-byte deterministic', async () => {
    const one = await build();
    const two = await build([...ENTRIES].reverse(), { reverse: true });
    expect(two.manifest).toBe(one.manifest);
    expect([...two.files]).toEqual([...one.files]);
  });

  it('adds nothing when no operation is selected, and changes the selection fingerprint when operations change', async () => {
    const ir = await entityIr();
    const plain = buildDesiredState(ir);
    expect([...plain.files.keys()].some((file) => file.startsWith('operations/'))).toBe(false);
    expect(plain.files.get('schema.ts')).not.toMatch(/^  operations:/m);
    const withOps = buildDesiredState(operationsFromCsdl(ir, ['WhoAmI'], csdlFor(ir)));
    expect(withOps.selectionFingerprint).not.toBe(plain.selectionFingerprint);
    expect(buildDesiredState(operationsFromCsdl(ir, ['WhoAmI', 'ExampleDynamicResult'], csdlFor(ir))).selectionFingerprint).not.toBe(withOps.selectionFingerprint);
  });

  it('marks only rollup attributes with the rollup flag', async () => {
    const account = (await build(['WhoAmI'])).files.get('entities/account.ts') as string;
    expect(account).toMatch(/newRollup: \{[^}]*rollup: true/);
    expect(account.match(/rollup: true/g)).toHaveLength(1);
  });

  it('fails on a method, descriptor or file name collision instead of renaming', async () => {
    const ir = await entityIr();
    const clash = syntheticCsdl(ir, { operations: '<Function Name="WhoAmI"><ReturnType Type="Edm.String"/></Function><Function Name="who_am_i"><ReturnType Type="Edm.String"/></Function>' });
    expect(codeOf(() => buildDesiredState(operationsFromCsdl(ir, ['WhoAmI', 'who_am_i'], clash)))).toBe('CODEGEN_NAMING_COLLISION');
    const sameMethod = syntheticCsdl(ir, { operations: '<Function Name="Ping"><ReturnType Type="Edm.String"/></Function><Function Name="ping" IsBound="true"><Parameter Name="entity" Type="mscrm.account"/><ReturnType Type="Edm.String"/></Function>' });
    expect(messageOf(() => buildDesiredState(operationsFromCsdl(ir, ['Ping', 'ping@account'], sameMethod)))).toContain('select only one of them');
  });

  it('refuses a reserved method name and a descriptor name an entity already owns', async () => {
    const ir = await entityIr();
    const reserved = operationsFromCsdl(ir, ['Constructor'], syntheticCsdl(ir, { operations: '<Function Name="Constructor"><ReturnType Type="Edm.String"/></Function>' }));
    expect(codeOf(() => buildDesiredState(reserved))).toBe('CODEGEN_NAMING_COLLISION');
    const operation = (name: string): OperationIr => ({ kind: 'function', namespace: 'N', name, composable: false, parameters: [], result: { type: { kind: 'primitive', primitive: 'string' }, nullable: false } });
    expect(planNames(ir.entities, ir.choices, ir.naming, [operation('Account')]).operations.get('N.Account@')?.descriptor).toBe('AccountOperation');
    const owner = ir.entities.map((entity) => (entity.logicalName === 'account' ? { ...entity, logicalName: 'accountoperation', schemaName: 'accountoperation' } : entity));
    expect(codeOf(() => planNames(owner, ir.choices, ir.naming, [operation('Account')]))).toBe('CODEGEN_NAMING_COLLISION');
  });
});

describe('semantic diff of operations', () => {
  it('reports additions as non-breaking and removals and signature changes as breaking', async () => {
    const ir = await entityIr();
    const ops = (document: string, entries: readonly string[]) => operationsFromCsdl(ir, entries, document);
    const only = (changes: ReturnType<typeof semanticDiff>) => changes.filter((change) => change.category.startsWith('operation'));
    const base = ops(csdlFor(ir), ['WhoAmI', 'ExampleDynamicResult']);
    const added = ops(csdlFor(ir), ['WhoAmI', 'ExampleDynamicResult', 'new_ExampleCustomApi']);
    expect(only(semanticDiff(base, added))).toEqual([{ category: 'operation-added', subject: 'Microsoft.Dynamics.CRM.new_ExampleCustomApi', detail: 'action, 6 parameters', breaking: false }]);
    expect(only(semanticDiff(added, base))).toEqual([{ category: 'operation-removed', subject: 'Microsoft.Dynamics.CRM.new_ExampleCustomApi', detail: 'action', breaking: true }]);
    const changed = ops(csdlFor(ir).replace('<Parameter Name="Count" Type="Edm.Int32"/>', '<Parameter Name="Count" Type="Edm.Int32" Nullable="false"/>'), ['WhoAmI', 'ExampleDynamicResult', 'new_ExampleCustomApi']);
    expect(only(semanticDiff(added, changed))).toEqual([{ category: 'operation-changed', subject: 'Microsoft.Dynamics.CRM.new_ExampleCustomApi', detail: 'parameters changed', breaking: true }]);
  });
});

describe('generate with operations (live CSDL and offline snapshot)', () => {
  const source = (csdl: string | undefined, extra: { log?: string[]; failWith?: { match: RegExp; status: number } } = {}) => async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(syntheticTenant(), { ...extra, ...(csdl === undefined ? {} : { csdl }) }));
  const fixtureCsdl = async () => csdlFor(await entityIr());
  const made = async (config: Record<string, unknown>) => { const ws = await makeWorkspace(config); workspaces.push(ws); return ws; };

  // Per-test timeout for this test only. CI (Windows) failed it at the 5000 ms default and logged 5380 ms.
  // Isolated local run: 456 ms; five consecutive local runs with the four-worker pool kept it below 2100 ms.
  // 20000 ms is at least 3x the worst observed CI duration (3 x 5380 = 16140 ms). All assertions kept.
  it('generates operations from live metadata and CSDL, then checks clean live and offline', async () => {
    const ws = await made({ operations: [...ENTRIES] });
    const csdl = await fixtureCsdl();
    expect((await cli(['generate', '--config', ws.configPath], ws.root, { metadataSource: source(csdl) })).code).toBe(0);
    const tree = await snapshotTree(ws.output);
    expect(Object.keys(tree).filter((file) => file.startsWith('operations/'))).toHaveLength(6);
    expect(tree['schema.ts']).toContain('operations: {');
    expect((await cli(['check', '--config', ws.configPath], ws.root, { metadataSource: source(csdl) })).code).toBe(0);
    expect((await cli(['check', '--config', ws.configPath, '--offline'], ws.root)).code).toBe(0);
  }, 20_000);

  it('refuses an offline run when the operation selection no longer matches the snapshot', async () => {
    const ws = await made({ operations: ['WhoAmI'] });
    expect((await cli(['generate', '--config', ws.configPath], ws.root, { metadataSource: source(await fixtureCsdl()) })).code).toBe(0);
    const config = JSON.parse(await readFile(ws.configPath, 'utf8')) as Record<string, unknown>;
    await writeFile(ws.configPath, JSON.stringify({ ...config, operations: ['WhoAmI', 'ExampleDynamicResult'] }));
    const result = await cli(['check', '--config', ws.configPath, '--offline'], ws.root);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('CODEGEN_SNAPSHOT_INCOMPATIBLE');
  });

  it('fails live generation when the CSDL disagrees with the entity metadata, writing nothing', async () => {
    const ws = await made({ operations: ['WhoAmI'] });
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { metadataSource: source(csdlFor(await entityIr(), { omitProperties: ['account.name'] })) });
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('CODEGEN_CSDL_MISMATCH');
    expect(await snapshotTree(ws.output)).toEqual({});
  });

  it('never reads CSDL when no operation is selected', async () => {
    const ws = await made({});
    const log: string[] = [];
    expect((await cli(['generate', '--config', ws.configPath], ws.root, { metadataSource: source(undefined, { log }) })).code).toBe(0);
    expect(log.some((line) => line.includes('$metadata'))).toBe(false);
  });

  it('reports a CSDL retrieval failure without echoing the response', async () => {
    const ws = await made({ operations: ['WhoAmI'] });
    const result = await cli(['generate', '--config', ws.configPath], ws.root, { metadataSource: source(undefined, { failWith: { match: /^\$metadata$/, status: 500 } }) });
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('CODEGEN_ACQUISITION_FAILED');
    expect(result.err).not.toContain('synthetic failure');
  });
});
