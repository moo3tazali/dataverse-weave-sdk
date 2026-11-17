import { describe, expect, it, vi } from 'vitest';

import { parseRegistryOwner, serializeRegistryOwner } from '../src/naming/registry-owner.js';

const REFUSAL_CODE = 'CODEGEN_RECOVERY_REQUIRED';
const SIG_EMPTY = '[]';
const SIG_TARGET = '[["Target","Example.Entity","non-nullable"]]';
const SIG_COLLECTION = '[["Target","Collection(Example.Entity)","nullable"]]';
const PINNED_SIG_DOTTED =
  '[["Target","Collection(Example.Entity)","nullable"],["Limit","Edm.Int32","non-nullable"]]';
const PINNED_OWNER_DOTTED = `["operation","function","Example.Named.Op","bound-collection","account","[[\\"Target\\",\\"Collection(Example.Entity)\\",\\"nullable\\"],[\\"Limit\\",\\"Edm.Int32\\",\\"non-nullable\\"]]"]`;
const PINNED_OWNER_NESTED_OP = `["export","operation-descriptor",["operation","function","Example.Get","bound-entity","account","[[\\"Target\\",\\"Example.Entity\\",\\"non-nullable\\"]]"]]`;

function op(
  callKind: unknown,
  qualifiedName: unknown,
  binding: unknown,
  entity: unknown,
  signature: unknown,
): unknown[] {
  return ['operation', callKind, qualifiedName, binding, entity, signature];
}

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

function expectFixedRefusal(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ name: 'CodegenError', code: REFUSAL_CODE, area: 'state' });
}

function expectSerializeRefused(value: unknown): void {
  expectFixedRefusal(captureError(() => serializeRegistryOwner(value)));
}

function expectParseRefused(source: unknown): void {
  expectFixedRefusal(captureError(() => parseRegistryOwner(source as string)));
}

/** One admitted underlying owner per tag; used to build role/underlying pairings. */
const UNDERLYING_SAMPLES: ReadonlyArray<readonly [string, unknown[]]> = [
  ['entity', ['entity', 'account']],
  ['choice-set', ['choice-set', 'global', 'status_reason']],
  ['operation', op('action', 'Example.Ping', 'unbound', null, SIG_EMPTY)],
  ['configured-form', ['configured-form', 'account', 'main_form']],
];

const EXPORT_ROLE_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['entity-descriptor', 'entity'],
  ['entity-row-alias', 'entity'],
  ['entity-create-alias', 'entity'],
  ['entity-update-alias', 'entity'],
  ['choice-constant', 'choice-set'],
  ['choice-domain', 'choice-set'],
  ['operation-descriptor', 'operation'],
  ['form-descriptor', 'configured-form'],
];

const FILE_STEM_ROLE_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['entity-module', 'entity'],
  ['choice-module', 'choice-set'],
  ['operation-module', 'operation'],
  ['form-module', 'configured-form'],
];

function sampleFor(tag: string): unknown[] {
  const sample = UNDERLYING_SAMPLES.find(([candidate]) => candidate === tag);
  if (sample === undefined) throw new Error('test fixture: unknown underlying tag');
  return sample[1];
}

