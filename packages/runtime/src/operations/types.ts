import type { OperationProjection, OperationQueryOf } from './query-types.js';
/**
 * Public operation types (planning/36 section 9.1): the descriptor ABI that generated operations and hand-authored runtime descriptors share, and the
 * inference of `client.operations.<name>(...)` from a descriptor. Type-level only: importing these adds nothing to a bundle.
 *
 * A descriptor is the minimal runtime projection of one CSDL Action, Function or Custom API: kind, name, optional binding entity, ordered parameter types,
 * and the result type. It carries no retry classification: CSDL cannot prove replay safety, so generated descriptors are never retried (only a
 * hand-authored Function may declare `retry: 'safe-read'`).
 */
import type { AnyEntityRef, DateOnlyString, DecimalString, EntityHeader, EntityRef, InstantString, Int64String, UnscopedGuid } from '../index.js';

/**
 * The scalar kinds an operation parameter or result can have, and the JavaScript value each uses: `string` and `boolean` as themselves; `integer` (a safe integer)
 * and `double` (finite) as `number`; `bigint` as `Int64String` and `decimal` as `DecimalString` (exact text, JavaScript numbers are rejected); `guid` as a GUID string;
 * `instant` as an `InstantString` (an offset is required); `dateOnly` as a `DateOnlyString`; `binary` as base64 text (at most 8,388,608 characters, and not allowed
 * in a Function parameter).
 */
export type OperationPrimitive = 'string' | 'boolean' | 'integer' | 'double' | 'bigint' | 'decimal' | 'guid' | 'instant' | 'dateOnly' | 'binary';

/** One value shape. `entity` with a header is a typed entity reference; without one it is any entity registered in the client's schema. */
export type OperationType =
  | {
      /** `primitive`: a scalar value; `primitive` says which (see `OperationPrimitive`). */
      readonly kind: 'primitive';
      /** Which scalar this is. */
      readonly primitive: OperationPrimitive;
      /**
       * `integer` only: the Edm integer type the server holds, which fixes the accepted range (`Byte` 0 to 255, `SByte` -128 to 127, `Int16`, `Int32`); a value outside it is rejected before sending and a response
       * outside it is a mapping error. Absent means any safe integer (hand-authored descriptors).
       */
      readonly edm?: 'Byte' | 'SByte' | 'Int16' | 'Int32';
    }
  | {
      /** `entity`: a reference to a record, written and read as an `EntityRef`, never as a row. */
      readonly kind: 'entity';
      /** Header of the one entity the reference must target; omitted means any entity registered in the client's schema. */
      readonly entity?: EntityHeader<string>;
    }
  | {
      /** `enum`: a Dataverse enum, written and read by its member name. */
      readonly kind: 'enum';
      /** Qualified CSDL name of the enum type. */
      readonly type: string;
      /** Member name to numeric value. Callers use the name, and the SDK rejects a name that is not listed. */
      readonly members: { readonly [Member: string]: number };
    }
  | {
      /** `complex`: an object with declared properties; a property the type does not declare is rejected (`OPERATION_INPUT_UNKNOWN`). */
      readonly kind: 'complex';
      /** Qualified CSDL name of the complex type. */
      readonly type: string;
      /** The declared properties by name; a property marked `nullable` may be left out or `null`. */
      readonly properties: { readonly [Property: string]: OperationProperty };
    }
  | {
      /** `collection`: an array of `of` (at most 10,000 items); a collection of collections is not supported. */
      readonly kind: 'collection';
      /** The element type. */
      readonly of: OperationType;
      /** `true` when an item may be `null` (the CSDL `Nullable` facet of a collection-valued property or result, which applies to the items); otherwise every item must be present. */
      readonly itemsNullable?: true;
    };
