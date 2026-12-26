import { removedGeminiModel } from './gemini-models';

const removedKeys = ['transport', 'audioFormat', 'interruptionSource'];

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
