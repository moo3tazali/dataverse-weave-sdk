import { describe, expect, it } from 'vitest';

import { parseEntityRegistryNamespace } from '../src/naming/registry-namespace.js';

const ACCOUNT_NAME_OWNER = '["field","account","name"]';
const ACCOUNT_EMAIL_OWNER = '["field","account","emailaddress1"]';
const ACCOUNT_OTHER_OWNER = '["field","account","other"]';
const CONTACT_NAME_OWNER = '["field","contact","name"]';
const ACCOUNT_KEY_OWNER = '["alternate-key","account","account_number_key"]';

function field(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    owner: ACCOUNT_NAME_OWNER,
    instance: 1,
    kind: 'string',
    publicName: 'Name',
    state: 'active',
    ...overrides,
  };
}

function reattach(previousInstance: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { previousInstance, approvalId: 'APR-2026.001', approvedDate: '2026-10-24', ...overrides };
}

function namespace(occupiedNames: unknown, allocations: unknown): Record<string, unknown> {
  return { occupiedNames, allocations };
}

function parseField(value: unknown) {
  return parseEntityRegistryNamespace(value, 'account', 'field');
}

function captureRefusal(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectRefusal(attempt: () => unknown): void {
  expect(captureRefusal(attempt)).toMatchObject({
    name: 'CodegenError',
    area: 'state',
    code: 'CODEGEN_RECOVERY_REQUIRED',
  });
}

describe('valid namespace snapshots', () => {
  it('accepts empty field and alternate-key namespaces', () => {
    expect(parseEntityRegistryNamespace(namespace([], []), 'account', 'field')).toStrictEqual({
      occupiedNames: [],
      allocations: [],
    });
    expect(parseEntityRegistryNamespace(namespace([], []), 'account', 'alternate-key')).toStrictEqual({
      occupiedNames: [],
      allocations: [],
    });
  });

  it('accepts a single active field allocation and a suspended alternate key', () => {
    expect(parseField(namespace(['Name'], [field()]))).toStrictEqual({
      occupiedNames: ['Name'],
      allocations: [
        { owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'string', publicName: 'Name', state: 'active' },
      ],
    });
    expect(
      parseEntityRegistryNamespace(
        namespace(['AccountNumber'], [
          { owner: ACCOUNT_KEY_OWNER, instance: 1, kind: 'alternate-key', publicName: 'AccountNumber', state: 'suspended' },
        ]),
        'account',
        'alternate-key',
      ),
    ).toStrictEqual({
      occupiedNames: ['AccountNumber'],
      allocations: [
        { owner: ACCOUNT_KEY_OWNER, instance: 1, kind: 'alternate-key', publicName: 'AccountNumber', state: 'suspended' },
      ],
    });
  });

  it('accepts retired then reattached history with one reservation for the name', () => {
    expect(
      parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2, reattach: reattach(1) })])),
    ).toStrictEqual({
      occupiedNames: ['Name'],
      allocations: [
        { owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'string', publicName: 'Name', state: 'retired' },
        {
          owner: ACCOUNT_NAME_OWNER,
          instance: 2,
          kind: 'string',
          publicName: 'Name',
          state: 'active',
          reattach: { previousInstance: 1, approvalId: 'APR-2026.001', approvedDate: '2026-10-24' },
        },
      ],
    });
  });

  it('accepts several owners in canonical order with a leading-digit publicName', () => {
    expect(
      parseField(
        namespace(['1Name', 'EmailAddress1'], [
          field({ owner: ACCOUNT_EMAIL_OWNER, publicName: 'EmailAddress1' }),
          field({ publicName: '1Name' }),
        ]),
      ),
    ).toStrictEqual({
      occupiedNames: ['1Name', 'EmailAddress1'],
      allocations: [
        { owner: ACCOUNT_EMAIL_OWNER, instance: 1, kind: 'string', publicName: 'EmailAddress1', state: 'active' },
        { owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'string', publicName: '1Name', state: 'active' },
      ],
    });
  });
});

