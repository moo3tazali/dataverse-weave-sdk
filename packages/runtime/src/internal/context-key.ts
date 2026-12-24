import type { WriteContext } from './read-context.js';

/** Package-private key under which a client exposes its transfer context to the optional engines (dual ESM/CJS safe: a registered symbol). */
export const CLIENT_CONTEXT: unique symbol = Symbol.for('dataverse-weave.client-context') as never;

/** The client context each record, column and relationship handle was created from. It is kept here, not in `write/record.ts`, because the engines that `record.ts` loads read it: an engine that imports its own loader makes a bundler split the output. */
const handleContexts: WeakMap<object, WriteContext> = /* @__PURE__ */ new WeakMap<object, WriteContext>();
export const bindHandle = (handle: object, context: WriteContext): void => { handleContexts.set(handle, context); };
/** The client context a handle was created from. Internal: engines use it to execute record-scoped operations. */
export const contextOfHandle = (handle: object): WriteContext | undefined => handleContexts.get(handle);
