import { describe, expect, it } from 'vitest';
import { validateIr } from '../src/ir/schema.js';
import { projectEntity } from '../src/emit/entity.js';
import { planNames } from '../src/emit/names.js';
import { validateSchemaDefinition } from '../../runtime/src/schema/validate.js';
import type { Tenant } from './fixtures/tenant.js';
import { desiredFor, irFor } from './helpers.js';

const FINGERPRINT = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';

function roleTenant(extra: Tenant['entities'][number]['attributes'] = []): Tenant {
  return {
    entities: [
      {
        logicalName: 'role',
        schemaName: 'Role',
        entitySetName: 'roles',
        primaryId: 'roleid',
        primaryName: 'name',
        attributes: [
          { name: 'name', schemaName: 'Name', type: 'String', maxLength: 100, read: true, create: true, update: true, required: 'SystemRequired' },
          {
            name: 'canbedeleted',
            schemaName: 'CanBeDeleted',
            type: 'ManagedProperty',
            typeName: 'ManagedPropertyType',
            managedPropertyValueType: 'Boolean',
            read: true,
            create: true,
            update: true,
            advancedFind: true,
          },
          {
            name: 'iscustomizable',
            schemaName: 'IsCustomizable',
            type: 'ManagedProperty',
            typeName: 'ManagedPropertyType',
            managedPropertyValueType: 'Boolean',
            read: true,
            create: false,
            update: true,
            advancedFind: true,
          },
          ...extra,
        ],
      },
    ],
  };
}

function projectedSchema(ir: Awaited<ReturnType<typeof irFor>>) {
  const names = planNames(ir.entities, ir.choices, ir.naming);
  const headers = new Map([
    ...ir.entities.map((entity) => [entity.logicalName, { logicalName: entity.logicalName, entitySetName: entity.entitySetName, primaryIdAttribute: entity.primaryIdAttribute }] as const),
    ...ir.targets.map((target) => [target.logicalName, target] as const),
  ]);
  const role = ir.entities[0]!;
  const model = projectEntity(role, { ir, names, headers, domainRefs: new Map() });
  return {
    abi: 1 as const,
    fingerprint: FINGERPRINT,
    entities: {
      role: {
        header: model.header,
        fields: model.fields,
        relationships: model.relationships,
        keys: model.keys,
      },
    },
  };
}

describe('ManagedProperty codegen normalization and emission', () => {
  it('normalizes BooleanManagedProperty attributes (canbedeleted, iscustomizable) to managedboolean without diagnostics', async () => {
    const ir = await irFor(roleTenant(), ['role']);
    expect(ir.diagnostics).toEqual([]);
    expect(validateIr(ir)).toEqual(ir);

    const role = ir.entities.find((entity) => entity.logicalName === 'role');
    expect(role).toBeDefined();
    const canBeDeleted = role!.attributes.find((attribute) => attribute.logicalName === 'canbedeleted');
    const isCustomizable = role!.attributes.find((attribute) => attribute.logicalName === 'iscustomizable');

    expect(canBeDeleted).toMatchObject({
      logicalName: 'canbedeleted',
      schemaName: 'CanBeDeleted',
      kind: 'managedboolean',
      read: true,
      create: true,
      update: true,
      clearable: false,
      filter: true,
    });
    expect(isCustomizable).toMatchObject({
      logicalName: 'iscustomizable',
      schemaName: 'IsCustomizable',
      kind: 'managedboolean',
      read: true,
      create: false,
      update: true,
      clearable: false,
      filter: true,
    });

    expect(() => validateSchemaDefinition(projectedSchema(ir))).not.toThrow();

    const desired = await desiredFor(roleTenant(), ['role']);
    const roleSource = desired.files.get('entities/role.ts') ?? '';
    expect(roleSource).toContain("canBeDeleted: { kind: 'managedboolean', logicalName: 'canbedeleted', read: true, create: true, update: true, filter: true }");
    expect(roleSource).toContain("isCustomizable: { kind: 'managedboolean', logicalName: 'iscustomizable', read: true, update: true, filter: true }");
    expect(roleSource).not.toContain("canBeDeleted: { kind: 'managedboolean', logicalName: 'canbedeleted', read: true, create: true, update: true, clearable: true");
  });

  it('reports unsupported-attribute-type for non-boolean ManagedProperty and unknown attribute types', async () => {
    const ir = await irFor(
      roleTenant([
        {
          name: 'custommanagedstring',
          schemaName: 'CustomManagedString',
          type: 'ManagedProperty',
          typeName: 'ManagedPropertyType',
          managedPropertyValueType: 'String',
          read: true,
          create: false,
          update: false,
        },
        {
          name: 'custommanagednull',
          schemaName: 'CustomManagedNull',
          type: 'ManagedProperty',
          typeName: 'ManagedPropertyType',
          managedPropertyValueType: null,
          read: true,
          create: false,
          update: false,
        },
        {
          name: 'customunknown',
          schemaName: 'CustomUnknown',
          type: 'UnknownFutureType',
          typeName: 'UnknownFutureType',
          read: true,
          create: false,
          update: false,
        },
      ]),
      ['role'],
    );

    expect(ir.diagnostics).toEqual([
      { entity: 'role', subject: 'custommanagednull', reason: 'unsupported-attribute-type' },
      { entity: 'role', subject: 'custommanagedstring', reason: 'unsupported-attribute-type' },
      { entity: 'role', subject: 'customunknown', reason: 'unsupported-attribute-type' },
    ]);
    const names = ir.entities[0]!.attributes.map((attribute) => attribute.logicalName);
    expect(names).toEqual(['canbedeleted', 'iscustomizable', 'name']);
  });

  it('rejects clearable: true on managedboolean in IR and runtime schema validation', async () => {
    const ir = await irFor(roleTenant(), ['role']);
    const tamperedIr = structuredClone(ir);
    const target = tamperedIr.entities[0]!.attributes.find((attribute) => attribute.logicalName === 'canbedeleted') as { clearable: boolean };
    target.clearable = true;
    expect(() => validateIr(tamperedIr)).toThrow(/managed properties cannot be cleared/);

    const tamperedSchema = projectedSchema(ir);
    (tamperedSchema.entities.role.fields.canBeDeleted as { clearable?: boolean }).clearable = true;
    expect(() => validateSchemaDefinition(tamperedSchema)).toThrow(/managed properties cannot be cleared/);
  });
});
