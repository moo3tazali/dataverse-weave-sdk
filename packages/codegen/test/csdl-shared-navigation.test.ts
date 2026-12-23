// A lookup whose targets share ONE navigation property: Dataverse metadata names the same navigation for queue and systemuser on
// `email.acceptingentityid`, while the CSDL document types that navigation as queue only and exposes no `systemuser` partner. The
// reconciliation removes only the navigation the document cannot support, and everything else still fails closed. Synthetic data only.
import { afterEach, describe, expect, it } from 'vitest';
import { parseCsdl } from '../src/csdl/parse.js';
import { crossValidate } from '../src/csdl/cross.js';
import { operationsFromCsdl } from '../src/operations/apply.js';
import { buildDesiredState, type DesiredState } from '../src/emit/plan.js';
import { parseSnapshot, serializeSnapshot, type EntityIr, type SchemaIr } from '../src/ir/schema.js';
import { runtimeMetadataSource } from '../src/metadata/source.js';
import { serializePayload } from '../../runtime/src/write/payload.js';
import type { DescriptorView, FieldView, HeaderView } from '../../runtime/src/read/descriptor.js';
import { OPERATIONS, OPERATION_TYPES, syntheticCsdl } from './fixtures/csdl.js';
import { bearerAuth, syntheticTenant, tenantTransport, type Tenant, type WireAttribute, type WireRelationship } from './fixtures/tenant.js';
import { cli, irFor, makeWorkspace, ORG, type Workspace } from './helpers.js';

const SHARED = 'email_acceptingentity';
const REVERSE = 'email_acceptingentity_systemuser';
const REASON = 'shared-navigation-reconciled';
const SELECTION = ['email', 'queue', 'systemuser'] as const;
const EDM = 'http://docs.oasis-open.org/odata/ns/edm';
const WRITE_ID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const PRINCIPAL_TYPE = '    <EntityType Name="principal" BaseType="mscrm.crmbaseentity"></EntityType>';

const workspaces: Workspace[] = [];
afterEach(async () => { await Promise.all(workspaces.splice(0).map((workspace) => workspace.cleanup())); });

interface TenantOptions { distinct?: boolean; single?: boolean; regarding?: boolean }

/** Synthetic tenant: `email.acceptingentityid` targets queue and systemuser through one navigation; `systemuser` has the one-to-many partner. */
function acceptingTenant(options: TenantOptions = {}): Tenant {
  const tenant = syntheticTenant();
  const systemuser = tenant.entities.find((entity) => entity.logicalName === 'systemuser')!;
  systemuser.oneToMany = [{ schemaName: 'systemuser_email_acceptingentity', referenced: 'systemuser', referencing: 'email', attribute: 'acceptingentityid', referencedNav: REVERSE }];
  const attributes: WireAttribute[] = [{ name: 'subject', type: 'String', maxLength: 200 }, { name: 'acceptingentityid', type: 'Lookup', targets: ['queue', 'systemuser'] }];
  const manyToOne: WireRelationship[] = [
    { schemaName: 'queue_email_acceptingentity', referenced: 'queue', referencing: 'email', attribute: 'acceptingentityid', referencingNav: SHARED },
    { schemaName: 'systemuser_email_acceptingentity', referenced: 'systemuser', referencing: 'email', attribute: 'acceptingentityid', referencingNav: options.distinct === true ? `${SHARED}_user` : SHARED },
  ];
  if (options.single === true) {
    attributes.push({ name: 'singleid', type: 'Lookup', targets: ['queue'] });
    manyToOne.push({ schemaName: 'queue_email_single', referenced: 'queue', referencing: 'email', attribute: 'singleid', referencingNav: 'email_single' });
  }
  if (options.regarding === true) {
    attributes.push({ name: 'regardingobjectid', type: 'Lookup', targets: ['account', 'queue'] });
    manyToOne.push(
      { schemaName: 'account_email_regarding', referenced: 'account', referencing: 'email', attribute: 'regardingobjectid', referencingNav: 'email_regarding' },
      { schemaName: 'queue_email_regarding', referenced: 'queue', referencing: 'email', attribute: 'regardingobjectid', referencingNav: 'email_regarding' },
    );
  }
  tenant.entities.push({ logicalName: 'queue', entitySetName: 'queues', primaryId: 'queueid', attributes: [] }, { logicalName: 'email', entitySetName: 'emails', primaryId: 'activityid', primaryName: 'subject', attributes, manyToOne });
  return tenant;
}