describe('output is detached from caller data', () => {
  it('does not change after the caller mutates the input that was passed in', () => {
    const occupied: string[] = ['Name'];
    const reattachObject = reattach(1);
    const allocations: unknown[] = [
      field({ state: 'retired' }),
      field({ instance: 2, reattach: reattachObject }),
    ];
    const result = parseField(namespace(occupied, allocations));

    occupied.push('Ghost');
    allocations.pop();
    reattachObject.approvalId = 'CHANGED';

    expect(result).toStrictEqual({
      occupiedNames: ['Name'],
      allocations: [
        { owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'string', publicName: 'Name', state: 'retired' },
        {
          owner: ACCOUNT_NAME_OWNER,
          instance: 2,
          kind: 'string',
          publicName: 'Name',
          state: 'active',
          reattach: { previousInstance: 1, approvalId: 'APR-2026.001', approvedDate: '2026-10-24' },
        },
      ],
    });
    expect(result.occupiedNames).not.toBe(occupied);
    expect(result.allocations).not.toBe(allocations);
  });
});

describe('refuses malformed namespace and allocation shapes', () => {
  const shapeRefusals: Array<[string, () => unknown]> = [
    ['a namespace with an extra key', () => ({ ...namespace([], []), extra: true })],
    ['a namespace without allocations', () => ({ occupiedNames: [] })],
    ['a namespace without occupiedNames', () => ({ allocations: [] })],
    ['an array instead of a namespace', () => []],
    ['null', () => null],
    ['a string', () => 'Name'],
    ['a namespace with a symbol key', () => ({ ...namespace([], []), [Symbol('hidden')]: 1 })],
    [
      'a namespace with a non-enumerable member',
      () => {
        const value = namespace([], []);
        Object.defineProperty(value, 'hidden', { value: 1, enumerable: false });
        return value;
      },
    ],
    [
      'a null-prototype namespace',
      () => {
        const value: Record<string, unknown> = Object.create(null);
        value.occupiedNames = [];
        value.allocations = [];
        return value;
      },
    ],
    [
      'a sparse allocations array',
      () => {
        const allocations: unknown[] = [];
        allocations.length = 1;
        return namespace([], allocations);
      },
    ],
    [
      'an array subclass as allocations',
      () => {
        class Allocations extends Array<unknown> {}
        const allocations = new Allocations();
        allocations.push(field());
        return namespace(['Name'], allocations);
      },
    ],
    [
      'an allocations array with a custom property',
      () => {
        const allocations: unknown[] = [field()];
        Object.defineProperty(allocations, 'extra', { value: 1, enumerable: true });
        return namespace(['Name'], allocations);
      },
    ],
    ['an allocation that is not an object', () => namespace(['Name'], ['field'])],
    ['an allocation with an extra key', () => namespace(['Name'], [field({ extra: 1 })])],
    [
      'an allocation without state',
      () => namespace(['Name'], [{ owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'string', publicName: 'Name' }]),
    ],
    ['an allocation with an unknown state', () => namespace(['Name'], [field({ state: 'deleted' })])],
    ['an allocation with a string instance', () => namespace(['Name'], [field({ instance: '1' })])],
    ['an allocation with a numeric publicName', () => namespace([1], [field({ publicName: 1 })])],
    ['an allocation with a non-string kind', () => namespace(['Name'], [field({ kind: 1 })])],
    ['occupiedNames as a string', () => namespace('Name', [])],
    ['occupiedNames with a non-string item', () => namespace([1], [])],
  ];

  it.each(shapeRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(() => parseField(attempt()));
  });
});

describe('entity logical name is validated absolutely, including empty namespaces', () => {
  const entityNames = [
    '',
    'Account',
    '1account',
    'acc-count',
    'account ',
    'account\n',
    'account\r',
    'account\r\n',
    'account ',
    'account ',
    'acc.ount',
    'a'.repeat(257),
  ];

  it.each(entityNames)('refuses entity logical name %j', (name) => {
    expectRefusal(() => parseEntityRegistryNamespace(namespace([], []), name, 'field'));
  });

  it.each(['account', '_account', 'a'.repeat(256)])('accepts entity logical name %j', (name) => {
    expect(() => parseEntityRegistryNamespace(namespace([], []), name, 'field')).not.toThrow();
  });
});

