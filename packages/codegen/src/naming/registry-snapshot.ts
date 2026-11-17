import { types } from 'node:util';

import { CodegenError, fail } from '../errors.js';
import { assertSafeComponent } from '../fs/safety.js';
import { compareCodeUnits } from '../util/json.js';
import { parseRegistryEnvelope, serializeRegistryEnvelope } from './registry-json.js';
import { parseEntityRegistryNamespace, type RegistryNamespaceSnapshot } from './registry-namespace.js';
import { parseRegistryOwner } from './registry-owner.js';

/*
 * PRIVATE, UNUSED RegistryV1 snapshot boundary (planning/50). Envelope admission (codec, checksum,
 * canonical bytes) is only the first step and proves nothing about semantics. This module then
 * validates the ENTIRE document within itself: entities, every global container, closed variants,
 * histories, parent-to-latest member continuity and choice-constant mirrors. It is NOT ownership
 * proof, NOT approval authentication, NOT deletion proof and NOT a comparison with a previously
 * committed registry. Every returned value is fresh, detached own data.
 *
 * JavaScript `$` without the multiline flag matches only at the absolute end of input, so the
 * patterns below reject any trailing line terminator.
 */

export interface RegistryEntitySnapshot {
  readonly logicalName: string;
  readonly fields: RegistryNamespaceSnapshot;
  readonly alternateKeys: RegistryNamespaceSnapshot;
}

export interface RegistryReattachSnapshot {
  readonly previousInstance: number;
  readonly approvalId: string;
  readonly approvedDate: string;
}

export type RegistryAllocationState = 'active' | 'suspended' | 'retired';

export interface RegistryGlobalAllocationSnapshot {
  readonly owner: string;
  readonly instance: number;
  readonly kind: string;
  readonly publicName: string;
  readonly state: RegistryAllocationState;
  readonly reattach?: RegistryReattachSnapshot;
}

export interface RegistryChoiceMemberSnapshot extends RegistryGlobalAllocationSnapshot {
  readonly value: number;
}

export interface RegistryMemberNamespaceSnapshot {
  readonly occupiedMemberNames: readonly string[];
  readonly members: readonly RegistryChoiceMemberSnapshot[];
}

export interface RegistryChoiceSetSnapshot extends RegistryGlobalAllocationSnapshot {
  readonly memberNamespace: RegistryMemberNamespaceSnapshot;
}

export interface RegistryCategorySnapshot<A extends RegistryGlobalAllocationSnapshot> {
  readonly occupiedNames: readonly string[];
  readonly allocations: readonly A[];
}

export interface RegistryExportsSnapshot {
  readonly sharedSymbols: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
  readonly forms: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
}

export interface RegistryFileStemsSnapshot {
  readonly entities: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
  readonly choices: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
  readonly operations: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
  readonly forms: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
}

export interface RegistryGlobalsSnapshot {
  readonly choiceSets: RegistryCategorySnapshot<RegistryChoiceSetSnapshot>;
  readonly exports: RegistryExportsSnapshot;
  readonly fileStems: RegistryFileStemsSnapshot;
  readonly operations: RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot>;
}

export interface RegistrySnapshot {
  readonly registryVersion: 1;
  readonly checksum: string;
  readonly entities: readonly RegistryEntitySnapshot[];
  readonly globals: RegistryGlobalsSnapshot;
}

type Fields = ReadonlyMap<string, unknown>;
type NameAdmission = (value: unknown) => value is string;
type ExportContainer = 'sharedSymbols' | 'forms';
type FileStemContainer = 'entities' | 'choices' | 'operations' | 'forms';

const REFUSAL_MESSAGE =
  'Registry snapshot failed semantic validation. Restore the reviewed registry from version control or regenerate it from reviewed metadata; do not edit it by hand.';

