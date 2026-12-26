// TRANSITION CODE for the update from v0.14.0, the previous release. Delete this file and every
// use of it after the next release. AGENTS.md names the rule.
//
// v0.14.0 accepted the adapter lines below. None of them may stop the start, and reading them
// never allows or switches on anything that was off, nor drops a cost limit. The lines that name
// no provider are in the same file of the core package.
import type { RuntimeConfig } from '@ovh/core/contracts';

type Blocks = NonNullable<RuntimeConfig['profile']['live']['adapters']>;
type Warn = (message: string) => void;
type Table = { [key: string]: unknown };

const table = (value: unknown): Table | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Table) : undefined;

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

/** The merged adapter blocks of a profile as this release reads them. */
export function withoutRemovedAdapterSettings(blocks: Blocks, warn: Warn): Blocks {
  const entries = Object.entries(blocks).map(([id, block]) => {
    const place = `[profile.live.adapters.${id}]`;
    const remedy = 'You can delete them.';
    return [id, withoutRemovedSettings(id, block, warn, { place, remedy })];
  });
  return Object.fromEntries(entries) as Blocks;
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
    const remedy = 'Saving a model or call setting removes them.';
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
