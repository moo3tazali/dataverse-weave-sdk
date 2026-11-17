/**
 * Public Dataverse Search types (doc 36 §8.1 and §26). Type-level only: nothing here reaches a bundle.
 *
 * Scope typing is per element (`Scopes` is a const tuple) so cost grows with the number of scopes written,
 * never with the number of registered entities.
 */
import type { CountResult, Guid, UnscopedGuid } from '../index.js';
import type {
  EntityDescriptorIn, ExecutionOptions, FieldReference, NameOf, Selector, SelectedKey, ValueOf,
} from '../read/types.js';
import type { FieldsOf } from '../schema/types.js';

/** Generated fields Search can project: readable scalar and single-choice fields (lookups and multi-select choices are not promised). */
type SearchableKey<Descriptor> = {
  [Key in Extract<keyof FieldsOf<Descriptor>, string>]: FieldsOf<Descriptor>[Key] extends { readonly read: true; readonly kind: 'string' | 'memo' | 'boolean' | 'integer' | 'double' | 'bigint' | 'decimal' | 'money' | 'datetime' | 'choice' | 'guid' } ? Key : never;
}[Extract<keyof FieldsOf<Descriptor>, string>];
type Column<Descriptor> = Selector<SearchableKey<Descriptor>>;

/* ---------- filter builder ---------- */
export interface SearchPredicate<Scope extends string = string> {
  readonly kind: 'search-predicate';
  readonly '~search'?: Scope;
}
/** A field reference that is valid for every entity of a multi-entity query (top-level filters, facets and order). */
export interface SearchCommonField<Name extends string = string> {
  readonly kind: 'search-common-field';
  readonly name: Name;
}
type FilterValue<Field> =
  Field extends { readonly kind: 'string' | 'memo' } ? string
  : Field extends { readonly kind: 'boolean' } ? boolean
  : Field extends { readonly kind: 'integer' | 'double' } ? number
  : Field extends { readonly kind: 'bigint' } ? import('../index.js').Int64String
  : Field extends { readonly kind: 'decimal' | 'money' } ? import('../index.js').DecimalString
  : Field extends { readonly kind: 'datetime'; readonly behavior: infer Behavior } ? import('../schema/types.js').DateValue<Behavior>
  : Field extends { readonly kind: 'choice'; readonly domain: infer Domain } ? import('../schema/types.js').ChoiceKnown<Domain> | import('../index.js').ChoiceWrite<Domain extends { readonly id: infer Id extends string } ? Id : never>
  : never;
/** Keys whose kind Search filters support. Lookups, multi-select choices, GUIDs and files are not promised. */
type FilterableSearchKey<Descriptor> = {
  [Key in Extract<keyof FieldsOf<Descriptor>, string>]: FieldsOf<Descriptor>[Key] extends { readonly read: true; readonly kind: 'string' | 'memo' | 'boolean' | 'integer' | 'double' | 'bigint' | 'decimal' | 'money' | 'datetime' | 'choice' } ? Key : never;
}[Extract<keyof FieldsOf<Descriptor>, string>];
type OrderedSearchKey<Descriptor> = {
  [Key in Extract<keyof FieldsOf<Descriptor>, string>]: FieldsOf<Descriptor>[Key] extends { readonly read: true; readonly kind: 'integer' | 'double' | 'bigint' | 'decimal' | 'money' | 'datetime' } ? Key : never;
}[Extract<keyof FieldsOf<Descriptor>, string>];
type FilterOperand<Descriptor, Key> = Key extends keyof FieldsOf<Descriptor> ? FilterValue<FieldsOf<Descriptor>[Key]> : never;