/** One property of a complex type: its value type and whether it may be null or left out. */
export interface OperationProperty {
  /** Value type of the property. */
  readonly type: OperationType;
  /**
   * `true` when the property may be `null` or omitted; an omitted property is returned as `null`. Without it the property is required.
   */
  readonly nullable?: true;
}
/** One parameter of an operation: its value type and whether the caller must supply it. */
export interface OperationParameter {
  /** Value type of the parameter. */
  readonly type: OperationType;
  /**
   * `true` when the caller must supply the parameter: a missing one is `OPERATION_INPUT_REQUIRED`. A Function parameter is required unless the metadata marks it optional (`Core.OptionalParameter`);
   * an Action parameter is required when it is non-nullable and not marked optional. Whether `null` is an acceptable value is a separate fact: see `nullable`.
   */
  readonly required?: true;
  /**
   * Whether `null` is a valid value (CSDL `Nullable`, default true). Absent means: a required parameter cannot be `null`, any other may be (hand-authored descriptors). A `null` that is not
   * valid is `OPERATION_INPUT_INVALID`.
   */
  readonly nullable?: boolean;
}
/** The declared result of an operation: its value type and whether the server may return nothing. */
export interface OperationResultShape {
  /**
   * Value type of the result. Primitive, enum and collection results arrive wrapped in a `value` envelope, which the SDK unwraps.
   */
  readonly type: OperationType;
  /**
   * `true` when the server may return `null` or no content, so the call resolves to `null`; otherwise an empty response is a `mapping` error (`MAPPING_RESULT_MISSING`).
   */
  readonly nullable?: true;
}

/**
 * The runtime projection of one CSDL Action, Function or Custom API, shared by generated operations and hand-authored descriptors. It is validated on every call
 * (`OPERATION_DESCRIPTOR_INVALID`, `outcome: 'not-submitted'`; bounds include 128 parameters and 6 levels of type nesting). An action is sent as POST and never retried or replayed; a function is sent
 * as GET and never retried unless a hand-authored descriptor sets `retry: 'safe-read'`.
 * @example
 * ```ts
 * const PingFunction = {
 *   kind: 'function',
 *   name: 'new_Ping',
 *   parameters: {},
 *   result: { type: { kind: 'primitive', primitive: 'string' } },
 *   retry: 'safe-read', // only for a hand-written Function you know merely reads
 * } as const satisfies OperationDescriptor;
 * ```
 */
export interface OperationDescriptor {
  /**
   * `action` changes data and is sent as POST; `function` is read-style and is sent as GET. A Custom API follows the kind it was defined with.
   */
  readonly kind: 'action' | 'function';
  /** Unqualified operation name (a Custom API unique name included); it must be a plain identifier. */
  readonly name: string;
  /**
   * CSDL namespace; required to address a bound operation (`OPERATION_DESCRIPTOR_INVALID` otherwise). An unbound operation is addressed by `name` alone.
   */
  readonly namespace?: string;
  /**
   * The entity the operation is bound to; absent for an unbound operation. With `collection: true` it is bound to the entity SET (a `Collection(T)` binding parameter): it takes no record and
   * is addressed as `<entity set>/<namespace>.<name>`. Otherwise it is bound to one record and takes it as `target`.
   */
  readonly binding?: OperationBinding;
  /** `true` for a composable Function (CSDL `IsComposable`). Generated collection Functions compose through operation-scoped companion facts and a typed query in the options position; the ABI flag alone cannot authorize a dynamic descriptor query. Only a Function can be composable. */
  readonly composable?: true;
  /** In CSDL order; the binding parameter is excluded. */
  readonly parameters: { readonly [Parameter: string]: OperationParameter };
  /**
   * Declared result. Absent for an action that returns nothing, which then resolves to `void`; a Function must declare one.
   */
  readonly result?: OperationResultShape;
  /** Hand-authored Functions only: allow the bounded safe-read retry profile. Never honored for an action. */
  readonly retry?: 'safe-read';
}
/** The entity an operation is bound to, and whether the binding is to the whole entity set. */
export type OperationBinding = EntityHeader<string> & { readonly collection?: true };
/** Alias of `OperationDescriptor` for generic constraints that accept any descriptor. */
export type AnyOperationDescriptor = OperationDescriptor;

