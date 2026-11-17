import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { parseRegistryEnvelope, serializeRegistryEnvelope } from '../src/naming/registry-json.js';

// Envelope-only fixtures: inner values are synthetic JSON data. They do NOT claim allocation-schema validity;
// that is the future structural validator's responsibility.
const LIMIT = 1000000;
// Synthetic, assembled at run time so the source holds no credential-shaped literal for the secret scanner.
const SECRET_MARKER = ['SYNTHETIC', 'SECRET', 'MARKER', '7f3a'].join('-');

// Independently written canonical three-member body: sorted keys, two-space indent, one final LF.
const BODY_LITERAL = '{\n  "entities": [\n    {\n      "id": "synthetic-0"\n    }\n  ],\n  "globals": {},\n  "registryVersion": 1\n}\n';
const BODY_SHA256 = 'ed6a768c58d55f5631405fdbc16fa150087e850be07470a1e525d1a0acccdee1';
const ENVELOPE_LITERAL = `{\n  "checksum": "${BODY_SHA256}",\n  "entities": [\n    {\n      "id": "synthetic-0"\n    }\n  ],\n  "globals": {},\n  "registryVersion": 1\n}\n`;

function syntheticPayload(): Record<string, unknown> {
  return { registryVersion: 1, entities: [{ id: 'synthetic-0' }], globals: {} };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function captureFailure(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the codec to refuse the input.');
}

function expectRecoveryRefusal(action: () => unknown): void {
  const error = captureFailure(action);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ name: 'CodegenError', area: 'state', code: 'CODEGEN_RECOVERY_REQUIRED' });
  if (!(error instanceof Error)) throw new Error('Expected an Error instance.');
  expect(error.message).not.toContain(SECRET_MARKER);
}

