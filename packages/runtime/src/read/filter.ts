import { queryError, SAFE_IDENTIFIER } from './errors.js';
import { arrayElementText, comparisonName, serializeLiteral, type FieldLike } from './literal.js';
import { fieldFailure, keyOfField, resolveField, type DescriptorView, type FieldView, type Registry } from './descriptor.js';
import type { ColumnOperand, ParameterAlias, Predicate } from './types.js';

export const DQF_MARK: unique symbol = Symbol.for('dataverse-weave.dqf') as never;
/** Structural bound on predicate nodes created while building (including ones later discarded). The contractual limit is on conditions in the SUBMITTED tree: MAX_CONDITIONS. */
export const MAX_PREDICATE_NODES = 1_000;
export const MAX_CONDITIONS = 500;
export const MAX_LIST_VALUES = 2_000;
export const MAX_LAMBDA_DEPTH = 3;

export type Operand = { readonly lit: string } | { readonly alias: string } | { readonly column: string };
export type Node =
  | { readonly t: 'cmp'; readonly op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le'; readonly field: string; readonly value: Operand }
  | { readonly t: 'null'; readonly field: string; readonly negate: boolean }
  | { readonly t: 'str'; readonly fn: 'contains' | 'startswith' | 'endswith'; readonly field: string; readonly value: Operand }
  | { readonly t: 'fn'; readonly name: string; readonly field: string; readonly args: string }
  | { readonly t: 'bool'; readonly op: 'and' | 'or'; readonly items: readonly Node[] }
  | { readonly t: 'not'; readonly item: Node }
  | { readonly t: 'lambda'; readonly op: 'any' | 'all'; readonly navigation: string; readonly child: Node };

export interface AliasBinding { readonly text: string }
/** Collects the parameter-alias bindings that a plan actually references. */
export interface AliasCollector { bind(name: string, text: string): void }
export interface FilterContext {
  readonly descriptor: DescriptorView;
  readonly registry: Registry;
  /** Undefined inside an expansion, where aliases are not allowed. */
  readonly aliases?: { readonly scope: object; readonly collector: AliasCollector };
  readonly lambdaDepth: number;
  readonly nodeCounter: { count: number };
}

const predicates = new WeakMap<object, { readonly node: Node; readonly entity: string }>();
const aliasTokens = new WeakMap<object, { readonly scope: object; readonly value: unknown }>();
export function isFieldAlias(token: unknown): boolean { return typeof token === 'object' && token !== null && aliasTokens.has(token) && typeof aliasTokens.get(token)?.value === 'object'; }
export function aliasInfo(token: unknown): { readonly scope: object; readonly value: unknown; readonly name: string } | undefined {
  if (typeof token !== 'object' || token === null) return undefined;
  const info = aliasTokens.get(token);
  return info ? { ...info, name: (token as ParameterAlias).name } : undefined;
}

export function createAliasToken(name: string, value: unknown, scope: object): ParameterAlias {
  const token = Object.freeze({ kind: 'parameter-alias' as const, name });
  aliasTokens.set(token, { scope, value });
  return token;
}
const columnTokens = new WeakSet<object>();

export function predicateNode(value: unknown, entity: string): Node {
  const known = typeof value === 'object' && value !== null ? predicates.get(value) : undefined;
  if (!known) throw queryError('FILTER_PREDICATE_INVALID', 'A predicate created by the filter builder is required.');
  if (known.entity !== entity) throw queryError('FILTER_PREDICATE_FOREIGN', 'The predicate belongs to a different entity.');
  return known.node;
}

function make(node: Node, ctx: FilterContext): Predicate {
  ctx.nodeCounter.count += 1;
  if (ctx.nodeCounter.count > MAX_PREDICATE_NODES) throw queryError('FILTER_TOO_COMPLEX', 'The filter exceeds the supported size.');
  const predicate = Object.freeze({ kind: 'predicate' as const });
  predicates.set(predicate, { node, entity: ctx.descriptor.header.logicalName });
  return predicate;
}

const NUMERIC = new Set(['integer', 'double', 'bigint', 'decimal', 'money']);
const RANGE = new Set([...NUMERIC, 'datetime']);
const ORDERED = new Set([...RANGE, 'string']);

function operandPath(field: FieldView): readonly string[] { return ['where', field.logicalName]; }

function resolveOperand(ctx: FilterContext, field: FieldView, value: unknown): Operand {
  const path = operandPath(field);
  if (typeof value === 'object' && value !== null && aliasTokens.has(value)) {
    if (!ctx.aliases) throw queryError('ALIAS_NOT_ALLOWED', 'Parameter aliases are not allowed in this position.', path);
    const info = aliasInfo(value) as NonNullable<ReturnType<typeof aliasInfo>>;
    if (info.scope !== ctx.aliases.scope) throw queryError('ALIAS_FOREIGN_SCOPE', 'The parameter alias belongs to a different query.', path);
    let literal: string;
    try { literal = serializeLiteral(field, info.value).text; }
    catch (error) { throw fieldFailure(error, 'FILTER_VALUE_INVALID', path); }
    ctx.aliases.collector.bind(info.name, literal);
    return { alias: info.name };
  }
  if (typeof value === 'object' && value !== null && columnTokens.has(value)) {
    const column = (value as ColumnOperand).field;
    const other = ctx.descriptor.fields[column] as FieldView | undefined;
    if (!other) throw queryError('FIELD_UNKNOWN', 'The column operand is not part of the entity.', path);
    const sameCategory = other.kind === field.kind || (NUMERIC.has(other.kind) && NUMERIC.has(field.kind));
    const sameDomain = field.kind !== 'choice' || other.domain?.id === field.domain?.id;
    const sameBehavior = field.kind !== 'datetime' || other.behavior === field.behavior;
    if (!sameCategory || !sameDomain || !sameBehavior) throw queryError('FILTER_COLUMN_INCOMPATIBLE', 'Column comparison requires matching field categories.', path);
    return { column: comparisonName(other) };
  }
  if (value === null || value === undefined) throw queryError('FILTER_NULL_VALUE', 'Use isNull/isNotNull for null tests.', path);
  try { return { lit: serializeLiteral(field, value).text }; }
  catch (error) { throw fieldFailure(error, 'FILTER_VALUE_INVALID', path); }
}

function filterField(ctx: FilterContext, selector: unknown): FieldView {
  return resolveField(ctx.descriptor, selector, 'filter', ['where']);
}

function requireKinds(field: FieldView, allowed: ReadonlySet<string>, message: string): void {
  if (!allowed.has(field.kind)) throw queryError('FILTER_OPERATOR_UNSUPPORTED', message, operandPath(field));
}
const TEXT = new Set(['string', 'memo']);
const MEMBERSHIP = new Set([...TEXT, ...RANGE, 'guid', 'choice', 'lookup']);
const NOT_MULTI = new Set([...MEMBERSHIP, 'boolean', 'managedboolean']);

function compare(ctx: FilterContext, op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le', selector: unknown, value: unknown): Predicate {
  const field = filterField(ctx, selector);
  if (op === 'eq' || op === 'ne') requireKinds(field, NOT_MULTI, 'This field category does not support equality comparison; use Dataverse query functions for multi-select choices.');
  else requireKinds(field, ORDERED, 'This field category does not support ordered comparison.');
  return make({ t: 'cmp', op, field: comparisonName(field), value: resolveOperand(ctx, field, value) }, ctx);
}

function textFunction(ctx: FilterContext, fn: 'contains' | 'startswith' | 'endswith', selector: unknown, value: unknown): Predicate {
  const field = filterField(ctx, selector);
  requireKinds(field, TEXT, 'String functions accept string fields only.');
  return make({ t: 'str', fn, field: field.logicalName, value: resolveOperand(ctx, field, value) }, ctx);
}

function listFunction(ctx: FilterContext, name: 'In' | 'NotIn', selector: unknown, values: unknown): Predicate {
  const field = filterField(ctx, selector);
  requireKinds(field, MEMBERSHIP, `This field category does not support ${name}.`);
  if (!Array.isArray(values) || values.length === 0) throw queryError('FILTER_LIST_EMPTY', `${name} needs at least one value.`, operandPath(field));
  if (values.length > MAX_LIST_VALUES) throw queryError('FILTER_LIST_TOO_LONG', `${name} exceeds the supported size.`, operandPath(field));
  // Array.from also visits the holes of a sparse array, which map would skip.
  const items = Array.from(values as unknown[], (value) => {
    if (value === null || value === undefined) throw queryError('FILTER_NULL_VALUE', 'Use isNull/isNotNull for null tests.', operandPath(field));
    try { return arrayElementText(serializeLiteral(field, value), value, field); }
    catch (error) { throw fieldFailure(error, 'FILTER_VALUE_INVALID', operandPath(field)); }
  });
  if (ctx.lambdaDepth === 0) return arrayFunction(ctx, field, name, items);
  // Dataverse documents its query functions only outside any/all, so inside one the checked list is written as the comparisons it stands for.
  return name === 'In' ? combine(ctx, 'or', values.map((value) => compare(ctx, 'eq', selector, value))) : combine(ctx, 'and', values.map((value) => compare(ctx, 'ne', selector, value)));
}

function between(ctx: FilterContext, selector: unknown, low: unknown, high: unknown): Predicate {
  const field = filterField(ctx, selector);
  requireKinds(field, RANGE, 'This field category does not support between.');
  const items = [low, high].map((value) => {
    try { return arrayElementText(serializeLiteral(field, value), value, field); }
    catch (error) { throw fieldFailure(error, 'FILTER_VALUE_INVALID', operandPath(field)); }
  });
  return arrayFunction(ctx, field, 'Between', items);
}

function arrayFunction(ctx: FilterContext, field: FieldView, name: string, items: readonly string[]): Predicate {
  return make({ t: 'fn', name, field: field.logicalName, args: `,PropertyValues=[${items.join(',')}]` }, ctx);
}

function combine(ctx: FilterContext, op: 'and' | 'or', items: readonly unknown[]): Predicate {
  if (items.length === 0) throw queryError('FILTER_LIST_EMPTY', `${op} needs at least one predicate.`, ['where']);
  const nodes = items.map((item) => predicateNode(item, ctx.descriptor.header.logicalName));
  return nodes.length === 1 ? make(nodes[0] as Node, ctx) : make({ t: 'bool', op, items: nodes }, ctx);
}

function lambda(ctx: FilterContext, op: 'any' | 'all', navigation: unknown, build: unknown): Predicate {
  if (typeof navigation !== 'string' || !Object.hasOwn(ctx.descriptor.relationships, navigation)) throw queryError('RELATIONSHIP_UNKNOWN', 'The relationship is not part of the generated entity.', ['where', String(navigation)]);
  const relationship = ctx.descriptor.relationships[navigation];
  if (!relationship || relationship.kind === 'many-to-one') throw queryError('FILTER_LAMBDA_UNSUPPORTED', 'any/all apply to collection-valued relationships only.', ['where', navigation]);
  if (ctx.lambdaDepth >= MAX_LAMBDA_DEPTH) throw queryError('FILTER_TOO_COMPLEX', 'Lambda nesting exceeds the supported depth.', ['where', navigation]);
  const target = ctx.registry.descriptor(relationship.target.logicalName);
  if (!target || typeof build !== 'function') throw queryError('RELATIONSHIP_TARGET_UNREGISTERED', 'The relationship target is not part of the registered schema.', ['where', navigation]);
  const childCtx: FilterContext = { ...ctx, descriptor: target, lambdaDepth: ctx.lambdaDepth + 1 };
  const predicate = (build as (child: unknown) => unknown)(createFilterBuilder(childCtx));
  const child = predicateNode(predicate, target.header.logicalName);
  if (containsFunction(child)) throw queryError('FILTER_LAMBDA_UNSUPPORTED', 'Range and Dataverse functions are not supported inside any/all.', ['where', navigation]);
  return make({ t: 'lambda', op, navigation, child }, ctx);
}

/** A lambda never contains a function: `lambda` rejects one when it is built. */
function containsFunction(node: Node): boolean {
  return node.t === 'fn' || (node.t === 'not' ? containsFunction(node.item) : node.t === 'bool' && node.items.some(containsFunction));
}

/** Dataverse functions with a native negative counterpart, in adjacent pairs: each is the negation of the other. */
const NEGATION_PAIRS = ['In', 'NotIn', 'Between', 'NotBetween', 'Under', 'NotUnder', 'ContainValues', 'DoesNotContainValues', 'EqualUserId', 'NotEqualUserId', 'EqualBusinessId', 'NotEqualBusinessId'];

function dataverseFunction(ctx: FilterContext, descriptor: unknown, args: unknown): Predicate {
  const fn = descriptor as { readonly [DQF_MARK]?: true; readonly name?: string; readonly field?: string; readonly value?: string; readonly wire?: string } | null;
  if (!fn || fn[DQF_MARK] !== true || typeof fn.name !== 'string') throw queryError('FILTER_FUNCTION_INVALID', 'A Dataverse query function from the catalog is required.', ['where']);
  if (typeof args !== 'object' || args === null) throw queryError('FILTER_FUNCTION_INVALID', 'Function arguments are required.', ['where', fn.name]);
  const record = args as { readonly field?: unknown; readonly value?: unknown };
  const field = filterField(ctx, record.field);
  const category = fn.field;
  const wanted = category === 'datetime' || category === 'lookup' || category === 'multichoice' ? category : 'integer';
  if (field.kind !== wanted) throw queryError('FILTER_FUNCTION_FIELD_INVALID', `${fn.name} requires a ${wanted} field.`, ['where', field.logicalName]);
  const name = fn.name;
  const call = (args = '') => make({ t: 'fn', name, field: field.logicalName, args }, ctx);
  const fail = (reason: string): never => { throw queryError('FILTER_FUNCTION_VALUE_INVALID', `${fn.name}: ${reason}.`, ['where', field.logicalName]); };
  const hasValue = Object.hasOwn(record, 'value');
  if (fn.value === 'none') { if (hasValue) fail('this function takes no value'); return call(); }
  if (!hasValue) fail('a value is required');
  const value = record.value;
  switch (fn.value) {
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) fail('expected a non-negative 32-bit integer');
      return call(`,PropertyValue=${String(value)}`);
    case 'date': {
      let text: string;
      try { text = serializeLiteral({ kind: 'datetime', logicalName: field.logicalName, behavior: 'DateOnly' }, value).text; }
      catch { return fail('expected a DateOnly value'); }
      return call(`,PropertyValue='${text}'`);
    }
    case 'lookup-guid':
      // PropertyValue is Edm.String in the Microsoft reference (Above/Under/...: syntax example PropertyValue=@p2 with @p2='value'), so the GUID travels as a quoted string.
      try { return call(`,PropertyValue='${serializeLiteral(field, value).text}'`); }
      catch { return fail('expected a GUID'); }
    case 'field-range': {
      if (!Array.isArray(value) || value.length !== 2) fail('expected a [low, high] pair');
      return between(ctx, field, (value as unknown[])[0], (value as unknown[])[1]);
    }
    case 'choice-values': {
      const list = value as unknown;
      if (!Array.isArray(list) || list.length === 0 || list.length > 150) fail('expected 1 to 150 choice values');
      const items = Array.from(list as unknown[], (entry) => { try { return arrayElementText(serializeLiteral({ ...field, kind: 'choice' } as FieldLike, entry), entry, field); } catch { return fail('invalid choice value'); } });
      return arrayFunction(ctx, field, name, items);
    }
    case 'period-year': {
      if (!Array.isArray(value) || value.length !== 2 || !Array.from(value as unknown[]).every((part) => typeof part === 'number' && Number.isSafeInteger(part) && part >= 0 && part <= 9999)) fail('expected [period, year] integers');
      return arrayFunction(ctx, field, name, (value as number[]).map((part) => JSON.stringify(String(part))));
    }
    default: return fail('unsupported value kind');
  }
}

