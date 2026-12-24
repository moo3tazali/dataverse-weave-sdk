/**
 * `createXrmContext`: binds the host object, the Fetch adapter and the trusted browser origin. Each is either passed explicitly or discovered when the factory
 * is invoked, never at import time. Importing this module has no ambient effects. The organization URL comes from the host's documented global context once,
 * and must equal the trusted origin; the data client is the ordinary client over a same-origin session transport that refuses to send while the host client
 * is offline.
 */
import { createDataverseClient } from '../client.js';
import { createFetchTransport } from '../transport.js';
import { organizationOrigin } from '../protocol/url.js';
import { isDataverseError } from '../base.js';
import { engineExports } from '../internal/lazy.js';
import type { HttpRequest, HttpTransport } from '../transport.js';
import type { BinaryHttpRequest } from '../files/types.js';
import type { CoreXrmContext, XrmContext, XrmContextOptions } from './types.js';
import type { Capability } from '../capability.js';
import { createCoreClient, type ClientConnectionOptions, type ClientEngine } from '../client-core.js';
import { call, isObject } from './host.js';
import { xrmError, invalidArgument } from './errors.js';
import { createForm } from './form.js';
import { createGrid, gridControl } from './grid.js';
import { commandContext } from './command.js';
import { editableGridRow } from './editable.js';
import { createExecution } from './execution.js';
import { createLoading } from './loading.js';
import { createEnvironment, createOrganization, createUser, hostOffline } from './info.js';
import { globalContext } from './current-user.js';
import { createNavigation } from './navigation.js';
import { createApp } from './app.js';
import { createUtility } from './utility.js';
import { createDevice } from './device.js';
import { createEncoding } from './encoding.js';
import { tablesOf } from './modules.js';
import { createCopilot } from './copilot.js';
import { registered } from './descriptor.js';

type Rec = Readonly<Record<string, unknown>>;
/** The entity descriptors a context was created with, by context: lets optional seams (`createMobileOffline`) check registration without a new context member. */
export const registries = new WeakMap<object, Rec>();

const g = globalThis as unknown as { Xrm?: unknown; parent?: { Xrm?: unknown }; fetch?: unknown; location?: { origin?: unknown } };

/** globalThis.Xrm, else the immediate parent's Xrm; a throwing (cross-origin) accessor counts as not found. A non-object result is rejected by the caller. */
function discoverHost(): unknown {
  try {
    if (isObject(g.Xrm)) return g.Xrm;
    const frame = g.parent;
    if (frame && frame !== (g as unknown)) return frame.Xrm;
  } catch { /* not found */ }
  return undefined;
}

/** The global fetch, bound to the global as receiver. */
function defaultFetch(): typeof fetch {
  const f = g.fetch;
  if (typeof f !== 'function') throw invalidArgument('createXrmContext');
  return (f as typeof fetch).bind(globalThis) as typeof fetch;
}

/** The running frame's origin; a throwing or missing value is rejected by `trustedOrigin`. */
function discoverOrigin(): unknown {
  let origin: unknown;
  try { origin = g.location?.origin; } catch { /* rejected below */ }
  return origin;
}

function trustedOrigin(host: unknown, origin: unknown): string {
  let trusted: string;
  let reported: string;
  try {
    trusted = organizationOrigin(origin as string);
    const url = call<unknown>(globalContext(host), 'getClientUrl');
    reported = organizationOrigin(typeof url === 'string' ? url : '');
  } catch (error) {
    if (isDataverseError(error) && error.details.feature === 'xrm') throw error;
    throw xrmError('HOST_ORIGIN_MISMATCH', 'createXrmContext');
  }
  if (trusted !== reported) throw xrmError('HOST_ORIGIN_MISMATCH', 'createXrmContext');
  return reported;
}

/**
 * The session transport over the injected Fetch, for text requests and for File/Image transfers (the byte adapter loads on first transfer, as in the root client).
 * Offline is checked before any request is formed, so nothing is submitted.
 */