/** Scope-bound Search filter: typed comparisons and boolean composition only, no OData string functions. */
export interface SearchEntityFilterBuilder<Descriptor> {
  eq<Key extends FilterableSearchKey<Descriptor>>(field: Selector<Key>, value: FilterOperand<Descriptor, Key>): SearchPredicate<NameOf<Descriptor>>;
  ne<Key extends FilterableSearchKey<Descriptor>>(field: Selector<Key>, value: FilterOperand<Descriptor, Key>): SearchPredicate<NameOf<Descriptor>>;
  gt<Key extends OrderedSearchKey<Descriptor>>(field: Selector<Key>, value: FilterOperand<Descriptor, Key>): SearchPredicate<NameOf<Descriptor>>;
  ge<Key extends OrderedSearchKey<Descriptor>>(field: Selector<Key>, value: FilterOperand<Descriptor, Key>): SearchPredicate<NameOf<Descriptor>>;
  lt<Key extends OrderedSearchKey<Descriptor>>(field: Selector<Key>, value: FilterOperand<Descriptor, Key>): SearchPredicate<NameOf<Descriptor>>;
  le<Key extends OrderedSearchKey<Descriptor>>(field: Selector<Key>, value: FilterOperand<Descriptor, Key>): SearchPredicate<NameOf<Descriptor>>;
  and(...predicates: readonly [SearchPredicate<NameOf<Descriptor>>, ...SearchPredicate<NameOf<Descriptor>>[]]): SearchPredicate<NameOf<Descriptor>>;
  or(...predicates: readonly [SearchPredicate<NameOf<Descriptor>>, ...SearchPredicate<NameOf<Descriptor>>[]]): SearchPredicate<NameOf<Descriptor>>;
  not(predicate: SearchPredicate<NameOf<Descriptor>>): SearchPredicate<NameOf<Descriptor>>;
}
/** Top-level filter: fields are named through `common(...)` and must exist, with one kind, in every selected entity. */
export interface SearchCommonFilterBuilder {
  common<Key extends string>(field: FieldReference<Key>): SearchCommonField<Key>;
  eq(field: SearchCommonField, value: string | number | boolean): SearchPredicate<'common'>;
  ne(field: SearchCommonField, value: string | number | boolean): SearchPredicate<'common'>;
  gt(field: SearchCommonField, value: string | number): SearchPredicate<'common'>;
  ge(field: SearchCommonField, value: string | number): SearchPredicate<'common'>;
  lt(field: SearchCommonField, value: string | number): SearchPredicate<'common'>;
  le(field: SearchCommonField, value: string | number): SearchPredicate<'common'>;
  and(...predicates: readonly [SearchPredicate<'common'>, ...SearchPredicate<'common'>[]]): SearchPredicate<'common'>;
  or(...predicates: readonly [SearchPredicate<'common'>, ...SearchPredicate<'common'>[]]): SearchPredicate<'common'>;
  not(predicate: SearchPredicate<'common'>): SearchPredicate<'common'>;
}

/* ---------- scopes ---------- */
export interface SearchScopeShape<Descriptor> {
  readonly entity: Descriptor;
  readonly selectColumns?: readonly Column<Descriptor>[];
  readonly searchColumns?: readonly Column<Descriptor>[];
  readonly filter?: (filter: SearchEntityFilterBuilder<Descriptor>) => SearchPredicate<NameOf<Descriptor>>;
}
/** Constraint for the inferred scope tuple: each element names a registered descriptor. */
export interface SearchScopeInput<Schema> {
  /** The registered entity descriptor this scope searches. */
  readonly entity: EntityDescriptorIn<Schema>;
  /** Columns projected into each hit's values; omitted means every searchable column. */
  readonly selectColumns?: readonly unknown[];
  /** Columns the free-text query matches against. */
  readonly searchColumns?: readonly unknown[];
  /** Row filter applied to this scope. */
  readonly filter?: unknown;
}
/** Re-checks one inferred scope against its own descriptor (selectable columns and filter keys). */
export type CheckedScope<Scope> = Scope extends { readonly entity: infer Descriptor } ? SearchScopeShape<Descriptor> : never;
export type CheckedScopes<Scopes extends readonly unknown[]> = { readonly [Index in keyof Scopes]: CheckedScope<Scopes[Index]> };

