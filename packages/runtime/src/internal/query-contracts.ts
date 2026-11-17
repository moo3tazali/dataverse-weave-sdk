export type Fields<Entity, Keys extends readonly (keyof Entity)[]> = Pick<Entity, Keys[number]>;
export type KeysOfUnion<Value> = Value extends unknown ? keyof Value : never;
type IsUnion<Value, Whole = Value> = Value extends Whole ? ([Whole] extends [Value] ? false : true) : never;
type SelectedKeys<Keys extends readonly PropertyKey[]> = number extends Keys['length'] ? never : IsUnion<Keys[number]> extends true ? never : Keys[number];
export type RowMeta<Fields extends PropertyKey> = { readonly formatted?: Partial<Record<Fields, string>> };
export type Row<Entity, Id extends keyof Entity, Name extends keyof Entity, Selected extends keyof Entity> = Pick<Entity, Id | Name | Selected> & { readonly $meta: RowMeta<Selected | Name> };
export type Project<Entity, Id extends keyof Entity, Name extends keyof Entity, Keys extends readonly (keyof Entity)[]> = Pick<Entity, Id | Name | SelectedKeys<Keys>> & { readonly $meta: RowMeta<SelectedKeys<Keys> | Name> };
export type TableRow<Entity, Id extends keyof Entity> = Pick<Entity, Id> & { readonly $meta: RowMeta<never> };
export type ScalarKeys<Entity> = { [Key in keyof Entity]-?: Entity[Key] extends object ? never : Key }[keyof Entity];
export type SelectAll<Entity, Id extends keyof Entity, Name extends keyof Entity> = Pick<Entity, Id | Name | ScalarKeys<Entity>> & { readonly $meta: RowMeta<ScalarKeys<Entity>> };
export type ExpandedCollection<Item> = readonly Item[];
export type ExpandedValue<Cardinality extends 'one' | 'many', Item> = Cardinality extends 'many' ? ExpandedCollection<Item> : Item | null;
export type ValidExpandDepth<Depth extends 0 | 1 | 2 | 3 | 4 | 5> = Depth;
export type ConditionalQueryResult<Branch extends 'owned' | 'team', Owned, Team> = Branch extends 'owned' ? Owned : Team;
export type Alias<Label extends string, Entity> = string extends Label ? never : IsUnion<Label> extends true ? never : Label extends KeysOfUnion<Entity> | '$meta' | 'id' ? never : Label;
export type NestedExpansion<AliasName extends string, Cardinality extends 'one' | 'many', Item> = AliasName extends Alias<AliasName, Item>
  ? { readonly [Key in AliasName]: ExpandedValue<Cardinality, Item> }
  : { readonly __queryError: `Nested result alias conflicts with a result field: ${AliasName}` };
type HasDuplicateAlias<Names extends readonly string[], Seen = never> = Names extends readonly [infer Head extends string, ...infer Tail extends string[]] ? Head extends Seen ? true : HasDuplicateAlias<Tail, Seen | Head> : false;
export function safeAlias<Entity, const Label extends string>(label: Label & Alias<Label, Entity>): Label { return label; }
export function aliasesFor<Entity>() { return <const Names extends readonly string[]>(...names: Names & (HasDuplicateAlias<Names> extends true ? never : unknown)) => names; }
export type Query<Entity> = { readonly entity: Entity; readonly select: <Keys extends readonly (keyof Entity)[]>(...keys: Keys) => Pick<Entity, Keys[number]> };
export function createQueryProbe(entity: string, fields: readonly string[]): { readonly entity: string; readonly select: string } {
  return { entity, select: fields.join(',') };
}
