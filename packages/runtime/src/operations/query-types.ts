/** Types of the approved composable collection subset; no Page or fictitious scalar fields. */
import type { DefaultShape, DescriptorOf, FilterBuilder, IsUnion, NameOf, OrderOptions, Predicate, RowOf, SelectionShape, Selector, SortKey } from '../read/types.js';
import type { ReadableKeys } from '../schema/types.js';
import type { OperationRead } from './types.js';

/** Opaque projected result plan returned by a generated operation query callback. */
export interface OperationProjection<Row> {
  /** Type-only projection correlation; never present on the runtime builder. */
  readonly '~operation-result': Row;
}
/** Scalar collections retain their exact element type and expose only bounded top. */
export interface OperationScalarQuery<Row> extends OperationProjection<Row> {
  /**
   * Limits the requested collection to 1–5,000 items without proving completeness.
   * @param count - Bounded positive integer.
   * @returns A query with the same element type.
   */
  top(count: number): OperationScalarQuery<Row>;
}
/** Entity collection query backed by the actual registered entity descriptor. */
export interface OperationEntityQuery<Schema, Entity, Shape extends object = DefaultShape<Entity>> extends OperationProjection<RowOf<Entity, Shape, {}>> {
  /**
   * Selects readable fields, retaining the real record identity and metadata.
   * @param fields - Literal keys or field descriptors belonging to this entity.
   * @returns A query with the inferred projection.
   */
  select<const Keys extends readonly Selector<ReadableKeys<Entity>>[]>(...fields: Keys): OperationEntityQuery<Schema, Entity, SelectionShape<Entity, Keys>>;
  /**
   * Applies a typed entity predicate.
   * @param build - Callback over the registered entity's filter builder.
   * @returns A query with the same projection.
   */
  where(build: (filter: FilterBuilder<Schema, Entity>) => Predicate<NameOf<Entity>>): OperationEntityQuery<Schema, Entity, Shape>;
  /**
   * Orders a readable sortable field.
   * @param field - Field key or descriptor of this entity.
   * @param options - Ascending or descending direction.
   * @returns A query with the same projection.
   */
  orderBy<Key extends SortKey<Entity>>(field: Selector<Key>, options?: OrderOptions): OperationEntityQuery<Schema, Entity, Shape>;
  /**
   * Requests 1–5,000 items without pagination certainty.
   * @param count - Bounded positive integer.
   * @returns A query with the same projection.
   */
  top(count: number): OperationEntityQuery<Schema, Entity, Shape>;
}
type Properties<Type> = Type extends { readonly properties: infer Fields } ? Fields : {};
type ScalarKeys<Type> = { [Key in keyof Properties<Type>]: Properties<Type>[Key] extends { readonly type: { readonly kind: 'enum' } | { readonly kind: 'primitive'; readonly primitive: Exclude<import('./types.js').OperationPrimitive, 'binary'> } } ? Key : never }[keyof Properties<Type>] & string;
type OrderedKeys<Type> = { [Key in keyof Properties<Type>]: Properties<Type>[Key] extends { readonly type: { readonly kind: 'primitive'; readonly primitive: 'string' | 'integer' | 'double' | 'bigint' | 'decimal' | 'instant' | 'dateOnly' } } ? Key : never }[keyof Properties<Type>] & string;
type StructuralProjection<Type, Keys extends readonly string[]> = number extends Keys['length'] ? Partial<Pick<OperationRead<Type>, Keys[number] & keyof OperationRead<Type>>>
  : true extends { [Index in keyof Keys]: IsUnion<Keys[Index]> }[number] ? Partial<Pick<OperationRead<Type>, Keys[number] & keyof OperationRead<Type>>> : Pick<OperationRead<Type>, Keys[number] & keyof OperationRead<Type>>;