/** The SDK token for Search's platform `entityname` facet. It is not a generated entity field. */
export interface SearchEntityNameFacetToken { readonly kind: 'search-entityname-facet' }
export type SearchFacetOrder = 'count' | '-count' | 'value' | '-value';
/** A generated many-to-one relationship descriptor: the way to facet a lookup column. */
export interface SearchLookupFacetRelationship { readonly kind: 'many-to-one'; readonly referencingAttribute: string; readonly target: { readonly logicalName: string } }
type FacetField = FieldReference<string> | SearchEntityNameFacetToken | SearchLookupFacetRelationship;
/** Exactly one platform-valid shape: `{ count?, sort? }`, `{ values }`, or `{ interval, timeOffset? }`. */
export type SearchFacet =
  | { readonly field: FacetField; readonly count?: number; readonly sort?: SearchFacetOrder; readonly values?: never; readonly interval?: never; readonly timeOffset?: never }
  | { readonly field: FieldReference<string>; readonly values: readonly (number | string)[]; readonly count?: never; readonly sort?: never; readonly interval?: never; readonly timeOffset?: never }
  | { readonly field: FieldReference<string>; readonly interval: number | 'year' | 'quarter' | 'month' | 'week' | 'day' | 'hour' | 'minute'; readonly timeOffset?: string; readonly count?: never; readonly sort?: never; readonly values?: never };
export interface SearchOrder { readonly field: FieldReference<string>; readonly direction?: 'asc' | 'desc' }
export interface SearchQueryOptions {
  readonly queryType?: 'simple' | 'lucene';
  readonly bestEffortSearchEnabled?: boolean;
  readonly groupRanking?: boolean;
  readonly searchMode?: 'all' | 'any';
}

/* ---------- requests ---------- */
/** Fields shared by the typed and the any-entity query requests. */
interface QueryRequestBase {
  /** Free-text query string sent to the search service. */
  readonly text: string;
  /** Asks the service for the total matching count. */
  readonly count?: boolean;
  /** Facet definitions to compute over the matching documents. */
  readonly facets?: readonly SearchFacet[];
  /** Common-filter callback that narrows the matching documents. */
  readonly filter?: (filter: SearchCommonFilterBuilder) => SearchPredicate<'common'>;
  /** Query behavior options such as query type and search mode. */
  readonly options?: SearchQueryOptions;
  /** Sort order applied to the results. */
  readonly orderBy?: readonly SearchOrder[];
  /** Number of matching results to skip (paging offset). */
  readonly skip?: number;
  /** Maximum number of results to return in one page. */
  readonly top?: number;
}
/** Search request across the registered entities named by the scope tuple. */
export interface SearchQueryRequest<Scopes extends readonly unknown[]> extends QueryRequestBase {
  /** The scopes to search; each element names a registered descriptor and its columns. */
  readonly entities: Scopes & CheckedScopes<Scopes>;
}
/** Search request across all entities, without generated entity scopes. */
export interface SearchQueryRequestAnyEntity extends QueryRequestBase {
  /** Omitted: this request searches without generated entity scopes. */
  readonly entities?: undefined;
}
/** Fields shared by the suggest and autocomplete requests. */
interface SuggestBase {
  /** Partial text to suggest or complete. */
  readonly text: string;
  /** Common-filter callback that narrows the candidate documents. */
  readonly filter?: (filter: SearchCommonFilterBuilder) => SearchPredicate<'common'>;
  /** Allows fuzzy matching of the partial text. */
  readonly fuzzy?: boolean;
}
/** Suggest request across the registered entities named by the scope tuple. */
export interface SearchSuggestRequest<Scopes extends readonly unknown[]> extends SuggestBase {
  /** The scopes to suggest from; each element names a registered descriptor and its columns. */
  readonly entities: Scopes & CheckedScopes<Scopes>;
  /** Suggest behavior options. */
  readonly options?: { readonly advancedSuggestEnabled?: boolean };
  /** Sort order applied to the suggestions. */
  readonly orderBy?: readonly SearchOrder[];
  /** Maximum number of suggestions to return. */
  readonly top?: number;
}
/** Suggest request across all entities, without generated entity scopes. */
export interface SearchSuggestRequestAnyEntity extends SuggestBase {
  /** Omitted: this request suggests without generated entity scopes. */
  readonly entities?: undefined;
  /** Suggest behavior options. */
  readonly options?: { readonly advancedSuggestEnabled?: boolean };
  /** Sort order applied to the suggestions. */
  readonly orderBy?: readonly SearchOrder[];
  /** Maximum number of suggestions to return. */
  readonly top?: number;
}
/** Autocomplete request across the registered entities named by the scope tuple. */
export interface SearchAutocompleteRequest<Scopes extends readonly unknown[]> extends SuggestBase {
  /** The scopes to complete from; each element names a registered descriptor and its columns. */
  readonly entities: Scopes & CheckedScopes<Scopes>;
}
/** Autocomplete request across all entities, without generated entity scopes. */
export interface SearchAutocompleteRequestAnyEntity extends SuggestBase {
  /** Omitted: this request completes without generated entity scopes. */
  readonly entities?: undefined;
}