const ENTITY_KEYS: readonly string[] = ['alternateKeys', 'fields', 'logicalName'];
const GLOBAL_KEYS: readonly string[] = ['choiceSets', 'exports', 'fileStems', 'operations'];
const EXPORT_CONTAINER_KEYS: readonly string[] = ['forms', 'sharedSymbols'];
const FILE_STEM_CONTAINER_KEYS: readonly string[] = ['choices', 'entities', 'forms', 'operations'];
const CATEGORY_KEYS: readonly string[] = ['allocations', 'occupiedNames'];
const MEMBER_NAMESPACE_KEYS: readonly string[] = ['members', 'occupiedMemberNames'];
const COMMON_KEYS: readonly string[] = ['instance', 'kind', 'owner', 'publicName', 'state'];
const REATTACH_KEYS: readonly string[] = ['approvalId', 'approvedDate', 'previousInstance'];

const PUBLIC_NAME_PATTERN = /^[A-Za-z0-9_]{1,128}$/;
const FILE_STEM_PATTERN = /^[A-Za-z0-9_-]{1,97}$/;
const APPROVAL_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const OPERATION_INDEX_STEM = 'index';
const PATH_UNSAFE_CODE = 'CODEGEN_PATH_UNSAFE';

/** Case-folded method keys that would shadow object machinery on the operations client. */
const RESERVED_METHOD_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
  'then',
]);

/** Closed role-to-container tables. Lookups use Map, so inherited property names never match. */
const EXPORT_ROLE_CONTAINER: ReadonlyMap<string, ExportContainer> = new Map<string, ExportContainer>([
  ['entity-descriptor', 'sharedSymbols'],
  ['entity-row-alias', 'sharedSymbols'],
  ['entity-create-alias', 'sharedSymbols'],
  ['entity-update-alias', 'sharedSymbols'],
  ['choice-constant', 'sharedSymbols'],
  ['choice-domain', 'sharedSymbols'],
  ['operation-descriptor', 'sharedSymbols'],
  ['form-descriptor', 'forms'],
]);

const FILE_STEM_ROLE_CONTAINER: ReadonlyMap<string, FileStemContainer> = new Map<string, FileStemContainer>([
  ['entity-module', 'entities'],
  ['choice-module', 'choices'],
  ['operation-module', 'operations'],
  ['form-module', 'forms'],
]);

/** Single fixed SDK-authored refusal. It never echoes input values or raw causes. */
function refuse(): never {
  throw fail('state', 'CODEGEN_RECOVERY_REQUIRED', REFUSAL_MESSAGE);
}

/** Parses exact canonical bytes through the envelope codec, then validates the whole document. */
export function parseRegistrySnapshot(source: string, maxSourceBytes: number): RegistrySnapshot {
  // Envelope admission is lexical, checksum and JSON-data admission only; semantics follow below.
  const envelope = parseRegistryEnvelope(source, maxSourceBytes);
  return {
    registryVersion: 1,
    checksum: envelope.checksum,
    entities: admitEntities(envelope.entities),
    globals: admitGlobals(envelope.globals),
  };
}

/** Serializes through the envelope codec, then requires complete semantic validation of the same bytes. */
export function serializeRegistrySnapshot(payload: unknown, maxSourceBytes: number): string {
  const source = serializeRegistryEnvelope(payload, maxSourceBytes);
  parseRegistrySnapshot(source, maxSourceBytes);
  return source;
}

/**
 * Reads a plain own-data object without invoking user code. Proxies, non-plain prototypes,
 * symbol keys, unknown keys, non-enumerable keys, accessors and missing required keys are refused.
 */
function readObject(value: unknown, required: readonly string[], optional: readonly string[] = []): Fields {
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

/** Reads a dense own-data array into a fresh array. Proxies, subclasses, holes and extra own keys are refused. */
function readArray(value: unknown): unknown[] {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) refuse();
  const length = value.length;
  if (Reflect.ownKeys(value).length !== length + 1) refuse();
  const elements: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (descriptor === undefined || !('value' in descriptor)) refuse();
    elements.push(descriptor.value);
  }
  return elements;
}