export interface RuntimeFilterBuilder { [method: string]: (...args: never[]) => unknown }

export function createFilterBuilder(ctx: FilterContext): RuntimeFilterBuilder {
  const nullTest = (field: unknown, negate: boolean) =>
    make({ t: 'null', field: comparisonName(filterField(ctx, field)), negate }, ctx);
  const builder = {
    eq: (field: unknown, value: unknown) => compare(ctx, 'eq', field, value),
    ne: (field: unknown, value: unknown) => compare(ctx, 'ne', field, value),
    gt: (field: unknown, value: unknown) => compare(ctx, 'gt', field, value),
    ge: (field: unknown, value: unknown) => compare(ctx, 'ge', field, value),
    lt: (field: unknown, value: unknown) => compare(ctx, 'lt', field, value),
    le: (field: unknown, value: unknown) => compare(ctx, 'le', field, value),
    isNull: (field: unknown) => nullTest(field, false),
    isNotNull: (field: unknown) => nullTest(field, true),
    contains: (field: unknown, text: unknown) => textFunction(ctx, 'contains', field, text),
    startsWith: (field: unknown, text: unknown) => textFunction(ctx, 'startswith', field, text),
    endsWith: (field: unknown, text: unknown) => textFunction(ctx, 'endswith', field, text),
    in: (field: unknown, values: unknown) => listFunction(ctx, 'In', field, values),
    notIn: (field: unknown, values: unknown) => listFunction(ctx, 'NotIn', field, values),
    between: (field: unknown, low: unknown, high: unknown) => between(ctx, field, low, high),
    and: (...items: unknown[]) => combine(ctx, 'and', items),
    or: (...items: unknown[]) => combine(ctx, 'or', items),
    not: (predicate: unknown) => make({ t: 'not', item: predicateNode(predicate, ctx.descriptor.header.logicalName) }, ctx),
    column: (field: unknown) => {
      const resolved = filterField(ctx, field);
      // The token carries the property KEY; the comparison text is derived from the field when the operand is resolved.
      const token = Object.freeze({ kind: 'column-operand' as const, field: keyOfField(ctx.descriptor, resolved) as string });
      columnTokens.add(token);
      return token;
    },
    any: (relationship: unknown, build: unknown) => lambda(ctx, 'any', relationship, build),
    all: (relationship: unknown, build: unknown) => lambda(ctx, 'all', relationship, build),
    dataverse: (descriptor: unknown, args: unknown) => dataverseFunction(ctx, descriptor, args),
  };
  return Object.freeze(builder) as unknown as RuntimeFilterBuilder;
}