function sessionTransport(host: unknown, fetchImpl: typeof fetch): HttpTransport {
  const base = createFetchTransport('same-origin', fetchImpl);
  const online = () => { if (hostOffline(host)) throw xrmError('HOST_OFFLINE', 'client'); };
  return Object.freeze({
    capabilities: base.capabilities,
    send(request: HttpRequest) {
      online();
      return base.send(request);
    },
    binary: Object.freeze({
      async send(request: BinaryHttpRequest) {
        online();
        return engineExports(await import('../files/fetch-binary.js')).createFetchBinary('same-origin', fetchImpl).send(request);
      },
    }),
  });
}

/**
 * Creates the XRM context for one form script, ribbon command or web resource: the typed facade over an explicitly injected host.
 *
 * Each of the three inputs is optional. An explicit `xrm`, `fetch` or `origin` (a property that is present and not `undefined`) is used as given and never
 * replaced by a discovered value; an invalid explicit value fails. Otherwise, at the moment this function is called, the host is `globalThis.Xrm` or the
 * immediate parent frame's `Xrm` (a cross-origin parent is treated as not found), `fetch` is `globalThis.fetch`, and `origin` is `globalThis.location.origin`.
 * Discovery never follows further parents and never reads `top`, `opener`, `Xrm.Page` or `Xrm.Internal`. Importing this module or calling this function
 * registers no event and makes no request. A discovered host must pass the same checks as an injected one. The organization URL is read once from the
 * host's documented global context (`getGlobalContext().getClientUrl()`) and must equal the origin; a discovered origin that differs from the host's
 * organization is rejected, never used as the trusted origin. `context.client` is the ordinary data
 * client over a same-origin session transport using the injected `fetch`; it asks the host whether the client is offline before it forms any request
 * and then fails with `HOST_OFFLINE` and outcome `not-submitted`. Later host capability checks happen per call: a missing conditional member is
 * `HOST_CAPABILITY_UNAVAILABLE`, not a raw `TypeError`.
 *
 * The context is frozen and has exactly these members: `client`, `native` (the injected host itself), `form`, `grid`, `commandContext`, `editableGridRow`,
 * `execution`, `navigation`, `loading`, `user`, `organization`, `environment`, `app`, `utility`, `device`, `encoding` and `copilot`.
 *
 * @example
 * ```ts
 * // In a model-driven form script: the host, fetch and origin are discovered when the factory is called.
 * const context = createXrmContext({ schema, capabilities: [bulkOperations] });
 * ```
 *
 * @typeParam Schema - The generated schema type; its registered entity descriptors are the ones forms, grids and navigation accept.
 * @param options - `schema`, and optionally the host object `xrm`, `fetch` and the trusted `origin` (an HTTPS organization origin). Each omitted input is
 * discovered as described above. Any other data client option (retry, API version, capabilities and so on) is passed on to the client. The URL,
 * authentication and transport cannot be overridden.
 * @returns The frozen context.
 * @throws DataverseError `XRM_ARGUMENT_INVALID` when `options` is not an object, an explicit `xrm` is not an object, an explicit `fetch` is not a function, or
 * `fetch` is omitted and no global `fetch` function exists.
 * @throws DataverseError `HOST_CAPABILITY_UNAVAILABLE` when `xrm` is omitted and neither the global nor the immediate parent frame exposes an `Xrm` object,
 * and when the host has no `Utility.getGlobalContext` or no `getClientUrl`.
 * @throws DataverseError `HOST_ORIGIN_MISMATCH` when the origin (explicit, or the running frame's own) is not a valid organization origin, or differs from
 * the host's client URL.
 * @throws DataverseError `HOST_OPERATION_FAILED` when the host's global context call throws.
 */