const PINNED_OWNERS: ReadonlyArray<readonly [string, unknown[], string]> = [
  ['field', ['field', 'Account', 'name'], '["field","Account","name"]'],
  ['alternate-key', ['alternate-key', 'contact', 'external_id'], '["alternate-key","contact","external_id"]'],
  ['choice-set global', ['choice-set', 'global', 'status_reason'], '["choice-set","global","status_reason"]'],
  ['choice-set local', ['choice-set', 'local', 'account', 'industrycode'], '["choice-set","local","account","industrycode"]'],
  ['choice-member global negative', ['choice-member', 'global', 'status_reason', -3], '["choice-member","global","status_reason",-3]'],
  ['choice-member local negative', ['choice-member', 'local', 'account', 'industrycode', -1], '["choice-member","local","account","industrycode",-1]'],
  ['operation unbound', op('action', 'Example.Ping', 'unbound', null, SIG_EMPTY), '["operation","action","Example.Ping","unbound",null,"[]"]'],
  ['operation dotted collection', op('function', 'Example.Named.Op', 'bound-collection', 'account', PINNED_SIG_DOTTED), PINNED_OWNER_DOTTED],
  ['export entity-row-alias entity', ['export', 'entity-row-alias', ['entity', 'account']], '["export","entity-row-alias",["entity","account"]]'],
  ['export entity-descriptor entity', ['export', 'entity-descriptor', ['entity', 'account']], '["export","entity-descriptor",["entity","account"]]'],
  ['file-stem form-module configured-form', ['file-stem', 'form-module', ['configured-form', 'account', 'main_form']], '["file-stem","form-module",["configured-form","account","main_form"]]'],
  ['export choice-constant local', ['export', 'choice-constant', ['choice-set', 'local', 'account', 'status']], '["export","choice-constant",["choice-set","local","account","status"]]'],
  ['export nested operation', ['export', 'operation-descriptor', op('function', 'Example.Get', 'bound-entity', 'account', SIG_TARGET)], PINNED_OWNER_NESTED_OP],
];

describe('pinned canonical owner strings', () => {
  it.each(PINNED_OWNERS)('serializes %s to the literal canonical bytes', (_label, tuple, expected) => {
    expect(serializeRegistryOwner(tuple)).toBe(expected);
  });

  it.each(PINNED_OWNERS)('round-trips %s through parse and serialize', (_label, tuple, expected) => {
    const parsed = parseRegistryOwner(expected);
    expect(parsed).toEqual(tuple);
    expect(serializeRegistryOwner(parsed)).toBe(expected);
  });
});

describe('names, qualified names and type names', () => {
  it.each([
    ['maximum length', 'a'.repeat(256)],
    ['leading digit', '1abc'],
    ['leading underscore', '_x'],
    ['verbatim case', 'Account'],
  ])('accepts Name %s verbatim', (_label, name) => {
    const owner = ['field', name, 'name'];
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });

  it.each([
    ['empty', ''],
    ['dotted', 'Account.Name'],
    ['whitespace', 'Acc ount'],
    ['hyphen', 'acc-count'],
    ['non-ascii', 'Accöunt'],
    ['overlong', 'a'.repeat(257)],
    ['number', 1],
    ['null', null],
  ])('refuses Name %s', (_label, name) => {
    expectSerializeRefused(['field', name, 'name']);
  });

  it.each([
    ['maximum qualified length', 'a'.repeat(256)],
    ['multi-segment', 'Example.Named.Op'],
  ])('accepts qualified operation name %s', (_label, qualifiedName) => {
    const owner = op('action', qualifiedName, 'unbound', null, SIG_EMPTY);
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });

  it.each([
    ['leading digit', '1Op'],
    ['double dot', 'Example..Op'],
    ['trailing dot', 'Example.'],
    ['hyphen', 'Example-Op'],
    ['space', 'Example Op'],
    ['overlong', 'a'.repeat(257)],
  ])('refuses qualified operation name %s', (_label, qualifiedName) => {
    expectSerializeRefused(op('action', qualifiedName, 'unbound', null, SIG_EMPTY));
  });

  it.each([
    ['nested Collection', 'Collection(Collection(Example.Entity))'],
    ['unterminated', 'Collection(Example.Entity'],
    ['empty collection', 'Collection()'],
    ['trailing space', 'Edm.Int32 '],
    ['leading digit', '1Type'],
  ])('refuses type name %s in a signature', (_label, typeName) => {
    expectSerializeRefused(op('action', 'Example.Op', 'unbound', null, JSON.stringify([['Target', typeName, 'nullable']])));
  });
});

