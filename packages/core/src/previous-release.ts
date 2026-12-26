// TRANSITION CODE for the update from v0.14.0, the previous release. Delete this file and every
// use of it after the next release. AGENTS.md names the rule.
//
// v0.14.0 accepted the lines below. None of them may stop the start, and reading them never
// allows or switches on anything that was off, nor drops a cost limit.
import type { AdapterProfile } from './contracts';

type Warn = (message: string) => void;
type Table = { [key: string]: unknown };

const table = (value: unknown): Table | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Table) : undefined;

/** Lines that are ignored wherever a configuration file has them. */
const removedLines = {
  idle: ['inputBufferSeconds'],
  recovery: ['bufferSeconds'],
  player: ['startupMs', 'minMs', 'maxMs', 'backlogMs', 'trimBacklogSilence'],
  report: ['backlogMs', 'sustainedBacklogSeconds'],
};

/** Adapter settings that are gone, in the profile and in what Settings saved. */
const removedSettings: Record<string, string[]> = {
  'gpt-live': ['transport', 'audioFormat', 'interruptionSource'],
  'gemini-live': ['transport', 'interruptionSource'],
  fake: ['transport'],
};
/** A line that v0.14.0 ignored for every adapter. */
const removedEverywhere = 'typedResponseSpoken';
/** Values with a successor. */
const renamedValues = [
  { adapter: 'gemini-live', key: 'model', from: 'gemini-4-live', to: 'gemini-live-1' },
];
/** Said where ignoring the line changes what a call does. */
const changedBehaviour: Record<string, string> = {
  'gpt-live transport websocket': ' Voice now always runs over WebRTC.',
  'gemini-live interruptionSource local': ' Google now detects interruptions.',
};

/**
 * The settings of one adapter block without the removed lines. `place` names where they stand
 * and `remedy` what gets rid of them.
 */
function withoutRemovedSettings(
  adapter: string,
  values: Readonly<Table>,
  warn: Warn | undefined,
  { place, remedy }: { place: string; remedy: string },
): Table {
  const kept: Table = { ...values };
  const keys = [...(removedSettings[adapter] ?? []), removedEverywhere];
  const ignored = keys.filter((key) => Object.hasOwn(kept, key));
  if (ignored.length) {
    const lines = ignored.map((key) => `${key} = ${JSON.stringify(kept[key])}`).join(', ');
    const notes = ignored.map(
      (key) => changedBehaviour[`${adapter} ${key} ${String(kept[key])}`] ?? '',
    );
    for (const key of ignored) delete kept[key];
    warn?.(`Ignoring ${lines} in ${place}.${notes.join('')} ${remedy}`);
  }
  for (const { key, from, to } of renamedValues.filter((entry) => entry.adapter === adapter)) {
    if (kept[key] !== from) continue;
    kept[key] = to;
    warn?.(`Reading ${key} = "${from}" in ${place} as ${to}. ${remedy}`);
  }
  return kept;
}

function withoutAdapterSettings(profile: Table, warn?: Warn): void {
  const live = table(profile['live']);
  const adapters = table(live?.['adapters']);
  if (!live || !adapters) return;
  const entries = Object.entries(adapters).map(([id, block]): [string, unknown] => {
    const settings = table(block);
    const place = `[profile.live.adapters.${id}]`;
    const remedy = 'You can delete them.';
    return [id, settings ? withoutRemovedSettings(id, settings, warn, { place, remedy }) : block];
  });
  profile['live'] = { ...live, adapters: Object.fromEntries(entries) };
}

function withoutRemovedLines(profile: Table, warn?: Warn): void {
  for (const [name, keys] of Object.entries(removedLines)) {
    const block = table(profile[name]);
    const ignored = keys.filter((key) => block && Object.hasOwn(block, key));
    if (!block || !ignored.length) continue;
    const kept = { ...block };
    for (const key of ignored) delete kept[key];
    profile[name] = kept;
    warn?.(`Ignoring ${ignored.join(', ')} in [profile.${name}]. You can delete them.`);
  }
}

const retiredReplyBridge = 'reply_bridge_token_id';
function withoutReplyBridge(config: Table, warn?: Warn): void {
  const auth = table(config['auth']);
  if (!auth || !Object.hasOwn(auth, retiredReplyBridge)) return;
  const kept = { ...auth };
  delete kept[retiredReplyBridge];
  config['auth'] = kept;
  warn?.('Ignoring removed auth.reply_bridge_token_id. Remove it from the configuration.');
}

/** Titles stay on only where the file itself shows the model that made them. */
function withoutTitleModel(profile: Table, warn?: Warn): void {
  const source = profile['conversation_title_model'];
  if (source === undefined) return;
  const adapter = table(profile['summary'])?.['adapter'];
  const made =
    (source === 'text' && profile['dispatcher'] !== undefined) ||
    (source === 'summary' && adapter !== undefined && adapter !== 'none');
  delete profile['conversation_title_model'];
  const off = !made && profile['conversation_titles'] === undefined;
  if (off) profile['conversation_titles'] = false;
  warn?.(
    off
      ? 'Reading conversation_title_model as conversation_titles = false, so titles stay off. Write that line instead.'
      : 'Ignoring conversation_title_model. Titles now use the voice provider. You can delete the line.',
  );
}

