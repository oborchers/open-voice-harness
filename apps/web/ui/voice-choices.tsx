import type { LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { adapterChange, findAdapter } from './adapter-change';
import { PanelField } from './panel-field';
import { SettingSelect } from './setting-select';
import { callScope } from './reasoning-picker';
import { eagernessChoices, providerDefault } from './voice-options';
import { VoicePicker, type VoiceQuery } from './voice-picker';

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
  const { settings, current, voice, eagerness } = voiceFields(preferences);
  if (!settings || !current || (!voice && !eagerness)) return null;
  return (
    <div role="group" aria-label="Voice choices" className="space-y-3">
      {callScope(settings, inCall) !== nextCall && <p className="text-xs text-muted">{nextCall}</p>}
      <div className={voice && eagerness ? 'grid grid-cols-2 gap-3' : 'grid gap-3'}>
        {voice && (
          <VoiceSetting
            settings={current}
            callLanguage={callLanguage(preferences)}
            query={preferences.voiceQuery(current.descriptor.id)}
            disabled={preferences.status.busy}
            change={adapterChange(settings, current, preferences.save).change}
            panelClass="order-last col-span-full"
          />
        )}
        {eagerness && <PauseField preferences={preferences} />}
      </div>
    </div>
  );
}

/** The voice of one provider, the same field in the call panel and in Settings. */
export function VoiceSetting({
  settings,
  callLanguage,
  query,
  disabled,
  change,
  panelClass,
}: {
  settings: LiveSettings['adapters'][number];
  callLanguage: string | undefined;
  query: VoiceQuery;
  disabled: boolean;
  change: (key: string, value: string | undefined) => void;
  panelClass?: string;
}) {
  const field = settings.descriptor.settings.find(({ key }) => key === 'voice');
  if (!field) return null;
  const id = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  return (
    <VoicePicker
      // Another provider has other voices and another open list.
      key={settings.descriptor.id}
      value={id(settings.values['voice'])}
      listed={field.options ?? []}
      profileVoice={id(settings.defaults['voice'])}
      callLanguage={callLanguage}
      query={query}
      custom={field.customChoice === true}
      disabled={disabled}
      change={(value) => change('voice', value)}
      {...(panelClass ? { panelClass } : {})}
    />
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
        options={eagernessChoices(
          typeof current.defaults['speechEagerness'] === 'string'
            ? current.defaults['speechEagerness']
            : undefined,
        )}
        disabled={preferences.status.busy}
        change={(next) => change('speechEagerness', next === providerDefault ? undefined : next)}
      />
    </PanelField>
  );
}
