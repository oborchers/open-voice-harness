import type { LiveSelectionChanges } from './live-selection-changes';
import type { configuration } from './configuration';
import type { liveSettings } from './live-settings';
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

export function auditConfig(store: Store, id: SessionId, before: unknown, after: unknown): void {
  const fields = configFields(before, after);
  if (fields.length) store.recordEvent(id, 'config.changed', { fields });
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
  settings: ReturnType<typeof liveSettings>,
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
  return {
    liveSettings: {
      async get(includeCatalog?: boolean, refresh?: boolean) {
        const id = current();
        const value = await settings.get(includeCatalog, refresh);
        const call = selection.get(id);
        return { ...value, ...(call ? { call } : {}), ...runtimeSettings(id) };
      },
      async set(value: Parameters<typeof settings.set>[0], includeCatalog?: boolean) {
        const before = structuredClone(config.values);
        const id = current();
        const result = await settings.set(value, selection.onSave(id), includeCatalog);
        auditConfig(store, id, before, config.values);
        const call = result.call ?? selection.get(id);
        return { ...result, ...(call ? { call } : {}), ...runtimeSettings(id) };
      },
    },
    callLimits: {
      get: settings.callLimits.get,
      set(value: Parameters<typeof settings.callLimits.set>[0]) {
        const before = structuredClone(config.values);
        const result = settings.callLimits.set(value);
        auditConfig(store, current(), before, config.values);
        return result;
      },
    },
    earconSettings: {
      get: settings.earcons.get,
      set(value: Parameters<typeof settings.earcons.set>[0]) {
        const before = structuredClone(config.values);
        const result = settings.earcons.set(value);
        auditConfig(store, current(), before, config.values);
        return result;
      },
    },
  };
}
