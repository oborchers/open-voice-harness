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
