import type { RuntimeConfig } from '@ovh/core/contracts';
import { removedGeminiModel } from './gemini-models';

const removedKeys = ['transport', 'audioFormat', 'interruptionSource'];

type Blocks = NonNullable<RuntimeConfig['profile']['live']['adapters']>;

/** Lines that `ovh setup` of v0.14.0 wrote itself. */
const setupLines = {
  'gemini-live': { transport: 'websocket', interruptionSource: 'provider' },
};

/**
 * Drops those lines, with exactly those values, so that the written profile still starts. Any
 * other value stays for removedSettings to refuse.
 */
export function withoutSetupLines(blocks: Blocks, warn: (message: string) => void): Blocks {
  const kept = { ...blocks };
  for (const [adapter, lines] of Object.entries(setupLines)) {
    const block = { ...blocks[adapter] };
    const old = Object.entries(lines).filter(([key, value]) => block[key] === value);
    if (!old.length) continue;
    for (const [key] of old) delete block[key];
    kept[adapter] = block;
    const named = old.map(([key, value]) => `${key} = "${value}"`).join(', ');
    warn(`Ignoring ${named} in [profile.live.adapters.${adapter}]. You can delete them.`);
  }
  return kept;
}

/** Adapters for which v0.14.0 knew `delegation = "client"`. */
const clientAdapters = ['gpt-live', 'fake'];
const clientLines = ['delegation', 'clientReadOnly', 'confirmationTimeoutSeconds'];
/** The model that `ovh setup` stores. A client delegation profile named none. */
const defaultBackend = 'gpt-6-luna';

/** What a profile with client delegation could not do, which it still must not after the update. */
export type ClientDelegationLimit = { readOnly: boolean; block: string };

/**
 * Drops the lines of the removed client delegation, so that such a profile still starts. Under
 * that mode no Responses setting applied, so none of them applies now either.
 */
export function withoutClientDelegation(
  blocks: Blocks,
  warn: (message: string) => void,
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

/**
 * Settings of earlier versions are refused together, so one edit clears all of them. Returns the
 * message that names the lines to delete.
 */
export function removedSettings(
  adapter: string,
  declared: ReadonlySet<string>,
  values: Readonly<Record<string, unknown>>,
): string | undefined {
  const removed = Object.entries(values).filter(
    ([key, value]) =>
      (!declared.has(key) && removedKeys.includes(key)) ||
      (key === 'model' && value === removedGeminiModel),
  );
  const [first, ...rest] = removed;
  if (!first) return;
  const block = `[profile.live.adapters.${adapter}]`;
  const lines = removed.map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(', ');
  const change = rest.length
    ? `Delete from ${block}: ${lines}.`
    : `Delete the line "${first[0]} = ..." from ${block}.`;
  return `${change} This adapter always uses WebRTC.`;
}