/** Opaque predicate of one structural result type. */
export interface OperationPredicate<Type> {
  /** Type-only correlation with the actual CSDL structural facts. */
  readonly '~operation-predicate': (type: Type) => Type;
}
/** Scalar-property comparisons of a complex collection, using its own CSDL codecs. */
export interface OperationComplexFilter<Type> {
  /**
   * Compares a supported scalar property with its own decoded type.
   * @param field - Actual supported CSDL property key.
   * @param value - Operand matching that property codec and nullability.
   * @returns A predicate owned by this result query.
   */
  eq<Key extends ScalarKeys<Type>>(field: Key, value: NoInfer<OperationRead<Type>[Key & keyof OperationRead<Type>]>): OperationPredicate<Type>;
  /**
   * Compares a supported scalar property for inequality.
   * @param field - Actual supported CSDL property key.
   * @param value - Operand matching that property codec and nullability.
   * @returns A predicate owned by this result query.
   */
  ne<Key extends ScalarKeys<Type>>(field: Key, value: NoInfer<OperationRead<Type>[Key & keyof OperationRead<Type>]>): OperationPredicate<Type>;
  /**
   * Compares ordered scalar properties.
   * @param field - Actual supported CSDL property key.
   * @param value - Operand matching that property codec and nullability.
   * @returns A predicate owned by this result query.
   */
  gt<Key extends OrderedKeys<Type>>(field: Key, value: NoInfer<Exclude<OperationRead<Type>[Key & keyof OperationRead<Type>], null>>): OperationPredicate<Type>;
  /**
   * Compares ordered scalar properties inclusively.
   * @param field - Actual supported CSDL property key.
   * @param value - Operand matching that property codec and nullability.
   * @returns A predicate owned by this result query.
   */
  ge<Key extends OrderedKeys<Type>>(field: Key, value: NoInfer<Exclude<OperationRead<Type>[Key & keyof OperationRead<Type>], null>>): OperationPredicate<Type>;
  /**
   * Compares ordered scalar properties.
   * @param field - Actual supported CSDL property key.
   * @param value - Operand matching that property codec and nullability.
   * @returns A predicate owned by this result query.
   */
  lt<Key extends OrderedKeys<Type>>(field: Key, value: NoInfer<Exclude<OperationRead<Type>[Key & keyof OperationRead<Type>], null>>): OperationPredicate<Type>;
  /**
   * Compares ordered scalar properties inclusively.
   * @param field - Actual supported CSDL property key.
   * @param value - Operand matching that property codec and nullability.
   * @returns A predicate owned by this result query.
   */
  le<Key extends OrderedKeys<Type>>(field: Key, value: NoInfer<Exclude<OperationRead<Type>[Key & keyof OperationRead<Type>], null>>): OperationPredicate<Type>;
  /**
   * Combines predicates of this result query.
   * @param predicates - One or more predicates of this query.
   * @returns Their bounded boolean composition.
   */
  and(...predicates: readonly [OperationPredicate<Type>, ...OperationPredicate<Type>[]]): OperationPredicate<Type>;
  /**
   * Combines alternatives of this result query.
   * @param predicates - One or more predicates of this query.
   * @returns Their bounded boolean composition.
   */
  or(...predicates: readonly [OperationPredicate<Type>, ...OperationPredicate<Type>[]]): OperationPredicate<Type>;
  /**
   * Negates one predicate of this result query.
   * @param predicate - Predicate owned by this query.
   * @returns Its bounded negation.
   */
  not(predicate: OperationPredicate<Type>): OperationPredicate<Type>;
}
/** Complex collection query over actual CSDL properties; no invented entity identity or metadata. */
export interface OperationComplexQuery<Type, Row = OperationRead<Type>> extends OperationProjection<Row> {
  /**
   * Projects actual structural properties, including their declared nullable semantics.
   * @param fields - Generated CSDL property keys.
   * @returns A query with only those properties.
   */
  select<const Keys extends readonly (keyof Properties<Type> & string)[]>(...fields: Keys): OperationComplexQuery<Type, StructuralProjection<Type, Keys>>;
  /**
   * Filters supported scalar properties.
   * @param build - Callback returning a predicate of this query.
   * @returns A query with the same projection.
   */
  where(build: (filter: OperationComplexFilter<Type>) => OperationPredicate<Type>): OperationComplexQuery<Type, Row>;
  /**
   * Orders supported scalar properties.
   * @param field - CSDL scalar property key.
   * @param options - Sort direction.
   * @returns A query with the same projection.
   */
  orderBy<Key extends ScalarKeys<Type>>(field: Key, options?: OrderOptions): OperationComplexQuery<Type, Row>;
  /**
   * Requests 1–5,000 items without completeness evidence.
   * @param count - Bounded positive integer.
   * @returns A query with the same projection.
   */
  top(count: number): OperationComplexQuery<Type, Row>;
}
/** Approved query subset derived from the exact generated collection result and registered schema. */
export type OperationQueryOf<Descriptor, Schema> = Descriptor extends { readonly kind: 'function'; readonly composable: true; readonly result: { readonly type: { readonly kind: 'collection'; readonly of: infer Item } } }
  ? Item extends { readonly kind: 'entity'; readonly entity: { readonly logicalName: infer Name } } ? [DescriptorOf<Schema, Name>] extends [never] ? never : OperationEntityQuery<Schema, DescriptorOf<Schema, Name>>
    : Item extends { readonly kind: 'complex' } ? OperationComplexQuery<Item> : Item extends { readonly kind: 'primitive' | 'enum' } ? OperationScalarQuery<OperationRead<Item>> : never
  : never;
