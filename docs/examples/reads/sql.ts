// #region sql-query
import { money, type DataverseClient } from 'dataverse-weave';
import { Account, AccountState, type Schema } from '../../dataverse.generated/index.js';
export async function accountsWithContact(client: DataverseClient<Schema>) {
  const page = await client.sql.query((s) => {
    const account = s.from(Account, { as: 'a' });
    const contact = s.leftJoin(account, Account.Relationships.primarycontactid, { as: 'c' });
    return s.select({ name: s.column(account, 'name'), contact: s.column(contact, 'fullname'), revenue: s.column(account, 'revenue') })
      .where(s.and(s.eq(s.column(account, 'statecode'), AccountState.Active), s.gt(s.column(account, 'revenue'), money('1000'))))
      .orderBy('name');
  }, { pageSize: 100 });
  // The row type is inferred from the selection: contact comes from a LEFT JOIN, so it is a string or null.
  return page.items.map((row) => ({ name: row.name, contact: row.contact, revenue: row.revenue }));
}
// #endregion sql-query

// #region sql-aggregate
export async function accountsPerState(client: DataverseClient<Schema>) {
  const page = await client.sql.query((s) => {
    const account = s.from(Account, { as: 'a' });
    const state = s.column(account, 'statecode');
    return s.select({ state, accounts: s.count(), revenue: s.sum(s.column(account, 'revenue')) }).groupBy(state);
  });
  return page.items.map((row) => ({ state: row.state, accounts: row.accounts, revenue: row.revenue }));
}
// #endregion sql-aggregate

// #region sql-raw
export async function rawNames(client: DataverseClient<Schema>) {
  const page = await client.sql.raw("SELECT a.name AS name FROM account AS a WHERE a.name LIKE 'Example%'", {
    entity: Account, // the root entity selects the endpoint; the SDK does not guess it from the text
    decode: (row) => (typeof row.name === 'string' ? row.name : null), // raw results are runtime data: you decide their shape
  });
  return page.items;
}
// #endregion sql-raw

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
export async function sqlOrExplain(client: DataverseClient<Schema>): Promise<string> {
  try {
    // A statement the SDK cannot prove is a single read-only SELECT never leaves the process.
    await client.sql.raw('SELECT a.name AS name FROM account AS a; DELETE FROM account', { entity: Account, decode: (row) => row });
    return 'sent';
  } catch (error) {
    if (isDataverseError(error, 'query') && error.details.feature === 'sql' && error.details.outcome === 'not-submitted') {
      return `rejected before sending: ${error.details.code}`;
    }
    if (isDataverseError(error, 'mapping') && error.details.feature === 'sql') {
      // The statement ran and the service answered, but a row did not match the selection or your decoder. The row's values are never in the message.
      return `unusable result at ${(error.details.fieldPath ?? []).join('.')}: ${error.details.code}`;
    }
    throw error;
  }
}
// #endregion failure-recovery
