// TRANSITION CODE for the update from v0.14.0, see previous-release-text.ts in server.
//
// The adapter lines that OVH itself wrote and no longer reads. The server rewrites them.

/** Values that `ovh setup` wrote into the adapter block of a profile and that are gone. */
export const removedSetupValues = [
  { adapter: 'gemini-live', values: { transport: 'websocket', interruptionSource: 'provider' } },
];
/** Keys that Settings saved for an adapter and that are gone, whatever their value. */
export const removedSavedKeys = [
  { adapter: 'gpt-live', keys: ['transport', 'audioFormat', 'interruptionSource'] },
  { adapter: 'gemini-live', keys: ['transport', 'interruptionSource'] },
  { adapter: 'fake', keys: ['transport'] },
];
/** Models with a successor, as setup and Settings stored them. */
export const renamedModels = [
  { adapter: 'gemini-live', from: 'gemini-4-live', to: 'gemini-live-1' },
];
