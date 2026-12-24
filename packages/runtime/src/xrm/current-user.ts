/** Read the current user without constructing a data client or a full XRM context. */
import { call, part, read } from './host.js';
import { invalidResult } from './errors.js';
import { asGuid, guidOf } from './values.js';
import type { Guid } from '../base.js';

/** A host exposing the documented global context. */
export interface XrmGlobalHost {
  /** The host's `Xrm.Utility`; only the global context is used. */
  readonly Utility: { getGlobalContext(): unknown };
}

/** The documented host capabilities required to read the current user. */
export interface XrmUserHost extends XrmGlobalHost {
  /** The host's `Xrm.Utility`; only the user id of the global context is used. */
  readonly Utility: {
    getGlobalContext(): { readonly userSettings: { readonly userId: string } };
  };
}

/**
 * Reads and normalizes the id of the signed-in user. The host is read on every call.
 *
 * @param host - The host object, normally `Xrm`. Only `Utility` is used.
 * @returns The id as a `systemuser` guid.
 * @throws `DataverseError` when the host does not provide a valid id, as in the full context.
 */
export function currentUserId(host: XrmUserHost): Guid<'systemuser'> {
  return readCurrentUserId(host);
}

export const globalContext = (host: unknown): unknown => call(part(host, 'Utility'), 'getGlobalContext');

/** Shared implementation for the full context and the independent function. */
export function readCurrentUserId(host: unknown): Guid<'systemuser'> {
  const id = guidOf(read(part(globalContext(host), 'userSettings'), 'userId', 'user.userId'));
  if (id === undefined) throw invalidResult('user.id');
  return asGuid<'systemuser'>(id);
}