describe('final line terminators are refused at absolute end', () => {
  const LINE_TERMINATOR_CASES: ReadonlyArray<readonly [string, unknown]> = [
    ['Name final LF', ['field', 'Account\n', 'name']],
    ['Name final CR', ['field', 'Account\r', 'name']],
    ['Name final CRLF', ['field', 'Account\r\n', 'name']],
    ['Name final U+2028', ['field', 'Account ', 'name']],
    ['Name final U+2029', ['field', 'Account ', 'name']],
    ['operation QualifiedName final LF', op('action', 'Example.Op\n', 'unbound', null, SIG_EMPTY)],
    ['Signature parameter Name final LF', op('action', 'Example.Op', 'unbound', null, JSON.stringify([['Target\n', 'Example.Entity', 'nullable']]))],
    ['scalar TypeName final LF', op('action', 'Example.Op', 'unbound', null, JSON.stringify([['Target', 'Edm.String\n', 'nullable']]))],
    ['Collection inner QName final LF', op('action', 'Example.Op', 'unbound', null, JSON.stringify([['Target', 'Collection(Example.Entity\n)', 'nullable']]))],
  ];

  it.each(LINE_TERMINATOR_CASES)('serializer refuses %s', (_label, owner) => {
    expectSerializeRefused(owner);
  });

  it.each(LINE_TERMINATOR_CASES)('parser refuses native JSON of %s', (_label, owner) => {
    expectParseRefused(JSON.stringify(owner));
  });
});

describe('operation binding consistency', () => {
  it.each([
    ['unbound with null binding', op('action', 'Example.Ping', 'unbound', null, SIG_EMPTY)],
    ['bound-entity with non-collection first parameter', op('action', 'Example.Op', 'bound-entity', 'account', SIG_TARGET)],
    ['bound-collection with collection first parameter', op('function', 'Example.Op', 'bound-collection', 'account', SIG_COLLECTION)],
  ])('accepts %s', (_label, owner) => {
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });

  it.each([
    ['unbound with a binding name', op('action', 'Example.Ping', 'unbound', 'account', SIG_EMPTY)],
    ['bound-entity with null binding', op('action', 'Example.Op', 'bound-entity', null, SIG_TARGET)],
    ['bound-collection with null binding', op('function', 'Example.Op', 'bound-collection', null, SIG_COLLECTION)],
    ['bound-entity with collection first parameter', op('action', 'Example.Op', 'bound-entity', 'account', SIG_COLLECTION)],
    ['bound-collection with non-collection first parameter', op('function', 'Example.Op', 'bound-collection', 'account', SIG_TARGET)],
    ['bound-entity with no parameters', op('action', 'Example.Op', 'bound-entity', 'account', SIG_EMPTY)],
    ['bound-collection with no parameters', op('function', 'Example.Op', 'bound-collection', 'account', SIG_EMPTY)],
    ['invalid binding name', op('action', 'Example.Op', 'bound-entity', 'acc.ount', SIG_TARGET)],
    ['capitalised call kind', op('Action', 'Example.Op', 'unbound', null, SIG_EMPTY)],
    ['unknown binding kind', op('action', 'Example.Op', 'bound', 'account', SIG_TARGET)],
    ['five elements', ['operation', 'action', 'Example.Op', 'unbound', null]],
    ['seven elements', [...op('action', 'Example.Op', 'unbound', null, SIG_EMPTY), 'extra']],
  ])('refuses %s', (_label, owner) => {
    expectSerializeRefused(owner);
  });

  it('preserves declared parameter order rather than sorting it', () => {
    const owner = op('action', 'Example.Op', 'bound-entity', 'account', '[["Second","Example.Entity","nullable"],["First","Edm.String","non-nullable"]]');
    expect(serializeRegistryOwner(owner)).toContain('[[\\"Second\\"');
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });
});

