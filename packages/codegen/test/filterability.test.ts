import { describe, expect, it } from 'vitest';
import { parseAttribute } from '../src/metadata/wire.js';
import { validateIr } from '../src/ir/schema.js';
import type { Tenant } from './fixtures/tenant.js';
import { desiredFor, irFor } from './helpers.js';

function catalogTenant(extra: Tenant['entities'][number]['attributes'] = []): Tenant {
  return {
    entities: [
      {
        logicalName: 'catalogitem',
        schemaName: 'CatalogItem',
        entitySetName: 'catalogitems',
        primaryId: 'catalogitemid',
        primaryName: 'itemname',
        attributes: [
          {
            name: 'itemcode',
            schemaName: 'ItemCode',
            type: 'String',
            maxLength: 100,
            read: true,
            create: true,
            update: true,
            advancedFind: false,
            validForOData: true,
          },
          {
            name: 'itemname',
            schemaName: 'ItemName',
            type: 'String',
            maxLength: 200,
            read: true,
            create: true,
            update: true,
            advancedFind: true,
            validForOData: true,
          },
          {
            name: 'writeonlysecret',
            schemaName: 'WriteOnlySecret',
            type: 'String',
            maxLength: 100,
            read: false,
            create: true,
            update: true,
            advancedFind: true,
            validForOData: true,
          },
          {
            name: 'internalbackplane',
            schemaName: 'InternalBackplane',
            type: 'String',
            maxLength: 100,
            read: true,
            create: false,
            update: false,
            advancedFind: true,
            validForOData: false,
          },
          {
            name: 'attachmentfile',
            schemaName: 'AttachmentFile',
            type: 'Virtual',
            typeName: 'FileType',
            read: true,
            create: false,
            update: false,
            advancedFind: true,
            validForOData: true,
          },
          {
            name: 'thumbnailimage',
            schemaName: 'ThumbnailImage',
            type: 'Virtual',
            typeName: 'ImageType',
            read: true,
            create: false,
            update: false,
            advancedFind: true,
            validForOData: true,
          },
          {
            name: 'canbedeleted',
            schemaName: 'CanBeDeleted',
            type: 'ManagedProperty',
            typeName: 'ManagedPropertyType',
            managedPropertyValueType: 'Boolean',
            read: true,
            create: true,
            update: true,
            advancedFind: false,
            validForOData: true,
          },
          ...extra,
        ],
      },
    ],
  };
}

describe('OData filterability metadata parsing, normalization, and emission', () => {
  it('parses IsValidODataAttribute when true, false, or omitted without breaking validForAdvancedFind', () => {
    const base = {
      LogicalName: 'code',
      SchemaName: 'Code',
      IsCustomAttribute: false,
      AttributeType: 'String',
      IsValidForRead: true,
      IsValidForCreate: true,
      IsValidForUpdate: true,
      IsValidForAdvancedFind: { Value: false },
      RequiredLevel: { Value: 'None' },
    };

    expect(parseAttribute({ ...base, IsValidODataAttribute: true }, 'attr')).toMatchObject({
      logicalName: 'code',
      validForRead: true,
      validForAdvancedFind: false,
      validForOData: true,
    });
    expect(parseAttribute({ ...base, IsValidForAdvancedFind: { Value: true }, IsValidODataAttribute: false }, 'attr')).toMatchObject({
      validForAdvancedFind: true,
      validForOData: false,
    });
    const omitted = parseAttribute(base, 'attr');
    expect(omitted.validForAdvancedFind).toBe(false);
    expect(omitted).not.toHaveProperty('validForOData');
  });

  it('marks readable OData scalar and managedboolean fields filterable even when IsValidForAdvancedFind is false', async () => {
    const tenant = catalogTenant([
      {
        name: 'iscustomizable',
        schemaName: 'IsCustomizable',
        type: 'ManagedProperty',
        typeName: 'ManagedPropertyType',
        managedPropertyValueType: 'Boolean',
        read: false,
        create: false,
        update: true,
        advancedFind: true,
        validForOData: true,
      },
      {
        name: 'hiddenmanaged',
        schemaName: 'HiddenManaged',
        type: 'ManagedProperty',
        typeName: 'ManagedPropertyType',
        managedPropertyValueType: 'Boolean',
        read: true,
        create: false,
        update: false,
        advancedFind: true,
        validForOData: false,
      },
    ]);

    const ir = await irFor(tenant, ['catalogitem']);
    expect(ir.diagnostics).toEqual([]);
    expect(validateIr(ir)).toEqual(ir);

    const entity = ir.entities.find((entry) => entry.logicalName === 'catalogitem')!;
    const byName = Object.fromEntries(entity.attributes.map((attribute) => [attribute.logicalName, attribute]));

    expect(byName.itemcode!.filter).toBe(true);
    expect(byName.itemname!.filter).toBe(true);
    expect(byName.canbedeleted!.filter).toBe(true);

    expect(byName.writeonlysecret!.filter).toBe(false);
    expect(byName.internalbackplane!.filter).toBe(false);
    expect(byName.attachmentfile!.filter).toBe(false);
    expect(byName.thumbnailimage!.filter).toBe(false);
    expect(byName.iscustomizable!.filter).toBe(false);
    expect(byName.hiddenmanaged!.filter).toBe(false);

    const desired = await desiredFor(tenant, ['catalogitem']);
    const source = desired.files.get('entities/catalogitem.ts') ?? '';
    expect(source).toContain("itemCode: { kind: 'string', logicalName: 'itemcode', maxLength: 100, read: true, create: true, update: true, clearable: true, filter: true }");
    expect(source).toContain("canBeDeleted: { kind: 'managedboolean', logicalName: 'canbedeleted', read: true, create: true, update: true, filter: true }");
    expect(source).toContain("writeOnlySecret: { kind: 'string', logicalName: 'writeonlysecret', maxLength: 100, create: true, update: true, clearable: true }");
    expect(source).toContain("internalBackplane: { kind: 'string', logicalName: 'internalbackplane', maxLength: 100, read: true }");
    expect(source).not.toContain("logicalName: 'writeonlysecret', maxLength: 100, create: true, update: true, clearable: true, filter: true");
    expect(source).not.toContain("logicalName: 'internalbackplane', maxLength: 100, read: true, filter: true");
  });
});