describe('owner identity matches kind, tag and entity', () => {
  const ownerRefusals: Array<[string, () => unknown]> = [
    ['non-canonical whitespace', () => parseField(namespace(['Name'], [field({ owner: '["field", "account", "name"]' })]))],
    ['a trailing newline', () => parseField(namespace(['Name'], [field({ owner: `${ACCOUNT_NAME_OWNER}\n` })]))],
    ['an unparseable owner', () => parseField(namespace(['Name'], [field({ owner: '["field","account"' })]))],
    ['an alternate-key tag in a field namespace', () => parseField(namespace(['Name'], [field({ owner: ACCOUNT_KEY_OWNER })]))],
    ['a different entity element', () => parseField(namespace(['Name'], [field({ owner: CONTACT_NAME_OWNER })]))],
    ['a numeric entity element', () => parseField(namespace(['Name'], [field({ owner: '["field",1,"name"]' })]))],
    ['an owner tuple with an extra element', () => parseField(namespace(['Name'], [field({ owner: '["field","account","name","x"]' })]))],
    ['a non-string owner', () => parseField(namespace(['Name'], [field({ owner: ['field', 'account', 'name'] })]))],
  ];

  it.each(ownerRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(attempt);
  });
});

describe('field and alternate-key kinds are exact', () => {
  const kindRefusals: Array<[string, () => unknown]> = [
    ['alternate-key as a field kind', () => parseField(namespace(['Name'], [field({ kind: 'alternate-key' })]))],
    ['an unknown field kind', () => parseField(namespace(['Name'], [field({ kind: 'autonumber' })]))],
    ['an empty kind', () => parseField(namespace(['Name'], [field({ kind: '' })]))],
    [
      'a field kind inside an alternate-key namespace',
      () =>
        parseEntityRegistryNamespace(
          namespace(['AccountNumber'], [
            { owner: ACCOUNT_KEY_OWNER, instance: 1, kind: 'string', publicName: 'AccountNumber', state: 'active' },
          ]),
          'account',
          'alternate-key',
        ),
    ],
    [
      'a non-alternate-key kind inside an alternate-key namespace',
      () =>
        parseEntityRegistryNamespace(
          namespace(['AccountNumber'], [
            { owner: ACCOUNT_KEY_OWNER, instance: 1, kind: 'alternate-key-x', publicName: 'AccountNumber', state: 'active' },
          ]),
          'account',
          'alternate-key',
        ),
    ],
  ];

  it.each(kindRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(attempt);
  });

  it('accepts a field kind only from the shared FieldKind set', () => {
    expect(parseField(namespace(['Name'], [field({ kind: 'lookup' })]))).toStrictEqual({
      occupiedNames: ['Name'],
      allocations: [{ owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'lookup', publicName: 'Name', state: 'active' }],
    });
  });
});

describe('publicName is exact and refuses every final line terminator', () => {
  const nameRefusals = [
    '',
    'Name\n',
    'Name\r',
    'Name\r\n',
    'Name ',
    'Name ',
    'Na me',
    'Name-1',
    'Nämé',
    'Name.',
    'Name\t',
    'a'.repeat(129),
  ];

  it.each(nameRefusals)('refuses publicName %j', (name) => {
    expectRefusal(() => parseField(namespace([name], [field({ publicName: name })])));
  });

  it.each(['1st', 'MixedCase_9', 'a'.repeat(128)])('accepts publicName %j exactly', (name) => {
    expect(parseField(namespace([name], [field({ publicName: name })]))).toStrictEqual({
      occupiedNames: [name],
      allocations: [{ owner: ACCOUNT_NAME_OWNER, instance: 1, kind: 'string', publicName: name, state: 'active' }],
    });
  });
});