interface DocumentOptions {
  /** Declared navigation types, as `entity.navigation` -> type. */
  readonly navigationTypes?: Readonly<Record<string, string>>;
  /** Removes the systemuser partner navigation from the document. Defaults to true when systemuser is selected. */
  readonly dropReverse?: boolean;
  /** Other navigations to remove, as [entity, navigation]. */
  readonly drop?: readonly (readonly [string, string])[];
  /** Base type overrides, as entity -> base type. */
  readonly baseTypes?: Readonly<Record<string, string>>;
  /** Extra entity type XML, placed in the Microsoft.Dynamics.CRM schema. */
  readonly extraTypes?: readonly string[];
  readonly propertyTypes?: Readonly<Record<string, string>>;
  readonly reverse?: boolean;
  /** Names declared again in a second namespace: an ambiguous type name. */
  readonly ambiguous?: readonly string[];
}

/** Removes one navigation property from one entity type of the document. Throws when it is absent, so a test cannot pass vacuously. */
function withoutNavigation(text: string, entity: string, navigation: string): string {
  const block = new RegExp(`<EntityType Name="${entity}"[^>]*>[\\s\\S]*?</EntityType>`).exec(text);
  if (block === null) throw new Error(`no entity type ${entity} in the test document`);
  const edited = block[0].replace(new RegExp(`\\n\\s*<NavigationProperty Name="${navigation}"[^>]*/>`), '');
  if (edited === block[0]) throw new Error(`no navigation ${navigation} on ${entity} in the test document`);
  return text.replace(block[0], edited);
}

/** The CSDL document for the IR. Every lookup target that is not selected still gets a type, so it can be resolved as the real document would allow. */
function documentFor(ir: SchemaIr, options: DocumentOptions = {}): string {
  const selected = new Set(ir.entities.map((entity) => entity.logicalName));
  const others = [...new Set(ir.entities.flatMap((entity) => entity.attributes.flatMap((attribute) => (attribute.targets ?? []).map((target) => target.entity))))]
    .filter((name) => !selected.has(name)).sort();
  const types = [OPERATION_TYPES, ...others.map((name) => `    <EntityType Name="${name}" BaseType="mscrm.crmbaseentity"></EntityType>`), ...(options.extraTypes ?? [])].join('\n');
  let text = syntheticCsdl(ir, {
    types, operations: OPERATIONS,
    ...(options.navigationTypes === undefined ? {} : { navigationTypes: options.navigationTypes }),
    ...(options.propertyTypes === undefined ? {} : { propertyTypes: options.propertyTypes }),
    ...(options.reverse === undefined ? {} : { reverse: options.reverse }),
  });
  for (const [entity, base] of Object.entries(options.baseTypes ?? {})) text = text.replace(`<EntityType Name="${entity}" BaseType="mscrm.crmbaseentity">`, `<EntityType Name="${entity}" BaseType="${base}">`);
  if (options.dropReverse ?? ir.entities.some((entity) => entity.logicalName === 'systemuser')) text = withoutNavigation(text, 'systemuser', REVERSE);
  for (const [entity, navigation] of options.drop ?? []) text = withoutNavigation(text, entity, navigation);
  for (const name of options.ambiguous ?? []) text = text.replace('  </edmx:DataServices>', `    <Schema Namespace="Other" xmlns="${EDM}">\n      <EntityType Name="${name}"></EntityType>\n    </Schema>\n  </edmx:DataServices>`);
  return text;
}

const entityOf = (ir: SchemaIr, name: string): EntityIr => ir.entities.find((entity) => entity.logicalName === name)!;
const attributeOf = (ir: SchemaIr, entity: string, attribute: string) => entityOf(ir, entity).attributes.find((item) => item.logicalName === attribute)!;
const navigationsOf = (ir: SchemaIr, name: string): string[] => entityOf(ir, name).relationships.map((relationship) => relationship.navigation);
const reasonsOf = (ir: SchemaIr) => ir.diagnostics.filter((entry) => entry.reason === REASON);

/** The code and message of the failure an action throws (a CodegenError carries `code`; a runtime DataverseError carries it in `details`). */
function failureOf(action: () => unknown): { code: string; message: string } {
  try { action(); } catch (error) {
    const found = error as { code?: unknown; message?: unknown; details?: { code?: unknown } };
    return { code: typeof found.code === 'string' ? found.code : typeof found.details?.code === 'string' ? found.details.code : 'NO_CODE', message: String(found.message) };
  }
  return { code: 'NO_THROW', message: '' };
}
const entityFile = (desired: DesiredState, name: string): string | undefined => desired.files.get(`entities/${desired.names.entities.get(name)!.file}.ts`);