function isInstance(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isPublicName(value: unknown): value is string {
  return typeof value === 'string' && PUBLIC_NAME_PATTERN.test(value);
}

/** Operation publicNames are method keys: admitted grammar and not a case-folded reserved name. */
function isMethodKey(value: unknown): value is string {
  return isPublicName(value) && !RESERVED_METHOD_KEYS.has(value.toLowerCase());
}

/**
 * File-stem grammar, then the existing portable component check on `<stem>.ts`. Only the expected
 * CODEGEN_PATH_UNSAFE failure becomes a plain rejection; any other error propagates unchanged.
 */
function isFileStemName(value: unknown): value is string {
  if (typeof value !== 'string' || !FILE_STEM_PATTERN.test(value)) return false;
  try {
    assertSafeComponent(`${value}.ts`, 'registry file stem');
  } catch (error: unknown) {
    if (error instanceof CodegenError && error.code === PATH_UNSAFE_CODE) return false;
    throw error;
  }
  return true;
}

function isApprovalId(value: unknown): value is string {
  return typeof value === 'string' && APPROVAL_ID_PATTERN.test(value);
}

function isState(value: unknown): value is RegistryAllocationState {
  return value === 'active' || value === 'suspended' || value === 'retired';
}

/** Exact YYYY-MM-DD that is a real proleptic UTC calendar date. No clock or locale is consulted. */
function isApprovedDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function admitEntities(raw: unknown): RegistryEntitySnapshot[] {
  const entities = readArray(raw).map((value) => admitEntity(value));
  let previous: string | undefined;
  for (const entity of entities) {
    if (previous !== undefined && compareCodeUnits(previous, entity.logicalName) >= 0) refuse();
    previous = entity.logicalName;
  }
  return entities;
}

/** Field and alternate-key namespaces are independent; each is validated by the existing namespace parser. */
function admitEntity(raw: unknown): RegistryEntitySnapshot {
  const fields = readObject(raw, ENTITY_KEYS);
  const logicalName = fields.get('logicalName');
  if (typeof logicalName !== 'string') refuse();
  return {
    logicalName,
    fields: parseEntityRegistryNamespace(fields.get('fields'), logicalName, 'field'),
    alternateKeys: parseEntityRegistryNamespace(fields.get('alternateKeys'), logicalName, 'alternate-key'),
  };
}

function admitGlobals(raw: unknown): RegistryGlobalsSnapshot {
  const fields = readObject(raw, GLOBAL_KEYS);
  const choiceSets = admitCategory(fields.get('choiceSets'), admitChoiceSet);
  checkChoiceSetHistory(choiceSets.allocations);
  const exportsGroup = admitExports(fields.get('exports'));
  checkChoiceConstantMirrors(choiceSets.allocations, exportsGroup.sharedSymbols.allocations);
  return {
    choiceSets,
    exports: exportsGroup,
    fileStems: admitFileStems(fields.get('fileStems')),
    operations: admitCategory(fields.get('operations'), (value) => admitSimpleAllocation(value, 'operation', isMethodKey)),
  };
}

function admitExports(raw: unknown): RegistryExportsSnapshot {
  const fields = readObject(raw, EXPORT_CONTAINER_KEYS);
  return {
    sharedSymbols: admitExportCategory(fields.get('sharedSymbols'), 'sharedSymbols'),
    forms: admitExportCategory(fields.get('forms'), 'forms'),
  };
}

function admitExportCategory(raw: unknown, container: ExportContainer): RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot> {
  return admitCategory(raw, (value) => admitRoleAllocation(value, 'export', EXPORT_ROLE_CONTAINER, container, isPublicName));
}

function admitFileStems(raw: unknown): RegistryFileStemsSnapshot {
  const fields = readObject(raw, FILE_STEM_CONTAINER_KEYS);
  return {
    entities: admitFileStemCategory(fields.get('entities'), 'entities'),
    choices: admitFileStemCategory(fields.get('choices'), 'choices'),
    operations: admitFileStemCategory(fields.get('operations'), 'operations'),
    forms: admitFileStemCategory(fields.get('forms'), 'forms'),
  };
}

/**
 * Each directory is its own namespace. Both occupiedNames and allocations use the file-stem grammar
 * for this directory; the operations directory additionally reserves the index stem.
 */
function admitFileStemCategory(raw: unknown, container: FileStemContainer): RegistryCategorySnapshot<RegistryGlobalAllocationSnapshot> {
  const category = admitCategory(
    raw,
    (value) => admitRoleAllocation(value, 'file-stem', FILE_STEM_ROLE_CONTAINER, container, isFileStemName),
    isFileStemName,
  );
  if (container === 'operations' && category.allocations.some((item) => item.publicName.toLowerCase() === OPERATION_INDEX_STEM)) {
    refuse();
  }
  return category;
}

/** Common members, closed. The owner tag and the declared kind must both equal the category kind. */
function admitCommon(fields: Fields, kind: string, isNameAdmitted: NameAdmission): RegistryGlobalAllocationSnapshot {
  const owner = fields.get('owner');
  if (typeof owner !== 'string') refuse();
  const parsed: readonly unknown[] = parseRegistryOwner(owner);
  if (parsed[0] !== kind || fields.get('kind') !== kind) refuse();
  const instance = fields.get('instance');
  const publicName = fields.get('publicName');
  const state = fields.get('state');
  if (!isInstance(instance) || !isNameAdmitted(publicName) || !isState(state)) refuse();
  if (!fields.has('reattach')) return { owner, instance, kind, publicName, state };
  return { owner, instance, kind, publicName, state, reattach: admitReattach(fields.get('reattach')) };
}

function admitReattach(raw: unknown): RegistryReattachSnapshot {
  const fields = readObject(raw, REATTACH_KEYS);
  const previousInstance = fields.get('previousInstance');
  const approvalId = fields.get('approvalId');
  const approvedDate = fields.get('approvedDate');
  if (!isInstance(previousInstance) || !isApprovalId(approvalId) || !isApprovedDate(approvedDate)) refuse();
  return { previousInstance, approvalId, approvedDate };
}

function admitSimpleAllocation(raw: unknown, kind: string, isNameAdmitted: NameAdmission): RegistryGlobalAllocationSnapshot {
  return admitCommon(readObject(raw, COMMON_KEYS, ['reattach']), kind, isNameAdmitted);
}

/**
 * Role-tagged allocation: the owner's closed role must map to this exact container, then the
 * ordinary common-member admission runs.
 */
function admitRoleAllocation(
  raw: unknown,
  tag: 'export' | 'file-stem',
  containers: ReadonlyMap<string, string>,
  container: string,
  isNameAdmitted: NameAdmission,
): RegistryGlobalAllocationSnapshot {
  const fields = readObject(raw, COMMON_KEYS, ['reattach']);
  const owner = fields.get('owner');
  if (typeof owner !== 'string') refuse();
  const parsed: readonly unknown[] = parseRegistryOwner(owner);
  const role = parsed[1];
  if (typeof role !== 'string' || containers.get(role) !== container) refuse();
  return admitCommon(fields, tag, isNameAdmitted);
}

/** The same selected grammar admits occupiedNames and allocation publicNames for one namespace. */
function admitCategory<A extends RegistryGlobalAllocationSnapshot>(
  raw: unknown,
  admit: (value: unknown) => A,
  isNameAdmitted: NameAdmission = isPublicName,
): RegistryCategorySnapshot<A> {
  const fields = readObject(raw, CATEGORY_KEYS);
  const occupiedNames = admitOccupiedNames(fields.get('occupiedNames'), isNameAdmitted);
  const allocations = readArray(fields.get('allocations')).map((value) => admit(value));
  checkGlobalOrder(allocations);
  checkChains(allocations);
  checkReservations(allocations, occupiedNames);
  return { occupiedNames, allocations };
}

function admitChoiceSet(raw: unknown): RegistryChoiceSetSnapshot {
  const fields = readObject(raw, [...COMMON_KEYS, 'memberNamespace'], ['reattach']);
  const common = admitCommon(fields, 'choice-set', isPublicName);
  return { ...common, memberNamespace: admitMemberNamespace(fields.get('memberNamespace'), common.owner) };
}

/** Member owners are derived from the exact parent choice-set tail plus the member value. */
function admitMemberNamespace(raw: unknown, parentOwner: string): RegistryMemberNamespaceSnapshot {
  const fields = readObject(raw, MEMBER_NAMESPACE_KEYS);
  const parsedParent: readonly unknown[] = parseRegistryOwner(parentOwner);
  const parentTail = parsedParent.slice(1);
  const members = readArray(fields.get('members')).map((value) => admitMember(value, parentTail));
  checkMemberOrder(members);
  checkChains(members);
  const occupiedMemberNames = admitOccupiedNames(fields.get('occupiedMemberNames'));
  checkReservations(members, occupiedMemberNames);
  return { occupiedMemberNames, members };
}

function admitMember(raw: unknown, parentTail: readonly unknown[]): RegistryChoiceMemberSnapshot {
  const fields = readObject(raw, [...COMMON_KEYS, 'value'], ['reattach']);
  const common = admitCommon(fields, 'choice-member', isPublicName);
  const value = fields.get('value');
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) refuse();
  if (common.owner !== JSON.stringify(['choice-member', ...parentTail, value])) refuse();
  return { ...common, value };
}

