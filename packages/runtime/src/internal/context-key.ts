/** Package-private key under which a client exposes its transfer context to the optional engines (dual ESM/CJS safe: a registered symbol). */
export const CLIENT_CONTEXT: unique symbol = Symbol.for('dataverse-weave.client-context') as never;