/* ---------- value inference ---------- */
type PrimitiveRead<Primitive> =
  Primitive extends 'string' ? string : Primitive extends 'boolean' ? boolean : Primitive extends 'integer' | 'double' ? number
  : Primitive extends 'bigint' ? Int64String : Primitive extends 'decimal' ? DecimalString : Primitive extends 'guid' ? UnscopedGuid
  : Primitive extends 'instant' ? InstantString : Primitive extends 'dateOnly' ? DateOnlyString : Primitive extends 'binary' ? string : never;
/** A guid of any entity brand (`Guid<Entity>` is invariant in its entity, so no single instantiation covers every brand). */
type AnyBrandedGuid = string & { readonly __guidEntity: string };
type PrimitiveWrite<Primitive> = Primitive extends 'guid' ? UnscopedGuid | AnyBrandedGuid : PrimitiveRead<Primitive>;
type EntityValue<Type> = Type extends { readonly entity: { readonly logicalName: infer Entity extends string } } ? EntityRef<Entity> : EntityRef<string>;
/** A supplied entity: the typed reference when the parameter names its entity, any reference when it does not. */
type EntityWriteValue<Type> = Type extends { readonly entity: { readonly logicalName: infer Entity extends string } } ? EntityRef<Entity> : AnyEntityRef;

type PropertyRead<Property> = Property extends { readonly type: infer Type; readonly nullable: true } ? OperationRead<Type> | null : Property extends { readonly type: infer Type } ? OperationRead<Type> : never;
type PropertyWrite<Property> = Property extends { readonly type: infer Type } ? OperationWrite<Type> : never;
type NullableKeys<Properties> = { [Key in keyof Properties]-?: Properties[Key] extends { readonly nullable: true } ? Key : never }[keyof Properties];

/** The value a call returns for one operation type. */
export type OperationRead<Type> =
  Type extends { readonly kind: 'primitive'; readonly primitive: infer Primitive } ? PrimitiveRead<Primitive>
  : Type extends { readonly kind: 'entity' } ? EntityValue<Type>
  : Type extends { readonly kind: 'enum'; readonly members: infer Members } ? Extract<keyof Members, string>
  : Type extends { readonly kind: 'complex'; readonly properties: infer Properties } ? { readonly [Key in keyof Properties]: PropertyRead<Properties[Key]> }
  : Type extends { readonly kind: 'collection'; readonly of: infer Item } ? readonly (OperationRead<Item> | (Type extends { readonly itemsNullable: true } ? null : never))[]
  : never;
/** The value a caller supplies for one operation type. */
export type OperationWrite<Type> =
  Type extends { readonly kind: 'primitive'; readonly primitive: infer Primitive } ? PrimitiveWrite<Primitive>
  : Type extends { readonly kind: 'entity' } ? EntityWriteValue<Type>
  : Type extends { readonly kind: 'enum'; readonly members: infer Members } ? Extract<keyof Members, string>
  : Type extends { readonly kind: 'complex'; readonly properties: infer Properties } ?
    { readonly [Key in Exclude<keyof Properties, NullableKeys<Properties>>]: PropertyWrite<Properties[Key]> } & { readonly [Key in NullableKeys<Properties>]?: PropertyWrite<Properties[Key]> | null }
  : Type extends { readonly kind: 'collection'; readonly of: infer Item } ? readonly (OperationWrite<Item> | (Type extends { readonly itemsNullable: true } ? null : never))[]
  : never;

type RequiredParameterKeys<Parameters> = { [Key in keyof Parameters]-?: Parameters[Key] extends { readonly required: true } ? Key : never }[keyof Parameters];
type OptionalParameterKeys<Parameters> = Exclude<keyof Parameters, RequiredParameterKeys<Parameters>>;
/** The value a parameter takes: its type, and `null` when `null` is valid (a required parameter only when marked `nullable: true`, any other unless marked `nullable: false`). */
type ParameterValue<Parameter, Required extends boolean> = (Parameter extends { readonly type: infer Type } ? OperationWrite<Type> : never)
  | (Required extends true ? (Parameter extends { readonly nullable: true } ? null : never) : (Parameter extends { readonly nullable: false } ? never : null));
