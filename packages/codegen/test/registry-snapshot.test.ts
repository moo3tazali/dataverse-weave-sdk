/* eslint-disable @typescript-eslint/no-explicit-any -- fixtures deliberately build and corrupt untyped documents */
import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { CodegenError } from '../src/errors.js';
import { parseRegistrySnapshot, serializeRegistrySnapshot } from '../src/naming/registry-snapshot.js';

type Draft = Record<string, any>;
type FileStemGroup = 'entities' | 'choices' | 'operations' | 'forms';

const MAX = 64 * 1024;
const serialize = (payload: unknown, max = MAX): string => serializeRegistrySnapshot(payload, max);
const parse = (source: string, max = MAX) => parseRegistrySnapshot(source, max);

function expectRefused(action: () => unknown): void {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(CodegenError);
  expect(caught).toMatchObject({ area: 'state', code: 'CODEGEN_RECOVERY_REQUIRED' });
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

// Fixture builders. Each call returns fresh objects; owners are canonical JSON tuples.
const owner = (...tuple: unknown[]): string => JSON.stringify(tuple);

const CHOICE_STATUS: unknown[] = ['choice-set', 'global', 'status'];
const OP_SYNC: unknown[] = ['operation', 'action', 'Account.Sync', 'unbound', null, '[]'];
const FORM_MAIN: unknown[] = ['configured-form', 'account', 'main'];

const sortAllocations = (items: Draft[]): Draft[] =>
  [...items].sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : a.instance - b.instance));

const category = (allocations: Draft[]): Draft => ({
  occupiedNames: [...new Set(allocations.map((item) => item.publicName as string))].sort(),
  allocations: sortAllocations(allocations),
});

const memberSet = (members: Draft[]): Draft => ({
  occupiedMemberNames: [...new Set(members.map((item) => item.publicName as string))].sort(),
  members: [...members].sort((a, b) => a.value - b.value || a.instance - b.instance),
});

const reattach = (previousInstance: number, approvalId = 'APR-1', approvedDate = '2026-10-01'): Draft => ({
  previousInstance,
  approvalId,
  approvedDate,
});

const field = (instance: number, state: string, extra: Draft = {}, publicName = 'AccountNumber', kind = 'string'): Draft => ({
  owner: owner('field', 'account', 'accountnumber'),
  instance,
  kind,
  publicName,
  state,
  ...extra,
});

const alternateKey = (instance: number, state: string, extra: Draft = {}): Draft => ({
  owner: owner('alternate-key', 'account', 'accountkey'),
  instance,
  kind: 'alternate-key',
  publicName: 'AccountKey',
  state,
  ...extra,
});

const entity = (logicalName: string, fields: Draft[] = [], keys: Draft[] = []): Draft => ({
  logicalName,
  fields: category(fields),
  alternateKeys: category(keys),
});

const choiceSet = (instance: number, state: string, members: Draft[], extra: Draft = {}): Draft => ({
  owner: owner('choice-set', 'global', 'status'),
  instance,
  kind: 'choice-set',
  publicName: 'Status',
  state,
  memberNamespace: memberSet(members),
  ...extra,
});

const member = (value: number, instance: number, publicName: string, state: string, extra: Draft = {}): Draft => ({
  owner: owner('choice-member', 'global', 'status', value),
  instance,
  kind: 'choice-member',
  publicName,
  state,
  value,
  ...extra,
});

const operation = (tuple: unknown[], publicName: string): Draft => ({
  owner: owner(...tuple),
  instance: 1,
  kind: 'operation',
  publicName,
  state: 'active',
});

const exported = (role: string, publicName: string, underlying: unknown[] = ['entity', 'account'], state = 'active'): Draft => ({
  owner: owner('export', role, underlying),
  instance: 1,
  kind: 'export',
  publicName,
  state,
});

const stem = (role: string, publicName: string, underlying: unknown[] = ['entity', 'account'], extra: Draft = {}): Draft => ({
  owner: owner('file-stem', role, underlying),
  instance: 1,
  kind: 'file-stem',
  publicName,
  state: 'active',
  ...extra,
});

/** Exact nested export containers. */
const exportsOf = (sharedSymbols: Draft[] = [], forms: Draft[] = []): Draft => ({
  sharedSymbols: category(sharedSymbols),
  forms: category(forms),
});

