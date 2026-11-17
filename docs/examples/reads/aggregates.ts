// #region aggregate-basic
import type { DataverseClient } from 'dataverse-weave';
import { Account, type Schema } from '../../dataverse.generated/index.js';
export async function revenueByIndustry(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).aggregate((a) =>
    a.groupBy('industrycode')
      .sum('revenue', 'totalRevenue')
      .average('revenue', 'meanRevenue')
      .max('numberofemployees', 'largestHeadcount')
      .count('accounts'));
  return page.items.map((row) => ({
    industry: row.industrycode, // the group key keeps its generated type: choice | unknown choice | null
    totalRevenue: row.totalRevenue, // DecimalString | null: sums of money stay exact
    accounts: row.accounts, // number
  }));
}
// #endregion aggregate-basic

// #region aggregate-whole-table
export async function headcount(client: DataverseClient<Schema>) {
  const page = await client.entity(Account).aggregate((a) =>
    a.sum('numberofemployees', 'employees').count('accounts'));
  const [row] = page.items; // no group key: a single row with no id and no $meta
  return row === undefined ? undefined : { employees: row.employees, accounts: row.accounts };
}
// #endregion aggregate-whole-table

// #region failure-recovery
import { isDataverseError } from 'dataverse-weave';
export async function aggregateOrExplain(client: DataverseClient<Schema>): Promise<string> {
  try {
    const page = await client.entity(Account).aggregate((a) => a.groupBy('industrycode').count('accounts'));
    return page.hasNext ? 'partial: the service paged the grouped result' : `${page.items.length} groups`;
  } catch (error) {
    if (isDataverseError(error, 'http') && error.details.outcome === 'failed') {
      // Dataverse enforces limits of its own on aggregation (see the Microsoft Learn page linked in the guide). The read changed nothing.
      return `rejected by the service, status ${error.details.status ?? 'unknown'}`;
    }
    throw error;
  }
}
export function rejectedByTheCompiler(client: DataverseClient<Schema>) {
  const accounts = client.entity(Account);
  // @ts-expect-error Dates cannot be a group key: datetime grouping is not supported.
  void accounts.aggregate((a) => a.groupBy('createdon'));
  // @ts-expect-error sum applies to numeric columns only.
  void accounts.aggregate((a) => a.sum('name', 'total'));
  // @ts-expect-error An alias must be a literal that does not collide with a group key.
  void accounts.aggregate((a) => a.groupBy('industrycode').count('industrycode'));
}
// #endregion failure-recovery