/** Required parameters are required keys; every other parameter is an optional key. Whether `null` is accepted is a separate fact of each parameter (`nullable`). */
export type OperationInput<Parameters> = {
  readonly [Key in RequiredParameterKeys<Parameters>]: ParameterValue<Parameters[Key], true>;
} & {
  readonly [Key in OptionalParameterKeys<Parameters>]?: ParameterValue<Parameters[Key], false>;
};
type Flat<Value> = { [Key in keyof Value]: Value[Key] } & {};

/** What a call resolves to: the decoded result, `null` for a nullable result the server left empty, or `void` for an action with no result. */
export type OperationResultOf<Descriptor> =
  Descriptor extends { readonly result: infer Result }
    ? Result extends { readonly type: infer Type; readonly nullable: true } ? OperationRead<Type> | null : Result extends { readonly type: infer Type } ? OperationRead<Type> : void
    : void;

type HasParameters<Descriptor> = Descriptor extends { readonly parameters: infer Parameters } ? ([keyof Parameters] extends [never] ? false : true) : false;
/**
 * Options of an operation call: `signal`, `timeoutMs` and `maxResponseBytes`. There is no `formatted` option. Actions are never retried or replayed; a Function is
 * retried only when its hand-authored descriptor declares `retry: 'safe-read'`, in which case the call also accepts `retry`.
 */
export interface OperationCallOptions {
  /**
   * Aborts the call. Before the request leaves it is `cancelled` and `not-submitted`; after it left, an action's outcome is `unknown` (it may have run).
   */
  readonly signal?: AbortSignal;
  /**
   * Time limit in milliseconds, an integer from 1 to 600,000; defaults to the client's timeout (30,000 ms unless configured).
   */
  readonly timeoutMs?: number;
  /** Largest response body accepted, in bytes (1 to 64 MiB); defaults to the client's limit (16 MiB unless configured). */
  readonly maxResponseBytes?: number;
}
type CallOptionsOf<Descriptor> = Descriptor extends { readonly kind: 'function'; readonly retry: 'safe-read' } ? OperationCallOptions & { readonly retry?: 'safe-read' | 'never' } : OperationCallOptions;
type CallRest<Descriptor> = HasParameters<Descriptor> extends true
  ? [input: Flat<OperationInput<Descriptor extends { readonly parameters: infer Parameters } ? Parameters : {}>>, options?: CallOptionsOf<Descriptor>]
  : [options?: CallOptionsOf<Descriptor>];
/** The entity a call takes as `target`: only a record-bound operation has one (a collection-bound operation takes no record). */
type BindingEntity<Descriptor> = Descriptor extends { readonly binding: { readonly collection: true } } ? never : Descriptor extends { readonly binding: { readonly logicalName: infer Entity extends string } } ? Entity : never;

/** One generated method: bound operations take the correlated target record first; unbound operations with no parameters take only options. */
type UncomposedOperationMethod<Descriptor> = [BindingEntity<Descriptor>] extends [never]
  ? (...args: CallRest<Descriptor>) => Promise<OperationResultOf<Descriptor>>
  : (target: EntityRef<BindingEntity<Descriptor>>, ...args: CallRest<Descriptor>) => Promise<OperationResultOf<Descriptor>>;

type ComposedOptions<Descriptor, Schema, Row> = CallOptionsOf<Descriptor> & { readonly query: (query: OperationQueryOf<Descriptor, Schema>) => OperationProjection<Row> };
type ComposedRest<Descriptor, Schema, Row> = HasParameters<Descriptor> extends true
  ? [input: Flat<OperationInput<Descriptor extends { readonly parameters: infer Parameters } ? Parameters : {}>>, options: ComposedOptions<Descriptor, Schema, Row>]
  : [options: ComposedOptions<Descriptor, Schema, Row>];
