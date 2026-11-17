// #region fetchxml-query
import { money, type DataverseClient } from 'dataverse-weave';
import { defineFetchResult } from 'dataverse-weave/fetchxml';
import { Account, type Schema } from '../../dataverse.generated/index.js';
const activeAccounts = `
<fetch>
  <entity name="account">
    <attribute name="name" />
    <attribute name="revenue" />
    <filter><condition attribute="statecode" operator="eq" value="0" /></filter>
    <order attribute="name" />
  </entity>
</fetch>`;
// FetchXML rows are authored aliases and values, not entities: nothing is inferred from the XML string, so a decoder is required.
const decodeAccount = defineFetchResult((row) => ({
  name: typeof row.name === 'string' ? row.name : null, // FetchXML may omit a null-valued attribute: absent and null both mean "no value" here
  revenue: typeof row.revenue === 'string' ? money(row.revenue) : null, // numbers arrive as their exact source text
}));
export async function listActiveAccounts(client: DataverseClient<Schema>) {
  const page = await client.fetchXml.query({ xml: activeAccounts, entity: Account, decode: decodeAccount, pageSize: 100 });
  return page.items; // { name: string | null; revenue: DecimalString | null }[]
}
// #endregion fetchxml-query

// #region fetchxml-paging
export async function allActiveAccountNames(client: DataverseClient<Schema>) {
  const names: (string | null)[] = [];
  let page = await client.fetchXml.query({ xml: activeAccounts, entity: Account, decode: decodeAccount, pageSize: 500 });
  for (;;) {
    names.push(...page.items.map((item) => item.name));
    const next = await page.next(); // the SDK carries the validated paging cookie; you never touch page or paging-cookie
    if (next === undefined) return names;
    page = next;
  }
}
// #endregion fetchxml-paging

// #region fetchxml-aggregate
const revenueTotal = `
<fetch aggregate="true">
  <entity name="account">
    <attribute name="revenue" alias="total" aggregate="sum" />
    <attribute name="accountid" alias="accounts" aggregate="count" />
  </entity>
</fetch>`;
export async function totalRevenue(client: DataverseClient<Schema>) {
  const decode = defineFetchResult((row) => ({
    total: typeof row.total === 'string' ? money(row.total) : null,
    accounts: typeof row.accounts === 'string' ? Number(row.accounts) : 0,
  }));
  const page = await client.fetchXml.query({ xml: revenueTotal, entity: Account, decode });
  return page.items[0]; // aggregate rows have no entity id and no paging
}
// #endregion fetchxml-aggregate

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
export async function runOrExplain(client: DataverseClient<Schema>, xml: string): Promise<string> {
  try {
    const page = await client.fetchXml.query({ xml, entity: Account, decode: defineFetchResult((row) => row.name), pageSize: 50 });
    return `${page.items.length} rows, more: ${page.hasNext}`;
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.feature === 'fetchxml') {
      // Rejected before sending: not well-formed, a forbidden construct, page or paging-cookie authored by hand,
      // top combined with a page size, or an entity element that does not match the descriptor.
      return `fix the FetchXML (${error.details.code})`;
    }
    if (isDataverseError(error, 'mapping') && error.details.feature === 'fetchxml') {
      // The service answered but the paging cookie or a row was unusable, or your decoder threw. The cookie is never repaired or invented.
      return `unusable response (${error.details.code})`;
    }
    throw error;
  }
}
// #endregion failure-recovery