/** Conditions of a submitted filter tree: every comparison, null test, string function and Dataverse function is one; and/or/not add none; a lambda is one plus its child's. */
export function countConditions(node: Node): number {
  switch (node.t) {
    case 'bool': return node.items.reduce((sum, item) => sum + countConditions(item), 0);
    case 'not': return countConditions(node.item);
    case 'lambda': return 1 + countConditions(node.child);
    default: return 1;
  }
}

/**
 * Deterministic OData `$filter` text. Lambda variables are named by nesting depth. Dataverse rejects `not()` around its query functions, so a negation over a function
 * is pushed down (`negated`, De Morgan) and the function is sent as its native counterpart; a subtree without functions keeps its literal `not()`.
 */
export function serializeNode(node: Node, depth = 0, scope = '', negated = false): string {
  const prefix = scope === '' ? '' : `${scope}/`;
  const operand = (value: Operand): string => ('lit' in value ? value.lit : 'alias' in value ? value.alias : `${prefix}${value.column}`);
  const child = (item: Node, negate: boolean): string => {
    const pushed = negate && containsFunction(item);
    const text = serializeNode(item, depth, scope, pushed);
    return negate && !pushed ? `not(${text})` : item.t === 'bool' ? `(${text})` : text;
  };
  switch (node.t) {
    case 'cmp': return `${prefix}${node.field} ${node.op} ${operand(node.value)}`;
    case 'null': return `${prefix}${node.field} ${node.negate ? 'ne' : 'eq'} null`;
    case 'str': return `${node.fn}(${prefix}${node.field},${operand(node.value)})`;
    case 'fn': {
      const name = negated ? NEGATION_PAIRS[NEGATION_PAIRS.indexOf(node.name) ^ 1] : node.name;
      if (!name) throw queryError('FILTER_NEGATION_UNSUPPORTED', `${node.name} cannot be negated.`, ['where']);
      return `Microsoft.Dynamics.CRM.${name}(PropertyName='${node.field}'${node.args})`;
    }
    case 'not': return child(node.item, !negated);
    case 'bool': return node.items.map((item) => child(item, negated)).join(` ${negated === (node.op === 'or') ? 'and' : 'or'} `);
    case 'lambda': {
      const variable = `o${depth + 1}`;
      return `${prefix}${node.navigation}/${node.op}(${variable}:${serializeNode(node.child, depth + 1, variable)})`;
    }
  }
}
export function isSafeAliasName(name: string): boolean { return name.startsWith('@') && SAFE_IDENTIFIER.test(name.slice(1)) && name.length <= 64; }