/* ---------- results ---------- */
type ScopeDescriptor<Scope> = Scope extends { readonly entity: infer Descriptor } ? Descriptor : never;
type ScopeColumns<Scope> = Scope extends { readonly selectColumns: infer Columns extends readonly unknown[] } ? SelectedKey<Columns[number]> : never;
/** Search returns whatever the index holds, so every projected value is optional (doc 36 §26). */
type ScopeValues<Scope> = [ScopeColumns<Scope>] extends [never]
  ? { readonly [Key in SearchableKey<ScopeDescriptor<Scope>>]?: ValueOf<ScopeDescriptor<Scope>, Key> }
  : { readonly [Key in ScopeColumns<Scope>]?: ValueOf<ScopeDescriptor<Scope>, Key> };
/** Fields every search hit carries, whether or not its entity is registered. */
interface HitCommon {
  /** Dataverse object type code of the hit's entity. */
  readonly objectTypeCode: number;
  /** Relevance score assigned by the search service. */
  readonly score?: number;
  /** Highlighted fragments per field, when the service returned them. */
  readonly highlights?: Readonly<Record<string, readonly string[]>>;
}
export type SearchHitOfScope<Scope> = HitCommon & {
  /** The entity logical name of this hit. */
  readonly entity: NameOf<ScopeDescriptor<Scope>>;
  /** The branded GUID of the hit's record. */
  readonly id: Guid<NameOf<ScopeDescriptor<Scope>>>;
  /** The projected field values of this hit. */
  readonly values: ScopeValues<Scope>;
};
/** Discriminated by `entity`: narrowing it narrows `id` and `values` to that scope. */
export type SearchHit<Scopes extends readonly unknown[]> = { [Index in keyof Scopes]: SearchHitOfScope<Scopes[Index]> }[number];
/** Omitted `entities`: results are not promised to belong to the generated registry. */
export interface DynamicSearchHit extends HitCommon {
  /** The entity logical name of this hit, as the service reported it. */
  readonly entity: string;
  /** The GUID of the hit's record, without an entity brand. */
  readonly id: UnscopedGuid;
  /** The field values of this hit, untyped. */
  readonly values: Readonly<Record<string, unknown>>;
}
export type SearchFacetResult =
  | { readonly type: 'value'; readonly value: unknown; readonly count: number; readonly optionalValue?: unknown }
  | { readonly type: 'range'; readonly from?: unknown; readonly to?: unknown; readonly count: number };