export function createXrmContext<Schema, const Caps extends readonly Capability[] = []>(options: XrmContextOptions<Schema, Caps>): XrmContext<Schema, Caps> {
  return assemble(options, createDataverseClient) as XrmContext<Schema, Caps>;
}

/**
 * {@link createXrmContext} with a core client: `context.client` has reads, writes, `raw` and only the listed engines. Every other member, check and error is the same.
 * Use it in a single-file form script, where a bundler can then leave the other engines out.
 *
 * @example
 * ```ts
 * const context = createCoreXrmContext({ schema, engines: [searchEngine] });
 * ```
 * @param options - The options of `createXrmContext` plus `engines`, a list of engine constants from `dataverse-weave`. Omit `engines` for reads and writes only.
 * @returns The frozen context.
 * @throws DataverseError The errors of `createXrmContext`, and `CONFIG_INVALID` for an unknown or repeated engine.
 */
export function createCoreXrmContext<Schema, const Engines extends readonly ClientEngine[] = [], const Caps extends readonly Capability[] = []>(options: XrmContextOptions<Schema, Caps> & { readonly engines?: Engines }): CoreXrmContext<Schema, Engines, Caps> {
  return assemble(options, createCoreClient) as unknown as CoreXrmContext<Schema, Engines, Caps>;
}

/** Resolves the host, the Fetch and the origin, and binds the façade to the client that `createClient` makes. The client factory is a parameter, so the core context does not reach the complete client. */
function assemble(options: XrmContextOptions<unknown, readonly Capability[]>, createClient: (options: ClientConnectionOptions & { readonly schema: unknown }) => unknown): object {
  if (!isObject(options)) throw invalidArgument('createXrmContext');
  const { xrm: explicitHost, fetch: explicitFetch, origin: explicitOrigin, schema, ...clientOptions } = options as XrmContextOptions<unknown, readonly Capability[]> & Rec;
  const host = explicitHost !== undefined ? explicitHost : discoverHost();
  if (!isObject(host)) throw xrmError(explicitHost !== undefined ? 'XRM_ARGUMENT_INVALID' : 'HOST_CAPABILITY_UNAVAILABLE', 'createXrmContext');
  if (explicitFetch !== undefined && typeof explicitFetch !== 'function') throw invalidArgument('createXrmContext');
  const fetchImpl: typeof fetch = explicitFetch !== undefined ? explicitFetch as typeof fetch : defaultFetch();
  const url = trustedOrigin(host, explicitOrigin !== undefined ? explicitOrigin : discoverOrigin());
  const client = createClient({ ...clientOptions, url, auth: { kind: 'session' }, transport: sessionTransport(host, fetchImpl as typeof fetch), schema });
  const entities = tablesOf(schema);
  /* The façade modules validate every input and host result at runtime; the public XrmContext type is their contract. This is the single boundary assertion. */
  const context: Record<string, unknown> = {
    client,
    native: host,
    form: (executionContext: unknown, descriptor: unknown) => createForm(executionContext, descriptor, entities),
    grid(context: unknown, descriptor?: unknown) {
      const control = gridControl(context);
      if (descriptor === undefined) return createGrid(control);
      return createGrid(control, registered(entities, descriptor, 'grid'));
    },
    navigation: createNavigation(host, entities),
    loading: createLoading(host),
    user: createUser(host),
    organization: createOrganization(host),
    environment: createEnvironment(host),
    app: createApp(host, entities),
    utility: createUtility(host, entities),
    device: createDevice(host),
    encoding: createEncoding(host),
    copilot: createCopilot(host),
    execution: (executionContext: unknown) => createExecution(executionContext),
    commandContext: (primaryControl: unknown, selectedItemIds?: unknown) => commandContext(primaryControl, selectedItemIds),
    editableGridRow: (executionContext: unknown, descriptor?: unknown) => editableGridRow(executionContext, descriptor),
  };
  const frozen = Object.freeze(context);
  registries.set(frozen, entities);
  return frozen;
}
