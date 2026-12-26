/** The priced Gemini Live models, the default first. */
export const geminiModels = ['gemini-live-1'] as const;
export const geminiContextLimit = 131072;
/** Google lists it only for the old WebSocket API. */
export const removedGeminiModel = 'gemini-4-live';

export function isGeminiModel(model: string | undefined): boolean {
  return geminiModels.some((value) => value === model);
}
