// #region session-client
import { createClient } from '../../../dataverse.generated/client.js';

/** A page served from the Dataverse origin (for example a web resource) can use the signed-in browser session. */
export function createSessionClient() {
  return createClient({ url: window.location.origin, auth: { kind: 'session' } });
}
// #endregion session-client

// #region vite-dev-or-prod-client
import { createDevProxyTransport } from './vite-dev-transport.js';

declare const __DATAVERSE_DEV_ORIGIN__: string | undefined;

declare global {
  interface ImportMetaEnv {
    readonly DEV: boolean;
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

let clientInstance: ReturnType<typeof createClient> | undefined;

/**
 * Shared browser client factory: uses the local Vite dev proxy during `vite dev`,
 * and same-origin Dataverse session cookies when built for a Dataverse web resource.
 * Vite removes the `import.meta.env.DEV` branch completely during `vite build`.
 */
export function getDataverseClient() {
  if (clientInstance) return clientInstance;
  if (import.meta.env.DEV) {
    if (!__DATAVERSE_DEV_ORIGIN__) {
      throw new Error('Start Vite dev with DATAVERSE_CONNECTION configured on the dev server.');
    }
    clientInstance = createClient({
      url: __DATAVERSE_DEV_ORIGIN__,
      auth: { kind: 'session' },
      transport: createDevProxyTransport(__DATAVERSE_DEV_ORIGIN__),
    });
  } else {
    clientInstance = createClient({
      url: window.location.origin,
      auth: { kind: 'session' },
    });
  }
  return clientInstance;
}
// #endregion vite-dev-or-prod-client