describe('signature representation', () => {
  it('accepts a signature at the 2048 character limit boundary with six long parameters', () => {
    const names = Array.from({ length: 6 }, (_, index) => `${index}`.padEnd(256, 'a'));
    const signature = JSON.stringify(names.map((name) => [name, 'Edm.String', 'nullable']));
    expect(signature.length).toBeLessThanOrEqual(2048);
    const owner = op('action', 'Example.Long', 'unbound', null, signature);
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });

  it('refuses a signature longer than 2048 characters', () => {
    const signature = JSON.stringify(Array.from({ length: 80 }, (_, index) => [`P${index}`, 'Edm.String', 'nullable']));
    expect(signature.length).toBeGreaterThan(2048);
    expectSerializeRefused(op('action', 'Example.Op', 'unbound', null, signature));
  });

  it.each([
    ['object instead of array', '{}'],
    ['flat triple', '["Target","Example.Entity","nullable"]'],
    ['two-element triple', '[["Target","Example.Entity"]]'],
    ['four-element triple', '[["Target","Example.Entity","nullable","x"]]'],
    ['wrong nullability case', '[["Target","Example.Entity","Nullable"]]'],
    ['numeric parameter name', '[[1,"Example.Entity","nullable"]]'],
    ['boolean nullability', '[["Target","Example.Entity",true]]'],
    ['spaced separators', '[["Target", "Example.Entity", "nullable"]]'],
    ['trailing line feed', '[["Target","Example.Entity","nullable"]]\n'],
    ['trailing space', '[["Target","Example.Entity","nullable"]] '],
    ['truncated JSON', '[["Target","Example.Entity","nullable"]'],
    ['invalid parameter name', '[["Bad Name","Example.Entity","nullable"]]'],
  ])('refuses signature with %s', (_label, signature) => {
    expectSerializeRefused(op('action', 'Example.Op', 'unbound', null, signature));
  });

  it('refuses a signature supplied as an array rather than a string', () => {
    expectSerializeRefused(op('action', 'Example.Op', 'unbound', null, ['Target']));
  });
});

describe('root and nested ownership', () => {
  it.each([
    ['root entity', ['entity', 'account']],
    ['root configured-form', ['configured-form', 'account', 'main_form']],
    ['export containing export', ['export', 'entity-row-alias', ['export', 'entity-row-alias', ['entity', 'account']]]],
    ['export containing file-stem', ['export', 'entity-row-alias', ['file-stem', 'entity-module', ['entity', 'account']]]],
    ['export containing field', ['export', 'entity-row-alias', ['field', 'account', 'name']]],
    ['export containing alternate-key', ['export', 'entity-row-alias', ['alternate-key', 'account', 'key']]],
    ['export containing choice member', ['export', 'choice-constant', ['choice-member', 'global', 'status', 1]]],
    ['export with unknown underlying tag', ['export', 'entity-row-alias', ['form', 'account']]],
    ['export with unknown role', ['export', 'entity', ['entity', 'account']]],
    ['export with plural role', ['export', 'entity-descriptors', ['entity', 'account']]],
    ['export with entity arity three', ['export', 'entity-row-alias', ['entity', 'account', 'extra']]],
    ['file-stem with configured-form arity two', ['file-stem', 'form-module', ['configured-form', 'account']]],
    ['export missing underlying owner', ['export', 'entity-row-alias']],
    ['file-stem nested as root', ['file-stem', 'form-module']],
  ])('refuses %s', (_label, owner) => {
    expectSerializeRefused(owner);
  });

  it('accepts a nested configured-form owner only inside form-descriptor export or form-module file-stem', () => {
    expect(serializeRegistryOwner(['export', 'form-descriptor', ['configured-form', 'account', 'main_form']])).toBe(
      '["export","form-descriptor",["configured-form","account","main_form"]]',
    );
    expect(serializeRegistryOwner(['file-stem', 'form-module', ['configured-form', 'account', 'main_form']])).toBe(
      '["file-stem","form-module",["configured-form","account","main_form"]]',
    );
  });
});