/**
 * Every semantic choice-set owner in globals.choiceSets, retired owners included, requires a
 * choice-constant owner in sharedSymbols whose instances all carry the semantic publicName.
 * This is a one-way check from the semantic choice-set to its mirror (contract 2.14b).
 */
function checkChoiceConstantMirrors(
  choiceSets: readonly RegistryChoiceSetSnapshot[],
  sharedSymbols: readonly RegistryGlobalAllocationSnapshot[],
): void {
  const mirrors = new Map<string, string | null>();
  for (const item of sharedSymbols) {
    const parsed: readonly unknown[] = parseRegistryOwner(item.owner);
    if (parsed[1] !== 'choice-constant') continue;
    const underlying = JSON.stringify(parsed[2]);
    const previousName = mirrors.get(underlying);
    // A mixed history stays invalid even if a later entry repeats the first spelling.
    mirrors.set(underlying, previousName === undefined || previousName === item.publicName ? item.publicName : null);
  }
  for (const set of choiceSets) {
    if (mirrors.get(set.owner) !== set.publicName) refuse();
  }
}

/** Strictly ordinal sorted; every name is admitted by the namespace grammar supplied by the caller. */
function admitOccupiedNames(raw: unknown, isNameAdmitted: NameAdmission = isPublicName): string[] {
  const names: string[] = [];
  let previous: string | undefined;
  for (const candidate of readArray(raw)) {
    if (!isNameAdmitted(candidate) || (previous !== undefined && compareCodeUnits(previous, candidate) >= 0)) refuse();
    names.push(candidate);
    previous = candidate;
  }
  return names;
}

