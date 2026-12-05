import { describe, expect, it } from 'vitest';
import {
  createDataverseClient,
  createSchema,
  guid,
  type BooleanManagedProperty,
  type BooleanManagedPropertyWrite,
  type EntityDescriptor,
} from '../../packages/runtime/src/index.js';
import { createScriptedTransport } from '../../packages/runtime/src/testing.js';
import type { HttpRequest, HttpTransport } from '../../packages/runtime/src/transport.js';

const ORG = 'https://example.crm.dynamics.com';
const FINGERPRINT = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
const ROLE_ID_TEXT = '11111111-2222-4333-8444-555555555555';

const fields = {
  roleId: { kind: 'guid', logicalName: 'roleid', primaryKey: 'role', read: true, filter: true },
  name: { kind: 'string', logicalName: 'name', maxLength: 100, read: true, create: true, update: true, required: true, filter: true },
  isManaged: { kind: 'boolean', logicalName: 'ismanaged', read: true, filter: true },
  canBeDeleted: { kind: 'managedboolean', logicalName: 'canbedeleted', read: true, create: true, update: true, filter: true },
  isCustomizable: { kind: 'managedboolean', logicalName: 'iscustomizable', read: true, update: true, filter: true },
  readOnlyManaged: { kind: 'managedboolean', logicalName: 'readonlymanaged', read: true, filter: true },
} as const;

const Role = {
  header: { logicalName: 'role', entitySetName: 'roles', primaryIdField: 'roleid', primaryNameField: 'name', profile: { kind: 'standard', concurrency: true } },
  fields,
  relationships: {},
  keys: {},
  Fields: fields,
  Relationships: {},
  Keys: {},
} as const satisfies EntityDescriptor<'role', object, object, object, object>;

const ROLE_ID = guid(Role, ROLE_ID_TEXT);
const schema = createSchema({ abi: 1, fingerprint: FINGERPRINT, entities: { role: Role } });

function recordingRig(responses: Parameters<typeof createScriptedTransport>[0]) {
  const requests: HttpRequest[] = [];
  const scripted = createScriptedTransport(responses);
  const transport: HttpTransport = {
    capabilities: scripted.capabilities,
    async send(request) {
      requests.push(request);
      return scripted.send(request);
    },
  };
  const client = createDataverseClient({
    url: ORG,
    schema,
    auth: { kind: 'session' },
    transport,
    retry: { maxAttempts: 1 },
  });
  return { client, requests };
}

function codeOf(error: unknown): string | undefined {
  return (error as { details?: { code?: string } })?.details?.code;
}

