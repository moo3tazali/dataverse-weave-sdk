import { DataverseError } from '../base.js';
import type { Capability } from '../capability.js';
import { engineExports } from '../internal/lazy.js';
import type { WriteContext } from '../internal/read-context.js';
import { configurationError } from '../internal/request.js';
import { createKeyAddress } from '../write/alternate-key.js';
import { createRecordHandle } from '../write/record.js';
import { asDescriptor, registryOf } from './descriptor.js';
import { transportOf } from './execution.js';
import { iteratePages } from './paging.js';
import { aggregate, count, get, list, query } from './run.js';

type Handle = Readonly<Record<string, (...args: never[]) => unknown>>;

type Engine = typeof import('../write/engine.js');
/** The write engine is its own chunk: applications that only read never load it. A failed load happens before anything is sent. */
async function engine(): Promise<Engine> {
  try { return engineExports(await import('../write/engine.js')); }
  catch { throw new DataverseError('The write module could not be loaded.', { kind: 'configuration', feature: 'odata', code: 'MODULE_LOAD_FAILED', outcome: 'not-submitted' }); }
}

export function createEntityHandle(context: WriteContext, registered: unknown, capabilities: readonly Capability[]): unknown {
  const descriptor = asDescriptor(registered);
  const write = (name: 'create' | 'update' | 'remove' | 'upsert') => async (...args: unknown[]) => (await engine())[name](context, descriptor, ...(args as [never, never, never]));
  const registry = registryOf(context.entities);
  const handle: Handle = {
    list: (options?: unknown) => list(context, descriptor, registry, options),
    query: (input: unknown, execution?: unknown) => query(context, descriptor, registry, input, execution),
    aggregate: (build: unknown, execution?: unknown) => aggregate(context, descriptor, build, execution),
    get: (address: unknown, second?: unknown, third?: unknown) => get(context, descriptor, registry, address, second, third),
    iterate: (input: unknown, options?: unknown) => iteratePages(() => query(context, descriptor, registry, input, transportOf(options)), options as never),
    count: (where?: unknown, execution?: unknown) => count(context, descriptor, registry, where, execution),
    create: write('create'),
    update: write('update'),
    delete: write('remove'),
    upsert: write('upsert'),
    byKey: (first: unknown, second?: unknown) => createKeyAddress(descriptor, first, second),
    record: (id: unknown) => createRecordHandle(context, descriptor, id),
  };
  // Installed capabilities add their methods; a capability sees only this table's context and descriptor. A method may never replace a
  // member of the handle or a method of another capability: such a configuration is rejected, never resolved by override.
  // The handle grows as each capability installs, so `key in handle` also rejects a method that repeats one from an earlier capability.
  for (const capability of capabilities) {
    const methods = capability.entityMethods(context, registered) as Record<string, unknown>;
    for (const key in methods) {
      if (key in handle) throw configurationError('CONFIG_INVALID');
      (handle as Record<string, unknown>)[key] = methods[key];
    }
  }
  return Object.freeze(handle);
}
