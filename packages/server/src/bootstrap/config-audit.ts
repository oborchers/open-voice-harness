import type { SourceSettingsControl } from '../ingress/source-settings';
import type { LiveSelectionChanges } from './live-selection-changes';
import type { configuration } from './configuration';
import type { configuredLiveSettings } from './live-settings';
import type { Store } from '@ovh/core';
import type {
  ApprovalSettings,
  EffectiveConfig,
  LiveSettings,
  SessionId,
} from '@ovh/core/contracts';

function configFields(before: unknown, after: unknown, at = ''): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (!fields(before) || !fields(after)) return [at];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].flatMap((key) =>
    configFields(before[key], after[key], at ? `${at}.${key}` : key),
  );
}

function fields(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Announces a saved change. Without a difference there is nothing to announce. */
function auditConfig(store: Store, id: SessionId, before: unknown, after: unknown): boolean {
  const fields = configFields(before, after);
  if (fields.length) store.recordEvent(id, 'config.changed', { fields });
  return fields.length > 0;
}

export type Announced = <T>(field: string, view: () => string, write: () => T) => T;

/** How writes to settings reach every other open page of the working folder. */
export function settingsEvents(store: Store, current: () => SessionId) {
  const changed = (field: string) =>
    store.recordEvent(current(), 'config.changed', { fields: [field] });
  /**
   * For settings outside the effective configuration: a write is announced when what a page
   * shows differs afterwards, unless applying it already announced itself.
   */
  const announced = <T>(field: string, view: () => string, write: () => T): T => {
    const before = view();
    const mark = store.watermark();
    const result = write();
    // Another write may announce itself while this one waits, which says nothing about this one.
    if (result instanceof Promise)
      return result.then((value: unknown) => {
        if (view() !== before) changed(field);
        return value;
      }) as T;
    // Nothing interleaves with a synchronous write, so a new event is its own.
    const told = store.events(mark).some(({ type }) => type === 'config.changed');
    if (!told && view() !== before) changed(field);
    return result;
  };
  return {
    changed,
    announced,
    updated: () => changed('updates'),
    applied: (before: unknown, after: unknown) => void auditConfig(store, current(), before, after),
  };
}

/** A repeated reload only moves the time it was read, which is no change. */
const content = (value: unknown) =>
  JSON.stringify(value, (key, part: unknown) => (key === 'loadedAt' ? undefined : part));

export function announcedSources(
  control: SourceSettingsControl,
  announced: Announced,
): SourceSettingsControl {
  return {
    ruleFiles: () => control.ruleFiles(),
    instructions: (reload) =>
      reload
        ? announced(
            'instructions',
            () => content(control.instructions(false)),
            () => control.instructions(true),
          )
        : control.instructions(false),
    skillSettings: (action) =>
      action === 'get'
        ? control.skillSettings(action)
        : announced(
            'skills',
            () => content(control.skillSettings('get')),
            () => control.skillSettings(action),
          ),
  };
}

export function approvalSettings(
  store: Store,
  loaded: ReturnType<typeof configuration>,
  current: () => SessionId,
) {
  return {
    get: () => ({
      mode: store.approvals.get(loaded.cwd, loaded.config.values.profile.approvals?.mode),
    }),
    set: (value: ApprovalSettings) => {
      const before = store.approvals.get(loaded.cwd, loaded.config.values.profile.approvals?.mode);
      store.approvals.set(
        store,
        current(),
        value.mode,
        loaded.config.values.profile.approvals?.mode,
      );
      auditConfig(
        store,
        current(),
        { 'profile.approvals.mode': before },
        { 'profile.approvals.mode': value.mode },
      );
      return { mode: value.mode };
    },
  };
}

export function auditedSettings(
  settings: ReturnType<typeof configuredLiveSettings>,
  config: EffectiveConfig,
  store: Store,
  current: () => SessionId,
  context: {
    selection: LiveSelectionChanges;
    typedInput: (id: SessionId) => LiveSettings['typedInput'];
    agents: (id: SessionId) => LiveSettings['agents'];
    callModels: (
      id: SessionId,
    ) =>
      Pick<LiveSettings, 'callReasoning' | 'callReasoningApplies' | 'callSummaryModel'> | undefined;
  },
) {
  const { selection } = context;
  const runtimeSettings = (id: SessionId) => {
    const typedInput = context.typedInput(id);
    const agents = context.agents(id);
    return {
      ...(typedInput ? { typedInput } : {}),
      ...(agents ? { agents } : {}),
      ...context.callModels(id),
    };
  };
  /**
   * A choice equal to the value in use changes no value, only where it comes from and what
   * can be reset. Settings pages show that too.
   */
  const view = () =>
    structuredClone({
      values: config.values,
      saved: { origins: config.origins, languages: settings.languagePreferences() },
    });
  const announce = (id: SessionId, before: ReturnType<typeof view>) => {
    const after = view();
    if (!auditConfig(store, id, before.values, after.values))
      auditConfig(store, id, before.saved, after.saved);
  };
  return {
    liveSettings: {
      voices: settings.voices,
      async get(includeCatalog?: boolean, refresh?: boolean) {
        const id = current();
        const value = await settings.get(includeCatalog, refresh);
        const call = selection.get(id);
        return { ...value, ...(call ? { call } : {}), ...runtimeSettings(id) };
      },
      async set(value: Parameters<typeof settings.set>[0], includeCatalog?: boolean) {
        const before = view();
        const id = current();
        const result = await settings.set(value, selection.onSave(id), includeCatalog);
        announce(id, before);
        const call = result.call ?? selection.get(id);
        return { ...result, ...(call ? { call } : {}), ...runtimeSettings(id) };
      },
    },
    callLimits: {
      get: settings.callLimits.get,
      set(value: Parameters<typeof settings.callLimits.set>[0]) {
        const before = view();
        const result = settings.callLimits.set(value);
        announce(current(), before);
        return result;
      },
    },
    earconSettings: {
      get: settings.earcons.get,
      set(value: Parameters<typeof settings.earcons.set>[0]) {
        const before = view();
        const result = settings.earcons.set(value);
        announce(current(), before);
        return result;
      },
    },
  };
}
