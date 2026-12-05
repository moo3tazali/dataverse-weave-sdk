// Live organizations report the per-table owner lookups `owninguser` and `owningteam` with IsLogical=true. Logical lookups are not emitted as fields, so the
// relationships through them must keep their navigation without naming a referencing attribute the runtime schema would reject. Synthetic metadata only.
import { describe, expect, it } from 'vitest';
import { documentedOwnerTenant, type Tenant } from './fixtures/tenant.js';
import { desiredFor, irFor } from './helpers.js';

const SELECTION = ['account', 'systemuser', 'team'];

function logicalOwnerTenant(): Tenant {
  const tenant = documentedOwnerTenant();
  const account = tenant.entities.find((entity) => entity.logicalName === 'account')!;
  account.attributes = account.attributes.map((attribute) => (attribute.name === 'owninguser' || attribute.name === 'owningteam' ? { ...attribute, logical: true } : attribute));
  return tenant;
}

describe('logical owner lookups with selected targets', () => {
  it('keeps the owninguser and owningteam navigations without a referencing attribute and emits no field for them', async () => {
    const ir = await irFor(logicalOwnerTenant(), SELECTION);
    const account = ir.entities.find((entity) => entity.logicalName === 'account')!;
    expect(account.attributes.map((attribute) => attribute.logicalName)).not.toContain('owninguser');
    expect(account.attributes.map((attribute) => attribute.logicalName)).not.toContain('owningteam');
    const navigations = Object.fromEntries(account.relationships.map((relationship) => [relationship.navigation, relationship]));
    expect(navigations.owninguser).toEqual({ navigation: 'owninguser', kind: 'many-to-one', schemaName: 'user_accounts', target: 'systemuser' });
    expect(navigations.owningteam).toEqual({ navigation: 'owningteam', kind: 'many-to-one', schemaName: 'team_accounts', target: 'team' });
  });

  it('produces a schema that passes runtime validation', async () => {
    await expect(desiredFor(logicalOwnerTenant(), SELECTION)).resolves.toBeDefined();
  });

  it('still records the referencing attribute when the owner lookups are ordinary fields', async () => {
    const ir = await irFor(documentedOwnerTenant(), SELECTION);
    const account = ir.entities.find((entity) => entity.logicalName === 'account')!;
    expect(account.relationships.find((relationship) => relationship.navigation === 'owninguser')).toMatchObject({ referencingAttribute: 'owninguser' });
  });
});
