import type { RegisteredLiveAdapter, RuntimeConfig, SelectedLive } from '@ovh/core/contracts';
import { textModelList } from '@ovh/live';
import { providerBackground, summariesEnabled, titlesEnabled } from './background-roles';
import { checkedProviderModels } from './model-check';
import { textModelConnection } from './typed-model';

type Profile = RuntimeConfig['profile'];
type Check = { status: 'OK' | 'FAIL'; message: string };

/** The text models that run on the voice provider's key: typed replies, titles and summaries. */
function textModels(profile: Profile, live: SelectedLive): string[] {
  const typed = textModelConnection(profile, live);
  const background = providerBackground(profile);
  return [
    ...new Set([
      ...(typed?.source === 'live-adapter' ? [typed.config.model] : []),
      ...(background && titlesEnabled(profile) ? [background.title.config.model] : []),
      ...(background && summariesEnabled(profile) ? [background.summary.config.model] : []),
    ]),
  ];
}

export async function textModelChecks(
  profile: Profile,
  live: SelectedLive,
  definition: RegisteredLiveAdapter,
  key: string,
): Promise<Check[]> {
  const listModels = textModelList(definition.descriptor.id);
  const needed = textModels(profile, live);
  if (!listModels || !needed.length) return [];
  let listed: string[];
  try {
    listed = await checkedProviderModels(key, { ...definition, listModels });
  } catch {
    return [
      {
        status: 'FAIL',
        message: 'Could not load the text model list. Check the network and provider status.',
      },
    ];
  }
  return needed.map((model) =>
    listed.includes(model)
      ? { status: 'OK', message: `${definition.descriptor.label} listed the text model ${model}.` }
      : {
          status: 'FAIL',
          message: `${definition.descriptor.label} did not list the text model ${model}. Typed replies, titles or summaries need it. Grant the key access to it.`,
        },
  );
}
