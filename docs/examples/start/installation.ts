// #region install-imports
import { createDataverseClient, isDataverseError, money } from 'dataverse-weave';
import { clientCredentialsAuth } from 'dataverse-weave/node';
import { createBatch } from 'dataverse-weave/batch';
import { defineQuery } from 'dataverse-weave/query';
import { createFetchXmlClient } from 'dataverse-weave/fetchxml';
import { createOperations } from 'dataverse-weave/operations';
import { createScriptedTransport } from 'dataverse-weave/testing';
// #endregion install-imports
import { createClient } from '../../dataverse.generated/index.js';

export const entryPoints = { createDataverseClient, isDataverseError, money, clientCredentialsAuth, createBatch, defineQuery, createFetchXmlClient, createOperations, createScriptedTransport };

// #region install-smoke
/** Proves the package, the generated code and the toolchain fit together without a network or credentials. */
export async function smokeTest(): Promise<string> {
  const whoAmI = {
    BusinessUnitId: '00000000-0000-0000-0000-000000000011',
    OrganizationId: '00000000-0000-0000-0000-000000000012',
    UserId: '00000000-0000-0000-0000-000000000013',
  };
  const client = createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    transport: createScriptedTransport([{ status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify(whoAmI) }]),
  });
  const who = await client.operations.whoAmI();
  return who.UserId;
}
// #endregion install-smoke
