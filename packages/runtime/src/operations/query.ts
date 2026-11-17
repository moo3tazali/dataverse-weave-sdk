/** Private query plans for generated composable collection Functions. */
import { compileQuery, joinQuery, type RowCodec } from '../read/compile.js';
import { asDescriptor, registryOf as readRegistryOf } from '../read/descriptor.js';
import { isDataverseError } from '../index.js';
import { queryError } from '../read/errors.js';
import { QueryBuilderImpl } from '../read/plan.js';
import type { OperationDescriptor, OperationType } from './types.js';
import { resultFactsOf } from '../internal/operation-result-facts.js';

type Collection = Extract<OperationType, { kind: 'collection' }>;
export interface ResultQuery { readonly query: string; readonly type: Collection; readonly codec?: RowCodec }
const invalid = (): never => { throw queryError('OPERATION_QUERY_INVALID', 'The query is not supported by this operation result.', ['options', 'query'], 'operation'); };
interface State { readonly selected?: readonly string[]; readonly filter?: string; readonly order: readonly string[]; readonly top?: number }
interface Condition { readonly text: string; readonly count: number; readonly depth: number }
const ordered = new Set(['string', 'integer', 'double', 'bigint', 'decimal', 'instant', 'dateOnly']);

/** Each returned builder and predicate is privately owned by this one invocation. */
export function composeResult(descriptor: OperationDescriptor, entities: Readonly<Record<string, unknown>>, callback: unknown, literal: (type: OperationType, value: unknown) => string): ResultQuery {
  const facts = resultFactsOf(descriptor);
  if (typeof callback !== 'function' || facts === undefined || facts.result !== descriptor.result?.type || facts.result.kind !== 'collection') return invalid();
  const collection = facts.result;
  const item = collection.of;
  const entity = item.kind === 'entity' && item.entity !== undefined ? entities[item.entity.logicalName] : undefined;
  if (item.kind === 'entity' && (entity === undefined || entity !== facts.entity)) return invalid();
  if (item.kind !== 'entity' && facts.entity !== undefined) return invalid();
  const plans = new WeakMap<object, State | QueryBuilderImpl>();
  const conditions = new WeakMap<object, Condition>();
  let created = 0;
  const condition = (text: string, count = 1, depth = 1): object => {
    if (++created > 1_000 || count > 500 || depth > 20) return invalid();
    const token = Object.freeze({}); conditions.set(token, { text, count, depth }); return token;
  };
  const readCondition = (token: unknown): Condition => {
    const value = typeof token === 'object' && token !== null ? conditions.get(token) : undefined;
    return value ?? invalid();
  };
  const property = (key: unknown, scalar = false): string => {
    if (item.kind !== 'complex' || typeof key !== 'string' || !Object.hasOwn(item.properties, key)) return invalid();
    const type = item.properties[key]!.type;
    if (scalar && !(type.kind === 'enum' || (type.kind === 'primitive' && type.primitive !== 'binary'))) return invalid();
    return key;
  };
  const compare = (op: string, key: unknown, value: unknown): object => {
    const name = property(key, true);
    const spec = (item as Extract<OperationType, { kind: 'complex' }>).properties[name]!;
    if (op !== 'eq' && op !== 'ne' && !(spec.type.kind === 'primitive' && ordered.has(spec.type.primitive))) return invalid();
    if (value === null && (spec.nullable !== true || (op !== 'eq' && op !== 'ne'))) return invalid();
    return condition(`${name} ${op} ${value === null ? 'null' : literal(spec.type, value)}`);
  };
  const combine = (op: string, tokens: readonly unknown[]): object => {
    if (tokens.length === 0 || tokens.length > 500) return invalid();
    const parts = tokens.map(readCondition);
    return condition(`(${parts.map(part => part.text).join(` ${op} `)})`, parts.reduce((n, part) => n + part.count, 0), 1 + Math.max(...parts.map(part => part.depth)));
  };
  const filter = Object.freeze({
    eq: (key: unknown, value: unknown) => compare('eq', key, value), ne: (key: unknown, value: unknown) => compare('ne', key, value),
    gt: (key: unknown, value: unknown) => compare('gt', key, value), ge: (key: unknown, value: unknown) => compare('ge', key, value),
    lt: (key: unknown, value: unknown) => compare('lt', key, value), le: (key: unknown, value: unknown) => compare('le', key, value),
    and: (...tokens: readonly unknown[]) => combine('and', tokens), or: (...tokens: readonly unknown[]) => combine('or', tokens),
    not: (token: unknown) => { const part = readCondition(token); return condition(`not (${part.text})`, part.count, part.depth + 1); },
  });
  const make = (state: State | QueryBuilderImpl): object => {
    const native = state instanceof QueryBuilderImpl;
    const structured = item.kind === 'complex' || native;
    const token = Object.freeze({
      ...(structured ? {
        select: (...keys: readonly unknown[]) => {
          if (native) return make(state.select(...keys));
          if (keys.length === 0 || keys.length > 1_000) return invalid();
          return make({ ...state, selected: [...new Set(keys.map(key => property(key)))] });
        },
        where: (build: unknown) => {
          if (native) return make(state.where(build));
          if (typeof build !== 'function') return invalid();
          return make({ ...state, filter: readCondition(build(filter)).text });
        },
        orderBy: (key: unknown, options?: unknown) => {
          if (native) return make(state.orderBy(key, options));
          const name = property(key, true);
          if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options) || Reflect.ownKeys(options).some(k => k !== 'direction'))) return invalid();
          const direction = (options as { direction?: unknown } | undefined)?.direction;
          if (direction !== undefined && direction !== 'asc' && direction !== 'desc') return invalid();
          if (state.order.length >= 16 || state.order.some(term => term.split(' ')[0] === name)) return invalid();
          return make({ ...state, order: [...state.order, `${name} ${direction ?? 'asc'}`] });
        },
      } : {}),
      top: (count: unknown) => {
        if (native) return make(state.top(count));
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 5_000) return invalid();
        return make({ ...state, top: count });
      },
    });
    plans.set(token, state); return token;
  };
  const root = entity === undefined ? make({ order: [] }) : make(QueryBuilderImpl.root(asDescriptor(entity), readRegistryOf(entities)));
  let returned: unknown;
  try { returned = callback(root); } catch (error) { if (isDataverseError(error)) throw error; return invalid(); }
  const state = typeof returned === 'object' && returned !== null ? plans.get(returned) : undefined;
  if (state === undefined) return invalid();
  if (state instanceof QueryBuilderImpl) {
    const compiled = compileQuery(state.build(), false);
    return { query: compiled.query, type: collection, codec: compiled.codec };
  }
  const pairs: [string, string][] = [];
  if (state.selected !== undefined) pairs.push(['$select', state.selected.join(',')]);
  if (state.filter !== undefined) pairs.push(['$filter', state.filter]);
  if (state.order.length > 0) pairs.push(['$orderby', state.order.join(',')]);
  if (state.top !== undefined) pairs.push(['$top', String(state.top)]);
  const type: Collection = item.kind === 'complex' && state.selected !== undefined ? { ...collection, of: { ...item, properties: Object.fromEntries(state.selected.map(key => [key, item.properties[key]!])) } } : collection;
  return { query: joinQuery(pairs), type };
}