const retiredSummaryKeys = [
  'adapter',
  'model',
  'api_key',
  'credentialSource',
  'reasoningEffort',
  'store',
  'networkIdleMs',
  'inputUsdPerMillion',
  'outputUsdPerMillion',
  'contextWindowTokens',
];
function withoutSummaryConnection(profile: Table, warn?: Warn): void {
  const summary = table(profile['summary']);
  const present = retiredSummaryKeys.filter((key) => summary && Object.hasOwn(summary, key));
  if (!summary || !present.length) return;
  const kept = { ...summary };
  for (const key of present) delete kept[key];
  const off = summary['adapter'] === 'none';
  if (off) kept['enabled'] = false;
  profile['summary'] = kept;
  warn?.(
    off
      ? 'Reading adapter = "none" in [profile.summary] as enabled = false. Write that line instead.'
      : `Ignoring ${present.join(', ')} in [profile.summary]. Summaries now use the voice provider. You can delete these lines.`,
  );
}

function withoutDispatcher(profile: Table, warn?: Warn): void {
  if (profile['dispatcher'] === undefined) return;
  delete profile['dispatcher'];
  warn?.(
    'Ignoring [profile.dispatcher]. The voice provider now answers typed messages. You can delete the block.',
  );
}

/** One configuration file of v0.14.0 as this release reads it. */
export function withoutPreviousRelease(value: unknown, warn?: Warn): unknown {
  const source = table(value);
  if (!source) return value;
  const config = { ...source };
  withoutReplyBridge(config, warn);
  const old = table(config['profile']);
  if (!old) return config;
  const profile = { ...old };
  // The title source is read before the lines that show which model made the titles are dropped.
  withoutTitleModel(profile, warn);
  withoutSummaryConnection(profile, warn);
  withoutDispatcher(profile, warn);
  withoutRemovedLines(profile, warn);
  withoutAdapterSettings(profile, warn);
  return { ...config, profile };
}

/** What Settings saved for calls, without old choices, so that the other choices survive. */
export function withoutSavedPreviousRelease(value: unknown, warn: Warn): unknown {
  return withoutSavedAdapterSettings(withoutSavedModelRoles(value, warn), warn);
}

function withoutSavedAdapterSettings(value: unknown, warn: Warn): unknown {
  const saved = table(value);
  const adapters = table(saved?.['adapters']);
  if (!saved || !adapters) return value;
  const entries = Object.entries(adapters).map(([id, block]): [string, unknown] => {
    const values = table(table(block)?.['values']);
    if (!values) return [id, block];
    const place = `the saved settings of ${id}`;
    const remedy = 'The next change in Settings removes them.';
    const kept = withoutRemovedSettings(id, values, warn, { place, remedy });
    return [id, { ...table(block), values: kept }];
  });
  return { ...saved, adapters: Object.fromEntries(entries) };
}

function withoutSavedModelRoles(value: unknown, warn: Warn): unknown {
  const roles = table(table(value)?.['modelRoles']);
  if (!roles) return value;
  const retained = { ...roles };
  // A saved "off" stays off. An old title source leaves the default, which is on.
  if (retained['titles'] === 'off') retained['titles'] = false;
  if (typeof retained['titles'] === 'string') delete retained['titles'];
  delete retained['summary'];
  delete retained['dispatcher'];
  const unchanged = Object.entries(roles).every(([key, role]) => retained[key] === role);
  if (unchanged) return value;
  warn('Ignoring saved model settings. Models follow the voice provider.');
  return { ...(value as Table), modelRoles: retained };
}

type Blocks = Record<string, AdapterProfile>;

/** Adapters for which v0.14.0 knew `delegation = "client"`. */
const clientAdapters = ['gpt-live', 'fake'];
const clientLines = ['delegation', 'clientReadOnly', 'confirmationTimeoutSeconds'];
/** The model that `ovh setup` stores. A client delegation profile named none. */
const defaultBackend = 'gpt-6-luna';

/** What a profile with client delegation could not do, which it still must not after the update. */
export type ClientDelegationLimit = { readOnly: boolean; block: string };

/**
 * Drops the lines of the removed client delegation, so that such a profile still starts. It reads
 * the merged profile, because the limit depends on all layers. Under that mode no Responses
 * setting applied, so none of them applies now either.
 */
export function withoutClientDelegation(
  blocks: Blocks,
  warn: Warn,
): { blocks: Blocks; limit?: ClientDelegationLimit } {
  const kept = { ...blocks };
  let limit: ClientDelegationLimit | undefined;
  for (const adapter of clientAdapters) {
    const block = { ...blocks[adapter] };
    const present = clientLines.filter((key) => Object.hasOwn(block, key));
    if (!present.length) continue;
    if (block['delegation'] === 'client') {
      limit = {
        readOnly: limit?.readOnly === true || block['clientReadOnly'] === true,
        block: `profile.live.adapters.${adapter}`,
      };
      if (adapter === 'gpt-live') useResponsesDefaults(block);
    }
    for (const key of present) delete block[key];
    kept[adapter] = block;
    warn(
      `Ignoring ${present.join(', ')} in [profile.live.adapters.${adapter}]. You can delete them.`,
    );
  }
  return { blocks: kept, ...(limit ? { limit } : {}) };
}

function useResponsesDefaults(block: Blocks[string]): void {
  delete block['responsesEffort'];
  block['responsesModel'] = defaultBackend;
  if (!block.options) return;
  const options = { ...block.options };
  delete options['responses'];
  block.options = options;
}
