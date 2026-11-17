/**
 * Optional client capabilities. A capability is a branded value passed as `createDataverseClient({ capabilities })`; the client calls its
 * `entityMethods` once per entity handle and attaches the returned methods to that handle. Root code carries no capability runtime: each capability
 * lives in its own subpath, and only its type (`EntityBulkWrites` for `bulk`) is referenced here, at no byte cost.
 */
import type { EntityBulkWrites } from './bulk/types.js';

/** A capability named `Name`. Only values a subpath creates (such as `bulkOperations` from `dataverse-weave/batch`) satisfy it; a plain object does not. */
export interface Capability<Name extends string = string> {
  /**
   * Type-only brand (no runtime property): only values created by a subpath carry it. A string key, not a module-scoped symbol type, so the ESM
   * (`.d.ts`) and CommonJS (`.d.cts`) declaration graphs describe the same type and a capability from either graph is accepted by the other.
   */
  readonly __capability: Name;
  /** The capability name, for example `bulk`. */
  readonly name: Name;
  /** The methods this capability adds to the handle of one table, given the client's internal context and that table's generated descriptor. */
  readonly entityMethods: (context: object, registered: unknown) => object;
}

/** The names of the capabilities in a `capabilities` tuple. */
export type CapabilityName<Caps> = Caps extends readonly (infer Item)[] ? (Item extends Capability<infer Name> ? Name : never) : never;

/**
 * Entity-handle members that the installed capabilities add for one table. The `bulk` members keep their exact types. When the capability names are only
 * known to be `string` (a widened `readonly Capability[]`), no capability is proven installed, so no capability member is typed.
 */
export type CapabilityMethods<Caps, Schema, Descriptor> = string extends CapabilityName<Caps> ? {} : 'bulk' extends CapabilityName<Caps> ? EntityBulkWrites<Descriptor, Schema> : {};