describe('private registry envelope codec (lexical/checksum admission only)', () => {
  it('pins the independently verified canonical-body digest and envelope bytes', () => {
    expect(createHash('sha256').update(BODY_LITERAL, 'utf8').digest('hex')).toBe(BODY_SHA256);
    expect(serializeRegistryEnvelope(syntheticPayload(), LIMIT)).toBe(ENVELOPE_LITERAL);
  });

  it('is deterministic under object-key permutation', () => {
    const permuted = { globals: {}, entities: [{ id: 'synthetic-0' }], registryVersion: 1 };
    expect(serializeRegistryEnvelope(permuted, LIMIT)).toBe(ENVELOPE_LITERAL);
    const first = { registryVersion: 1, entities: [{ id: 'synthetic-0', note: 'a' }], globals: {} };
    const second = { globals: {}, entities: [{ note: 'a', id: 'synthetic-0' }], registryVersion: 1 };
    expect(serializeRegistryEnvelope(second, LIMIT)).toBe(serializeRegistryEnvelope(first, LIMIT));
  });

  it('does not mutate or require mutable frozen inputs', () => {
    const frozen = deepFreeze(syntheticPayload());
    expect(serializeRegistryEnvelope(frozen, LIMIT)).toBe(ENVELOPE_LITERAL);
    expect(frozen).toEqual(syntheticPayload());
    expect(Object.isFrozen(frozen['entities'])).toBe(true);
  });

  it('roundtrips canonical bytes and preserves array order', () => {
    const payload = {
      registryVersion: 1,
      entities: [{ id: 'synthetic-2' }, { id: 'synthetic-0' }, { id: 'synthetic-1' }],
      globals: {},
    };
    const source = serializeRegistryEnvelope(payload, LIMIT);
    const parsed = parseRegistryEnvelope(source, LIMIT);
    expect(parsed.registryVersion).toBe(1);
    expect(parsed.entities).toEqual(payload.entities);
    expect(parsed.globals).toEqual({});
    expect(
      serializeRegistryEnvelope({ registryVersion: 1, entities: parsed.entities, globals: parsed.globals }, LIMIT),
    ).toBe(source);
  });

  it('refuses missing, unknown, or mistyped root members on serialize', () => {
    const cases: unknown[] = [
      { registryVersion: 1, entities: [] },
      { ...syntheticPayload(), extra: 1 },
      { ...syntheticPayload(), registryVersion: 2 },
      { ...syntheticPayload(), checksum: BODY_SHA256 },
      { ...syntheticPayload(), entities: {} },
      { ...syntheticPayload(), globals: [] },
      { ...syntheticPayload(), globals: null },
      null,
      'synthetic',
      [],
    ];
    for (const payload of cases) {
      expectRecoveryRefusal(() => serializeRegistryEnvelope(payload, LIMIT));
    }
  });

  it('refuses missing, unknown, or malformed root members on parse', () => {
    const cases = [
      BODY_LITERAL,
      ENVELOPE_LITERAL.replace('"registryVersion": 1', '"extra": 1,\n  "registryVersion": 1'),
      ENVELOPE_LITERAL.replace('"registryVersion": 1', '"registryVersion": 2'),
      ENVELOPE_LITERAL.replace(BODY_SHA256, BODY_SHA256.toUpperCase()),
      ENVELOPE_LITERAL.replace(BODY_SHA256, 'abc'),
      ENVELOPE_LITERAL.replace(BODY_SHA256, 'g'.repeat(64)),
      ENVELOPE_LITERAL.replace('"globals": {}', '"globals": []'),
    ];
    for (const source of cases) {
      expectRecoveryRefusal(() => parseRegistryEnvelope(source, LIMIT));
    }
  });

  it('refuses a checksum mismatch with fixed diagnostics', () => {
    const tampered = ENVELOPE_LITERAL.replace('"synthetic-0"', '"synthetic-1"');
    expectRecoveryRefusal(() => parseRegistryEnvelope(tampered, LIMIT));
  });

  it('refuses noncanonical bytes even when the body checksum is valid', () => {
    const reordered =
      '{\n  "registryVersion": 1,\n  "globals": {},\n  "entities": [\n    {\n      "id": "synthetic-0"\n    }\n  ],\n  "checksum": "' +
      BODY_SHA256 +
      '"\n}\n';
    const variants = [
      '﻿' + ENVELOPE_LITERAL,
      ENVELOPE_LITERAL.replace(/\n/g, '\r\n'),
      ENVELOPE_LITERAL.slice(0, -1),
      ENVELOPE_LITERAL + '\n',
      ENVELOPE_LITERAL.replace(/^ {2}/gm, '    '),
      ENVELOPE_LITERAL.replace('"globals": {}', '"globals":{}'),
      reordered,
      ' ' + ENVELOPE_LITERAL,
    ];
    for (const source of variants) {
      expectRecoveryRefusal(() => parseRegistryEnvelope(source, LIMIT));
    }
  });

  it('refuses duplicate, escaped, and unsafe object keys in source and payload', () => {
    const sources = [
      ENVELOPE_LITERAL.replace('"globals": {},', '"globals": {},\n  "globals": {},'),
      ENVELOPE_LITERAL.replace('"registryVersion"', '"\\u0072egistryVersion"'),
      ENVELOPE_LITERAL.replace('"globals": {}', '"globals": {"__proto__": {}}'),
      ENVELOPE_LITERAL.replace('"globals": {}', '"globals": {"constructor": {}}'),
      ENVELOPE_LITERAL.replace('"globals": {}', '"globals": {"prototype": 1}'),
    ];
    for (const source of sources) {
      expectRecoveryRefusal(() => parseRegistryEnvelope(source, LIMIT));
    }
    const payloads = [
      { ...syntheticPayload(), globals: JSON.parse('{"__proto__": {}}') as unknown },
      { ...syntheticPayload(), globals: JSON.parse('{"constructor": {}}') as unknown },
      { ...syntheticPayload(), globals: JSON.parse('{"prototype": 1}') as unknown },
    ];
    for (const payload of payloads) {
      expectRecoveryRefusal(() => serializeRegistryEnvelope(payload, LIMIT));
    }
  });

  it('enforces the exact UTF-8 byte boundary and positive safe-integer limits', () => {
    const payload = { registryVersion: 1, entities: [{ id: 'synthetic-é' }], globals: {} };
    const exact = serializeRegistryEnvelope(payload, LIMIT);
    const bytes = Buffer.byteLength(exact, 'utf8');
    expect(bytes).toBeGreaterThan(exact.length);
    expect(serializeRegistryEnvelope(payload, bytes)).toBe(exact);
    expect(parseRegistryEnvelope(exact, bytes).checksum).toMatch(/^[0-9a-f]{64}$/);
    expectRecoveryRefusal(() => serializeRegistryEnvelope(payload, bytes - 1));
    expectRecoveryRefusal(() => parseRegistryEnvelope(exact, bytes - 1));
    for (const limit of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => serializeRegistryEnvelope(payload, limit)).toThrow(
        new RangeError('maxSourceBytes must be a positive safe integer'),
      );
      expect(() => parseRegistryEnvelope(exact, limit)).toThrow(RangeError);
    }
  });

  it('rejects non-JSON values, unsafe numbers, and non-plain objects', () => {
    const invalidValues: unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      BigInt(1),
      undefined,
      () => 1,
      Symbol('synthetic'),
      { [Symbol('synthetic-key')]: 1 },
      [1, , 3],
      new Date(0),
      new Map(),
      new (class Box {
        readonly value = 1;
      })(),
    ];
    for (const value of invalidValues) {
      expectRecoveryRefusal(() => serializeRegistryEnvelope({ ...syntheticPayload(), globals: { value } }, LIMIT));
    }
  });

  it('refuses cycles, admits shared noncyclic subtrees, and enforces the depth limit', () => {
    const cyclic: Record<string, unknown> = { id: 'synthetic-0' };
    cyclic['self'] = cyclic;
    expectRecoveryRefusal(() => serializeRegistryEnvelope({ ...syntheticPayload(), entities: [cyclic] }, LIMIT));

    const shared = { id: 'synthetic-shared' };
    const sharedSource = serializeRegistryEnvelope(
      { registryVersion: 1, entities: [shared, shared], globals: { first: shared, second: shared } },
      LIMIT,
    );
    expect(sharedSource.split('synthetic-shared').length - 1).toBe(4);

    const nest = (levels: number): unknown => {
      let value: unknown = 'leaf';
      for (let index = 0; index < levels; index += 1) value = [value];
      return value;
    };
    // Root (depth 1) and globals (depth 2) leave 62 nested arrays before the depth-64 limit.
    const atLimit = serializeRegistryEnvelope({ registryVersion: 1, entities: [], globals: { deep: nest(62) } }, LIMIT);
    expect(parseRegistryEnvelope(atLimit, LIMIT).globals).toEqual({ deep: nest(62) });
    expectRecoveryRefusal(() =>
      serializeRegistryEnvelope({ registryVersion: 1, entities: [], globals: { deep: nest(63) } }, LIMIT),
    );
  });

  it('never invokes getters or toJSON and keeps the secret marker out of diagnostics', () => {
    const getter = vi.fn(() => SECRET_MARKER);
    const accessorGlobals: Record<string, unknown> = {};
    Object.defineProperty(accessorGlobals, 'value', { enumerable: true, get: getter });
    expectRecoveryRefusal(() => serializeRegistryEnvelope({ ...syntheticPayload(), globals: accessorGlobals }, LIMIT));
    expect(getter).not.toHaveBeenCalled();

    const toJSON = vi.fn(() => SECRET_MARKER);
    expectRecoveryRefusal(() =>
      serializeRegistryEnvelope({ ...syntheticPayload(), globals: { value: { toJSON, id: 'synthetic' } } }, LIMIT),
    );
    expect(toJSON).not.toHaveBeenCalled();

    expectRecoveryRefusal(() =>
      serializeRegistryEnvelope({ ...syntheticPayload(), globals: { [SECRET_MARKER]: 1.5 } }, LIMIT),
    );
    expectRecoveryRefusal(() => parseRegistryEnvelope(SECRET_MARKER + '\n', LIMIT));
  });
});
