/** User, organization and environment evidence from the documented global context. Missing or malformed host data fails; no value is fabricated. */
import { call, callAsync, part, read as member } from './host.js';
import { invalidResult, invalidArgument } from './errors.js';
import { globalContext, readCurrentUserId } from './current-user.js';
import { asGuid, guidOf, isInteger, isNativeDate, isText, signalOf } from './values.js';
import type { EnvironmentModule, OrganizationModule, SecurityRolePrivilegeInfo, UserModule } from './types.js';
import type { XrmGlobalHost } from './current-user.js';

type Rec = Readonly<Record<string, unknown>>;

/** `isOffline()` of the host client context; the data client is online-only and checks this before any request. */
export function hostOffline(host: unknown): boolean {
  const offline = call<unknown>(part(globalContext(host), 'client'), 'isOffline');
  return want(offline, isBool, 'environment');
}

/* Host value predicates and the one check. Every getter reads a host member, passes it through `want` with its predicate, and fails with HOST_RESULT_INVALID for its own operation. */
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
const isCount = (value: unknown): value is number => isInteger(value) && value >= 0;
const textOf = (max: number) => (value: unknown): value is string => isText(value, max);
const want = <Value>(value: unknown, ok: (value: unknown) => value is Value, operation: string): Value => {
  if (!ok(value)) throw invalidResult(operation);
  return value;
};
const required = <Value>(value: Value | undefined, operation: string): Value => {
  if (value === undefined) throw invalidResult(operation);
  return value;
};

const FORM_FACTORS = ['unknown', 'desktop', 'tablet', 'phone'] as const;
const isFormFactor = (value: unknown): value is number => isCount(value) && value <= 3;
const isClientState = (value: unknown): value is 'Online' | 'Offline' => value === 'Online' || value === 'Offline';
const ADVANCED_SETTINGS = ['MaxChildIncidentNumber', 'MaxIncidentMergeNumber'] as const;

/** A lookup host value (`{ id, name }`): the id is required, the name is kept when the host reports text. */
function lookupOf(value: unknown, operation: string): { readonly id: string; readonly name?: string } {
  const id = required(guidOf(member(value, 'id', operation)), operation);
  const name = member(value, 'name', operation);
  return Object.freeze({ id, ...(isText(name, 1_024) ? { name } : {}) });
}

/**
 * Binds only the user capabilities to the supplied host. Values are read on access.
 *
 * @param host - The host object, normally `Xrm`. Only `Utility` is used.
 * @returns The module that `context.user` returns.
 */
export function currentUser(host: XrmGlobalHost): UserModule {
  return createUser(host) as unknown as UserModule;
}

/**
 * Binds the organization capabilities to the supplied host. Values are read on access.
 *
 * @param host - The host object, normally `Xrm`. Only `Utility` is used.
 * @returns The module that `context.organization` returns.
 */
export function organization(host: XrmGlobalHost): OrganizationModule {
  return createOrganization(host) as unknown as OrganizationModule;
}

/**
 * Binds the environment capabilities to the supplied host. Values are read on access.
 *
 * @param host - The host object, normally `Xrm`. Only `Utility` is used.
 * @returns The module that `context.environment` returns.
 */
export function environment(host: XrmGlobalHost): EnvironmentModule {
  return createEnvironment(host) as unknown as EnvironmentModule;
}