describe('closed export role and underlying owner matrix', () => {
  it.each(EXPORT_ROLE_TAGS)('accepts export role %s over its single admitted underlying tag', (role, tag) => {
    const owner = ['export', role, sampleFor(tag)];
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });

  for (const [role, tag] of EXPORT_ROLE_TAGS) {
    for (const [otherTag] of UNDERLYING_SAMPLES) {
      if (otherTag === tag) continue;
      it(`refuses export role ${role} over underlying ${otherTag}`, () => {
        expectSerializeRefused(['export', role, sampleFor(otherTag)]);
      });
    }
  }
});

describe('closed file-stem role and underlying owner matrix', () => {
  it.each(FILE_STEM_ROLE_TAGS)('accepts file-stem role %s over its single admitted underlying tag', (role, tag) => {
    const owner = ['file-stem', role, sampleFor(tag)];
    expect(parseRegistryOwner(serializeRegistryOwner(owner))).toEqual(owner);
  });

  for (const [role, tag] of FILE_STEM_ROLE_TAGS) {
    for (const [otherTag] of UNDERLYING_SAMPLES) {
      if (otherTag === tag) continue;
      it(`refuses file-stem role ${role} over underlying ${otherTag}`, () => {
        expectSerializeRefused(['file-stem', role, sampleFor(otherTag)]);
      });
    }
  }
});

describe('tag and role separation', () => {
  it.each(FILE_STEM_ROLE_TAGS)('refuses file-stem role %s under the export tag', (role, tag) => {
    expectSerializeRefused(['export', role, sampleFor(tag)]);
  });

  it.each(EXPORT_ROLE_TAGS)('refuses export role %s under the file-stem tag', (role, tag) => {
    expectSerializeRefused(['file-stem', role, sampleFor(tag)]);
  });

  it.each(['export', 'file-stem'])('refuses aggregate entity-aliases role under the %s tag', (tag) => {
    expectSerializeRefused([tag, 'entity-aliases', ['entity', 'account']]);
  });

  it.each([
    ['aggregate export entity-aliases', '["export","entity-aliases",["entity","account"]]'],
    ['aggregate file-stem entity-aliases', '["file-stem","entity-aliases",["entity","account"]]'],
    ['export choice-module', '["export","choice-module",["choice-set","global","status_reason"]]'],
    ['export operation-module', '["export","operation-module",["operation","action","Example.Ping","unbound",null,"[]"]]'],
    ['export form-module', '["export","form-module",["configured-form","account","main_form"]]'],
    ['file-stem entity-descriptor', '["file-stem","entity-descriptor",["entity","account"]]'],
    ['file-stem form-descriptor', '["file-stem","form-descriptor",["configured-form","account","main_form"]]'],
  ])('parser refuses canonical-looking %s', (_label, source) => {
    expectParseRefused(source);
  });

  it('refuses a constructor-named role that is inherited rather than admitted', () => {
    expectSerializeRefused(['export', 'constructor', ['entity', 'account']]);
    expectSerializeRefused(['file-stem', 'toString', ['entity', 'account']]);
  });
});

describe('logical owner identity', () => {
  it('keeps distinct logical owners distinct and verbatim', () => {
    const owners = [
      ['field', 'Account', 'name'],
      ['field', 'account', 'name'],
      ['field', 'Account', 'Name'],
      ['alternate-key', 'Account', 'name'],
      ['choice-member', 'global', 'status', 1],
      ['choice-member', 'global', 'status', 2],
    ].map((owner) => serializeRegistryOwner(owner));
    expect(new Set(owners).size).toBe(owners.length);
  });
});

