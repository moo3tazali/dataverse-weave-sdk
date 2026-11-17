import { choiceNumber, choiceValue, guid, isDataverseError } from 'dataverse-weave';
import { createScriptedTransport } from 'dataverse-weave/testing';
import { Account, AccountIndustryDomain, createClient, type AccountRow } from '../../dataverse.generated/index.js';

const ACCOUNT_ID = '00000000-0000-0000-0000-0000000000a1';

/** A client whose single response is the body you pass; the tests below need no network. */
function clientAnswering(body: unknown) {
  return createClient({
    url: 'https://example.crm.dynamics.com',
    auth: { kind: 'session' },
    retry: { maxAttempts: 1 },
    transport: createScriptedTransport([{ status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify(body) }]),
  });
}

// #region drift-unknown-choice
/** A choice value added in the environment after generation arrives as an unknown choice, never as a wrong known member. */
export function industryLabel(row: Pick<AccountRow, 'industrycode'>): string {
  const value = row.industrycode;
  if (value === null) return 'no industry';
  if (typeof value === 'number') return `known industry ${value}`;
  return `industry ${choiceNumber(value)} is newer than the generated code`;
}
export async function readNewerChoice(): Promise<string> {
  const client = clientAnswering({ value: [{ accountid: ACCOUNT_ID, industrycode: 99 }] });
  const page = await client.entity(Account).query((q) => q.select('industrycode'));
  const row = page.items[0];
  return row === undefined ? 'no rows' : industryLabel(row);
}
// #endregion drift-unknown-choice

// #region drift-missing-vs-null
export async function missingIsNotNull() {
  // The column is present and empty: the value is null.
  const present = clientAnswering({ value: [{ accountid: ACCOUNT_ID, name: null }] });
  const emptyRow = (await present.entity(Account).query((q) => q.select('name'))).items[0];
  // The column is absent although the projection asked for it: the schema and the service disagree.
  const absent = clientAnswering({ value: [{ accountid: ACCOUNT_ID }] });
  try {
    await absent.entity(Account).query((q) => q.select('name'));
    return { emptyName: emptyRow?.name, drift: undefined };
  } catch (error) {
    if (!isDataverseError(error, 'mapping')) throw error;
    const { code, outcome, fieldPath } = error.details; // MAPPING_FIELD_MISSING, 'succeeded', ['0', 'name'] (row index, then field)
    return { emptyName: emptyRow?.name, drift: { code, outcome, fieldPath } };
  }
}
// #endregion drift-missing-vs-null

// #region drift-lookup-target
export async function lookupTargetOutsideTheRegistry(): Promise<string> {
  const client = clientAnswering({
    value: [
      {
        accountid: ACCOUNT_ID,
        _parentcustomerid_value: '00000000-0000-0000-0000-0000000000b1',
        '_parentcustomerid_value@Microsoft.Dynamics.CRM.lookuplogicalname': 'lead',
      },
    ],
  });
  try {
    await client.entity(Account).query((q) => q.select('parentcustomerid'));
    return 'mapped';
  } catch (error) {
    if (!isDataverseError(error, 'mapping')) throw error;
    return error.details.code; // MAPPING_LOOKUP_TARGET_DRIFT: regenerate with the new target table selected
  }
}
// #endregion drift-lookup-target

// #region drift-write-unknown-choice
/** Writing a choice value the generated code does not know is an explicit, domain-checked opt-in; the service still validates it. */
export function setNewerIndustry(client: ReturnType<typeof createClient>, value: number) {
  const industry = choiceValue(AccountIndustryDomain, value, { allowUnknown: true });
  return client.entity(Account).update(guid(Account, ACCOUNT_ID), { industrycode: industry });
}
// #endregion drift-write-unknown-choice
