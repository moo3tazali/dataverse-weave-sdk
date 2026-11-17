import { DataverseError } from '../index.js';
import { queryError } from './errors.js';
import { validateExecutionOptions } from './execution.js';
import { transportOf } from './paging.js';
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

export async function* iterateGenerator<Item>(first: () => Promise<Page<Item>>, options: IterateOptions | undefined): AsyncGenerator<Item> {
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
        if (bounds.maxItems !== undefined) return;
        throw queryError('ITERATION_LIMIT_EXCEEDED', 'Iteration exceeded the default item ceiling; set maxItems to bound it explicitly.');
      }
      checkAborted();
      items += 1;
      yield item;
    }
    if (!page.hasNext) return;
    // An explicit item bound reached exactly at a page boundary must not fetch another page.
    if (bounds.maxItems !== undefined && items >= bounds.maxItems) return;
    if (pages >= pageLimit) {
      if (bounds.maxPages !== undefined) return;
      throw queryError('ITERATION_LIMIT_EXCEEDED', 'Iteration exceeded the default page ceiling; set maxPages to bound it explicitly.');
    }
    checkAborted();
    page = await page.next(bounds.execution);
    pages += 1;
  }
}
