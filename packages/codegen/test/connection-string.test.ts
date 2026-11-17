import { describe, expect, it } from 'vitest';
import { CONNECTION_STRING_EXAMPLE, parseConnectionString } from '../src/cli/connection-string.js';
import { isCodegenError } from '../src/errors.js';

const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const SECRET = 'synthetic-secret-do-not-print';
const URL_VALUE = 'https://example.crm.dynamics.com';
const valid = `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`;
const VARIABLE = 'DATAVERSE_CONNECTION';

function reasonOf(text: string): string {
  try { parseConnectionString(text, VARIABLE); } catch (error) {
    if (!isCodegenError(error)) throw error;
    expect(error.code).toBe('CODEGEN_CONNECTION_INVALID');
    return error.message;
  }
  throw new Error(`expected rejection for ${text}`);
}

describe('parseConnectionString rejects, naming the key and never the value', () => {
  it.each([
    ['missing Url', `AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'missing required key Url'],
    ['missing AuthType', `Url=${URL_VALUE};TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'missing required key AuthType'],
    ['missing TenantId', `Url=${URL_VALUE};AuthType=ClientSecret;ClientId=${CLIENT};ClientSecret=${SECRET}`, 'missing required key TenantId'],
    ['missing ClientId', `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=${TENANT};ClientSecret=${SECRET}`, 'missing required key ClientId'],
    ['missing ClientSecret', `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT}`, 'missing required key ClientSecret'],
    ['duplicate key', `${valid};Url=${URL_VALUE}`, 'duplicate key Url'],
    ['duplicate through an alias', `${valid};AppId=${CLIENT}`, 'duplicate key ClientId'],
    ['empty value', `Url=;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'key Url has an empty value'],
    ['unknown key', `${valid};Region=emea`, 'an unknown key'],
    ['AuthType other than ClientSecret', `Url=${URL_VALUE};AuthType=OAuth;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'unsupported AuthType'],
    ['http URL', `Url=http://example.crm.dynamics.com;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'Url must be an absolute https URL'],
    ['URL with a path', `Url=${URL_VALUE}/api/data;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'Url must be an absolute https URL'],
    ['URL with a query', `Url=${URL_VALUE}?x=1;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'Url must be an absolute https URL'],
    ['URL with a fragment', `Url=${URL_VALUE}#frag;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'Url must be an absolute https URL'],
    ['URL with credentials', `Url=https://user:pw@example.crm.dynamics.com;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'Url must be an absolute https URL'],
    ['relative URL', `Url=example.crm.dynamics.com;AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret=${SECRET}`, 'Url must be an absolute https URL'],
    ['non-GUID TenantId', `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=tenant-one;ClientId=${CLIENT};ClientSecret=${SECRET}`, 'TenantId must be a GUID'],
    ['non-GUID ClientId', `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=${TENANT};ClientId=12345;ClientSecret=${SECRET}`, 'ClientId must be a GUID'],
    ['unterminated quote', `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret="${SECRET}`, 'a quoted value is not terminated'],
    ['text after a quoted value', `Url=${URL_VALUE};AuthType=ClientSecret;TenantId=${TENANT};ClientId=${CLIENT};ClientSecret="${SECRET}"extra`, 'text follows a quoted value'],
    ['segment without a pair', `${valid};stray`, 'a segment has no Key=Value pair'],
    ['empty key', `${valid};=value`, 'a segment has an empty key'],
    ['empty input', '', 'missing required key Url'],
  ])('%s', (_name, text, fragment) => {
    const reason = reasonOf(text);
    expect(reason).toContain(fragment);
    expect(reason).toContain(VARIABLE);
    expect(reason).toContain(CONNECTION_STRING_EXAMPLE);
    expect(reason).not.toContain(SECRET);
    expect(reason).not.toContain(TENANT);
    expect(reason).not.toContain(CLIENT);
  });

  it('never echoes a secret value that sits in a malformed segment', () => {
    const reason = reasonOf(`${valid};${SECRET}`);
    expect(reason).not.toContain(SECRET);
  });

  it('never names an unknown key, even one whose name looks like a secret, and lists the accepted keys instead', () => {
    const reason = reasonOf(`${valid};ClientSecretOld=${SECRET}`);
    expect(reason).toContain('an unknown key');
    expect(reason).toContain('ClientSecret');
    expect(reason).not.toContain('ClientSecretOld');
    expect(reason).not.toContain(SECRET);
  });

  it('never echoes a fragment of a secret that contains an unquoted semicolon followed by Key=Value', () => {
    const reason = reasonOf(`${valid};leakedfragment=tail`);
    expect(reason).toContain('an unknown key');
    expect(reason).not.toContain('leakedfragment');
    expect(reason).not.toContain('tail');
  });

  it('names a duplicate key by its canonical name only, never as it was given', () => {
    const reason = reasonOf(`${valid};AppId=${CLIENT}`);
    expect(reason).toContain('duplicate key ClientId');
    expect(reason).not.toContain('AppId');
    expect(reason).not.toContain('given as');
  });
});