describe('the discrepancy itself', () => {
  it('the original validation rejects a document that types the shared navigation as queue and has no systemuser partner', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const text = documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } });
    const failure = failureOf(() => crossValidate(parseCsdl(text), ir));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain(`email.acceptingentityid: the lookup navigation property ${SHARED} is invalid: it targets Microsoft.Dynamics.CRM.queue, not systemuser`);
    expect(failure.message).toContain(`systemuser.${REVERSE}: the navigation property is not exposed`);
  });
});

describe('reconciliation of a shared lookup navigation', () => {
  it('accepts the document: queue keeps its navigation, systemuser loses only that navigation and its partner relationship', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    expect(attributeOf(reconciled, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue', navigation: SHARED }, { entity: 'systemuser' }]);
    expect(navigationsOf(reconciled, 'systemuser')).not.toContain(REVERSE);
    expect(reasonsOf(reconciled)).toStrictEqual([{ entity: 'email', subject: 'acceptingentityid', reason: REASON }]);
  });

  it('keeps the writable queue target and emits systemuser as readable without a bind navigation', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    const file = entityFile(buildDesiredState(reconciled), 'email') ?? '';
    expect(file).toContain(`navigation: '${SHARED}'`);
    expect(file).toContain("kind: 'polymorphic'");
    expect(file.match(/systemuser: \{[^}]*\}/)?.[0]).toBeDefined();
    expect(file.match(/systemuser: \{[^}]*\}/)?.[0]).not.toContain('navigation');
    expect(attributeOf(reconciled, 'email', 'acceptingentityid')).toMatchObject({ read: true, create: true, update: true, clearable: false });
  });

  it('leaves a document alone when the shared navigation is typed as the common base type', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { dropReverse: false }));
    expect(attributeOf(reconciled, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue', navigation: SHARED }, { entity: 'systemuser', navigation: SHARED }]);
    expect(reasonsOf(reconciled)).toStrictEqual([]);
  });

  it('without operations the metadata IR is used as is and no document is read', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    expect(attributeOf(ir, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue', navigation: SHARED }, { entity: 'systemuser', navigation: SHARED }]);
    expect(navigationsOf(ir, 'systemuser')).toContain(REVERSE);
    expect(reasonsOf(ir)).toStrictEqual([]);
  });

  it.each([
    ['both selected', ['email', 'queue', 'systemuser']],
    ['queue not selected', ['email', 'systemuser']],
    ['systemuser not selected', ['email', 'queue']],
  ] as const)('reconciles when %s', async (_label, selection) => {
    const ir = await irFor(acceptingTenant(), selection);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    expect(attributeOf(reconciled, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue', navigation: SHARED }, { entity: 'systemuser' }]);
    expect(reasonsOf(reconciled)).toHaveLength(1);
  });

  it('accepts namespace-qualified and alias-qualified navigation type names alike', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const alias = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    const qualified = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'Microsoft.Dynamics.CRM.queue' } }));
    expect(serializeSnapshot(qualified)).toBe(serializeSnapshot(alias));
  });

  it('a compatible target is derived from the declared base type: a principal navigation keeps systemuser and drops queue', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, {
      navigationTypes: { [`email.${SHARED}`]: 'mscrm.principal' },
      baseTypes: { systemuser: 'mscrm.principal' },
      extraTypes: [PRINCIPAL_TYPE],
      dropReverse: false,
    }));
    expect(attributeOf(reconciled, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue' }, { entity: 'systemuser', navigation: SHARED }]);
    expect(navigationsOf(reconciled, 'systemuser')).toContain(REVERSE);
  });

  it('removes the partner relationship only when the document does not expose it; an exposed partner is kept', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' }, dropReverse: false }));
    expect(attributeOf(reconciled, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue', navigation: SHARED }, { entity: 'systemuser' }]);
    expect(navigationsOf(reconciled, 'systemuser')).toContain(REVERSE);
  });

  it('an exposed partner with a wrong type is still rejected by the document check', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const text = documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue', [`systemuser.${REVERSE}`]: 'Collection(mscrm.queue)' }, dropReverse: false });
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], text));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain(`systemuser.${REVERSE}: it targets Microsoft.Dynamics.CRM.queue, not email`);
  });

  it('a same-named relationship on another entity is never removed', async () => {
    const base = await irFor(acceptingTenant(), [...SELECTION]);
    const ir: SchemaIr = {
      ...base,
      entities: base.entities.map((entity) => (entity.logicalName === 'queue'
        ? { ...entity, relationships: [{ navigation: REVERSE, kind: 'one-to-many' as const, schemaName: 'queue_email_reverse', target: 'email', referencingAttribute: 'acceptingentityid' }] }
        : entity)),
    };
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    expect(navigationsOf(reconciled, 'queue')).toContain(REVERSE);
    expect(navigationsOf(reconciled, 'systemuser')).not.toContain(REVERSE);
  });

  it('a same-named relationship with another referencing attribute is never removed', async () => {
    const base = await irFor(acceptingTenant(), [...SELECTION]);
    const ir: SchemaIr = {
      ...base,
      entities: base.entities.map((entity) => (entity.logicalName === 'systemuser'
        ? { ...entity, relationships: entity.relationships.map((relationship) => (relationship.navigation === REVERSE ? { ...relationship, referencingAttribute: 'otherid' } : relationship)) }
        : entity)),
    };
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } })));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain(`systemuser.${REVERSE}: the navigation property is not exposed`);
  });
});