/** Exact nested file-stem containers; absent directories are empty, never omitted. */
const fileStemsOf = (groups: Partial<Record<FileStemGroup, Draft[]>> = {}): Draft => ({
  entities: category(groups.entities ?? []),
  choices: category(groups.choices ?? []),
  operations: category(groups.operations ?? []),
  forms: category(groups.forms ?? []),
});

/** The choice-constant mirror that 2.14b requires for the semantic Status choice set. */
const statusMirror = (publicName = 'Status', state = 'active'): Draft =>
  exported('choice-constant', publicName, CHOICE_STATUS, state);

/** Valid baseline: one semantic choice set, its mirror, one operation, one entity export and one stem. */
function validPayload(): Draft {
  return {
    registryVersion: 1,
    entities: [entity('account', [field(1, 'active')])],
    globals: {
      choiceSets: category([choiceSet(1, 'active', [member(-1, 1, 'Closed', 'active'), member(0, 1, 'Open', 'active')])]),
      operations: category([operation(OP_SYNC, 'AccountSync')]),
      exports: exportsOf([exported('entity-descriptor', 'Account'), statusMirror()]),
      fileStems: fileStemsOf({ entities: [stem('entity-module', 'account_stem')] }),
    },
  };
}

/** Replaces the whole choiceSets category with the given parent instances. */
function withChoiceSets(sets: Draft[]): Draft {
  const payload = validPayload();
  payload.globals.choiceSets = category(sets);
  return payload;
}

describe('registry snapshot: baseline fixture', () => {
  it('serializes and parses the valid baseline with nested containers', () => {
    const snapshot = parse(serialize(validPayload()));
    expect(snapshot.globals.exports.sharedSymbols.allocations.length).toBe(2);
    expect(snapshot.globals.exports.forms.allocations.length).toBe(0);
    expect(snapshot.globals.fileStems.entities.allocations.length).toBe(1);
  });
});

