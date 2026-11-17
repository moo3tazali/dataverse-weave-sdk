import { describe, expect, it } from 'vitest';
import { kebabCase, memberNames, pascalCase, planNames } from '../src/emit/names.js';
import type { ChoiceDomainIr, EntityIr, NamingIr } from '../src/ir/schema.js';

const PRESERVE: NamingIr = { publisherPrefix: 'preserve' };
const planFor = (entities: EntityIr[], choices: ChoiceDomainIr[], operations: Parameters<typeof planNames>[3] = []) => planNames(entities, choices, PRESERVE, operations);
const entity = (logicalName: string): EntityIr => ({ logicalName, schemaName: logicalName, custom: false, entitySetName: `${logicalName}s`, primaryIdAttribute: `${logicalName}id`, primaryIdSchemaName: `${logicalName}id`, primaryIdCustom: false, attributes: [], relationships: [], keys: [] });
const choice = (id: string, labels: (string | undefined)[], scope: 'local' | 'global' = 'local'): ChoiceDomainIr => ({ id, scope, members: labels.map((label, index) => ({ value: index, ...(label === undefined ? {} : { label }) })) });

describe('identifier policy', () => {
  it('builds ASCII Pascal case from arbitrary labels', () => {
    expect(pascalCase('in progress')).toBe('InProgress');
    expect(pascalCase('Café Münster')).toBe('CafeMunster');
    expect(pascalCase('USD (US Dollar)')).toBe('USDUSDollar');
    expect(pascalCase('日本語')).toBe('');
    expect(kebabCase('AccountState')).toBe('account-state');
    expect(kebabCase('HTTPServer_Status')).toBe('http-server-status');
  });

  it('handles punctuation, leading digits, empty labels, reserved words and Unicode normalization', () => {
    const names = memberNames([
      { value: 0, label: 'class' }, { value: 1, label: '10 percent' }, { value: 2, label: '日本語' }, { value: 3, label: '!!!' },
      { value: 4, label: 'Active' }, { value: 5 }, { value: -1, label: 'Negative' }, { value: -2 },
    ]);
    expect(Object.fromEntries(names)).toEqual({ 0: 'Class', 1: 'Value10Percent', 2: 'Value2', 3: 'Value3', 4: 'Active', 5: 'Value5', '-1': 'Negative', '-2': 'ValueMinus2' });
    // Precomposed and decomposed forms of the same word collide: the lowest value keeps the plain name.
    const normalized = memberNames([{ value: 1, label: 'Café' }, { value: 2, label: 'Café' }]);
    expect([...normalized.values()]).toEqual(['Cafe', 'Cafe_2']);
  });

  it('keeps the lowest value unsuffixed and suffixes later colliders, independent of enumeration order', () => {
    const forward = memberNames([{ value: 1, label: 'Open' }, { value: 2, label: 'open' }, { value: 3, label: 'OPEN' }, { value: 4, label: 'Closed' }]);
    const backward = memberNames([{ value: 4, label: 'Closed' }, { value: 3, label: 'OPEN' }, { value: 2, label: 'open' }, { value: 1, label: 'Open' }]);
    expect(Object.fromEntries(forward)).toEqual({ 1: 'Open', 2: 'Open_2', 3: 'OPEN_3', 4: 'Closed' });
    expect(Object.fromEntries(backward)).toEqual(Object.fromEntries(forward));
  });

  it('does not rename an existing member when a higher-valued collider appears (stateless stability)', () => {
    const before = memberNames([{ value: 1, label: 'Open' }, { value: 2, label: 'Closed' }]);
    const after = memberNames([{ value: 1, label: 'Open' }, { value: 2, label: 'Closed' }, { value: 3, label: 'open' }]);
    expect(before.get(1)).toBe('Open');
    expect(after.get(1)).toBe('Open');
    expect(after.get(3)).toBe('Open_3');
  });

  it('suffixes negative colliders as _minus<N> and orders by numeric value, not by text', () => {
    const names = memberNames([{ value: 10, label: 'Same' }, { value: -2, label: 'Same' }, { value: 2, label: 'Same' }]);
    expect(Object.fromEntries(names)).toEqual({ '-2': 'Same', 2: 'Same_2', 10: 'Same_10' });
    expect(Object.fromEntries(memberNames([{ value: 5, label: 'X' }, { value: -5, label: 'x' }]))).toEqual({ '-5': 'X', 5: 'X_5' });
    expect(Object.fromEntries(memberNames([{ value: -1, label: 'A' }, { value: 1, label: 'a' }, { value: 3, label: 'A' }]))).toEqual({ '-1': 'A', 1: 'A_1', 3: 'A_3' });
  });

  it('never lets a suffixed name collide with a plain one, because sanitized labels cannot contain underscores', () => {
    const names = memberNames([{ value: 1, label: 'Open' }, { value: 2, label: 'Open' }, { value: 3, label: 'Open_2' }]);
    expect(Object.fromEntries(names)).toEqual({ 1: 'Open', 2: 'Open_2', 3: 'Open2' });
  });

  it('keeps stable names when a label is renamed under the same logical value', () => {
    const before = memberNames([{ value: 1, label: 'Hot' }, { value: 2, label: 'Cold' }]);
    const after = memberNames([{ value: 1, label: 'Warm' }, { value: 2, label: 'Cold' }]);
    expect(before.get(2)).toBe(after.get(2));
    expect(before.get(1)).toBe('Hot');
    expect(after.get(1)).toBe('Warm');
  });
});