describe('the discrepancy stays rejected when the reconciliation does not apply', () => {
  it('a single-target lookup with a wrong navigation type is still rejected', async () => {
    const ir = await irFor(acceptingTenant({ single: true }), [...SELECTION]);
    const text = documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue', 'email.email_single': 'mscrm.systemuser' } });
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], text));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain('email.singleid: the lookup navigation property email_single is invalid: it targets Microsoft.Dynamics.CRM.systemuser, not queue');
  });

  it('distinct navigations with a missing independent navigation are still rejected', async () => {
    const ir = await irFor(acceptingTenant({ distinct: true }), [...SELECTION]);
    const text = documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' }, drop: [['email', `${SHARED}_user`]] });
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], text));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain(`email.acceptingentityid: the lookup navigation property ${SHARED}_user is not exposed`);
  });

  it('a shared navigation with no compatible target is still rejected', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.account' }, dropReverse: false })));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain('it targets Microsoft.Dynamics.CRM.account, not queue');
    expect(failure.message).toContain('it targets Microsoft.Dynamics.CRM.account, not systemuser');
  });

  it('a shared navigation declared as a collection is still rejected (cardinality)', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'Collection(mscrm.queue)' }, dropReverse: false })));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain('it is a collection in the document but single-valued in the metadata');
  });

  it.each(['queue', 'email'])('an ambiguous type name (%s) is not reconciled', async (name) => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' }, ambiguous: [name] })));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain(`${name}: the entity type is defined in more than one namespace`);
    if (name === 'queue') expect(failure.message).toContain(`email.acceptingentityid: the lookup navigation property ${SHARED} is invalid: it targets Microsoft.Dynamics.CRM.queue, not systemuser`);
  });

  it('unrelated corruption alongside a reconciled lookup is still reported, without the reconciled fact', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const failure = failureOf(() => operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' }, propertyTypes: { 'email.subject': 'Edm.Boolean' } })));
    expect(failure.code).toBe('CODEGEN_CSDL_MISMATCH');
    expect(failure.message).toContain('email.subject: its string column is typed Edm.Boolean, not Edm.String');
    expect(failure.message).not.toContain('acceptingentityid');
  });
});

describe('determinism', () => {
  it('reordered declarations and reordered operation selections give the same IR, snapshot and diagnostics', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const entries = ['WhoAmI', 'ExampleDynamicResult'];
    const forward = operationsFromCsdl(ir, entries, documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    const backward = operationsFromCsdl(ir, [...entries].reverse(), documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' }, reverse: true }));
    expect(serializeSnapshot(backward)).toBe(serializeSnapshot(forward));
    expect(reasonsOf(backward)).toHaveLength(1);
  });

  it('the snapshot round trip keeps the reconciled IR and its diagnostics exactly', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    const text = serializeSnapshot(reconciled);
    const parsed = parseSnapshot(text);
    expect(serializeSnapshot(parsed)).toBe(text);
    expect(attributeOf(parsed, 'email', 'acceptingentityid').targets).toStrictEqual([{ entity: 'queue', navigation: SHARED }, { entity: 'systemuser' }]);
    expect(reasonsOf(parsed)).toStrictEqual(reasonsOf(reconciled));
  });
});

