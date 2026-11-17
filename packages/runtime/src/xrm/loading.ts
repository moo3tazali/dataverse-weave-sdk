/**
 * Progress indicator lifecycle. `run` balances concurrent helper calls per injected host: the indicator is shown by the first call and
 * closed only when the last one finishes. The coordinator is keyed by the host object (never a global singleton) and does not claim to
 * coordinate with native progress calls or another package copy. The original callback error always wins over a cleanup failure.
 */
import { call, part } from './host.js';
import { invalidArgument } from './errors.js';
import { isText } from './values.js';

const active = new WeakMap<object, number>();

export function createLoading(host: object): Readonly<Record<string, unknown>> {
  const utility = () => part(host, 'Utility');
  const show = (message: unknown): void => {
    if (!isText(message, 1_024)) throw invalidArgument('loading.show');
    call(utility(), 'showProgressIndicator', message);
  };
  const close = (): void => { call(utility(), 'closeProgressIndicator'); };
  return Object.freeze({
    show,
    close,
    async run(message: unknown, work: unknown): Promise<unknown> {
      if (typeof work !== 'function') throw invalidArgument('loading.run');
      const depth = active.get(host) ?? 0;
      if (depth === 0) show(message);
      else if (!isText(message, 1_024)) throw invalidArgument('loading.run');
      active.set(host, depth + 1);
      let result: unknown;
      let failure: { readonly error: unknown } | undefined;
      try { result = await (work as () => unknown)(); } catch (error) { failure = { error }; }
      const remaining = Math.max(0, (active.get(host) ?? 1) - 1);
      active.set(host, remaining);
      let cleanup: unknown;
      if (remaining === 0) try { close(); } catch (error) { cleanup = error; }
      if (failure) throw failure.error;
      if (cleanup !== undefined) throw cleanup;
      return result;
    },
  });
}