describe('noncanonical bytes and parse bounds', () => {
  it.each([
    ['byte order mark', '﻿["field","Account","name"]'],
    ['leading space', ' ["field","Account","name"]'],
    ['trailing space', '["field","Account","name"] '],
    ['trailing line feed', '["field","Account","name"]\n'],
    ['trailing CRLF', '["field","Account","name"]\r\n'],
    ['inner space', '["field", "Account", "name"]'],
    ['inner tab', '["field"\t,"Account","name"]'],
    ['unicode escape spelling', '["field","\\u0041ccount","name"]'],
    ['non-ascii character', '["field","Accöunt","name"]'],
    ['NUL suffix', '["field","Account","name"]\u0000'],
    ['trailing comma', '["field","Account","name",]'],
    ['object form', '{"0":"field","1":"Account","2":"name"}'],
    ['object with length', '{"length":3}'],
    ['empty string', ''],
    ['overlong', `["field","${'a'.repeat(4096)}","name"]`],
    ['unknown root entity', '["entity","account"]'],
  ])('refuses %s', (_label, source) => {
    expectParseRefused(source);
  });

  it('refuses a non-string parse input', () => {
    expectParseRefused(['field', 'Account', 'name']);
  });
});

describe('choice member numeric values', () => {
  it.each([
    ['zero', 0],
    ['negative one', -1],
    ['minimum safe integer', Number.MIN_SAFE_INTEGER],
    ['maximum safe integer', Number.MAX_SAFE_INTEGER],
  ])('accepts choice value %s', (_label, value) => {
    expect(serializeRegistryOwner(['choice-member', 'global', 'status_reason', value])).toBe(
      `["choice-member","global","status_reason",${String(value)}]`,
    );
  });

  it.each([
    ['fractional', 1.5],
    ['NaN', Number.NaN],
    ['positive infinity', Number.POSITIVE_INFINITY],
    ['negative infinity', Number.NEGATIVE_INFINITY],
    ['unsafe above maximum', 9007199254740992],
    ['undefined', undefined],
    ['bigint', BigInt(1)],
    ['numeric string', '1'],
    ['null', null],
    ['boolean', true],
    ['function', () => 1],
    ['object', {}],
  ])('refuses choice value %s', (_label, value) => {
    expectSerializeRefused(['choice-member', 'global', 'status_reason', value]);
  });

  it.each([
    ['exponent spelling', '["choice-member","global","status_reason",1e2]'],
    ['decimal spelling', '["choice-member","global","status_reason",1.0]'],
    ['negative zero spelling', '["choice-member","global","status_reason",-0]'],
    ['explicit plus', '["choice-member","global","status_reason",+1]'],
    ['quoted number', '["choice-member","global","status_reason","1"]'],
    ['unsafe integer literal', '["choice-member","global","status_reason",9007199254740992]'],
  ])('refuses noncanonical numeric spelling: %s', (_label, source) => {
    expectParseRefused(source);
  });
});

describe('arity and unknown elements', () => {
  it.each([
    ['field missing name', ['field', 'account']],
    ['field extra element', ['field', 'account', 'name', 'extra']],
    ['field seven elements', ['field', 'a', 'b', 'c', 'd', 'e', 'f']],
    ['alternate-key missing key', ['alternate-key', 'account']],
    ['choice-set global extra', ['choice-set', 'global', 'a', 'b']],
    ['choice-set local missing field', ['choice-set', 'local', 'a']],
    ['choice-member global missing value', ['choice-member', 'global', 'a']],
    ['choice-member global extra', ['choice-member', 'global', 'a', 1, 2]],
    ['choice-member local missing value', ['choice-member', 'local', 'a', 'b']],
    ['export missing underlying', ['export', 'entity-row-alias']],
    ['export extra element', ['export', 'entity-row-alias', ['entity', 'account'], 'extra']],
    ['empty tuple', []],
    ['unknown tag', ['unknown-tag', 'a', 'b']],
    ['case-variant tag', ['Field', 'account', 'name']],
  ])('refuses %s', (_label, owner) => {
    expectSerializeRefused(owner);
  });
});