export interface SearchQueryContext {
  readonly originalQuery?: string;
  readonly alteredQuery?: string;
  readonly reasons?: readonly string[];
  readonly spellSuggestions?: readonly string[];
}
/** One page of search results, with facets and the means to fetch the next page. */
export interface SearchPage<Hit> {
  /** The hits on this page. */
  readonly items: readonly Hit[];
  /** True when another page can be fetched with next(). */
  readonly hasNext: boolean;
  /** The total count of matching documents. */
  readonly count: CountResult;
  /** Facet results keyed by facet field name. */
  readonly facets: Readonly<Record<string, readonly SearchFacetResult[]>>;
  /** Query rewriting details reported by the service, when present. */
  readonly queryContext?: SearchQueryContext;
  /** Fetches the following page, or undefined when there is none. */
  next(options?: ExecutionOptions): Promise<SearchPage<Hit> | undefined>;
}
export interface SuggestItem<Document> { readonly text: string; readonly document: Document }
/** Suggestions returned by a suggest request. */
export interface SuggestResult<Document> {
  /** The suggested items. */
  readonly items: readonly SuggestItem<Document>[];
  /** Query rewriting details reported by the service, when present. */
  readonly queryContext?: SearchQueryContext;
}
/** The single completion returned by an autocomplete request. */
export interface AutocompleteResult {
  /** The completed text, or null when the service found no completion. */
  readonly text: string | null;
  /** Query rewriting details reported by the service, when present. */
  readonly queryContext?: SearchQueryContext;
}
export interface SearchEntityStatus {
  readonly entityLogicalName: string;
  readonly objectTypeCode?: number;
  readonly primaryNameField?: string;
  readonly entityStatus?: string;
  readonly indexedFields?: Readonly<Record<string, unknown>>;
  readonly lastDataSyncTimestamp?: string;
  readonly lastPrincipalObjectAccessSyncTimestamp?: string;
}
/** One documented `manytomanyrelationshipsyncstatus` record: the synchronization state of a many-to-many relationship that Dataverse Search indexes. Each member is present only when the service returned it. */
export interface SearchManyToManySyncStatus {
  readonly relationshipName?: string;
  readonly relationshipMetadataId?: string;
  readonly searchEntity?: string;
  readonly relatedEntity?: string;
  readonly searchEntityIdAttribute?: string;
  readonly relatedEntityIdAttribute?: string;
  readonly intersectEntity?: string;
  readonly searchEntityObjectTypeCode?: number;
  readonly lastSyncedVersion?: string;
}
/** Provisioning and indexing status of the search service, as reported by the service. */
export interface SearchStatus {
  /** Provisioning state of the search service, as reported. */
  readonly provisionState?: string;
  /** Per-entity indexing status. */
  readonly entities?: readonly SearchEntityStatus[];
  /** Synchronization status of many-to-many relationships that are indexed. */
  readonly manyToManySyncStatus?: readonly SearchManyToManySyncStatus[];
  /** Lock-box status reported for the search service. */
  readonly lockBoxStatus?: string;
  /** Customer-managed key status reported for the search service. */
  readonly cmkStatus?: string;
}
/** Storage and document totals of the search index. */
export interface SearchStatistics {
  /** Index storage size in bytes. */
  readonly storageSizeInBytes: number;
  /** Index storage size in megabytes. */
  readonly storageSizeInMb: number;
  /** Number of documents in the index. */
  readonly documentCount: number;
}

type DocumentOfScope<Scope> = ScopeValues<Scope> & {
  /** The entity logical name this document belongs to. */
  readonly entity: NameOf<ScopeDescriptor<Scope>>;
};
/** A document from the search index, typed per scope. */
export type SearchDocument<Scopes extends readonly unknown[]> = { [Index in keyof Scopes]: DocumentOfScope<Scopes[Index]> }[number];
/** A document from the search index whose entity is not registered. */
export interface DynamicSearchDocument {
  /** The entity logical name, when the service returned it. */
  readonly entity?: string;
  /** The field values of the document, untyped. */
  readonly values: Readonly<Record<string, unknown>>;
}

