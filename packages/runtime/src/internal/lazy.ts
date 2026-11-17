import { DataverseError, type ErrorFeature } from '../index.js';

/**
 * Lazy engines are loaded with `import()`. Under the CommonJS build that returns `{ default: module.exports }` without named
 * bindings, while the ESM build returns the module namespace itself. This resolves both to the engine's exports.
 */
export function engineExports<Exports extends object>(loaded: Exports): Exports {
  const candidate = (loaded as { readonly default?: unknown }).default;
  return (typeof candidate === 'object' && candidate !== null ? candidate : loaded) as Exports;
}

/** Loads an optional engine. A failed load is reported before anything is sent. */
export async function loadEngine<Exports extends object>(load: () => Promise<Exports>, feature?: ErrorFeature): Promise<Exports> {
  try { return engineExports(await load()); }
  catch { throw new DataverseError('An optional module could not be loaded.', { kind: 'configuration', ...(feature ? { feature } : {}), code: 'MODULE_LOAD_FAILED', outcome: 'not-submitted' }); }
}