describe('registry snapshot: valid documents', () => {
  it('accepts a nonempty mixed document with stable canonical bytes', () => {
    const source = serialize(validPayload());
    const snapshot = parse(source);
    expect(snapshot.registryVersion).toBe(1);
    expect(snapshot.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshot.entities.map((item) => item.logicalName)).toEqual(['account']);
    expect(snapshot.globals.choiceSets.allocations[0]?.memberNamespace.members.map((item) => item.value)).toEqual([-1, 0]);
    expect(snapshot.globals.fileStems.entities.allocations.length).toBe(1);
    expect(source.endsWith('\n')).toBe(true);
  });

  it('roundtrips canonical bytes and ignores root key order', () => {
    const payload = validPayload();
    const source = serialize(payload);
    const snapshot = parse(source);
    expect(serialize({ registryVersion: 1, entities: snapshot.entities, globals: snapshot.globals })).toBe(source);
    expect(serialize({ globals: payload.globals, entities: payload.entities, registryVersion: 1 })).toBe(source);
  });

  it('accepts frozen input and returns detached snapshots', () => {
    expect(serialize(deepFreeze(validPayload()))).toBe(serialize(validPayload()));
    const source = serialize(validPayload());
    const first = parse(source);
    const second = parse(source);
    expect(second).toEqual(first);
    expect(second.globals.choiceSets.allocations).not.toBe(first.globals.choiceSets.allocations);
    expect(second.entities[0]).not.toBe(first.entities[0]);
  });

  it('accepts every closed global variant in its own scope', () => {
    const payload = validPayload();
    payload.globals.choiceSets = category([
      choiceSet(1, 'active', [member(-1, 1, 'Closed', 'active'), member(0, 1, 'Open', 'active')]),
      {
        owner: owner('choice-set', 'local', 'account', 'accountnumber'),
        instance: 1,
        kind: 'choice-set',
        publicName: 'AccountChoice',
        state: 'active',
        memberNamespace: memberSet([
          {
            owner: owner('choice-member', 'local', 'account', 'accountnumber', 5),
            instance: 1,
            kind: 'choice-member',
            publicName: 'Five',
            state: 'active',
            value: 5,
          },
        ]),
      },
    ]);
    payload.globals.operations = category([
      operation(OP_SYNC, 'AccountSync'),
      operation(['operation', 'function', 'Account.Get', 'bound-entity', 'account', '[["account","Account","non-nullable"]]'], 'AccountGet'),
      operation(['operation', 'action', 'Account.List', 'bound-collection', 'account', '[["account","Collection(Account)","non-nullable"]]'], 'AccountList'),
    ]);
    payload.globals.exports = exportsOf(
      [
        exported('entity-descriptor', 'Account'),
        exported('entity-row-alias', 'AccountRow'),
        exported('entity-create-alias', 'AccountCreate'),
        exported('entity-update-alias', 'AccountUpdate'),
        statusMirror(),
        exported('choice-domain', 'StatusDomain', CHOICE_STATUS),
        exported('choice-constant', 'AccountChoice', ['choice-set', 'local', 'account', 'accountnumber']),
        exported('choice-domain', 'AccountChoiceDomain', ['choice-set', 'local', 'account', 'accountnumber']),
        exported('operation-descriptor', 'AccountSyncDescriptor', OP_SYNC),
      ],
      [exported('form-descriptor', 'MainForm', FORM_MAIN)],
    );
    payload.globals.fileStems = fileStemsOf({
      entities: [stem('entity-module', 'account_stem')],
      choices: [
        stem('choice-module', 'status_choices', CHOICE_STATUS),
        stem('choice-module', 'account_choices', ['choice-set', 'local', 'account', 'accountnumber']),
      ],
      operations: [stem('operation-module', 'account_sync', OP_SYNC)],
      forms: [stem('form-module', 'main_form', FORM_MAIN)],
    });
    const snapshot = parse(serialize(payload));
    expect(snapshot.globals.operations.allocations.map((item) => item.publicName).sort()).toEqual([
      'AccountGet',
      'AccountList',
      'AccountSync',
    ]);
    expect(snapshot.globals.exports.sharedSymbols.allocations.length).toBe(9);
    expect(snapshot.globals.exports.forms.allocations.length).toBe(1);
    expect(snapshot.globals.fileStems.choices.allocations.length).toBe(2);
    expect(snapshot.globals.choiceSets.allocations.length).toBe(2);
  });

  it('orders negative and maximum safe member values numerically', () => {
    const payload = withChoiceSets([
      choiceSet(1, 'active', [
        member(9007199254740991, 1, 'Max', 'active'),
        member(-2, 1, 'Neg', 'active'),
        member(0, 1, 'Zero', 'active'),
      ]),
    ]);
    const values = parse(serialize(payload)).globals.choiceSets.allocations[0]?.memberNamespace.members.map((item) => item.value);
    expect(values).toEqual([-2, 0, 9007199254740991]);
  });

  it('accepts 128-character and leading-digit public names and rejects 129', () => {
    expect(() => serialize(validPayload())).not.toThrow();
    const accepted = validPayload();
    accepted.globals.exports = exportsOf([exported('entity-descriptor', `9${'x'.repeat(127)}`), statusMirror()]);
    expect(() => serialize(accepted)).not.toThrow();
    const refused = validPayload();
    refused.globals.exports = exportsOf([exported('entity-descriptor', 'x'.repeat(129)), statusMirror()]);
    expectRefused(() => serialize(refused));
  });

  it('accepts valid cross-parent histories', () => {
    const retiredOpen = member(0, 1, 'Open', 'retired');
    const cases = [
      withChoiceSets([
        choiceSet(1, 'retired', [member(0, 1, 'Open', 'active')]),
        choiceSet(2, 'active', [member(0, 1, 'Open', 'retired'), member(1, 1, 'Closed', 'active')], { reattach: reattach(1, 'APR-2', '2026-10-02') }),
      ]),
      withChoiceSets([
        choiceSet(1, 'retired', [retiredOpen]),
        choiceSet(2, 'active', [retiredOpen, member(0, 2, 'Open', 'active', { reattach: reattach(1, 'APR-3', '2026-10-03') })], {
          reattach: reattach(1),
        }),
      ]),
      withChoiceSets([
        choiceSet(1, 'retired', [member(0, 1, 'Open', 'active')]),
        choiceSet(2, 'active', [member(0, 1, 'Open', 'active')], { reattach: reattach(1) }),
      ]),
    ];
    for (const payload of cases) expect(() => serialize(payload)).not.toThrow();
  });
});