describe('export namespace planning', () => {
  it('derives entity, row/create/update and choice names', () => {
    const plan = planFor([entity('account'), entity('new_project')], [choice('local:account.statecode', ['Active']), choice('global:new_sharedcategory', ['A'], 'global')]);
    expect(plan.entities.get('account')).toMatchObject({ descriptor: 'Account', row: 'AccountRow', create: 'AccountCreate', update: 'AccountUpdate', file: 'account' });
    expect(plan.entities.get('new_project')?.descriptor).toBe('NewProject');
    expect(plan.choices.get('local:account.statecode')).toMatchObject({ constant: 'AccountState', domain: 'AccountStateDomain', file: 'account-state' });
    expect(plan.choices.get('global:new_sharedcategory')?.constant).toBe('NewSharedcategory');
  });

  it('resolves cross-kind and case-only collisions deterministically', () => {
    const forward = planFor([entity('a__b'), entity('a_b'), entity('accountrow'), entity('account')], []);
    const backward = planFor([entity('account'), entity('accountrow'), entity('a_b'), entity('a__b')], []);
    const names = (plan: ReturnType<typeof planNames>) => Object.fromEntries([...plan.entities].map(([key, value]) => [key, value.descriptor]));
    expect(names(forward)).toEqual(names(backward));
    expect(names(forward).a__b).toBe('AB_a__b');
    expect(names(forward).a_b).toBe('AB_a_b');
    const all = [...forward.entities.values()].flatMap((value) => [value.descriptor, value.row, value.create, value.update].map((name) => name.toLowerCase()));
    expect(new Set(all).size).toBe(all.length);
  });

  it('keeps an entity named like a derived type from colliding with it', () => {
    const plan = planFor([entity('account'), entity('account_row')], []);
    const all = [...plan.entities.values()].flatMap((value) => [value.descriptor, value.row, value.create, value.update]);
    expect(new Set(all.map((name) => name.toLowerCase())).size).toBe(all.length);
    expect(plan.entities.get('account')?.descriptor).not.toBe(plan.entities.get('account_row')?.descriptor);
  });

  it('avoids shadowing globals and the generated surface', () => {
    const plan = planFor([entity('error'), entity('schema'), entity('map'), entity('con')], []);
    expect(plan.entities.get('error')?.descriptor).toBe('Error_error');
    expect(plan.entities.get('schema')?.descriptor).toBe('Schema_schema');
    expect(plan.entities.get('map')?.descriptor).toBe('Map_map');
    expect(plan.entities.get('con')?.file).toBe('con_entity');
  });

  it('escalates colliding choice names instead of picking by order', () => {
    const plan = planFor([entity('account')], [choice('local:account.statuscode', ['A']), choice('local:account.status', ['B']), choice('global:account_status', ['C'], 'global')]);
    const constants = [...plan.choices.values()].map((value) => value.constant.toLowerCase());
    expect(new Set(constants).size).toBe(constants.length);
    const reversed = planFor([entity('account')], [choice('global:account_status', ['C'], 'global'), choice('local:account.status', ['B']), choice('local:account.statuscode', ['A'])]);
    expect(Object.fromEntries([...reversed.choices].map(([id, value]) => [id, value.constant]))).toEqual(Object.fromEntries([...plan.choices].map(([id, value]) => [id, value.constant])));
  });

  it('keeps entity names and choice names disjoint', () => {
    const plan = planFor([entity('accountstate')], [choice('local:account.statecode', ['Active'])]);
    const names = [...[...plan.entities.values()].flatMap((v) => [v.descriptor, v.row, v.create, v.update]), ...[...plan.choices.values()].flatMap((v) => [v.constant, v.domain])];
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
  });
});

