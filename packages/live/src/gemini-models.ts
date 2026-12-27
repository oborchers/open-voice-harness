/**
 * The priced Gemini Live models, the default first. Only these are offered; any other ID can be
 * entered by hand. Google also connects `gemini-live-duplex-1` over WebRTC, but documents no text
 * input for it, so notices and agent results would not reach its calls, and OVH has no price for it.
 * https://aistudio.google.com/docs/live-api/live-interactions#supported-models
 */
export const geminiModels = ['gemini-live-1'] as const;
export const geminiContextLimit = 131072;
/** Google lists it only for the old WebSocket API. */
export const removedGeminiModel = 'gemini-4-live';

export function isGeminiModel(model: string | undefined): boolean {
  return geminiModels.some((value) => value === model);
}

// Text models for typed messages, checked 2026-12-26. Gemini cannot turn thinking off.
// https://aistudio.google.com/docs/thinking
const geminiEfforts = ['low', 'medium', 'high'] as const;

export const geminiTextModels = [
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    efforts: ['minimal', ...geminiEfforts, 'xhigh'],
    default: 'high',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    efforts: [...geminiEfforts, 'xhigh'],
    default: 'high',
  },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: geminiEfforts, default: 'medium' },
] as const;
