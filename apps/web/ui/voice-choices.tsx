import type { LivePreferences } from './live-preferences';
import { adapterChange, findAdapter } from './adapter-change';
import { PanelField } from './panel-field';
import { SettingSelect } from './setting-select';
import { callScope } from './reasoning-picker';
import { ToggleRow } from './voice-toggles';
import {
  eagernessChoices,
  providerDefault,
  voiceChoices,
  voiceSummary,
  type VoiceOption,
} from './voice-options';

const nextCall = 'Applies to the next call';

/** The call language that the voice list sorts by: the saved one, else the profile default. */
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

/** The adapter offers a voice list or a speech eagerness for the chosen model. */
export function hasVoiceChoices(preferences: LivePreferences) {
  const { voice, eagerness } = voiceFields(preferences);
  return voice !== undefined || eagerness !== undefined;
}

/** Saved as the sound setting itself, so it applies at once. */
export function WorkingSoundToggle({ preferences }: { preferences: LivePreferences }) {
  const { workingSound } = preferences;
  if (!workingSound) return null;
  return (
    <div role="group" aria-label="Call sounds">
      <ToggleRow
        label="Working sound"
        detail="A quiet tone while work runs. A running call follows at once."
        checked={workingSound.checked}
        disabled={workingSound.disabled}
        change={workingSound.change}
      />
      {workingSound.error && (
        <p role="alert" className="text-xs text-bad">
          {workingSound.error}
        </p>
      )}
    </div>
  );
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
  const { settings, current, voice, eagerness } = voiceFields(preferences);
  if (!settings || !current || (!voice && !eagerness)) return null;
  return (
    <div role="group" aria-label="Voice choices" className="space-y-3">
      {callScope(settings, inCall) !== nextCall && <p className="text-xs text-muted">{nextCall}</p>}
      <div className={voice && eagerness ? 'grid grid-cols-2 gap-3' : 'grid gap-3'}>
        {voice && <VoiceField preferences={preferences} voice={voice} />}
        {eagerness && <PauseField preferences={preferences} />}
      </div>
    </div>
  );
}

type Field = NonNullable<ReturnType<typeof voiceFields>['voice']>;

function VoiceField({ preferences, voice }: { preferences: LivePreferences; voice: Field }) {
  const { settings, current } = voiceFields(preferences);
  if (!settings || !current) return null;
  const { change } = adapterChange(settings, current, preferences.save);
  const voices: readonly VoiceOption[] = voice.options ?? [];
  const chosen = current.values['voice'];
  const voiceId = typeof chosen === 'string' && chosen ? chosen : undefined;
  return (
    <PanelField title="Voice">
      <SettingSelect
        label="Voice"
        hideLabel
        wideList
        value={voiceId ?? providerDefault}
        valueLabel={voiceSummary(voices, voiceId) ?? 'Default'}
        options={voiceChoices(
          voices,
          callLanguage(preferences),
          voiceId,
          inherited(current.defaults['voice'], voices),
        )}
        disabled={preferences.status.busy}
        change={(next) => change('voice', next === providerDefault ? undefined : next)}
      />
    </PanelField>
  );
}

function PauseField({ preferences }: { preferences: LivePreferences }) {
  const { settings, current } = voiceFields(preferences);
  if (!settings || !current) return null;
  const { change } = adapterChange(settings, current, preferences.save);
  const chosen = current.values['speechEagerness'];
  const set = typeof chosen === 'string';
  return (
    <PanelField title="Pause before replying">
      <SettingSelect
        label="Pause before replying"
        hideLabel
        {...(set ? {} : { valueLabel: 'Default' })}
        value={set ? chosen : providerDefault}
        options={eagernessChoices(inherited(current.defaults['speechEagerness']))}
        disabled={preferences.status.busy}
        change={(next) => change('speechEagerness', next === providerDefault ? undefined : next)}
      />
    </PanelField>
  );
}