describe('alternate key property keys', () => {
  const keyed = (logicalName: string, keys: EntityIr['keys']): EntityIr => ({ ...entity(logicalName), custom: true, keys });
  const strip: NamingIr = { publisherPrefix: 'strip', prefixes: ['new'] };
  it('derives keys from the SchemaName after the verified prefix strip and keeps the AK_ segment as written', () => {
    const plan = planNames([keyed('account', [{ logicalName: 'new_account_number', schemaName: 'new_AK_account_number', fields: ['new_accountnumber'] }])], [], strip, []);
    expect(plan.keyKeys.get('account')).toEqual(new Map([['new_account_number', 'AK_account_number']]));
  });
  it('keeps the SchemaName when the naming does not strip', () => {
    const plan = planNames([keyed('account', [{ logicalName: 'new_k', schemaName: 'new_k', fields: ['new_f'] }])], [], PRESERVE, []);
    expect(plan.keyKeys.get('account')).toEqual(new Map([['new_k', 'new_k']]));
  });
  it('rejects a key that folds onto another key of the same entity', () => {
    expect(() => planNames([keyed('account', [{ logicalName: 'a', schemaName: 'K_one', fields: ['x'] }, { logicalName: 'b', schemaName: 'k_ONE', fields: ['x'] }])], [], PRESERVE, [])).toThrow(/both map/);
  });
  it('rejects a key whose name is reserved or not an identifier', () => {
    expect(() => planNames([keyed('account', [{ logicalName: 'a', schemaName: 'constructor', fields: ['x'] }])], [], PRESERVE, [])).toThrow(/usable property key/);
  });
});

describe('built-in names yield only to custom names that collide with them', () => {
  const strip: NamingIr = { publisherPrefix: 'strip', prefixes: ['dw'] };
  const customAccount: EntityIr = { ...entity('dw_account'), schemaName: 'dw_Account', custom: true };
  const builtInAccount: EntityIr = entity('account');
  it('keeps the built-in entity name and escalates the stripped custom entity to its logicalName-suffixed form', () => {
    const plan = planNames([builtInAccount, customAccount], [], strip, []);
    expect(plan.entities.get('account')).toMatchObject({ descriptor: 'Account', row: 'AccountRow', create: 'AccountCreate', update: 'AccountUpdate' });
    expect(plan.entities.get('dw_account')).toMatchObject({ descriptor: 'Account_dw_account', row: 'Account_dw_accountRow', create: 'Account_dw_accountCreate', update: 'Account_dw_accountUpdate' });
    const reversed = planNames([customAccount, builtInAccount], [], strip, []);
    expect(reversed.entities.get('account')?.descriptor).toBe('Account');
    expect(reversed.entities.get('dw_account')?.descriptor).toBe('Account_dw_account');
  });
  it('keeps the built-in global set name and escalates the stripped custom global set', () => {
    const builtInStatus: ChoiceDomainIr = { id: 'global:status', scope: 'global', members: [{ value: 1, label: 'A' }] };
    const customStatus: ChoiceDomainIr = { id: 'global:dw_status', scope: 'global', custom: true, members: [{ value: 1, label: 'B' }] };
    const plan = planNames([], [builtInStatus, customStatus], strip, []);
    expect(plan.choices.get('global:status')).toMatchObject({ constant: 'Status', domain: 'StatusDomain', file: 'status' });
    expect(plan.choices.get('global:dw_status')).toMatchObject({ constant: 'DwStatus', domain: 'DwStatusDomain', file: 'dw-status' });
  });
  it('keeps the existing escalation when two built-in owners collide', () => {
    const builtInChoice: ChoiceDomainIr = { id: 'global:accountstate', scope: 'global', members: [{ value: 1, label: 'A' }] };
    const plan = planNames([entity('accountstate')], [builtInChoice], PRESERVE, []);
    expect(plan.entities.get('accountstate')?.descriptor).toBe('Accountstate_accountstate');
    expect(plan.choices.get('global:accountstate')?.constant).toBe('Accountstate');
  });
});

describe('publisher prefix strip for custom global sets and Custom API names', () => {
  const strip: NamingIr = { publisherPrefix: 'strip', prefixes: ['new'] };
  const customSet: ChoiceDomainIr = { id: 'global:new_sharedcategory', scope: 'global', custom: true, members: [{ value: 1, label: 'A' }] };
  const builtInSet: ChoiceDomainIr = { id: 'global:msdyn_status', scope: 'global', members: [{ value: 1, label: 'A' }] };
  const operation = (name: string) => ({ kind: 'action' as const, namespace: 'Microsoft.Dynamics.CRM', name, composable: false, parameters: [] });
  it('strips the verified prefix from a custom global set name only', () => {
    expect(planNames([], [customSet], strip).choices.get('global:new_sharedcategory')).toMatchObject({ constant: 'Sharedcategory' });
    expect(planNames([], [builtInSet], strip).choices.get('global:msdyn_status')).toMatchObject({ constant: 'MsdynStatus' });
  });
  it('keeps a custom global set name when naming preserves prefixes', () => {
    expect(planNames([], [customSet], PRESERVE).choices.get('global:new_sharedcategory')).toMatchObject({ constant: 'NewSharedcategory' });
  });
  it('strips a Custom API uniquename prefix and keeps built-in operation names', () => {
    const plan = planNames([], [], strip, [operation('new_DoThing'), operation('WhoAmI')]);
    expect(plan.operations.get('Microsoft.Dynamics.CRM.new_DoThing@')).toMatchObject({ method: 'doThing', descriptor: 'DoThingOperation' });
    expect(plan.operations.get('Microsoft.Dynamics.CRM.WhoAmI@')).toMatchObject({ method: 'whoAmI', descriptor: 'WhoAmIOperation' });
  });
});