describe('registry snapshot: file stems, export scopes and method keys', () => {
  it('accepts 97-character, leading-digit and hyphenated stems in the entities directory', () => {
    const payload = validPayload();
    payload.globals.fileStems = fileStemsOf({
      entities: [
        stem('entity-module', 'x'.repeat(97), ['entity', 'account']),
        stem('entity-module', '9stem', ['entity', 'contact']),
        stem('entity-module', 'account-stem', ['entity', 'lead']),
      ],
    });
    expect(() => serialize(payload)).not.toThrow();
  });

  it('accepts hyphenated stems in the choices, operations and forms directories', () => {
    const payload = validPayload();
    payload.globals.exports = exportsOf(
      [exported('entity-descriptor', 'Account'), statusMirror()],
      [exported('form-descriptor', 'MainForm', FORM_MAIN)],
    );
    payload.globals.fileStems = fileStemsOf({
      entities: [stem('entity-module', 'account_stem')],
      choices: [stem('choice-module', 'status-choices', CHOICE_STATUS)],
      operations: [stem('operation-module', 'account-sync', OP_SYNC)],
      forms: [stem('form-module', 'main-form', FORM_MAIN)],
    });
    expect(() => serialize(payload)).not.toThrow();
  });

  it('accepts the same stem in different fixed directories', () => {
    const payload = validPayload();
    payload.globals.fileStems = fileStemsOf({
      entities: [stem('entity-module', 'shared_stem')],
      choices: [stem('choice-module', 'shared_stem', CHOICE_STATUS)],
    });
    expect(() => serialize(payload)).not.toThrow();
  });

  it('accepts a form export in the forms scope with its form-module stem', () => {
    const payload = validPayload();
    payload.globals.exports = exportsOf(
      [exported('entity-descriptor', 'Account'), statusMirror()],
      [exported('form-descriptor', 'MainForm', FORM_MAIN)],
    );
    payload.globals.fileStems = fileStemsOf({
      entities: [stem('entity-module', 'account_stem')],
      forms: [stem('form-module', 'main_form', FORM_MAIN)],
    });
    expect(() => serialize(payload)).not.toThrow();
  });

  it('accepts an operation-module stem that merely begins with index', () => {
    const payload = validPayload();
    payload.globals.fileStems = fileStemsOf({
      entities: [stem('entity-module', 'account_stem')],
      operations: [stem('operation-module', 'indexed', OP_SYNC)],
    });
    expect(() => serialize(payload)).not.toThrow();
  });

  it.each([
    ['a 98-character stem', 'x'.repeat(98)],
    ['a dotted stem', 'account.stem'],
    ['a slash stem', 'account/stem'],
    ['a backslash stem', 'account\\stem'],
    ['a reserved device stem', 'CON'],
    ['a trailing-dot stem', 'account.'],
    ['an empty stem', ''],
  ])('refuses %s in the entities directory', (_label, publicName) => {
    const payload = validPayload();
    expect(() => serialize(payload)).not.toThrow();
    payload.globals.fileStems = fileStemsOf({ entities: [stem('entity-module', publicName)] });
    expectRefused(() => serialize(payload));
  });

  it('refuses a stem in a directory that its role does not own', () => {
    const payload = validPayload();
    payload.globals.fileStems = fileStemsOf({ choices: [stem('entity-module', 'account_choice')] });
    expectRefused(() => serialize(payload));
  });

  it('refuses an operation-module stem that case-folds to index in the operations directory', () => {
    for (const publicName of ['index', 'INDEX']) {
      const payload = validPayload();
      expect(() => serialize(payload)).not.toThrow();
      payload.globals.fileStems = fileStemsOf({ operations: [stem('operation-module', publicName, OP_SYNC)] });
      expectRefused(() => serialize(payload));
    }
  });

  it.each([
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
    'then',
    'THEN',
  ])('refuses the case-folded reserved operation method key %s', (publicName) => {
    const payload = validPayload();
    expect(() => serialize(payload)).not.toThrow();
    payload.globals.operations = category([operation(OP_SYNC, publicName)]);
    expectRefused(() => serialize(payload));
  });

  it('refuses an empty operation method key', () => {
    const payload = validPayload();
    expect(() => serialize(payload)).not.toThrow();
    payload.globals.operations = category([operation(OP_SYNC, '')]);
    expectRefused(() => serialize(payload));
  });

  it('accepts a method key that only begins with a reserved word', () => {
    const payload = validPayload();
    payload.globals.operations = category([operation(OP_SYNC, 'thenable')]);
    expect(() => serialize(payload)).not.toThrow();
  });
});