/* ---------- scope-tuple overloads ----------
 * A scope's `filter` callback is context-sensitive, and TypeScript only fixes an inference variable from a sibling
 * property when that variable is a direct type parameter of the call. Each overload below therefore names one
 * descriptor type parameter and one column-list type parameter per scope (`entity` and `selectColumns` are inferred
 * before the callback is typed), which keeps both the per-entity filter keys and the literal column narrowing.
 * Requests with more scopes than the overloads, or a non-tuple scope array, use the generic signature. */
type ColumnsFor<Descriptor> = readonly Column<Descriptor>[] | undefined;
interface ScopeParam<Descriptor, Columns> {
  readonly entity: Descriptor;
  readonly selectColumns?: Columns;
  readonly searchColumns?: readonly Column<Descriptor>[];
  readonly filter?: (filter: SearchEntityFilterBuilder<Descriptor>) => SearchPredicate<NameOf<Descriptor>>;
}
interface ScopeResult<Descriptor, Columns> { readonly entity: Descriptor; readonly selectColumns: Columns }
type QueryRequestFields = Omit<SearchQueryRequestAnyEntity, 'entities'>;
type SuggestRequestFields = Omit<SearchSuggestRequestAnyEntity, 'entities'>;
type AutocompleteRequestFields = Omit<SearchAutocompleteRequestAnyEntity, 'entities'>;

