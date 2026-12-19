import type { LivePreferences } from './live-preferences';
import { adapterChange, findAdapter } from './adapter-change';
import { SettingSelect } from './setting-select';
import { callScope } from './reasoning-picker';
import {
  eagernessChoices,
  providerDefault,
  voiceChoices,
  voiceSummary,
  type VoiceOption,
} from './voice-options';

/** The call language that the voice list sorts by: the saved one, else the profile default. */
export const nextCall = 'Applies to the next call';

function callLanguage(preferences: LivePreferences): string | undefined {
  const { language } = preferences.settings ?? {};
  return language?.value ?? language?.default;
}

function voiceFields(preferences: LivePreferences) {
  const { settings } = preferences;
  const current = settings && findAdapter(settings);
  if (!settings || !current) return {};
  const find = (key: string) => current.descriptor.settings.find((field) => field.key === key);
  const visible = (field: ReturnType<typeof find>) =>
    field !== undefined &&
    (!field.visibleWhen || current.values[field.visibleWhen.key] === field.visibleWhen.value);
  const voice = find('voice');
  const eagerness = find('speechEagerness');
  return {
    settings,
    current,
    voice: voice?.options ? voice : undefined,
    eagerness: visible(eagerness) ? eagerness : undefined,
  };
}

/** The value that a cleared choice returns to, named so the first entry does not claim the provider default. */
function inherited(value: unknown, voices: readonly VoiceOption[] = []) {
  if (typeof value !== 'string' || !value) return undefined;
  return voiceSummary(voices, value)?.split(' · ')[0] ?? value;
}

function summaryProps(voices: readonly VoiceOption[], voiceId: string | undefined) {
  const valueLabel = voiceSummary(voices, voiceId);
  return valueLabel ? { valueLabel } : {};
}

/** The adapter offers a voice list or a speech eagerness for the chosen model. */
export function hasVoiceChoices(preferences: LivePreferences) {
  const { voice, eagerness } = voiceFields(preferences);
  return voice !== undefined || eagerness !== undefined;
}

/**
 * The voice and the pause before a reply, beside the call model. Both save like every adapter
 * setting and apply from the next call, because the provider fixes them at startup.
 */
export function VoiceChoices({
  preferences,
  inCall = false,
}: {
  preferences: LivePreferences;
  inCall?: boolean;
}) {
  const { save, status } = preferences;
  const { settings, current, voice, eagerness } = voiceFields(preferences);
  if (!settings || !current || (!voice && !eagerness)) return null;
  const { change } = adapterChange(settings, current, save);
  const voices: readonly VoiceOption[] = voice?.options ?? [];
  const chosenVoice = current.values['voice'];
  const voiceId = typeof chosenVoice === 'string' && chosenVoice ? chosenVoice : undefined;
  const chosenEagerness = current.values['speechEagerness'];
  return (
    <div role="group" aria-label="Voice choices" className="space-y-3">
      {callScope(settings, inCall) !== nextCall && <p className="text-xs text-muted">{nextCall}</p>}
      {voice && (
        <SettingSelect
          label="Voice"
          value={voiceId ?? providerDefault}
          {...summaryProps(voices, voiceId)}
          options={voiceChoices(
            voices,
            callLanguage(preferences),
            voiceId,
            inherited(current.defaults['voice'], voices),
          )}
          disabled={status.busy}
          change={(next) => change('voice', next === providerDefault ? undefined : next)}
        />
      )}
      {eagerness && (
        <SettingSelect
          label="Pause before replying"
          value={typeof chosenEagerness === 'string' ? chosenEagerness : providerDefault}
          options={eagernessChoices(inherited(current.defaults['speechEagerness']))}
          disabled={status.busy}
          change={(next) => change('speechEagerness', next === providerDefault ? undefined : next)}
        />
      )}
    </div>
  );
}