describe('registry snapshot: choice-constant mirror (2.14b)', () => {
  it('accepts a retired choice set with its retired mirror carrying the same name', () => {
    const payload = validPayload();
    payload.globals.choiceSets = category([choiceSet(1, 'retired', [member(0, 1, 'Open', 'retired')])]);
    payload.globals.exports = exportsOf([exported('entity-descriptor', 'Account'), statusMirror('Status', 'retired')]);
    expect(() => serialize(payload)).not.toThrow();
  });

  it('refuses a semantic choice set with no mirror in sharedSymbols even when retired', () => {
    const payload = validPayload();
    payload.globals.choiceSets = category([choiceSet(1, 'retired', [member(0, 1, 'Open', 'retired')])]);
    payload.globals.exports = exportsOf([exported('entity-descriptor', 'Account')]);
    expectRefused(() => serialize(payload));
  });

  it('refuses a mirror placed in the forms scope instead of sharedSymbols', () => {
    const payload = validPayload();
    payload.globals.exports = exportsOf([exported('entity-descriptor', 'Account')], [statusMirror()]);
    expectRefused(() => serialize(payload));
  });

  it('refuses a mirror whose publicName differs from the semantic choice set', () => {
    const payload = validPayload();
    payload.globals.exports = exportsOf([exported('entity-descriptor', 'Account'), statusMirror('StatusCode')]);
    expectRefused(() => serialize(payload));
  });
});

