import { types } from 'node:util';

import { fail } from '../errors.js';
import { FIELD_KINDS } from '../ir/schema.js';
import { compareCodeUnits } from '../util/json.js';
import { parseRegistryOwner } from './registry-owner.js';

export type RegistryNamespaceKind = 'field' | 'alternate-key';
export type RegistryAllocationState = 'active' | 'suspended' | 'retired';

export interface RegistryReattachSnapshot {
  readonly previousInstance: number;
  readonly approvalId: string;
  readonly approvedDate: string;
}

export interface RegistryAllocationSnapshot {
  readonly owner: string;
  readonly instance: number;
  readonly kind: string;
  readonly publicName: string;
  readonly state: RegistryAllocationState;
  readonly reattach?: RegistryReattachSnapshot;
}

export interface RegistryNamespaceSnapshot {
  readonly occupiedNames: readonly string[];
  readonly allocations: readonly RegistryAllocationSnapshot[];
}

const REFUSAL_MESSAGE =
  'Registry namespace snapshot failed admission. Restore the registry record from version control or regenerate it from reviewed metadata; do not edit it by hand.';

const NAMESPACE_KEYS: readonly string[] = ['occupiedNames', 'allocations'];
const ALLOCATION_REQUIRED_KEYS: readonly string[] = ['instance', 'kind', 'owner', 'publicName', 'state'];
const ALLOCATION_OPTIONAL_KEYS: readonly string[] = ['reattach'];
const REATTACH_KEYS: readonly string[] = ['approvalId', 'approvedDate', 'previousInstance'];

const ENTITY_NAME_MAX_LENGTH = 256;
const PUBLIC_NAME_MAX_LENGTH = 128;
const APPROVAL_ID_MAX_LENGTH = 64;
const DATE_LENGTH = 10;

// The leading anchor plus the explicit absolute-end lookahead rejects any trailing terminator.
const ENTITY_NAME_PATTERN = /^[a-z_][a-z0-9_]*(?![\s\S])/;
const PUBLIC_NAME_PATTERN = /^[A-Za-z0-9_]+(?![\s\S])/;
const APPROVAL_ID_PATTERN = /^[A-Za-z0-9._-]+(?![\s\S])/;
const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?![\s\S])/;

/** Single fixed, SDK-authored refusal. It never echoes input values or raw causes. */
function refuse(): never {
  throw fail('state', 'CODEGEN_RECOVERY_REQUIRED', REFUSAL_MESSAGE);
}

/**
 * Reads a plain own-data object without invoking user code. Proxies, non-plain
 * prototypes, symbol keys, unknown keys, non-enumerable keys, accessors and
 * missing required keys are refused. Returns a fresh Map of the values read.
 */
function readRecord(value: unknown, required: readonly string[], optional: readonly string[]): Map<string, unknown> {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) refuse();
  if (Object.getPrototypeOf(value) !== Object.prototype) refuse();
  const allowed = new Set<string>([...required, ...optional]);
  const fields = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.has(key)) refuse();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || descriptor.enumerable !== true || !('value' in descriptor)) refuse();
    fields.set(key, descriptor.value);
  }
  for (const key of required) {
    if (!fields.has(key)) refuse();
  }
  return fields;
}

/**
 * Reads a dense own-data array into a fresh array without invoking user code.
 * Proxies, subclasses, custom own properties, accessors and holes are refused.
 */
function readArray(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) refuse();
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) refuse();
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (lengthDescriptor === undefined || !('value' in lengthDescriptor)) refuse();
  const length: unknown = lengthDescriptor.value;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) refuse();
  // Own keys are the dense indices plus 'length'; any hole, symbol or custom property changes the count.
  if (Reflect.ownKeys(value).length !== length + 1) refuse();
  const elements: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (descriptor === undefined || !('value' in descriptor)) refuse();
    elements.push(descriptor.value);
  }
  return elements;
}

function isEntityLogicalName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= ENTITY_NAME_MAX_LENGTH &&
    ENTITY_NAME_PATTERN.test(value)
  );
}

function isPublicName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= PUBLIC_NAME_MAX_LENGTH &&
    PUBLIC_NAME_PATTERN.test(value)
  );
}

function isApprovalId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= APPROVAL_ID_MAX_LENGTH &&
    APPROVAL_ID_PATTERN.test(value)
  );
}