describe('approval references and approvedDate are format-checked only', () => {
  const historyWith = (overrides: Record<string, unknown>) =>
    parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2, reattach: reattach(1, overrides) })]));

  const approvalRefusals: Array<[string, () => unknown]> = [
    ['an empty approvalId', () => historyWith({ approvalId: '' })],
    ['a 65-character approvalId', () => historyWith({ approvalId: 'a'.repeat(65) })],
    ['an approvalId with a space', () => historyWith({ approvalId: 'APR 1' })],
    ['an approvalId with a trailing LF', () => historyWith({ approvalId: 'APR-1\n' })],
    ['an approvalId with a trailing CRLF', () => historyWith({ approvalId: 'APR-1\r\n' })],
    ['an approvalId with a slash', () => historyWith({ approvalId: 'APR/1' })],
    ['an approvalId with U+2028', () => historyWith({ approvalId: 'APR ' })],
    ['a date that is not a real day', () => historyWith({ approvedDate: '2026-02-30' })],
    ['a month 13 date', () => historyWith({ approvedDate: '2026-13-01' })],
    ['a month 00 date', () => historyWith({ approvedDate: '2026-00-10' })],
    ['a day 00 date', () => historyWith({ approvedDate: '2026-01-00' })],
    ['a non-leap February 29', () => historyWith({ approvedDate: '2025-02-29' })],
    ['a short-form date', () => historyWith({ approvedDate: '2026-1-01' })],
    ['a date with time', () => historyWith({ approvedDate: '2026-01-01T00:00:00Z' })],
    ['a date with a trailing LF', () => historyWith({ approvedDate: '2026-01-01\n' })],
    ['a compact date', () => historyWith({ approvedDate: '20260101' })],
    ['a numeric date', () => historyWith({ approvedDate: 20261024 })],
    ['a fullwidth-digit date', () => historyWith({ approvedDate: '２026-01-01' })],
    ['a reattach with an extra key', () => historyWith({ note: 'x' })],
    ['a reattach without approvalId', () => parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2, reattach: { previousInstance: 1, approvedDate: '2026-10-24' } })]))],
    ['a reattach with a string previousInstance', () => historyWith({ previousInstance: '1' })],
    ['a reattach with previousInstance zero', () => historyWith({ previousInstance: 0 })],
  ];

  it.each(approvalRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(attempt);
  });

  it.each([
    ['APR-2026.001_a'],
    ['a'.repeat(64)],
  ])('accepts approvalId %j', (approvalId) => {
    expect(() => historyWith({ approvalId })).not.toThrow();
  });

  it.each([['2024-02-29'], ['2026-12-31']])('accepts approvedDate %j', (approvedDate) => {
    expect(() => historyWith({ approvedDate })).not.toThrow();
  });
});

describe('instance history rules', () => {
  const historyRefusals: Array<[string, () => unknown]> = [
    [
      'an instance gap',
      () => parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 3, reattach: reattach(2) })])),
    ],
    ['history starting at instance 2', () => parseField(namespace(['Name'], [field({ instance: 2, reattach: reattach(1) })]))],
    [
      'a duplicate instance pair',
      () => parseField(namespace(['Name'], [field({ state: 'retired' }), field({ state: 'retired' })])),
    ],
    ['instance zero', () => parseField(namespace(['Name'], [field({ instance: 0 })]))],
    ['a fractional instance', () => parseField(namespace(['Name'], [field({ instance: 1.5 })]))],
    [
      'an unsafe instance',
      () => parseField(namespace(['Name'], [field({ instance: Number.MAX_SAFE_INTEGER + 1 })])),
    ],
    ['reattach on instance 1', () => parseField(namespace(['Name'], [field({ reattach: reattach(0) })]))],
    [
      'a missing reattach on instance 2',
      () => parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2 })])),
    ],
    [
      'a wrong previousInstance',
      () => parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2, reattach: reattach(3) })])),
    ],
    [
      'an active predecessor',
      () => parseField(namespace(['Name'], [field({ state: 'active' }), field({ instance: 2, reattach: reattach(1) })])),
    ],
    [
      'a suspended predecessor',
      () => parseField(namespace(['Name'], [field({ state: 'suspended' }), field({ instance: 2, reattach: reattach(1) })])),
    ],
    [
      'a kind change across history',
      () =>
        parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2, kind: 'integer', reattach: reattach(1) })])),
    ],
    [
      'a publicName change across history',
      () =>
        parseField(namespace(['Name'], [field({ state: 'retired' }), field({ instance: 2, publicName: 'Alias', reattach: reattach(1) })])),
    ],
  ];

  it.each(historyRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(attempt);
  });
});

describe('allocation and reservation ordering is strict', () => {
  const orderRefusals: Array<[string, () => unknown]> = [
    [
      'owners out of canonical order',
      () =>
        parseField(namespace(['EmailAddress1', 'Name'], [field({ owner: ACCOUNT_NAME_OWNER }), field({ owner: ACCOUNT_EMAIL_OWNER, publicName: 'EmailAddress1' })])),
    ],
    [
      'an unsorted occupiedNames list',
      () =>
        parseField(namespace(['Name', 'EmailAddress1'], [field({ owner: ACCOUNT_EMAIL_OWNER, publicName: 'EmailAddress1' }), field()])),
    ],
    ['a duplicate occupiedNames entry', () => parseField(namespace(['Name', 'Name'], [field()]))],
  ];

  it.each(orderRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(attempt);
  });
});