export function createUser(host: unknown): Rec {
  const settings = (): unknown => part(globalContext(host), 'userSettings');
  const read = (name: string): unknown => member(settings(), name, `user.${name}`);
  return Object.freeze({
    get securityRolePrivileges() {
      const found = read('securityRolePrivileges');
      if (!Array.isArray(found) || found.length > 10_000 || !found.every(textOf(256))) throw invalidResult('user.securityRolePrivileges');
      return Object.freeze([...found]);
    },
    get id() { return readCurrentUserId(host); },
    get name() { return want(read('userName'), textOf(1_024), 'user.name'); },
    get languageId() { return want(read('languageId'), isCount, 'user.languageId'); },
    get isRTL() { return want(read('isRTL'), isBool, 'user.isRTL'); },
    get isGuidedHelpEnabled() { return want(read('isGuidedHelpEnabled'), isBool, 'user.isGuidedHelpEnabled'); },
    get isHighContrastEnabled() { return want(read('isHighContrastEnabled'), isBool, 'user.isHighContrastEnabled'); },
    getTimeZoneOffsetMinutes(): number { return want(call<unknown>(settings(), 'getTimeZoneOffsetMinutes'), isInteger, 'user.getTimeZoneOffsetMinutes'); },
    get dateFormattingInfo() {
      const info = read('dateFormattingInfo');
      if (typeof info !== 'object' || info === null) throw invalidResult('user.dateFormattingInfo');
      const entries = Object.entries(info);
      if (entries.length > 64 || !entries.every(([, value]) => isText(value, 256))) throw invalidResult('user.dateFormattingInfo');
      return Object.freeze(Object.fromEntries(entries));
    },
    get defaultDashboardId() { return required(guidOf(read('defaultDashboardId')), 'user.defaultDashboardId'); },
    get transactionCurrency() { return lookupOf(read('transactionCurrency'), 'user.transactionCurrency'); },
    getSecurityRolePrivilegesInfo(options?: unknown): Promise<Readonly<Record<string, SecurityRolePrivilegeInfo>>> {
      const signal = signalOf(options, 'user.getSecurityRolePrivilegesInfo');
      return callAsync<unknown>(signal, settings(), 'getSecurityRolePrivilegesInfo').then((found) => {
        if (typeof found !== 'object' || found === null) throw invalidResult('user.getSecurityRolePrivilegesInfo');
        const entries = Object.entries(found);
        if (entries.length > 10_000) throw invalidResult('user.getSecurityRolePrivilegesInfo');
        return Object.freeze(Object.fromEntries(entries.map(([key, value]) => {
          const field = (name: string): unknown => member(value, name, 'user.getSecurityRolePrivilegesInfo');
          const id = guidOf(field('id'));
          const businessUnitId = guidOf(field('businessUnitId'));
          const privilegeName = field('privilegeName');
          const depth = field('depth');
          if (id === undefined || businessUnitId === undefined || !textOf(256)(privilegeName) || !isInteger(depth)) throw invalidResult('user.getSecurityRolePrivilegesInfo');
          return [key, Object.freeze({ id: asGuid<'privilege'>(id), businessUnitId: asGuid<'businessunit'>(businessUnitId), privilegeName, depth })];
        })));
      });
    },
    get roles() {
      const found = call<unknown>(part(settings(), 'roles'), 'get');
      if (!Array.isArray(found) || found.length > 10_000) throw invalidResult('user.roles');
      return Object.freeze(found.map((role: unknown) => {
        const id = required(guidOf(member(role, 'id', 'user.roles')), 'user.roles');
        const name = member(role, 'name', 'user.roles');
        return Object.freeze({ id, ...(isText(name, 1_024) ? { name } : {}) });
      }));
    },
  });
}

