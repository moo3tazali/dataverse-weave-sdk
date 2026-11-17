import { describe, expect, it } from 'vitest';
import { planNames, stripPublisherPrefix } from '../src/emit/names.js';
import { irFor } from './helpers.js';
import { syntheticTenant, type Tenant } from './fixtures/tenant.js';

const tenant: Tenant = {
  publishers: ['new'],
  entities: [
    { logicalName: 'new_project', schemaName: 'new_Project', custom: true, entitySetName: 'new_projects', primaryId: 'new_projectid', attributes: [{ name: 'new_name', type: 'String', maxLength: 100 }] },
    { logicalName: 'msdyn_thing', schemaName: 'msdyn_Thing', custom: false, entitySetName: 'msdyn_things', primaryId: 'msdyn_thingid', attributes: [] },
  ],
};

describe('publisher prefix stripping', () => {
  it('removes the longest matching publisher prefix and keeps names it cannot split cleanly', () => {
    expect(stripPublisherPrefix('new_Project', ['new'])).toBe('Project');
    expect(stripPublisherPrefix('abc_Thing', ['ab', 'abc'])).toBe('Thing');
    expect(stripPublisherPrefix('ab_Thing', ['abc'])).toBe('ab_Thing');
    expect(stripPublisherPrefix('new_2fa', ['new'])).toBe('new_2fa');
    expect(stripPublisherPrefix('new_', ['new'])).toBe('new_');
    expect(stripPublisherPrefix('Account', ['new'])).toBe('Account');
  });
});

describe('entity naming by naming.publisherPrefix', () => {
  it('strips the prefix from custom entities only in strip mode', async () => {
    const strip = await irFor(tenant, ['new_project', 'msdyn_thing'], {}, 'strip');
    expect(strip.naming).toEqual({ publisherPrefix: 'strip', prefixes: ['new'] });
    const stripped = planNames(strip.entities, strip.choices, strip.naming).entities;
    expect(stripped.get('new_project')?.descriptor).toBe('Project');
    expect(stripped.get('msdyn_thing')?.descriptor).toBe('MsdynThing');

    const preserve = await irFor(tenant, ['new_project', 'msdyn_thing'], {}, 'preserve');
    expect(preserve.naming).toEqual({ publisherPrefix: 'preserve' });
    const kept = planNames(preserve.entities, preserve.choices, preserve.naming).entities;
    expect(kept.get('new_project')?.descriptor).toBe('NewProject');
    expect(kept.get('msdyn_thing')?.descriptor).toBe('MsdynThing');
  });

  it('requests the publisher table only in strip mode', async () => {
    const stripLog: string[] = [];
    await irFor(tenant, ['new_project'], { log: stripLog }, 'strip');
    expect(stripLog.some((line) => line.includes('publishers'))).toBe(true);
    const preserveLog: string[] = [];
    await irFor(tenant, ['new_project'], { log: preserveLog }, 'preserve');
    expect(preserveLog.some((line) => line.includes('publishers'))).toBe(false);
  });

  it('fails closed when an entity response omits its SchemaName', async () => {
    const extra = (path: string) => (path === "EntityDefinitions(LogicalName='account')" ? { LogicalName: 'account', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid', IsCustomEntity: false } : undefined);
    await expect(irFor(syntheticTenant(), ['account'], { extra })).rejects.toMatchObject({ code: 'CODEGEN_METADATA_INCOMPLETE' });
  });
});