function isInstance(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isState(value: unknown): value is RegistryAllocationState {
  return value === 'active' || value === 'suspended' || value === 'retired';
}

/** Exact YYYY-MM-DD that is a real proleptic UTC calendar date. No clock or locale is consulted. */
function isApprovedDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== DATE_LENGTH || !DATE_PATTERN.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseOwnerOrRefuse(source: string): ReturnType<typeof parseRegistryOwner> {
  try {
    return parseRegistryOwner(source);
  } catch {
    refuse();
  }
}

/** The owner must be canonical, its tag must equal the requested kind and its entity element must match verbatim. */
function admitOwner(value: unknown, kind: RegistryNamespaceKind, entityLogicalName: string): string {
  if (typeof value !== 'string') refuse();
  const parsed = parseOwnerOrRefuse(value);
  const tag: unknown = parsed[0];
  const entity: unknown = parsed[1];
  if (tag !== kind || entity !== entityLogicalName) refuse();
  return value;
}

function admitKind(value: unknown, kind: RegistryNamespaceKind): string {
  if (typeof value !== 'string') refuse();
  if (kind === 'alternate-key') {
    if (value !== 'alternate-key') refuse();
    return value;
  }
  if (value === 'alternate-key' || !FIELD_KINDS.has(value)) refuse();
  return value;
}

function admitReattach(value: unknown): RegistryReattachSnapshot {
  const fields = readRecord(value, REATTACH_KEYS, []);
  const previousInstance = fields.get('previousInstance');
  const approvalId = fields.get('approvalId');
  const approvedDate = fields.get('approvedDate');
  if (!isInstance(previousInstance) || !isApprovalId(approvalId) || !isApprovedDate(approvedDate)) refuse();
  return { previousInstance, approvalId, approvedDate };
}

function admitAllocation(
  value: unknown,
  kind: RegistryNamespaceKind,
  entityLogicalName: string,
): RegistryAllocationSnapshot {
  const fields = readRecord(value, ALLOCATION_REQUIRED_KEYS, ALLOCATION_OPTIONAL_KEYS);
  const owner = admitOwner(fields.get('owner'), kind, entityLogicalName);
  const instance = fields.get('instance');
  if (!isInstance(instance)) refuse();
  const allocationKind = admitKind(fields.get('kind'), kind);
  const publicName = fields.get('publicName');
  if (!isPublicName(publicName)) refuse();
  const state = fields.get('state');
  if (!isState(state)) refuse();
  if (fields.has('reattach')) {
    return {
      owner,
      instance,
      kind: allocationKind,
      publicName,
      state,
      reattach: admitReattach(fields.get('reattach')),
    };
  }
  return { owner, instance, kind: allocationKind, publicName, state };
}

/**
 * Allocations must already be strictly sorted by owner (code units) then instance.
 * Each owner forms one contiguous run: instances are 1..n, the first has no reattach,
 * each later one follows a retired predecessor with a matching reattach, and kind and
 * publicName never change.
 */
function checkAllocationHistory(allocations: readonly RegistryAllocationSnapshot[]): void {
  let previous: RegistryAllocationSnapshot | undefined;
  for (const current of allocations) {
    if (previous === undefined || previous.owner !== current.owner) {
      if (previous !== undefined && compareCodeUnits(previous.owner, current.owner) >= 0) refuse();
      if (current.instance !== 1 || current.reattach !== undefined) refuse();
    } else {
      if (current.instance !== previous.instance + 1) refuse();
      if (previous.state !== 'retired') refuse();
      if (current.kind !== previous.kind || current.publicName !== previous.publicName) refuse();
      if (current.reattach === undefined || current.reattach.previousInstance !== previous.instance) refuse();
    }
    previous = current;
  }
}

/** Occupied names must be strictly ordinal sorted and case-fold unique. */
function admitOccupiedNames(raw: readonly unknown[]): string[] {
  const names: string[] = [];
  const folds = new Set<string>();
  let previous: string | undefined;
  for (const candidate of raw) {
    if (!isPublicName(candidate)) refuse();
    if (previous !== undefined && compareCodeUnits(previous, candidate) >= 0) refuse();
    const fold = candidate.toLowerCase();
    if (folds.has(fold)) refuse();
    folds.add(fold);
    names.push(candidate);
    previous = candidate;
  }
  return names;
}

/**
 * Every retained allocation's publicName is reserved exactly once, and occupiedNames
 * equals that set. Different owners cannot claim case-fold-equal names, even if retired.
 */
function checkReservations(allocations: readonly RegistryAllocationSnapshot[], occupiedNames: readonly string[]): void {
  const claimants = new Map<string, RegistryAllocationSnapshot>();
  const allocatedNames = new Set<string>();
  for (const allocation of allocations) {
    allocatedNames.add(allocation.publicName);
    const fold = allocation.publicName.toLowerCase();
    const existing = claimants.get(fold);
    if (existing === undefined) {
      claimants.set(fold, allocation);
    } else if (existing.owner !== allocation.owner || existing.publicName !== allocation.publicName) {
      refuse();
    }
  }
  if (occupiedNames.length !== allocatedNames.size) refuse();
  for (const name of occupiedNames) {
    if (!allocatedNames.has(name)) refuse();
  }
}

/**
 * Validates ONE entity field or alternate-key namespace snapshot. This is a within-snapshot
 * format and integrity check only. It is not ownership proof, not a temporal or approval
 * verification, and not permission to mutate. The returned value is detached from the input.
 */
export function parseEntityRegistryNamespace(
  value: unknown,
  entityLogicalName: string,
  kind: RegistryNamespaceKind,
): RegistryNamespaceSnapshot {
  if (kind !== 'field' && kind !== 'alternate-key') refuse();
  if (!isEntityLogicalName(entityLogicalName)) refuse();
  const fields = readRecord(value, NAMESPACE_KEYS, []);
  const occupiedRaw = readArray(fields.get('occupiedNames'));
  const allocations = readArray(fields.get('allocations')).map((raw) =>
    admitAllocation(raw, kind, entityLogicalName),
  );
  checkAllocationHistory(allocations);
  const occupiedNames = admitOccupiedNames(occupiedRaw);
  checkReservations(allocations, occupiedNames);
  return { occupiedNames, allocations };
}