type ProjectedResult<Descriptor, Row> = readonly (Row | (Descriptor extends { readonly result: { readonly type: { readonly itemsNullable: true } } } ? null : never))[]
  | (Descriptor extends { readonly result: { readonly nullable: true } } ? null : never);
type ComposedMethod<Descriptor, Schema> = [BindingEntity<Descriptor>] extends [never]
  ? <Row>(...args: ComposedRest<Descriptor, Schema, Row>) => Promise<ProjectedResult<Descriptor, Row>>
  : <Row>(target: EntityRef<BindingEntity<Descriptor>>, ...args: ComposedRest<Descriptor, Schema, Row>) => Promise<ProjectedResult<Descriptor, Row>>;
/** Generated methods preserve uncomposed calls and add the approved collection query in the options position. */
export type OperationMethod<Descriptor, Schema = unknown> = [OperationQueryOf<Descriptor, Schema>] extends [never] ? UncomposedOperationMethod<Descriptor>
  : ComposedMethod<Descriptor, Schema> & UncomposedOperationMethod<Descriptor>;

/** The operations table of a schema: the operations member type, or an empty object when absent. */
export type OperationsOf<Schema> = Schema extends { readonly operations: infer Operations } ? Operations : {};
/** `client.operations`: one method per generated operation of the schema. Empty (and `client.operations.x` a type error) when the schema has none. */
export type OperationsModule<Schema> = { readonly [Name in keyof OperationsOf<Schema>]: OperationMethod<OperationsOf<Schema>[Name], Schema> };

/* ---------- advanced adapter (dataverse-weave/operations) ---------- */
/** Options of the advanced adapter: the call options of the descriptor, plus the bound record exactly when the descriptor is bound. */
export type OperationExecuteOptions<Descriptor = OperationDescriptor> = CallOptionsOf<Descriptor> & (
  [BindingEntity<Descriptor>] extends [never]
    ? {
      /** An unbound operation takes no record; supplying one is rejected (`OPERATION_TARGET_UNEXPECTED`). */
      readonly boundTo?: AnyEntityRef;
    }
    : {
      /** The record the bound operation runs against, as `ref(Entity, id)`; its entity must equal the descriptor's binding. */
      readonly boundTo: EntityRef<BindingEntity<Descriptor>>;
    }
);
/**
 * A hand-described operation for `executeRaw`, for an operation that is not in your metadata. Nothing is inferred or checked against a schema except that a bound
 * record's entity is registered. It is never retried.
 */
export interface OperationRawRequest {
  /** `action` is sent as POST with a JSON body; `function` is sent as GET with parameter aliases. */
  readonly kind: 'action' | 'function';
  /** Unqualified operation name (a Custom API unique name included). */
  readonly name: string;
  /** CSDL namespace; defaults to `Microsoft.Dynamics.CRM` for a bound operation. An unbound function is addressed by its bare name and is refused with a namespace (Microsoft: unbound functions must not use the full name). */
  readonly namespace?: string;
  /**
   * The record a bound operation runs against, as `ref(Entity, id)`; its entity must be registered in the client's schema (`OPERATION_ENTITY_UNKNOWN`).
   */
  readonly boundTo?: AnyEntityRef;
  /**
   * Plain JSON values by parameter name: strings stay strings, entity references are `{ entity, id }`, `undefined` entries are skipped. At most 128 parameters, nesting depth 8 and 10,000 items per array; numbers must be finite.
   */
  readonly parameters?: { readonly [Parameter: string]: unknown };
}
/** Exact-parsed response head and body handed to a raw decoder. Numbers in `body` are lossless tokens, as in `client.raw`. */
export interface OperationRawResponse {
  /** HTTP status of the success response. */
  readonly status: number;
  /** Response headers as the transport delivered them. */
  readonly headers: Readonly<Record<string, string>>;
  /** Exact-parsed JSON body (lossless number tokens); `undefined` when the response had no content. */
  readonly body: unknown;
}
/** Options of `executeRaw`: the call options plus the decoder that turns the response into your result. */
export interface OperationRawOptions<Decoded> extends OperationCallOptions {
  /**
   * Maps the exact-parsed response to your result; only its return value is returned. A thrown `DataverseError` propagates unchanged; any other throw becomes a `mapping` error
   * `OPERATION_DECODE_FAILED` with `outcome: 'succeeded'`, because the operation already ran.
   */
  readonly decode: (response: OperationRawResponse) => Decoded;
}
type ExecuteInput<Descriptor> = Flat<OperationInput<Descriptor extends { readonly parameters: infer Parameters } ? Parameters : {}>>;
type ExecuteArguments<Descriptor> = HasParameters<Descriptor> extends true
  ? ([BindingEntity<Descriptor>] extends [never]
    ? [input: ExecuteInput<Descriptor>, options?: OperationExecuteOptions<Descriptor>]
    : [input: ExecuteInput<Descriptor>, options: OperationExecuteOptions<Descriptor>])
  : ([BindingEntity<Descriptor>] extends [never]
    ? [input?: undefined, options?: OperationExecuteOptions<Descriptor>]
    : [input: undefined, options: OperationExecuteOptions<Descriptor>]);
