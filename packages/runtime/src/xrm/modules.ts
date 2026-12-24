/**
 * The remaining host modules of the XRM context as independent functions. Each binds one module to the supplied host and constructs no data client, so a bundle
 * carries only the modules it names. The behavior is the context's own: the same factories, validation and errors.
 */
import type { AppModule, DeviceModule, NavigationModule, UtilityModule } from './types.js';
import type { CopilotModule, EncodingModule } from './types-app-services.js';
import { createApp } from './app.js';
import { createCopilot } from './copilot.js';
import { createDevice } from './device.js';
import { createEncoding } from './encoding.js';
import { createNavigation } from './navigation.js';
import { createUtility } from './utility.js';

/** The registered tables of a schema: the descriptors a form, page or lookup may name. */
export const tablesOf = (schema: unknown): Readonly<Record<string, unknown>> => (schema as { readonly entities?: Readonly<Record<string, unknown>> } | null | undefined)?.entities ?? {};

/**
 * Binds host navigation and dialogs. For `openUrl` alone, use the smaller `openUrl` function.
 *
 * @param host - The host object, normally `Xrm`. Only `Navigation` is used.
 * @param schema - The generated schema; it supplies the tables that pages and forms may name.
 * @returns The module that `context.navigation` returns.
 */
export function navigation<Schema>(host: Pick<Xrm.XrmStatic, 'Navigation'>, schema: Schema): NavigationModule<Schema> {
  return createNavigation(host, tablesOf(schema)) as unknown as NavigationModule<Schema>;
}
/**
 * Binds app properties, global notifications and side panes.
 *
 * @param host - The host object, normally `Xrm`. Only `App` and, for the app properties, `Utility` are used.
 * @param schema - The generated schema; it supplies the tables a side pane may open.
 * @returns The module that `context.app` returns.
 */
export function app<Schema>(host: Pick<Xrm.XrmStatic, 'App' | 'Utility'>, schema: Schema): AppModule {
  return createApp(host, tablesOf(schema)) as unknown as AppModule;
}
/**
 * Binds the host utility functions, such as lookup dialogs.
 *
 * @param host - The host object, normally `Xrm`. Only `Utility` is used.
 * @param schema - The generated schema; it supplies the tables the functions may name.
 * @returns The module that `context.utility` returns.
 */
export function utility<Schema>(host: Pick<Xrm.XrmStatic, 'Utility'>, schema: Schema): UtilityModule<Schema> {
  return createUtility(host, tablesOf(schema)) as unknown as UtilityModule<Schema>;
}
/**
 * Binds the device functions of the host. A desktop browser may not provide them.
 *
 * @param host - The host object, normally `Xrm`. Only `Device` is used.
 * @returns The module that `context.device` returns.
 */
export function device(host: Pick<Xrm.XrmStatic, 'Device'>): DeviceModule {
  return createDevice(host) as unknown as DeviceModule;
}
/**
 * Binds the host's HTML and XML encoding helpers.
 *
 * @param host - The host object, normally `Xrm`. Only `Encoding` is used.
 * @returns The module that `context.encoding` returns.
 */
export function encoding(host: Pick<Xrm.XrmStatic, 'Encoding'>): EncodingModule {
  return createEncoding(host);
}
/**
 * Binds the Copilot functions of the host. Hosts without Copilot fail with `HOST_CAPABILITY_UNAVAILABLE` on use.
 *
 * @param host - The host object, normally `Xrm`.
 * @returns The module that `context.copilot` returns.
 */
export function copilot(host: object): CopilotModule {
  return createCopilot(host);
}