describe('hostile serialize input is refused without invoking caller code', () => {
  it('refuses a proxy without invoking any trap', () => {
    const calls: string[] = [];
    const handler = new Proxy({}, {
      get(_target, trap) {
        calls.push(String(trap));
        return undefined;
      },
    }) as ProxyHandler<unknown[]>;
    const proxied = new Proxy(['field', 'Account', 'name'], handler);
    expectSerializeRefused(proxied);
    expect(calls).toEqual([]);
  });

  it('refuses an accessor element without invoking the getter', () => {
    const getter = vi.fn(() => 'name');
    const value: unknown[] = ['field', 'Account', undefined];
    Object.defineProperty(value, 2, { get: getter, enumerable: true, configurable: true });
    expectSerializeRefused(value);
    expect(getter).not.toHaveBeenCalled();
  });

  it('refuses a custom toJSON without invoking it', () => {
    const toJSON = vi.fn(() => 'replaced');
    const value: unknown[] = ['field', 'Account', 'name'];
    Object.defineProperty(value, 'toJSON', { value: toJSON, enumerable: false });
    expectSerializeRefused(value);
    expect(toJSON).not.toHaveBeenCalled();
  });

  it('refuses sparse arrays', () => {
    const value = new Array<unknown>(3);
    value[0] = 'field';
    value[1] = 'Account';
    expectSerializeRefused(value);
  });

  it('refuses subclass arrays', () => {
    class OwnerArray extends Array<unknown> {}
    expectSerializeRefused(OwnerArray.of('field', 'Account', 'name'));
  });

  it('refuses symbol keys and extra string properties', () => {
    const withSymbol: unknown[] = ['field', 'Account', 'name'];
    Object.defineProperty(withSymbol, Symbol('owner-probe'), { value: 'x', enumerable: true });
    expectSerializeRefused(withSymbol);
    expectSerializeRefused(Object.assign(['field', 'Account', 'name'], { extra: 1 }));
  });

  it('refuses cycles, functions, undefined elements and object input', () => {
    const cyclic: unknown[] = ['export', 'entity-row-alias', null];
    cyclic[2] = cyclic;
    expectSerializeRefused(cyclic);
    expectSerializeRefused(['field', 'Account', () => 'name']);
    expectSerializeRefused(['field', 'Account', undefined]);
    expectSerializeRefused({ 0: 'field', 1: 'Account', 2: 'name', length: 3 });
    expectSerializeRefused({ label: 'Friendly label', owner: ['field', 'Account', 'name'] });
  });

  it('refuses a proxy nested under an export', () => {
    const nested = new Proxy(['entity', 'account'], {});
    expectSerializeRefused(['export', 'entity-row-alias', nested]);
  });

  it('does not mutate or retain caller input', () => {
    const input = Object.freeze(['export', 'entity-row-alias', Object.freeze(['entity', 'account'])]) as unknown[];
    const before = JSON.stringify(input);
    const keysBefore = Reflect.ownKeys(input).length;
    expect(serializeRegistryOwner(input)).toBe('["export","entity-row-alias",["entity","account"]]');
    expect(JSON.stringify(input)).toBe(before);
    expect(Reflect.ownKeys(input)).toHaveLength(keysBefore);
    expect(Object.isFrozen(input)).toBe(true);
  });
});

describe('fixed diagnostics', () => {
  it('raises the fixed state refusal with the same message and no supplied value', () => {
    const first = captureError(() => serializeRegistryOwner(['field', 'Rejected Name Token', 'name']));
    const second = captureError(() => parseRegistryOwner('["field","Other Rejected Token","name"]'));
    expectFixedRefusal(first);
    expectFixedRefusal(second);
    const message = (first as Error).message;
    expect(message).toBe((second as Error).message);
    expect(message).not.toContain('Rejected Name Token');
    expect(message).not.toContain('Other Rejected Token');
  });
});
