/**
 * Table-profile admission: before anything is sent, an operation that promises more than the table can keep is refused. Only what Microsoft documents is encoded (see
 * schema/facts.ts `tableCapabilities`): changesets are atomic on standard tables only, the SDK's upsert merges only on standard tables (an elastic PATCH without `If-Match` replaces the whole
 * record), and a row-version check is not enforced where Dataverse reports concurrency off. A table whose kind the schema does not establish is NOT a standard table: it is refused for the
 * guarantees that need a verified kind, and allowed for plain single-record writes, whose conditions the server enforces.
 */
import { DataverseError, type ErrorFeature } from '../index.js';
import type { DescriptorView } from '../read/descriptor.js';
import { tableCapabilities, tableProfileOf } from '../schema/facts.js';

export type TableNeed = 'atomic' | 'upsert' | 'version';

const CODES: Readonly<Record<TableNeed, string>> = { atomic: 'TABLE_ATOMIC_UNSUPPORTED', upsert: 'TABLE_UPSERT_UNSUPPORTED', version: 'TABLE_VERSION_CHECK_UNSUPPORTED' };
const WHAT: Readonly<Record<TableNeed, string>> = {
  atomic: 'An atomic changeset is guaranteed only on standard tables',
  upsert: 'Upsert merges into an existing record only on standard tables',
  version: 'A row-version (ETag) check is not enforced on this table',
};

/** Throws a `configuration` error (outcome `not-submitted`) when the table cannot keep the guarantee `need` stands for. */
export function requireTable(descriptor: DescriptorView, need: TableNeed, feature: ErrorFeature): void {
  const capabilities = tableCapabilities(tableProfileOf(descriptor.header));
  if (need === 'version' ? capabilities.version !== 'no' : capabilities[need]) return;
  throw new DataverseError(`${WHAT[need]}; table ${descriptor.header.logicalName} is ${capabilities.kind === 'unknown' ? 'of an unknown kind (the schema has no table profile; regenerate it)' : capabilities.kind}.`, { kind: 'configuration', feature, code: CODES[need], outcome: 'not-submitted', fieldPath: [descriptor.header.logicalName] });
}

/** The explicit version condition of an update or delete: only a real ETag (not the existence guard `*`) needs a table that enforces row versions. */
export function requireVersionCondition(descriptor: DescriptorView, ifMatch: string | undefined, feature: ErrorFeature): void {
  if (ifMatch !== undefined && ifMatch !== '*') requireTable(descriptor, 'version', feature);
}