describe('generation', () => {
  it('the generated files of unaffected entities are byte-identical with and without the discrepancy', async () => {
    const ir = await irFor(acceptingTenant(), ['account', 'contact', ...SELECTION]);
    const consistent = buildDesiredState(operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { dropReverse: false })));
    const discrepant = buildDesiredState(operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } })));
    for (const name of ['account', 'contact']) {
      expect(entityFile(discrepant, name)).toBeDefined();
      expect(entityFile(discrepant, name)).toBe(entityFile(consistent, name));
    }
    expect(entityFile(discrepant, 'email')).not.toBe(entityFile(consistent, 'email'));
  });

  it('generate then check is clean live and offline with the discrepancy reconciled', async () => {
    const tenant = acceptingTenant();
    const ir = await irFor(tenant, ['account', 'contact', ...SELECTION]);
    const csdl = documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } });
    const source = async () => runtimeMetadataSource(ORG, bearerAuth, tenantTransport(tenant, { csdl }));
    const workspace = await makeWorkspace({ entities: ['account', 'contact', ...SELECTION], operations: ['WhoAmI'] });
    workspaces.push(workspace);
    expect((await cli(['generate', '--config', workspace.configPath], workspace.root, { metadataSource: source })).code).toBe(0);
    expect((await cli(['check', '--config', workspace.configPath], workspace.root, { metadataSource: source })).code).toBe(0);
    expect((await cli(['check', '--config', workspace.configPath, '--offline'], workspace.root)).code).toBe(0);
  }, 20_000);
});

describe('facets never advertise a removed navigation', () => {
  it('a regarding target whose navigation the document cannot support is not in the facet', async () => {
    const ir = await irFor(acceptingTenant({ regarding: true }), ['account', ...SELECTION]);
    expect(ir.facets?.email?.regarding).toStrictEqual([{ entity: 'account', navigation: 'email_regarding' }, { entity: 'queue', navigation: 'email_regarding' }]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { 'email.email_regarding': 'mscrm.account' }, dropReverse: false }));
    expect(reconciled.facets?.email?.regarding).toStrictEqual([{ entity: 'account', navigation: 'email_regarding' }]);
    expect(attributeOf(reconciled, 'email', 'regardingobjectid').targets).toStrictEqual([{ entity: 'account', navigation: 'email_regarding' }, { entity: 'queue' }]);
  });
});

describe('runtime write validation of the reconciled lookup', () => {
  /** The descriptor the emitter produces for the reconciled IR: a polymorphic lookup whose targets carry a navigation only where the IR has one. */
  function descriptorOf(ir: SchemaIr): DescriptorView {
    const lookup = attributeOf(ir, 'email', 'acceptingentityid');
    const header = (name: string): HeaderView => {
      const known = ir.entities.find((entity) => entity.logicalName === name) ?? ir.targets.find((entity) => entity.logicalName === name)!;
      return { logicalName: known.logicalName, entitySetName: known.entitySetName, primaryIdField: known.primaryIdAttribute };
    };
    const targets = Object.fromEntries((lookup.targets ?? []).map((target) => [target.entity, { ...header(target.entity), ...(target.navigation === undefined ? {} : { navigation: target.navigation }) }]));
    const field = { kind: 'lookup', logicalName: 'acceptingentityid', read: true, create: true, update: true, lookup: { kind: 'polymorphic', targets } } as FieldView;
    return { header: { logicalName: 'email', entitySetName: 'emails', primaryIdField: 'activityid' }, fields: { acceptingentityid: field }, relationships: {}, keys: {} };
  }

  it('a write to queue binds through its navigation', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    const body = JSON.parse(serializePayload(descriptorOf(reconciled), { acceptingentityid: { entity: 'queue', id: WRITE_ID } }, { operation: 'create' })) as Record<string, unknown>;
    expect(body[`${SHARED}@odata.bind`]).toBe(`/queues(${WRITE_ID})`);
  });

  it('a write to systemuser fails with LOOKUP_NAVIGATION_MISSING before any transport', async () => {
    const ir = await irFor(acceptingTenant(), [...SELECTION]);
    const reconciled = operationsFromCsdl(ir, ['WhoAmI'], documentFor(ir, { navigationTypes: { [`email.${SHARED}`]: 'mscrm.queue' } }));
    const failure = failureOf(() => serializePayload(descriptorOf(reconciled), { acceptingentityid: { entity: 'systemuser', id: WRITE_ID } }, { operation: 'create' }));
    expect(failure.code).toBe('LOOKUP_NAVIGATION_MISSING');
  });
});