/** Allocations strictly ordered by canonical owner string, then numeric instance. */
function checkGlobalOrder(items: readonly RegistryGlobalAllocationSnapshot[]): void {
  for (let index = 1; index < items.length; index += 1) {
    const before = items[index - 1];
    const after = items[index];
    if (before === undefined || after === undefined) refuse();
    const owners = compareCodeUnits(before.owner, after.owner);
    if (owners > 0 || (owners === 0 && before.instance >= after.instance)) refuse();
  }
}

/** Members strictly ordered by numeric value, then numeric instance. */
function checkMemberOrder(members: readonly RegistryChoiceMemberSnapshot[]): void {
  for (let index = 1; index < members.length; index += 1) {
    const before = members[index - 1];
    const after = members[index];
    if (before === undefined || after === undefined) refuse();
    if (before.value > after.value || (before.value === after.value && before.instance >= after.instance)) refuse();
  }
}

/**
 * Requires ordered input. Each owner forms one contiguous run: instance 1 has no reattach; each
 * later instance follows a retired predecessor with the same kind and publicName and a matching
 * reattach. Only the last instance of an owner may be non-retired.
 */
function checkChains(items: readonly RegistryGlobalAllocationSnapshot[]): void {
  let previous: RegistryGlobalAllocationSnapshot | undefined;
  for (const current of items) {
    if (previous === undefined || previous.owner !== current.owner) {
      if (current.instance !== 1 || current.reattach !== undefined) refuse();
    } else {
      const reattach = current.reattach;
      if (
        previous.state !== 'retired' ||
        current.instance !== previous.instance + 1 ||
        current.kind !== previous.kind ||
        current.publicName !== previous.publicName ||
        reattach === undefined ||
        reattach.previousInstance !== previous.instance
      ) {
        refuse();
      }
    }
    previous = current;
  }
}