const corruptions: [string, (payload: Draft) => void][] = [
  // Entities and field/key isolation
  ['entities out of order', (d) => { d.entities = [entity('contact'), d.entities[0]]; }],
  ['duplicate entity', (d) => { d.entities.push(entity('account', [field(1, 'active')])); }],
  ['uppercase entity name', (d) => { d.entities[0].logicalName = 'Account'; }],
  ['trailing newline in entity name', (d) => { d.entities[0].logicalName = 'account\n'; }],
  ['publicName on entity record', (d) => { d.entities[0].publicName = 'Account'; }],
  ['field allocation in alternate-key namespace', (d) => { d.entities[0].alternateKeys = category([field(1, 'active')]); }],
  ['alternate key in field namespace', (d) => { d.entities[0].fields = category([alternateKey(1, 'active')]); }],
  ['field owner names another entity', (d) => { d.entities[0].fields.allocations[0].owner = owner('field', 'contact', 'accountnumber'); }],
  ['unknown field kind', (d) => { d.entities[0].fields.allocations[0].kind = 'text'; }],
  ['namespace missing member', (d) => { delete d.entities[0].alternateKeys; }],
  // Global containers and reservations
  ['globals missing fileStems', (d) => { delete d.globals.fileStems; }],
  ['globals extra category', (d) => { d.globals.other = category([]); }],
  ['exports group extra member', (d) => { d.globals.exports.note = 1; }],
  ['exports group missing forms', (d) => { delete d.globals.exports.forms; }],
  ['old flat exports shape', (d) => { d.globals.exports = category([exported('entity-descriptor', 'Account'), statusMirror()]); }],
  ['old flat fileStems shape', (d) => { d.globals.fileStems = category([stem('entity-module', 'account_stem')]); }],
  ['sharedSymbols occupied name ghost', (d) => { d.globals.exports.sharedSymbols.occupiedNames = [...d.globals.exports.sharedSymbols.occupiedNames, 'Zeta']; }],
  ['sharedSymbols occupied name missing', (d) => { d.globals.exports.sharedSymbols.occupiedNames = ['Account']; }],
  ['occupied names unsorted', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.occupiedMemberNames = ['Open', 'Closed']; }],
  ['case-fold collision across owners', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account'), exported('entity-row-alias', 'account'), statusMirror()]); }],
  ['tombstone name reused by another owner', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('entity-module', 'Legacy', ['entity', 'account'], { state: 'retired' }), stem('entity-module', 'legacy', ['entity', 'contact'])] }); }],
  ['same-directory stem collision by case', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('entity-module', 'Account_Stem'), stem('entity-module', 'account_stem', ['entity', 'contact'])] }); }],
  ['export role used as file stem', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('entity-descriptor', 'account_stem')] }); }],
  ['form-module stem under entities', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('form-module', 'main_form', FORM_MAIN)] }); }],
  ['choice-module stem under forms', (d) => { d.globals.fileStems = fileStemsOf({ forms: [stem('choice-module', 'status_choices', CHOICE_STATUS)] }); }],
  ['file stem with dot', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('entity-module', 'account.stem')] }); }],
  ['file stem of 98 characters', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('entity-module', 'x'.repeat(98))] }); }],
  ['reserved device file stem', (d) => { d.globals.fileStems = fileStemsOf({ entities: [stem('entity-module', 'CON')] }); }],
  ['index stem in operations', (d) => { d.globals.fileStems = fileStemsOf({ operations: [stem('operation-module', 'index', OP_SYNC)] }); }],
  ['INDEX stem in operations', (d) => { d.globals.fileStems = fileStemsOf({ operations: [stem('operation-module', 'INDEX', OP_SYNC)] }); }],
  ['operation-module stem with entity underlying', (d) => { d.globals.fileStems = fileStemsOf({ operations: [stem('operation-module', 'account_sync')] }); }],
  ['choice mirror missing', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account')]); }],
  ['choice mirror name mismatch', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account'), statusMirror('StatusCode')]); }],
  ['choice mirror placed in forms', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account')], [statusMirror()]); }],
  ['corrupt operation state', (d) => { d.globals.operations.allocations[0].state = 'deleted'; }],
  ['registryVersion two', (d) => { d.registryVersion = 2; }],
  ['root extra member', (d) => { d.note = 'x'; }],
  ['root missing entities', (d) => { delete d.entities; }],
  // Instance and REATTACH history
  ['instance gap', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(3, 'active', { reattach: reattach(2) })]); }],
  ['instance zero', (d) => { d.entities[0].fields = category([field(0, 'active')]); }],
  ['reattach on instance one', (d) => { d.entities[0].fields = category([field(1, 'active', { reattach: reattach(0) })]); }],
  ['missing reattach on instance two', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active')]); }],
  ['predecessor not retired', (d) => { d.entities[0].fields = category([field(1, 'active'), field(2, 'active', { reattach: reattach(1) })]); }],
  ['wrong previousInstance', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(3) })]); }],
  ['kind changes across instances', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1) }, 'AccountNumber', 'memo')]); }],
  ['publicName changes across instances', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1) }, 'AccountNo')]); }],
  ['approvalId with space', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1, 'APR 1') })]); }],
  ['approvalId with trailing newline', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1, 'APR-1\n') })]); }],
  ['impossible calendar date', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1, 'APR-1', '2026-02-30') })]); }],
  ['impossible month', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1, 'APR-1', '2026-13-01') })]); }],
  ['approved date with trailing newline', (d) => { d.entities[0].fields = category([field(1, 'retired'), field(2, 'active', { reattach: reattach(1, 'APR-1', '2026-10-01\n') })]); }],
  // Public names and owners
  ['publicName with trailing newline', (d) => { d.entities[0].fields = category([field(1, 'active', {}, 'AccountNumber\n')]); }],
  ['publicName longer than 128', (d) => { d.entities[0].fields = category([field(1, 'active', {}, 'x'.repeat(129))]); }],
  ['field publicName with hyphen', (d) => { d.entities[0].fields = category([field(1, 'active', {}, 'Account-Number')]); }],
  ['owner with trailing newline', (d) => { d.entities[0].fields.allocations[0].owner += '\n'; }],
  ['owner not in canonical spacing', (d) => { d.entities[0].fields.allocations[0].owner = '["field", "account", "accountnumber"]'; }],
  ['owner with unknown tag', (d) => { d.entities[0].fields.allocations[0].owner = owner('mystery', 'account', 'accountnumber'); }],
  // Non-file namespaces refuse hyphens: the stem grammar is not widened to other kinds
  ['export publicName with hyphen', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account-Name'), statusMirror()]); }],
  ['form export publicName with hyphen', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account'), statusMirror()], [exported('form-descriptor', 'Main-Form', FORM_MAIN)]); }],
  ['operation method key with hyphen', (d) => { d.globals.operations = category([operation(OP_SYNC, 'Account-Sync')]); }],
  ['choice-set publicName with hyphen', (d) => { d.globals.choiceSets.allocations[0].publicName = 'Status-X'; d.globals.choiceSets.occupiedNames = ['Status-X']; }],
  ['choice member publicName with hyphen', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[0].publicName = 'Clo-sed'; d.globals.choiceSets.allocations[0].memberNamespace.occupiedMemberNames = ['Clo-sed', 'Open']; }],
  // Choice sets and members
  ['member value differs from owner value', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[1].value = 1; }],
  ['member owner names another parent', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[0].owner = owner('choice-member', 'global', 'other', -1); }],
  ['member owner in local scope under global parent', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[0].owner = owner('choice-member', 'local', 'status', 'x', -1); }],
  ['member missing value', (d) => { delete d.globals.choiceSets.allocations[0].memberNamespace.members[0].value; }],
  ['member value not a safe integer', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[0].value = Number.MAX_SAFE_INTEGER + 1; }],
  ['members out of numeric order', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members.reverse(); }],
  ['member name missing from occupied names', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.occupiedMemberNames = ['Closed']; }],
  ['member case-fold collision', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[1].publicName = 'closed'; d.globals.choiceSets.allocations[0].memberNamespace.occupiedMemberNames = ['Closed', 'closed']; }],
  ['member extra member', (d) => { d.globals.choiceSets.allocations[0].memberNamespace.members[0].note = 'x'; }],
  ['choice set missing memberNamespace', (d) => { delete d.globals.choiceSets.allocations[0].memberNamespace; }],
  ['choice set kind mismatch', (d) => { d.globals.choiceSets.allocations[0].kind = 'choice-member'; }],
  // Export and operation role/container admission
  ['operation placed in exports', (d) => { d.globals.exports = exportsOf([operation(OP_SYNC, 'AccountSync'), statusMirror()]); }],
  ['export placed in operations', (d) => { d.globals.operations = category([exported('entity-descriptor', 'Account')]); }],
  ['unknown export role', (d) => { d.globals.exports = exportsOf([exported('unknown-role', 'Account'), statusMirror()]); }],
  ['aggregate entity-aliases export role', (d) => { d.globals.exports = exportsOf([exported('entity-aliases', 'Account'), statusMirror()]); }],
  ['export underlying field owner', (d) => { d.globals.exports = exportsOf([exported('entity-descriptor', 'Account', ['field', 'account', 'x']), statusMirror()]); }],
  ['form-descriptor in sharedSymbols', (d) => { d.globals.exports = exportsOf([exported('form-descriptor', 'MainForm', FORM_MAIN), statusMirror()]); }],
  ['entity-descriptor in forms', (d) => { d.globals.exports = exportsOf([statusMirror()], [exported('entity-descriptor', 'Account')]); }],
  ['operation-descriptor in forms', (d) => { d.globals.exports = exportsOf([statusMirror()], [exported('operation-descriptor', 'AccountSyncDescriptor', OP_SYNC)]); }],
  // Operation shape and method keys
  ['bound-entity without entity name', (d) => { d.globals.operations = category([operation(['operation', 'action', 'Account.Sync', 'bound-entity', null, '[["account","Account","non-nullable"]]'], 'AccountSync')]); }],
  ['bound-collection with scalar first parameter', (d) => { d.globals.operations = category([operation(['operation', 'action', 'Account.Bad', 'bound-collection', 'account', '[["account","Account","non-nullable"]]'], 'AccountBad')]); }],
  ['unbound operation with entity', (d) => { d.globals.operations = category([operation(['operation', 'action', 'Account.Sync', 'unbound', 'account', '[]'], 'AccountSync')]); }],
  ['operation signature with spaces', (d) => { d.globals.operations = category([operation(['operation', 'action', 'Account.Sync', 'unbound', null, '[ ]'], 'AccountSync')]); }],
  ['operation method key with dot', (d) => { d.globals.operations = category([operation(OP_SYNC, 'Account.Sync')]); }],
];

