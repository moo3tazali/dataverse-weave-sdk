/** Xrm.App: current properties, global notifications and side panes. Side panes exist only in browser Unified Interface; absence is a stable capability error. */
import { call, callAsync, isObject, part, read, write } from './host.js';
import { invalidArgument, invalidResult } from './errors.js';
import { isText, onlyKeys, signalOf } from './values.js';
import { globalContext } from './info.js';
import { navigateWith } from './navigation.js';

type Rec = Readonly<Record<string, unknown>>;
const LEVELS: Readonly<Record<string, number>> = { success: 1, error: 2, warning: 3, info: 4 };
const bad = (operation: string) => invalidArgument(operation);
const APP_TEXT = ['appId', 'displayName', 'uniqueName', 'url', 'webResourceId', 'webResourceName', 'welcomePageId', 'welcomePageName'] as const;

export function createApp(host: object, entities: Rec): Rec {
  const app = () => part(host, 'App');
  const panes = () => part(app(), 'sidePanes');

  const paneHandle = (pane: unknown, operation: string): Rec => {
    const id = read(pane, 'paneId', operation);
    if (!isText(id, 256)) throw invalidResult(operation);
    return Object.freeze({
      id,
      navigate: (page: unknown, options?: unknown) => navigateWith(entities, page, undefined, signalOf(options, 'sidePane.navigate'), pane, 'navigate', 'sidePane.navigate'),
      close: async (options?: unknown): Promise<void> => { await callAsync(signalOf(options, 'sidePane.close'), pane, 'close'); },
      get width() { const width = read(pane, 'width', 'sidePane.width'); if (typeof width !== 'number' || !Number.isFinite(width)) throw invalidResult('sidePane.width'); return width; },
      set width(value: unknown) { if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw bad('sidePane.width'); write(pane, 'width', value, 'sidePane.width'); },
      get title() { const title = read(pane, 'title', 'sidePane.title'); if (typeof title !== 'string') throw invalidResult('sidePane.title'); return title; },
      set title(value: unknown) { if (typeof value !== 'string' || value.length > 5_000) throw bad('sidePane.title'); write(pane, 'title', value, 'sidePane.title'); },
      get hidden() { const hidden = read(pane, 'hidden', 'sidePane.hidden'); if (typeof hidden !== 'boolean') throw invalidResult('sidePane.hidden'); return hidden; },
      set hidden(value: unknown) { if (typeof value !== 'boolean') throw bad('sidePane.hidden'); write(pane, 'hidden', value, 'sidePane.hidden'); },
      get canClose() { const canClose = read(pane, 'canClose', 'sidePane.canClose'); if (typeof canClose !== 'boolean') throw invalidResult('sidePane.canClose'); return canClose; },
      set canClose(value: unknown) { if (typeof value !== 'boolean') throw bad('sidePane.canClose'); write(pane, 'canClose', value, 'sidePane.canClose'); },
      get imageSrc() { const imageSrc = read(pane, 'imageSrc', 'sidePane.imageSrc'); if (typeof imageSrc !== 'string') throw invalidResult('sidePane.imageSrc'); return imageSrc; },
      set imageSrc(value: unknown) { if (!isText(value, 2_048)) throw bad('sidePane.imageSrc'); write(pane, 'imageSrc', value, 'sidePane.imageSrc'); },
      get alwaysRender() { const alwaysRender = read(pane, 'alwaysRender', 'sidePane.alwaysRender'); if (typeof alwaysRender !== 'boolean') throw invalidResult('sidePane.alwaysRender'); return alwaysRender; },
      set alwaysRender(value: unknown) { if (typeof value !== 'boolean') throw bad('sidePane.alwaysRender'); write(pane, 'alwaysRender', value, 'sidePane.alwaysRender'); },
      get keepBadgeOnSelect() { const keep = read(pane, 'keepBadgeOnSelect', 'sidePane.keepBadgeOnSelect'); if (typeof keep !== 'boolean') throw invalidResult('sidePane.keepBadgeOnSelect'); return keep; },
      set keepBadgeOnSelect(value: unknown) { if (typeof value !== 'boolean') throw bad('sidePane.keepBadgeOnSelect'); write(pane, 'keepBadgeOnSelect', value, 'sidePane.keepBadgeOnSelect'); },
      select: (): void => { call(pane, 'select'); },
      get badge() { const badge = read(pane, 'badge', 'sidePane.badge'); return typeof badge === 'boolean' || typeof badge === 'number' ? badge : undefined; },
      set badge(value: unknown) { if (typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) throw bad('sidePane.badge'); write(pane, 'badge', value, 'sidePane.badge'); },
    });
  };
  const optionalPane = (pane: unknown, operation: string): Rec | undefined => (pane === undefined || pane === null ? undefined : paneHandle(pane, operation));

  const notifications = Object.freeze({
    async show(input: unknown, options?: unknown): Promise<string> {
      const operation = 'app.notifications.show';
      if (!isObject(input) || Array.isArray(input)) throw bad(operation);
      onlyKeys(input, ['message', 'level', 'showCloseButton', 'action'], operation);
      const { message, level, showCloseButton, action } = input as Rec;
      const act = action as Rec | undefined;
      if (!isText(message, 5_000) || typeof level !== 'string' || !Object.hasOwn(LEVELS, level) || (showCloseButton !== undefined && typeof showCloseButton !== 'boolean')) throw bad(operation);
      if (act !== undefined && (!isObject(act) || !isText(act.actionLabel, 256) || typeof act.eventHandler !== 'function')) throw bad(operation);
      const id = await callAsync<unknown>(signalOf(options, operation), app(), 'addGlobalNotification', {
        type: 2, level: LEVELS[level], message, ...(showCloseButton === undefined ? {} : { showCloseButton }),
        ...(act === undefined ? {} : { action: { actionLabel: act.actionLabel, eventHandler: act.eventHandler } }),
      });
      if (!isText(id, 256)) throw invalidResult(operation);
      return id;
    },
    async clear(id: unknown, options?: unknown): Promise<void> {
      const operation = 'app.notifications.clear';
      if (!isText(id, 256)) throw bad(operation);
      await callAsync(signalOf(options, operation), app(), 'clearGlobalNotification', id);
    },
  });
  const sidePanes = {
    async create(options?: unknown, hostOptions?: unknown): Promise<Rec> {
      const operation = 'sidePanes.create';
      if (options !== undefined && (!isObject(options) || Array.isArray(options))) throw bad(operation);
      if (options !== undefined) onlyKeys(options, ['title', 'imageSrc', 'paneId', 'canClose', 'width', 'hideHeader', 'isSelected', 'alwaysRender', 'keepBadgeOnSelect', 'hidden', 'badge'], operation);
      /* The SDK initializer is read exactly once. That admitted value is validated, and the same primitive is used for initialization; the rest of the options never contain it, so the native input cannot re-read it. */
      const { badge, ...nativeInput } = (options ?? {}) as Rec;
      for (const flag of ['canClose', 'hideHeader', 'isSelected', 'alwaysRender', 'keepBadgeOnSelect', 'hidden']) if (nativeInput[flag] !== undefined && typeof nativeInput[flag] !== 'boolean') throw bad(operation);
      for (const text of ['title', 'imageSrc']) if (nativeInput[text] !== undefined && !isText(nativeInput[text], 2_048)) throw bad(operation);
      if (nativeInput.paneId !== undefined && !isText(nativeInput.paneId, 256)) throw bad(operation);
      if ((nativeInput.width !== undefined && (typeof nativeInput.width !== 'number' || !Number.isFinite(nativeInput.width) || nativeInput.width <= 0)) || (badge !== undefined && typeof badge !== 'boolean' && (typeof badge !== 'number' || !Number.isFinite(badge)))) throw bad(operation);
      const pane = await callAsync(signalOf(hostOptions, operation), panes(), 'createPane', nativeInput);
      const handle = paneHandle(pane, operation);
      if (badge !== undefined) (handle as { badge: unknown }).badge = badge;
      return handle;
    },
    get: (id: unknown) => { if (!isText(id, 256)) throw bad('sidePanes.get'); return optionalPane(call(panes(), 'getPane', id), 'sidePanes.get'); },
    getSelected: () => optionalPane(call(panes(), 'getSelectedPane'), 'sidePanes.getSelected'),
    getAll: () => {
      const found = call<unknown>(panes(), 'getAllPanes');
      if (!Array.isArray(found)) throw invalidResult('sidePanes.getAll');
      return Object.freeze(found.map(pane => paneHandle(pane, 'sidePanes.getAll')));
    },
    get state() { const state = read(panes(), 'state', 'sidePanes.state'); if (state !== 0 && state !== 1) throw invalidResult('sidePanes.state'); return state === 1 ? 'expanded' : 'collapsed'; },
    set state(value: unknown) { if (value !== 'expanded' && value !== 'collapsed') throw bad('sidePanes.state'); write(panes(), 'state', value === 'expanded' ? 1 : 0, 'sidePanes.state'); },
  };
  return Object.freeze({
    async getCurrentProperties(options?: unknown): Promise<Rec> {
      const operation = 'app.getCurrentProperties';
      const found = await callAsync<unknown>(signalOf(options, operation), globalContext(host), 'getCurrentAppProperties');
      if (!isObject(found)) throw invalidResult(operation);
      const out: Record<string, string> = {};
      for (const key of APP_TEXT) { const value = read(found, key, operation); if (isText(value, 2_048)) out[key] = value; }
      return Object.freeze(out);
    },
    notifications,
    sidePanes: Object.freeze(sidePanes),
  });
}
