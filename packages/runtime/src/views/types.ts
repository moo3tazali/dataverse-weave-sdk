/**
 * Public view types (doc 36 §8.3, §26). V1 lists, gets and executes existing system (savedquery) and user (userquery)
 * definitions. Generated static view descriptors are not part of P3: doc 41 defers view selection to a future decision,
 * so every execution needs a caller decoder and there is no generated-descriptor drift check.
 */
import type { Guid } from '../index.js';
import type { EntityDescriptorIn, ExecutionOptions, Page } from '../read/types.js';

/**
 * One result row exactly as the service sent it. Numbers are exact source text, and a predefined view may omit a
 * null-valued property that ordinary OData returns as null: the decoder decides how an absent field is interpreted.
 */
export type ViewRow = Readonly<Record<string, unknown>>;

interface ViewDefinitionBase {
  readonly name: string;
  /** The entity logical name the view returns (`returnedtypecode`). */
  readonly entity: string;
  readonly queryType: number;
  readonly active: boolean;
  readonly description?: string;
  /** Present on `get` only: list rows stay small. */
  readonly fetchXml?: string;
  readonly layoutXml?: string;
}
export interface SystemViewDefinition extends ViewDefinitionBase { readonly kind: 'system'; readonly id: Guid<'savedquery'>; readonly isDefault?: boolean }
export interface UserViewDefinition extends ViewDefinitionBase { readonly kind: 'user'; readonly id: Guid<'userquery'> }

export interface SystemViewListOptions<Schema> extends ExecutionOptions { readonly entity: EntityDescriptorIn<Schema> }
export interface UserViewListOptions<Schema> extends ExecutionOptions { readonly entity?: EntityDescriptorIn<Schema> }
/** `decode` is mandatory: a view's projection is runtime data, never typed as if it existed at generation time. */
export interface ViewExecuteOptions<Schema, Decoded> extends ExecutionOptions {
  readonly decode: (row: ViewRow) => Decoded;
  /** Names the entity so execution needs no definition lookup; otherwise the definition is fetched first. */
  readonly entity?: EntityDescriptorIn<Schema>;
}

/** Access to the system (savedquery) views of an entity. */
export interface SystemViews<Schema> {
  /** Lists the system views matching the options. */
  list(options: SystemViewListOptions<Schema>): Promise<Page<SystemViewDefinition>>;
  /** Reads one system view by its GUID, or null when it does not exist. */
  get(id: Guid<'savedquery'>, options?: ExecutionOptions): Promise<SystemViewDefinition | null>;
  /** Executes a system view and returns its decoded rows. */
  execute<Decoded>(view: Guid<'savedquery'> | SystemViewDefinition, options: ViewExecuteOptions<Schema, Decoded>): Promise<Page<Decoded>>;
}
/** Access to the personal (userquery) views of an entity. */
export interface UserViews<Schema> {
  /** Lists the personal views matching the options. */
  list(options?: UserViewListOptions<Schema>): Promise<Page<UserViewDefinition>>;
  /** Reads one personal view by its GUID, or null when it does not exist. */
  get(id: Guid<'userquery'>, options?: ExecutionOptions): Promise<UserViewDefinition | null>;
  /** Executes a personal view and returns its decoded rows. */
  execute<Decoded>(view: Guid<'userquery'> | UserViewDefinition, options: ViewExecuteOptions<Schema, Decoded>): Promise<Page<Decoded>>;
}
/**
 * The saved-query views module of a client, exposed as `client.views`: system views (organization-wide `savedquery` records) and user views (personal `userquery` records), each with its own list, get and execute operations.
 */
export interface ViewsModule<Schema> {
  /** Organization-wide system views (`savedquery` records), listed, fetched and executed by their GUID. */
  readonly system: SystemViews<Schema>;
  /** Personal user views (`userquery` records), listed, fetched and executed by their GUID. */
  readonly user: UserViews<Schema>;
}