describe('reservations are exact and case-fold unique', () => {
  const reservationRefusals: Array<[string, () => unknown]> = [
    ['a retired name missing from occupiedNames', () => parseField(namespace([], [field({ state: 'retired' })]))],
    ['a tombstone name not in any allocation', () => parseField(namespace(['Ghost', 'Name'], [field()]))],
    [
      'a case-fold collision across owners, one retired',
      () =>
        parseField(
          namespace(['NAME', 'Name'], [
            field({ state: 'retired' }),
            field({ owner: ACCOUNT_OTHER_OWNER, publicName: 'NAME' }),
          ]),
        ),
    ],
    [
      'the same exact name claimed by two owners',
      () =>
        parseField(namespace(['Name'], [field({ state: 'retired' }), field({ owner: ACCOUNT_OTHER_OWNER })])),
    ],
    [
      'a case change across instances of one owner',
      () =>
        parseField(namespace(['NAME'], [field({ state: 'retired' }), field({ instance: 2, publicName: 'NAME', reattach: reattach(1) })])),
    ],
  ];

  it.each(reservationRefusals)('refuses %s', (_label, attempt) => {
    expectRefusal(attempt);
  });
});

describe('field and alternate-key namespaces stay separate', () => {
  it('accepts the same publicName in a field namespace and an alternate-key namespace independently', () => {
    expect(() => parseField(namespace(['Name'], [field()]))).not.toThrow();
    expect(() =>
      parseEntityRegistryNamespace(
        namespace(['Name'], [
          { owner: ACCOUNT_KEY_OWNER, instance: 1, kind: 'alternate-key', publicName: 'Name', state: 'active' },
        ]),
        'account',
        'alternate-key',
      ),
    ).not.toThrow();
  });
});

describe('hostile inputs are never invoked', () => {
  it('does not invoke a getter on an allocation field', () => {
    let getterCalls = 0;
    const allocation = field();
    Object.defineProperty(allocation, 'publicName', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 'Name';
      },
    });
    expectRefusal(() => parseField(namespace(['Name'], [allocation])));
    expect(getterCalls).toBe(0);
  });

  it('does not invoke proxy traps on an allocation', () => {
    let trapCalls = 0;
    const trap = () => {
      trapCalls += 1;
      return undefined;
    };
    const proxy = new Proxy(field(), {
      get: trap,
      getOwnPropertyDescriptor: trap,
      getPrototypeOf: trap,
      ownKeys: trap,
    });
    expectRefusal(() => parseField(namespace(['Name'], [proxy])));
    expect(trapCalls).toBe(0);
  });

  it('does not invoke proxy traps on the namespace or allocations array', () => {
    let trapCalls = 0;
    const trap = () => {
      trapCalls += 1;
      return undefined;
    };
    const proxiedNamespace = new Proxy(namespace([], []), {
      get: trap,
      getOwnPropertyDescriptor: trap,
      getPrototypeOf: trap,
      ownKeys: trap,
    });
    const proxiedAllocations = new Proxy([] as unknown[], {
      get: trap,
      getOwnPropertyDescriptor: trap,
      getPrototypeOf: trap,
      ownKeys: trap,
    });
    expectRefusal(() => parseField(proxiedNamespace));
    expectRefusal(() => parseField(namespace(['Name'], proxiedAllocations)));
    expect(trapCalls).toBe(0);
  });
});

describe('refusal diagnostics are fixed and carry no input values', () => {
  it('reports a CodegenError with the fixed state area and recovery code without echoing input', () => {
    const marker = 'SYNTHETIC-MARKER-7f3a';
    const caught = captureRefusal(() => parseField(namespace([marker], [field({ publicName: marker })])));

    expect(caught).toMatchObject({
      name: 'CodegenError',
      area: 'state',
      code: 'CODEGEN_RECOVERY_REQUIRED',
    });
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toHaveProperty('cause');
    if (caught instanceof Error) {
      expect(caught.message).not.toContain(marker);
    }
  });

  it('uses one fixed message for different invalid inputs', () => {
    const first = captureRefusal(() => parseField(namespace(['Name'], [field({ instance: 0 })])));
    const second = captureRefusal(() => parseField(namespace(['Other'], [field({ publicName: 'Other-x' })])));
    expect(first).toBeInstanceOf(Error);
    expect(second).toBeInstanceOf(Error);
    if (first instanceof Error && second instanceof Error) {
      expect(first.message).toBe(second.message);
    }
  });
});