describe('registry snapshot: corruption refuses the whole document', () => {
  it.each(corruptions)('refuses %s from a proven valid baseline', (_label, mutate) => {
    expect(() => serialize(validPayload())).not.toThrow();
    const payload = validPayload();
    mutate(payload);
    expectRefused(() => serialize(payload));
  });
});

describe('registry snapshot: cross-parent member histories', () => {
  const retiredOpen = (): Draft => member(0, 1, 'Open', 'retired');
  const carriedOpen = (): Draft => member(0, 1, 'Open', 'active');
  const reattachParent = { reattach: reattach(1) };

  it('refuses a parent reattach that drops carried members', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [carriedOpen()]),
        choiceSet(2, 'active', [member(1, 1, 'Closed', 'active')], reattachParent),
      ])),
    );
  });

  it('refuses revival of a retired member through a parent reattach', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [retiredOpen()]),
        choiceSet(2, 'active', [member(0, 1, 'Open', 'active')], reattachParent),
      ])),
    );
  });

  it('refuses a renamed carried member', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [carriedOpen()]),
        choiceSet(2, 'active', [member(0, 1, 'Opened', 'active')], reattachParent),
      ])),
    );
  });

  it('refuses a changed member value identity', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [carriedOpen()]),
        choiceSet(2, 'active', [member(1, 1, 'Open', 'active')], reattachParent),
      ])),
    );
  });

  it('refuses a later parent instance without reattach', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [carriedOpen()]),
        choiceSet(2, 'active', [carriedOpen()]),
      ])),
    );
  });

  it('refuses a later parent instance whose predecessor is not retired', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'active', [carriedOpen()]),
        choiceSet(2, 'active', [carriedOpen()], reattachParent),
      ])),
    );
  });

  it('refuses an invalid historical snapshot even when it is retained', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [carriedOpen(), member(0, 2, 'Open', 'active', { reattach: reattach(1) })]),
      ])),
    );
  });

  it('refuses a retired member reinstated without its own reviewed REATTACH', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [retiredOpen()]),
        choiceSet(2, 'active', [retiredOpen(), member(0, 2, 'Open', 'active')], reattachParent),
      ])),
    );
  });

  it('refuses a tombstoned name reused by a new value in the same parent', () => {
    expectRefused(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [retiredOpen()]),
        choiceSet(2, 'active', [retiredOpen(), member(2, 1, 'open', 'active')], reattachParent),
      ])),
    );
  });

  it('accepts a member reattach carried through a parent reattach', () => {
    expect(() =>
      serialize(withChoiceSets([
        choiceSet(1, 'retired', [retiredOpen()]),
        choiceSet(2, 'active', [retiredOpen(), member(0, 2, 'Open', 'active', { reattach: reattach(1, 'APR-3', '2026-10-03') })], reattachParent),
      ])),
    ).not.toThrow();
  });
});

