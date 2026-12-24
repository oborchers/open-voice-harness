/**
 * The priced Gemini Live models, the default first. Both share the context window and the standard
 * token rates, and accept a tool update during a call.
 */
export const geminiModels = ['gemini-live-1', 'gemini-4-live'] as const;
export const geminiContextLimit = 131072;

export function isGeminiModel(model: string | undefined): boolean {
  return geminiModels.some((value) => value === model);
}
