/**
 * Engine values for `createCoreClient`, and the full set that the complete client installs. Every engine loads on the first call of one of its methods.
 * Only this module names the engines with `import()`: a bundler drops the constants nobody imports together with the engine behind them.
 */
import { defineEngine, type ClientEngine } from './client-core.js';

/** Installs Dataverse Search as `client.search`. */
export const searchEngine: ClientEngine<'search'> = /* @__PURE__ */ defineEngine('search', () => import('./search/index.js'));
/** Installs Dataverse SQL as `client.sql`. */
export const sqlEngine: ClientEngine<'sql'> = /* @__PURE__ */ defineEngine('sql', () => import('./sql/index.js'));
/** Installs saved views (system and user) as `client.views`. */
export const viewsEngine: ClientEngine<'views'> = /* @__PURE__ */ defineEngine('views', () => import('./views/index.js'));
/** Installs authored FetchXML as `client.fetchXml`. */
export const fetchXmlEngine: ClientEngine<'fetchXml'> = /* @__PURE__ */ defineEngine('fetchXml', () => import('./fetchxml/engine.js'));
/** Installs activity workflows (email) as `client.activities`. */
export const activitiesEngine: ClientEngine<'activities'> = /* @__PURE__ */ defineEngine('activities', () => import('./activities/engine.js'));
/** Installs the generated operations of the schema as `client.operations`. */
export const operationsEngine: ClientEngine<'operations'> = /* @__PURE__ */ defineEngine('operations', () => import('./operations/engine.js'));
