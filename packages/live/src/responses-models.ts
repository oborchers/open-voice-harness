import { InputError } from '@ovh/core/contracts';
import type { GptConnectionOptions } from './generated/provider-contracts';

type BackendEffort = NonNullable<GptConnectionOptions['backendEffort']>;
export type ResponsesEffort = Exclude<BackendEffort, 'provider-default'>;

const thinkingEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const responsesEfforts = ['none', ...thinkingEfforts] as const;

interface ResponsesModel {
  id: string;
  label: string;
  efforts: readonly ResponsesEffort[];
  default?: ResponsesEffort;
  source: string;
  checked: string;
}

/** What a profile without `responsesModel` uses, and what `ovh setup` writes. */
export const defaultResponsesModel = 'gpt-6-luna';

export const responsesModels: readonly [ResponsesModel, ...ResponsesModel[]] = [
  {
    id: defaultResponsesModel,
    label: 'GPT-6 Luna',
    efforts: responsesEfforts,
    default: 'medium',
    source: 'https://developers.openai.com/api/docs/models/gpt-6-luna',
    checked: '2026-12-13',
  },
  {
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    efforts: responsesEfforts,
    default: 'medium',
    source: 'https://developers.openai.com/api/docs/models/gpt-6.1-terra',
    checked: '2026-12-13',
  },
  {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    efforts: thinkingEfforts,
    source: 'https://developers.openai.com/api/docs/models/gpt-6.2-sol',
    checked: '2026-12-13',
  },
  {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    efforts: thinkingEfforts,
    source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra',
    checked: '2026-12-13',
  },
  {
    id: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    efforts: thinkingEfforts,
    source: 'https://developers.openai.com/api/docs/models/gpt-6-astra',
    checked: '2026-12-16',
  },
  {
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2 Astra',
    efforts: thinkingEfforts,
    source: 'https://developers.openai.com/api/docs/guides/deployment-checklist',
    checked: '2026-12-16',
  },
  {
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    efforts: thinkingEfforts,
    default: 'medium',
    source: 'https://developers.openai.com/api/docs/models/gpt-6.1-sol',
    checked: '2026-12-16',
  },
  {
    id: 'gpt-6-sol',
    label: 'GPT-6 Sol',
    efforts: responsesEfforts,
    default: 'medium',
    source: 'https://developers.openai.com/api/docs/models/gpt-6-sol',
    checked: '2026-12-16',
  },
];

export const responsesModel = (id: string) => responsesModels.find((model) => model.id === id);

export function validateResponsesEffort(model: string, effort: ResponsesEffort | undefined) {
  const known = responsesModel(model);
  if (effort !== undefined && known && !known.efforts.includes(effort))
    throw new InputError(`Reasoning effort "${effort}" is not supported by ${known.label}.`);
}