export function createOrganization(host: unknown): Rec {
  const context = (): unknown => globalContext(host);
  return Object.freeze({
    get url() { return want(call<unknown>(context(), 'getClientUrl'), textOf(2_048), 'organization.url'); },
    get version() { return want(call<unknown>(context(), 'getVersion'), textOf(128), 'organization.version'); },
    get isOnPremises() { return want(call<unknown>(context(), 'isOnPremises'), isBool, 'organization.isOnPremises'); },
    getWebResourceUrl(name: string): string {
      if (!isText(name, 1_024)) throw invalidArgument('organization.getWebResourceUrl');
      return want(call<unknown>(context(), 'getWebResourceUrl', name), textOf(2_048), 'organization.getWebResourceUrl');
    },
    prependOrgName(path: string): string {
      if (!isText(path, 2_048)) throw invalidArgument('organization.prependOrgName');
      return want(call<unknown>(context(), 'prependOrgName', path), textOf(4_096), 'organization.prependOrgName');
    },
    getAdvancedConfigSetting(setting: 'MaxChildIncidentNumber' | 'MaxIncidentMergeNumber'): number {
      if (!ADVANCED_SETTINGS.includes(setting)) throw invalidArgument('organization.getAdvancedConfigSetting');
      return want(call<unknown>(context(), 'getAdvancedConfigSetting', setting), isCount, 'organization.getAdvancedConfigSetting');
    },
    getSettings() {
      const settings = part(context(), 'organizationSettings');
      const get = (name: string): unknown => member(settings, name, 'organization.getSettings');
      const optional: Record<string, unknown> = {};
      const organizationId = guidOf(get('organizationId'));
      const baseCurrencyId = guidOf(get('baseCurrencyId'));
      const uniqueName = get('uniqueName');
      const languageId = get('languageId');
      const autoSave = get('isAutoSaveEnabled');
      const country = get('defaultCountryCode');
      const skype = get('useSkypeProtocol');
      const baseCurrency = get('baseCurrency');
      const fullName = get('fullNameConventionCode');
      const trial = get('isTrialOrganization');
      const expiry = get('organizationExpiryDate');
      if (organizationId !== undefined) optional.organizationId = organizationId;
      if (baseCurrencyId !== undefined) optional.baseCurrencyId = baseCurrencyId;
      if (isText(uniqueName, 256)) optional.uniqueName = uniqueName;
      if (languageId !== undefined) optional.languageId = languageIdOf(languageId);
      if (isBool(autoSave)) optional.isAutoSaveEnabled = autoSave;
      if (isText(country, 32)) optional.defaultCountryCode = country;
      if (isBool(skype)) optional.useSkypeProtocol = skype;
      if (baseCurrency !== undefined && baseCurrency !== null) optional.baseCurrency = lookupOf(baseCurrency, 'organization.baseCurrency');
      if (typeof fullName === 'number' && Number.isInteger(fullName) && fullName >= 0 && fullName <= 7) optional.fullNameConventionCode = fullName;
      if (isBool(trial)) optional.isTrialOrganization = trial;
      const attributes = get('attributes');
      if (attributes !== undefined && attributes !== null) optional.attributes = attributesOf(attributes);
      if (expiry === null) optional.organizationExpiryDate = null;
      else if (isNativeDate(expiry)) optional.organizationExpiryDate = new Date(expiry.getTime());
      return Object.freeze(optional);
    },
  });
}

/** `organizationSettings.attributes`: a frozen shallow copy keyed by column logical name. Keys must be nonempty text of at most 256 units; values are kept as the host reports them. */
function attributesOf(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalidResult('organization.getSettings');
  const entries = Object.entries(raw);
  if (entries.length > 10_000 || !entries.every(([key]) => isText(key, 256))) throw invalidResult('organization.getSettings');
  return Object.freeze(Object.fromEntries(entries));
}

/** The organization LCID (`organizationSettings.languageId`): a host number or a decimal-integer string; anything else is HOST_RESULT_INVALID. */
function languageIdOf(raw: unknown): number {
  return want(typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw, isCount, 'organization.languageId');
}

export function createEnvironment(host: unknown): Rec {
  const client = () => part(globalContext(host), 'client');
  return Object.freeze({
    get clientType() { return want(call<unknown>(client(), 'getClient'), textOf(64), 'environment.clientType'); },
    get formFactor() { return FORM_FACTORS[want(call<unknown>(client(), 'getFormFactor'), isFormFactor, 'environment.formFactor')]; },
    get isOnline() { return !hostOffline(host); },
    get isNetworkAvailable() { return want(call<unknown>(client(), 'isNetworkAvailable'), isBool, 'environment.isNetworkAvailable'); },
    get clientState() { return want(call<unknown>(client(), 'getClientState'), isClientState, 'environment.clientState'); },
    get currentAppUrl() { return want(call<unknown>(globalContext(host), 'getCurrentAppUrl'), textOf(2_048), 'environment.currentAppUrl'); },
    /** `getGlobalContext().getCurrentAppName()`, which Microsoft documents as Promise-based. Anything but nonempty text of at most 1,024 units is `HOST_RESULT_INVALID`. */
    getCurrentAppName(options?: unknown): Promise<string> {
      const signal = signalOf(options, 'environment.getCurrentAppName');
      return callAsync<unknown>(signal, globalContext(host), 'getCurrentAppName').then((name) => want(name, textOf(1_024), 'environment.getCurrentAppName'));
    },
  });
}