/**
 * Every publicName belongs to exactly one owner (case-fold unique across distinct owners, including
 * tombstones), and occupiedNames equals exactly the set of publicNames of the allocations.
 */
function checkReservations(items: readonly RegistryGlobalAllocationSnapshot[], occupiedNames: readonly string[]): void {
  const claimants = new Map<string, string>();
  const names = new Set<string>();
  for (const item of items) {
    names.add(item.publicName);
    const fold = item.publicName.toLowerCase();
    const claimant = claimants.get(fold);
    if (claimant === undefined) claimants.set(fold, item.owner);
    else if (claimant !== item.owner) refuse();
  }
  if (occupiedNames.length !== names.size) refuse();
  for (const name of occupiedNames) {
    if (!names.has(name)) refuse();
  }
}

/** Every retained parent instance is an independently valid snapshot; each later instance carries the prior one. */
function checkChoiceSetHistory(sets: readonly RegistryChoiceSetSnapshot[]): void {
  let previous: RegistryChoiceSetSnapshot | undefined;
  for (const current of sets) {
    if (previous !== undefined && previous.owner === current.owner) {
      checkMemberCarry(previous.memberNamespace, current.memberNamespace);
    }
    previous = current;
  }
}

/**
 * Monotonic continuation between consecutive parent instances: every prior member identity must
 * survive unchanged (owner, kind, publicName, reattach provenance). Retired members never revive;
 * active and suspended members may switch or retire. New members are validated by the next snapshot.
 */
function checkMemberCarry(previous: RegistryMemberNamespaceSnapshot, next: RegistryMemberNamespaceSnapshot): void {
  const byKey = new Map<string, RegistryChoiceMemberSnapshot>();
  for (const member of next.members) byKey.set(memberKey(member), member);
  for (const old of previous.members) {
    const current = byKey.get(memberKey(old));
    if (
      current === undefined ||
      current.owner !== old.owner ||
      current.kind !== old.kind ||
      current.publicName !== old.publicName ||
      !sameReattach(current.reattach, old.reattach) ||
      (old.state === 'retired' && current.state !== 'retired')
    ) {
      refuse();
    }
  }
}

function memberKey(member: RegistryChoiceMemberSnapshot): string {
  return `${member.value}:${member.instance}`;
}

function sameReattach(left: RegistryReattachSnapshot | undefined, right: RegistryReattachSnapshot | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.previousInstance === right.previousInstance &&
    left.approvalId === right.approvalId &&
    left.approvedDate === right.approvedDate
  );
}
