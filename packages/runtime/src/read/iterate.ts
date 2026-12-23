import { DataverseError } from '../index.js';
import type { ReadContext } from '../internal/read-context.js';
import { runPlan } from './entity.js';
import { queryError } from './errors.js';
import { validateExecutionOptions } from './execution.js';
import type { RelatedOwner } from './mapping.js';
import { transportOf } from './paging.js';
import type { ChildPlan } from './plan.js';
import type { ExecutionOptions, IterateOptions, Page } from './types.js';

// Loaded lazily by paging.ts on the first pull of an iteration, so the loop and its option rules stay off the root startup path.
const DEFAULT_MAX_PAGES = 1_000;
const DEFAULT_MAX_ITEMS = 1_000_000;

interface Bounds { readonly signal?: AbortSignal | undefined; readonly maxPages?: number | undefined; readonly maxItems?: number | undefined; readonly execution: ExecutionOptions }
const ITERATE_KEYS = new Set(['signal', 'maxPages', 'maxItems', 'timeoutMs', 'maxResponseBytes', 'retry']);

function validateIterateOptions(options: IterateOptions | undefined): Bounds {
  if (options === undefined) return { execution: {} };
  if (typeof options !== 'object' || options === null || Array.isArray(options) || Reflect.ownKeys(options).some((key) => typeof key !== 'string' || !ITERATE_KEYS.has(key))) throw queryError('ITERATE_OPTIONS_INVALID', 'iterate accepts { signal, maxPages, maxItems, timeoutMs, maxResponseBytes, retry } only.');
  for (const name of ['maxPages', 'maxItems'] as const) {
    const value = options[name];
    if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)) throw queryError('ITERATE_OPTIONS_INVALID', `${name} must be a positive integer.`);
  }
  // The transport options follow the shared rules, so an invalid value fails here before any request is made.
  return { signal: options.signal, maxPages: options.maxPages, maxItems: options.maxItems, execution: validateExecutionOptions(transportOf(options)) };
}

/** `whole` is for a caller that must not mistake a prefix for the set: an explicit bound that cuts the read short throws, as the default ceilings do. */
export async function* iterateGenerator<Item>(first: () => Promise<Page<Item>>, options: IterateOptions | undefined, whole = false): AsyncGenerator<Item> {
  const bounds = validateIterateOptions(options);
  const signal = bounds.signal;
  const pageLimit = bounds.maxPages ?? DEFAULT_MAX_PAGES;
  const itemLimit = bounds.maxItems ?? DEFAULT_MAX_ITEMS;
  const checkAborted = (): void => { if (signal?.aborted) throw new DataverseError('Iteration was cancelled.', { kind: 'cancelled', code: 'REQUEST_ABORTED', outcome: 'not-submitted' }); };
  checkAborted();
  let page: Page<Item> | undefined = await first();
  let pages = 1;
  let items = 0;
  while (page) {
    for (const item of page.items) {
      if (items >= itemLimit) {
        if (bounds.maxItems !== undefined && !whole) return;
        throw queryError('ITERATION_LIMIT_EXCEEDED', whole ? 'The related collection has more rows than maxItems allows.' : 'Iteration exceeded the default item ceiling; set maxItems to bound it explicitly.');
      }
      checkAborted();
      items += 1;
      yield item;
    }
    if (!page.hasNext) return;
    // An explicit item bound reached exactly at a page boundary must not fetch another page.
    if (!whole && bounds.maxItems !== undefined && items >= bounds.maxItems) return;
    if (pages >= pageLimit) {
      if (bounds.maxPages !== undefined && !whole) return;
      throw queryError('ITERATION_LIMIT_EXCEEDED', whole ? 'The related collection has more pages than maxPages allows.' : 'Iteration exceeded the default page ceiling; set maxPages to bound it explicitly.');
    }
    checkAborted();
    page = await page.next(bounds.execution);
    pages += 1;
  }
}

/**
 * `readAll` of an expanded collection. The inline rows and their link never prove a complete set, so the expansion's own plan runs again as a query of `<parent>/<navigation>` and is read to its last page.
 * A row that moves between pages while they are read is kept once, in its first position with its latest value.
 */
export async function readRelated(context: ReadContext, plan: ChildPlan, owner: RelatedOwner, formatted: boolean, options: IterateOptions | undefined): Promise<readonly unknown[]> {
  const first = (): Promise<Page<unknown>> => runPlan(context, { ...plan, count: false, aliases: new Map() }, { ...transportOf(options), formatted }, `${owner.set}(${owner.id})/${owner.navigation}`);
  const rows = new Map<unknown, unknown>();
  for await (const row of iterateGenerator(first, options, true)) rows.set((row as { readonly id: unknown }).id, row);
  return Object.freeze([...rows.values()]);
}