/**
 * The advanced operations adapter returned by `createOperations(client)` from `dataverse-weave/operations`: it runs an operation from a descriptor you hold, or a raw one you
 * describe. Calls carry `feature: 'operation'` on their errors. Invalid input or descriptors are rejected before sending (`not-submitted`); a server rejection is `failed`; a lost response is
 * `unknown` (an action may have run, so check its effects before calling it again); a success that cannot be mapped to the declared result is a `mapping` error with `outcome: 'succeeded'`.
 */
export interface OperationsAdapter {
  /**
   * Runs the operation a descriptor describes, with typed input and result. The input object is required when the descriptor declares parameters, even if all are optional.
   * @param descriptor - A generated or hand-authored descriptor, validated on every call (`OPERATION_DESCRIPTOR_INVALID`).
   * @param args - `input` (parameter values by name; `undefined` for an operation without parameters) followed by `options`; a bound descriptor requires `options.boundTo`.
   * @returns The decoded result: `null` for a nullable result the server left empty, `void` for an action with no result.
   * @throws `DataverseError` with feature `operation`: `OPERATION_INPUT_INVALID`, `OPERATION_INPUT_REQUIRED`, `OPERATION_INPUT_UNKNOWN`, `OPERATION_INPUT_UNEXPECTED`, `OPERATION_TARGET_UNEXPECTED`, `OPERATION_OPTION_INVALID` or `OPERATION_RETRY_UNSUPPORTED` before sending; a `MAPPING_*` code (`outcome: 'succeeded'`) when the result does not match the declared shape.
   */
  execute<const Descriptor extends OperationDescriptor>(descriptor: Descriptor, ...args: ExecuteArguments<Descriptor>): Promise<OperationResultOf<Descriptor>>;
  /**
   * Runs an operation that is not in your metadata: you name it, pass plain parameter values and decode the response yourself. It is never retried. The default namespace of a bound operation
   * is `Microsoft.Dynamics.CRM`.
   * @param request - Kind, name, optional namespace, bound record and parameters (`OPERATION_REQUEST_INVALID` for a malformed request).
   * @param options - The `decode` function plus `signal`, `timeoutMs` and `maxResponseBytes`.
   * @returns Only what `decode` returns.
   * @throws `DataverseError` with feature `operation`: `OPERATION_REQUEST_INVALID`, `OPERATION_INPUT_INVALID` or `OPERATION_OPTION_INVALID` before sending; `OPERATION_DECODE_FAILED` (`outcome: 'succeeded'`) when your decoder throws.
   */
  executeRaw<Decoded>(request: OperationRawRequest, options: OperationRawOptions<Decoded>): Promise<Decoded>;
}