describe('managedboolean runtime support (BooleanManagedProperty)', () => {
  it('decodes BooleanManagedProperty objects and rejects malformed or plain-boolean wire values', async () => {
    const { client } = recordingRig([
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
        bodyText: JSON.stringify({
          roleid: ROLE_ID_TEXT,
          name: 'Reader',
          canbedeleted: {
            '@odata.type': 'Microsoft.Dynamics.CRM.BooleanManagedProperty',
            Value: true,
            CanBeChanged: false,
            ManagedPropertyLogicalName: 'canbedeleted',
          },
          iscustomizable: {
            Value: false,
            CanBeChanged: true,
            ManagedPropertyLogicalName: null,
          },
          readonlymanaged: null,
        }),
      },
    ]);

    const row = await client.entity(Role).get(ROLE_ID, (q) => q.select('name', 'canBeDeleted', 'isCustomizable', 'readOnlyManaged'));
    expect(row).not.toBeNull();
    const expectedCanDelete: BooleanManagedProperty = {
      value: true,
      canBeChanged: false,
      managedPropertyLogicalName: 'canbedeleted',
    };
    expect(row!.canBeDeleted).toEqual(expectedCanDelete);
    expect(Object.isFrozen(row!.canBeDeleted)).toBe(true);
    expect(row!.isCustomizable).toEqual({
      value: false,
      canBeChanged: true,
      managedPropertyLogicalName: null,
    });
    expect(row!.readOnlyManaged).toBeNull();

    for (const badWire of [
      true,
      { Value: true },
      { Value: 'true', CanBeChanged: true },
      { Value: true, CanBeChanged: true, ManagedPropertyLogicalName: 123 },
      { '@odata.type': 42, Value: true, CanBeChanged: true },
    ]) {
      const rig = recordingRig([
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({ roleid: ROLE_ID_TEXT, canbedeleted: badWire }),
        },
      ]);
      await expect(rig.client.entity(Role).get(ROLE_ID, (q) => q.select('canBeDeleted'))).rejects.toMatchObject({
        details: { code: 'MAPPING_FIELD_TYPE' },
      });
    }
  });

  it('filters managedboolean fields using <logicalName>/Value eq/ne boolean and rejects unsupported operators', async () => {
    const { client, requests } = recordingRig([
      { status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({ value: [] }) },
    ]);

    await client.entity(Role).query((q) =>
      q
        .select('name', 'canBeDeleted')
        .where((f) => f.and(f.eq('canBeDeleted', true), f.ne('isCustomizable', false), f.eq('canBeDeleted', f.column('isCustomizable')))),
    );

    const url = new URL(requests[0]!.url);
    expect(url.searchParams.get('$filter')).toBe(
      'canbedeleted/Value eq true and iscustomizable/Value ne false and canbedeleted/Value eq iscustomizable/Value',
    );

    const rejectCases: Array<[string, () => Promise<unknown>, string]> = [
      [
        'non-boolean operand',
        () => client.entity(Role).query((q) => q.where((f) => f.eq('canBeDeleted', { value: true } as never))),
        'FILTER_VALUE_INVALID',
      ],
      [
        'ordered comparison gt',
        () => client.entity(Role).query((q) => q.where((f) => (f as unknown as Record<string, (...a: unknown[]) => unknown>).gt('canBeDeleted', true) as never)),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'membership in',
        () => client.entity(Role).query((q) => q.where((f) => (f as unknown as Record<string, (...a: unknown[]) => unknown>).in('canBeDeleted', [true]) as never)),
        'FILTER_OPERATOR_UNSUPPORTED',
      ],
      [
        'orderBy on managedboolean',
        () => client.entity(Role).query((q) => q.orderBy('canBeDeleted' as never)),
        'ORDER_FIELD_UNSUPPORTED',
      ],
      [
        'column comparison against plain boolean',
        () => client.entity(Role).query((q) => q.where((f) => f.eq('canBeDeleted', f.column('isManaged' as never)))),
        'FILTER_COLUMN_INCOMPATIBLE',
      ],
    ];

    for (const [, run, expectedCode] of rejectCases) {
      let caught: unknown;
      try {
        await run();
      } catch (error) {
        caught = error;
      }
      expect(codeOf(caught)).toBe(expectedCode);
    }
  });

  it('serializes BooleanManagedProperty writes with @odata.type and rejects unsafe or plain-boolean writes', async () => {
    const { client, requests } = recordingRig([
      { status: 204, headers: { 'odata-entityid': `${ORG}/api/data/v9.2/roles(${ROLE_ID_TEXT})` }, bodyText: '' },
      { status: 204, headers: {}, bodyText: '' },
    ]);

    const createValue: BooleanManagedPropertyWrite = { value: true };
    await client.entity(Role).create({ name: 'Custom Role', canBeDeleted: createValue });
    expect(JSON.parse(requests[0]!.body as string)).toEqual({
      name: 'Custom Role',
      canbedeleted: {
        '@odata.type': 'Microsoft.Dynamics.CRM.BooleanManagedProperty',
        Value: true,
      },
    });

    await client.entity(Role).update(ROLE_ID, {
      isCustomizable: { value: false, canBeChanged: true, managedPropertyLogicalName: 'iscustomizable' },
    });
    expect(JSON.parse(requests[1]!.body as string)).toEqual({
      iscustomizable: {
        '@odata.type': 'Microsoft.Dynamics.CRM.BooleanManagedProperty',
        Value: false,
        CanBeChanged: true,
        ManagedPropertyLogicalName: 'iscustomizable',
      },
    });

    const getterObject = {};
    Object.defineProperty(getterObject, 'value', { enumerable: true, get: () => true });

    const invalidCases: Array<[() => Promise<unknown>, string]> = [
      [() => client.entity(Role).create({ name: 'R', canBeDeleted: true as never }), 'PAYLOAD_VALUE_INVALID'],
      [() => client.entity(Role).update(ROLE_ID, { canBeDeleted: null as never }), 'PAYLOAD_NULL_NOT_ALLOWED'],
      [() => client.entity(Role).update(ROLE_ID, { canBeDeleted: { value: 'yes' } as never }), 'PAYLOAD_VALUE_INVALID'],
      [() => client.entity(Role).update(ROLE_ID, { canBeDeleted: { value: true, canBeChanged: 'no' } as never }), 'PAYLOAD_VALUE_INVALID'],
      [() => client.entity(Role).update(ROLE_ID, { canBeDeleted: { value: true, managedPropertyLogicalName: 'Bad Name!' } as never }), 'PAYLOAD_VALUE_INVALID'],
      [() => client.entity(Role).update(ROLE_ID, { canBeDeleted: { value: true, extra: 1 } as never }), 'PAYLOAD_VALUE_INVALID'],
      [() => client.entity(Role).update(ROLE_ID, { canBeDeleted: getterObject as never }), 'PAYLOAD_VALUE_INVALID'],
      [() => client.entity(Role).update(ROLE_ID, { readOnlyManaged: { value: true } } as never), 'PAYLOAD_FIELD_READONLY'],
    ];

    for (const [run, expectedCode] of invalidCases) {
      let caught: unknown;
      try {
        await run();
      } catch (error) {
        caught = error;
      }
      expect(codeOf(caught)).toBe(expectedCode);
    }
  });

  it('rejects managedboolean columns in SQL query builder', async () => {
    const { client } = recordingRig([]);
    await expect(
      client.sql.query((q) => {
        const r = q.from(Role, { as: 'r' });
        return q.select({ c: q.column(r, 'canBeDeleted' as never) });
      }),
    ).rejects.toMatchObject({ details: { code: 'SQL_COLUMN_UNSUPPORTED' } });
  });
});