describe('registry snapshot: hostile input and bounds', () => {
  it('refuses hostile payloads through the envelope codec', () => {
    expect(() => serialize(validPayload())).not.toThrow();
    const getter = validPayload();
    Object.defineProperty(getter, 'registryVersion', { get: () => 1, enumerable: true });
    const toJson = Object.assign(validPayload(), { toJSON: () => ({}) });
    const symbolKey = validPayload();
    Object.defineProperty(symbolKey, Symbol('hidden'), { value: 1, enumerable: true });
    const hidden = validPayload();
    Object.defineProperty(hidden, 'extra', { value: 1, enumerable: false });
    const cyclic = validPayload();
    cyclic.entities[0].self = cyclic.entities[0];
    const nullPrototype = Object.assign(Object.create(null), validPayload());
    const holey = validPayload();
    holey.entities.length = 2;
    for (const payload of [getter, new Proxy(validPayload(), {}), toJson, symbolKey, hidden, cyclic, nullPrototype, holey]) {
      expectRefused(() => serialize(payload));
    }
  });

  it('refuses noncanonical bytes and tampered checksums on parse', () => {
    const source = serialize(validPayload());
    expect(() => parse(source)).not.toThrow();
    expectRefused(() =>
      parse(source.replace(/"checksum": "[0-9a-f]/, (match) => match.slice(0, -1) + (match.endsWith('0') ? '1' : '0'))),
    );
    expectRefused(() => parse(source.trimEnd()));
    expectRefused(() => parse(source.replace('\n  ', '\n    ')));
  });

  it('enforces maxSourceBytes exactly and rejects invalid limits', () => {
    const source = serialize(validPayload());
    const size = Buffer.byteLength(source, 'utf8');
    expect(parse(source, size).registryVersion).toBe(1);
    expectRefused(() => parse(source, size - 1));
    expect(() => parse(source, 0)).toThrow(RangeError);
    expectRefused(() => serialize(validPayload(), 10));
  });

  it('emits a fixed state diagnostic without echoing raw input', () => {
    const payload = validPayload();
    payload.entities[0].fields = category([field(1, 'active', {}, 'SECRET_VALUE!')]);
    let caught: unknown;
    try {
      serialize(payload);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ area: 'state', code: 'CODEGEN_RECOVERY_REQUIRED' });
    expect((caught as Error).message).not.toContain('SECRET_VALUE');
  });
});
