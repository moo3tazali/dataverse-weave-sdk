import { describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { isCodegenError } from '../src/errors.js';
import { buildDesiredState } from '../src/emit/plan.js';
import { readReverseLinks, readScopes, readSelections, type ReverseLinks } from '../src/emit/scopes.js';
import { readFormConfig, withForms } from '../src/forms/manual.js';
import type { SchemaIr } from '../src/ir/schema.js';
import { operationsFromCsdl } from '../src/operations/apply.js';
import { OPERATIONS, OPERATION_TYPES, syntheticCsdl } from './fixtures/csdl.js';
import { cli, defaultDesired, makeWorkspace, memoized, snapshotTree } from './helpers.js';

const base = memoized(defaultDesired);
const ORDERS = { entities: [{ name: 'account', columns: ['revenue'], relationships: ['primarycontactid'] }] };
const failure = (action: () => unknown): string => {
  try { action(); } catch (error) { if (isCodegenError(error)) return `${error.code} ${error.message}`; throw error; }
  throw new Error('Expected a CodegenError');
};
const scoped = (ir: SchemaIr, scope: unknown) => {
  const desired = buildDesiredState(ir, [], undefined, { scopes: readScopes({ orders: scope }) });
  return { desired, files: [...desired.files.keys()].filter((file) => file.startsWith('scopes/orders/')).map((file) => file.slice('scopes/orders/'.length)).sort(), text: (file: string) => desired.files.get(`scopes/orders/${file}.ts`)! };
};
const columnsOf = (source: string) => [...source.slice(source.indexOf('const fields ='), source.indexOf('const relationships =')).matchAll(/logicalName: '([^']+)'/g)].map((match) => match[1]);

describe('column and relationship selection', () => {
  it('narrows the root output, keeps what the types depend on, and leaves the snapshot complete', async () => {
    const plain = await base();
    const desired = buildDesiredState(plain.ir, [], undefined, { selections: readSelections([ORDERS.entities[0], 'contact'], 'entities') });
    const account = desired.files.get('entities/account.ts')!;
    expect(columnsOf(account)).toEqual(expect.arrayContaining(['accountid', 'name', 'new_externalref', 'primarycontactid', 'revenue']));
    expect(columnsOf(account)).not.toContain('description');
    expect(account).toContain("schemaName: 'account_primary_contact'");
    expect(account).not.toContain("kind: 'one-to-many'");
    expect(desired.files.get('entities/contact.ts')).toBe(plain.files.get('entities/contact.ts'));
    expect(desired.stateFiles.get('schema.snapshot.json')).toBe(plain.stateFiles.get('schema.snapshot.json'));
    expect(desired.selectionFingerprint).not.toBe(plain.selectionFingerprint);
    expect(desired.generationFingerprint).not.toBe(plain.generationFingerprint);
  });
  it('keeps the default output byte-identical when nothing is narrowed', async () => {
    const plain = await base();
    const same = buildDesiredState(plain.ir, [], undefined, { selections: undefined, reverseLinks: undefined, scopes: undefined });
    expect([...same.files]).toEqual([...plain.files]);
    expect(same.manifest).toBe(plain.manifest);
  });
  it('drops the lookup navigations of columns that are not selected, and one-to-many links with reverseLinks: false', async () => {
    const { ir } = await base();
    const relationships = (selection: object, reverseLinks?: ReverseLinks) => {
      const source = buildDesiredState(ir, [], undefined, { selections: readSelections([{ name: 'account', ...selection }, 'contact'], 'entities'), reverseLinks }).files.get('entities/account.ts')!;
      return source.slice(source.indexOf('const relationships ='), source.indexOf('const keys ='));
    };
    expect(relationships({ columns: ['revenue'] })).not.toContain('account_primary_contact');
    expect(relationships({ columns: ['primarycontactid'] })).toContain('account_primary_contact');
    expect(relationships({})).toContain("kind: 'one-to-many'");
    expect(relationships({}, false)).not.toContain("kind: 'one-to-many'");
    expect(relationships({}, false)).toContain('account_primary_contact');
    const reverse = ir.entities.find((table) => table.logicalName === 'account')!.relationships.find((link) => link.kind === 'one-to-many')!.navigation;
    expect(relationships({ relationships: [reverse] }, false)).toContain("kind: 'one-to-many'");
    // A list keeps the named links and still every lookup, without listing the lookups.
    const listed = relationships({}, [reverse]);
    expect(listed.match(/kind: 'one-to-many'/g)).toHaveLength(1);
    expect(listed).toContain(`${reverse}: {`);
    expect(listed).toContain('account_primary_contact');
    expect(failure(() => relationships({}, ['missing']))).toContain('reverseLinks: no selected table has a one-to-many relationship missing');
  });
  it('reads reverseLinks as a flag or a list of names', () => {
    expect([undefined, true, false, [], ['b', 'a']].map((value) => readReverseLinks(value, 'reverseLinks'))).toEqual([{}, {}, { reverseLinks: false }, { reverseLinks: false }, { reverseLinks: ['a', 'b'] }]);
    expect(failure(() => readReverseLinks('all', 'reverseLinks'))).toContain('reverseLinks: expected true, false or an array');
    expect(failure(() => readReverseLinks(['a', 'a'], 'reverseLinks'))).toContain('reverseLinks[1]: duplicate');
  });
  it('names the place and the cause of a bad selection', async () => {
    const { ir } = await base();
    const root = (entry: object) => failure(() => buildDesiredState(ir, [], undefined, { selections: readSelections([entry], 'entities') }));
    expect(root({ name: 'account', columns: ['missing'] })).toContain('entities.account.columns: account has no column missing');
    expect(root({ name: 'account', relationships: ['missing'] })).toContain('entities.account.relationships: account has no relationship missing');
    expect(failure(() => readSelections([{ name: 'account', column: [] }], 'entities'))).toContain('entities[0].column: unknown field');
    expect(failure(() => readSelections(['account', { name: 'account' }], 'entities'))).toContain('duplicate entity selection account');
    expect(failure(() => readSelections([{ name: 'account', columns: ['a', 'a'] }], 'entities'))).toContain('entities[0].columns[1]: duplicate');
    expect(failure(() => readSelections([{ name: 'account', password: 'x' }], 'entities'))).toContain('CODEGEN_CONFIG_CREDENTIALS');
  });
});

describe('feature scopes', () => {
  it('adds a self-contained output and leaves the root output alone', async () => {
    const plain = await base();
    const { desired, text } = scoped(plain.ir, ORDERS);
    for (const [file, source] of plain.files) if (file !== 'schema.ts') expect(desired.files.get(file), file).toBe(source);
    expect(columnsOf(text('entities/account'))).toEqual(expect.arrayContaining(['accountid', 'name', 'new_externalref', 'primarycontactid', 'revenue']));
    expect(text('entities/account')).not.toContain('description');
    expect(text('entities/contact')).toContain('referenceOnly: true');
    expect(columnsOf(text('entities/contact')).sort()).toEqual(['contactid', 'fullname']);
    expect(text('index')).not.toContain('Contact');
    expect(text('schema')).toContain('Contact');
    const fingerprint = (source: string) => /fingerprint: '(sha256:[0-9a-f]{64})'/.exec(source)?.[1];
    expect(fingerprint(text('schema'))).toBeDefined();
    expect(fingerprint(text('schema'))).not.toBe(fingerprint(desired.files.get('schema.ts')!));
    expect(scoped(plain.ir, ORDERS).desired.manifest).toEqual(desired.manifest);
    expect(scoped(plain.ir, { entities: ['account', 'contact'] }).text('entities/contact')).not.toContain('referenceOnly');
  });
  it('has the complete client by default and exactly the chosen engines with "engines"', async () => {
    const { ir, files } = await base();
    expect(scoped(ir, ORDERS).text('client')).toBe(files.get('client.ts'));
    expect(scoped(ir, ORDERS).text('server')).toBe(files.get('server.ts'));
    const chosen = scoped(ir, { ...ORDERS, engines: ['search'] });
    expect(chosen.text('client')).toContain('const engines = [searchEngine] as const;');
    expect(chosen.text('server')).toContain('CoreClient<Schema, typeof engines, Caps>');
    expect(scoped(ir, { ...ORDERS, engines: [] }).text('client')).toContain('const engines = [] as const;');
    for (const file of ['client', 'server']) expect(chosen.text(file)).not.toContain('createDataverseClient');
  });
  it('selects operations by their config entry; a bound table is a reference and a returned table must be listed', async () => {
    const { ir } = await base();
    const data = operationsFromCsdl(ir, ['WhoAmI', 'ExampleBoundAction@account'], syntheticCsdl(ir, { types: OPERATION_TYPES, operations: OPERATIONS }));
    const { text } = scoped(data, { entities: [{ name: 'contact', columns: [], relationships: [] }], operations: ['ExampleBoundAction@account'], engines: [] });
    expect(text('schema')).toContain('exampleBoundAction');
    expect(text('schema')).not.toContain('whoAmI');
    expect(text('entities/account')).toContain('referenceOnly: true');
    expect(text('client')).toContain('const engines = [operationsEngine] as const;');
    expect(failure(() => scoped(data, { ...ORDERS, operations: ['ExampleBoundAction'] }))).toContain('scopes.orders.operations: ExampleBoundAction is not in the "operations" of the config');
    const returning: SchemaIr = { ...data, operations: data.operations!.map((operation) => (operation.name === 'WhoAmI' ? { ...operation, result: { type: { kind: 'entity', entity: 'contact' }, nullable: false } } as never : operation)) };
    expect(failure(() => scoped(returning, { ...ORDERS, operations: ['WhoAmI'] }))).toContain('WhoAmI returns contact; add that table to the "entities" of the scope');
  });
  it('brings forms with the columns they read, their targets as references and their own XRM factory', async () => {
    const ir = withForms((await base()).ir, [readFormConfig({
      name: 'account-main', entity: 'account', attributes: ['creditlimit', 'industrycode'], controls: { other: 'industrycode' }, partyLists: { to: ['contact'] },
      quickViews: { Contact: { entity: 'contact', fields: ['lastname'] } }, subgrids: { Contacts: 'contact' },
    }, 'forms[0]')]);
    const { files, text } = scoped(ir, { entities: ['contact'], forms: ['account-main'], engines: [] });
    expect(files).toEqual(expect.arrayContaining(['forms/account-main.ts', 'xrm.ts']));
    expect(columnsOf(text('entities/account'))).toEqual(expect.arrayContaining(['creditlimit', 'industrycode', 'name']));
    expect(text('entities/account')).not.toContain('description');
    expect(text('xrm')).toContain('createCoreXrmContext');
    expect(columnsOf(scoped(ir, { ...ORDERS, forms: ['account-main'] }).text('entities/contact')).sort()).toEqual(['contactid', 'fullname', 'lastname']);
    expect(scoped(ir, ORDERS).files).not.toContain('xrm.ts');
    expect(scoped(ir, { ...ORDERS, forms: [] }).files).toContain('xrm.ts');
    expect(failure(() => scoped(ir, { ...ORDERS, forms: ['other'] }))).toContain('scopes.orders.forms: other is not declared in "forms"');
    const root = buildDesiredState(ir, [], undefined, { selections: readSelections([{ name: 'account', columns: [], relationships: [] }, 'contact'], 'entities') });
    expect(columnsOf(root.files.get('entities/account.ts')!)).toContain('creditlimit');
  });
  it('gives an email scope the facts and references of its parties, not the email tables', async () => {
    const { ir } = await base();
    const facets = { email: { regarding: [{ entity: 'account', navigation: 'regardingobjectid_account_email' }], parties: [{ role: 'to' as const, targets: [{ entity: 'contact', navigation: 'partyid_contact' }] }] } };
    const { files, text } = scoped({ ...ir, facets }, { entities: [{ name: 'account', columns: ['name'], relationships: [] }], email: true, engines: [] });
    expect(files.filter((file) => file.startsWith('entities/'))).toEqual(['entities/account.ts', 'entities/contact.ts']);
    expect(text('schema')).toContain('partyid_contact');
    expect(text('client')).toContain('const engines = [activitiesEngine] as const;');
    expect(scoped({ ...ir, facets }, ORDERS).text('schema')).not.toContain('partyid_contact');
    expect(failure(() => scoped(ir, { ...ORDERS, reverseLinks: ['missing'] }))).toContain('scopes.orders.reverseLinks: no selected table');
    expect(failure(() => scoped(ir, { ...ORDERS, email: true }))).toContain('scopes.orders.email: the snapshot has no email facts');
  });
  it('is one owned transaction: offline creation, repeat checks, failure and removal', async () => {
    const ws = await makeWorkspace();
    try {
      const config = JSON.parse(await readFile(ws.configPath, 'utf8'));
      const set = async (extra: object) => writeFile(ws.configPath, JSON.stringify({ ...config, ...extra }));
      expect((await cli(['generate'], ws.root)).code).toBe(0);
      const original = await snapshotTree(ws.output);
      await set({ scopes: { orders: ORDERS }, entities: ['contact', ORDERS.entities[0]], reverseLinks: false });
      const first = await cli(['generate', '--offline'], ws.root);
      expect(first.code, first.err).toBe(0);
      expect((await cli(['check', '--offline'], ws.root)).code).toBe(0);
      const before = await snapshotTree(ws.output);
      expect(Object.keys(before).some((file) => file.includes('scopes'))).toBe(true);
      for (const bad of [{ entities: [{ name: 'account', columns: ['missing'] }] }, { ...ORDERS, email: true }, { ...ORDERS, operations: ['Unknown'] }, { entities: ['missing'] }]) {
        await set({ scopes: { orders: bad } });
        const result = await cli(['generate', '--offline'], ws.root);
        expect(result.code).toBe(2);
        expect(result.err).toContain('scopes.orders');
        expect(await snapshotTree(ws.output)).toEqual(before);
      }
      await set({});
      expect((await cli(['generate', '--offline'], ws.root)).code).toBe(0);
      expect(await snapshotTree(ws.output)).toEqual(original);
    } finally { await ws.cleanup(); }
  });
  it('refuses malformed scopes with the path of the value', () => {
    for (const [input, at] of [
      [null, 'scopes:'], [{ '../bad': ORDERS }, 'scopes.../bad'], [{ a: {} }, 'scopes.a.entities'], [{ a: { entities: [] } }, 'scopes.a.entities'],
      [{ a: { ...ORDERS, email: 1 } }, 'scopes.a.email'], [{ a: { ...ORDERS, operations: ['A', 'A'] } }, 'scopes.a.operations[1]'], [{ a: { ...ORDERS, extra: true } }, 'scopes.a.extra'],
      [{ a: { ...ORDERS, engines: ['email'] } }, 'unknown engine email'], [{ a: { ...ORDERS, engines: ['operations'] } }, 'added by the "operations"'], [{ a: { ...ORDERS, engines: ['activities'] } }, '"email": true'],
      [{ con: ORDERS }, 'CODEGEN'], [{ a: { ...ORDERS, token: 'x' } }, 'CODEGEN_CONFIG_CREDENTIALS'],
    ] as const) expect(failure(() => readScopes(input))).toContain(at);
  });
});
