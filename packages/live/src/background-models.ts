import type { LiveAdapterDescriptor, ModelConfig } from '@ovh/core/contracts';
import { geminiDescriptor, gptDescriptor } from './adapter-descriptors';
import { geminiTextModels } from './gemini-models';
import { responsesModels } from './responses-models';

/** Titles and summaries of one voice provider. The models are fixed, so price and context are known. */
export interface BackgroundModels {
  /** Its API key is the only credential. */
  descriptor: LiveAdapterDescriptor;
  /** The list label of the model that titles and summarizes. */
  label: string;
  title: { config: ModelConfig; maxOutputTokens: number };
  summary: {
    config: ModelConfig;
    contextTokens: number;
    /** The provider's own output limit. */
    outputTokens: number;
    /** Sent with a cost limit so that one summary does not reserve the whole provider limit. */
    budgetOutputTokens?: number;
  };
}

// Limits from https://developers.openai.com/api/docs/models/gpt-6-luna and
// https://aistudio.google.com/docs/models/gemini-helium, checked 2026-12-26.
const openAiModel = {
  adapter: 'openai',
  model: responsesModels[0].id,
  stream: false,
  store: false,
};
const geminiModel = { adapter: 'google', model: geminiTextModels[0].id, stream: false };

const openAi: BackgroundModels = {
  descriptor: gptDescriptor,
  label: responsesModels[0].label,
  // Reasoning would use up the few title tokens before any text.
  title: { config: { ...openAiModel, reasoning_effort: 'none' }, maxOutputTokens: 128 },
  summary: { config: openAiModel, contextTokens: 1_050_000, outputTokens: 128_000 },
};

const gemini: BackgroundModels = {
  descriptor: geminiDescriptor,
  label: geminiTextModels[0].label,
  title: {
    config: {
      ...geminiModel,
      reasoning_effort: 'minimal',
      // A title prompt is sent once, so an implicit cache write would never be read.
      provider_options: { google: { cacheControl: { mode: 'OFF' } } },
    },
    maxOutputTokens: 1024,
  },
  summary: {
    config: { ...geminiModel, reasoning_effort: 'low' },
    contextTokens: 1_048_576,
    outputTokens: 65_536,
    budgetOutputTokens: 8192,
  },
};

export function backgroundModels(adapter: string | undefined): BackgroundModels | undefined {
  return [openAi, gemini].find(({ descriptor }) => descriptor.id === adapter);
}