/** The lazy `client.search` module: Dataverse Search `query`, `suggest`, `autocomplete`, `statistics` and `status` operations, each keeping the native Search request shape. */
export interface SearchModule<Schema> {
  /**
   * Runs a Dataverse Search `query` and resolves with one page of hits. A hit is typed from the scopes you name: `entity` narrows `id` and `values`. A request
   * without typed scopes resolves with `DynamicSearchHit`s, whose `values` are untyped and must be decoded before use. `hasNext` says whether `next` has a further page.
   */
  query<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>>(request: QueryRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>] }, options?: ExecutionOptions): Promise<SearchPage<SearchHit<readonly [ScopeResult<D1, C1>]>>>;
  query<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>>(request: QueryRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>] }, options?: ExecutionOptions): Promise<SearchPage<SearchHit<readonly [ScopeResult<D1, C1>, ScopeResult<D2, C2>]>>>;
  query<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>, D3 extends EntityDescriptorIn<Schema>, const C3 extends ColumnsFor<D3>>(request: QueryRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>, ScopeParam<D3, C3>] }, options?: ExecutionOptions): Promise<SearchPage<SearchHit<readonly [ScopeResult<D1, C1>, ScopeResult<D2, C2>, ScopeResult<D3, C3>]>>>;
  query<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>, D3 extends EntityDescriptorIn<Schema>, const C3 extends ColumnsFor<D3>, D4 extends EntityDescriptorIn<Schema>, const C4 extends ColumnsFor<D4>>(request: QueryRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>, ScopeParam<D3, C3>, ScopeParam<D4, C4>] }, options?: ExecutionOptions): Promise<SearchPage<SearchHit<readonly [ScopeResult<D1, C1>, ScopeResult<D2, C2>, ScopeResult<D3, C3>, ScopeResult<D4, C4>]>>>;
  query<const Scopes extends readonly SearchScopeInput<Schema>[]>(request: SearchQueryRequest<Scopes>, options?: ExecutionOptions): Promise<SearchPage<SearchHit<Scopes>>>;
  query(request: SearchQueryRequestAnyEntity, options?: ExecutionOptions): Promise<SearchPage<DynamicSearchHit>>;
  /**
   * Runs a Dataverse Search `suggest` and resolves with suggested terms. Each item's `text` is a suggested term and its `document` is the matching record, typed from the
   * scopes you name. Without typed scopes the documents are `DynamicSearchDocument`s with untyped values.
   */
  suggest<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>>(request: SuggestRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>] }, options?: ExecutionOptions): Promise<SuggestResult<SearchDocument<readonly [ScopeResult<D1, C1>]>>>;
  suggest<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>>(request: SuggestRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>] }, options?: ExecutionOptions): Promise<SuggestResult<SearchDocument<readonly [ScopeResult<D1, C1>, ScopeResult<D2, C2>]>>>;
  suggest<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>, D3 extends EntityDescriptorIn<Schema>, const C3 extends ColumnsFor<D3>>(request: SuggestRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>, ScopeParam<D3, C3>] }, options?: ExecutionOptions): Promise<SuggestResult<SearchDocument<readonly [ScopeResult<D1, C1>, ScopeResult<D2, C2>, ScopeResult<D3, C3>]>>>;
  suggest<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>, D3 extends EntityDescriptorIn<Schema>, const C3 extends ColumnsFor<D3>, D4 extends EntityDescriptorIn<Schema>, const C4 extends ColumnsFor<D4>>(request: SuggestRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>, ScopeParam<D3, C3>, ScopeParam<D4, C4>] }, options?: ExecutionOptions): Promise<SuggestResult<SearchDocument<readonly [ScopeResult<D1, C1>, ScopeResult<D2, C2>, ScopeResult<D3, C3>, ScopeResult<D4, C4>]>>>;
  suggest<const Scopes extends readonly SearchScopeInput<Schema>[]>(request: SearchSuggestRequest<Scopes>, options?: ExecutionOptions): Promise<SuggestResult<SearchDocument<Scopes>>>;
  suggest(request: SearchSuggestRequestAnyEntity, options?: ExecutionOptions): Promise<SuggestResult<DynamicSearchDocument>>;
  /**
   * Runs a Dataverse Search `autocomplete` and resolves with the completed text. `text` is `null` when the service returns no completion.
   */
  autocomplete<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>>(request: AutocompleteRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>] }, options?: ExecutionOptions): Promise<AutocompleteResult>;
  autocomplete<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>>(request: AutocompleteRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>] }, options?: ExecutionOptions): Promise<AutocompleteResult>;
  autocomplete<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>, D3 extends EntityDescriptorIn<Schema>, const C3 extends ColumnsFor<D3>>(request: AutocompleteRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>, ScopeParam<D3, C3>] }, options?: ExecutionOptions): Promise<AutocompleteResult>;
  autocomplete<D1 extends EntityDescriptorIn<Schema>, const C1 extends ColumnsFor<D1>, D2 extends EntityDescriptorIn<Schema>, const C2 extends ColumnsFor<D2>, D3 extends EntityDescriptorIn<Schema>, const C3 extends ColumnsFor<D3>, D4 extends EntityDescriptorIn<Schema>, const C4 extends ColumnsFor<D4>>(request: AutocompleteRequestFields & { readonly entities: readonly [ScopeParam<D1, C1>, ScopeParam<D2, C2>, ScopeParam<D3, C3>, ScopeParam<D4, C4>] }, options?: ExecutionOptions): Promise<AutocompleteResult>;
  autocomplete<const Scopes extends readonly SearchScopeInput<Schema>[]>(request: SearchAutocompleteRequest<Scopes>, options?: ExecutionOptions): Promise<AutocompleteResult>;
  autocomplete(request: SearchAutocompleteRequestAnyEntity, options?: ExecutionOptions): Promise<AutocompleteResult>;
  /** Reads the Dataverse Search status: the provisioning state, the indexed entities and the many-to-many synchronization state. Members the service omits are absent. */
  status(options?: ExecutionOptions): Promise<SearchStatus>;
  /** Reads the Dataverse Search index statistics: the storage size in bytes and megabytes and the document count. */
  statistics(options?: ExecutionOptions): Promise<SearchStatistics>;
}
