import type { LivePreferences } from './live-preferences';
import { adapterChange, findAdapter } from './adapter-change';
import { callScope } from './reasoning-picker';
import { hasVoiceChoices } from './voice-choices';
import { ToggleRow } from './toggle-row';

const nextCall = 'Applies to the next call';

const keys = ['betweenCallMessagesSpoken'] as const;
const labels: Record<(typeof keys)[number], { label: string; detail: string }> = {
  betweenCallMessagesSpoken: {
    label: 'Read missed notices',
    detail: 'Read notices and questions from since the last call when it starts.',
  },
};

function voiceFields(preferences: LivePreferences) {
  const { settings } = preferences;
  if (!settings) return { fields: [] };
  const current = findAdapter(settings);
  if (!current) return { fields: [] };
  const fields = keys.flatMap((key) => {
    const field = current.descriptor.settings.find((entry) => entry.key === key);
    return field ? [{ key, field }] : [];
  });
  return { current, settings, fields };
}

/** The adapter offers at least one of the voice switches. */
export function hasVoiceToggles(preferences: LivePreferences) {
  return voiceFields(preferences).fields.length > 0;
}

/** The two voice switches beside the call model, saved like every adapter setting. */
export function VoiceToggles({
  preferences,
  inCall,
}: {
  preferences: LivePreferences;
  inCall: boolean;
}) {
  const { save, status } = preferences;
  const { current, settings, fields } = voiceFields(preferences);
  if (!current || !settings || fields.length === 0) return null;
  const { change } = adapterChange(settings, current, save);
  const scope = callScope(settings, inCall);
  return (
    <div role="group" aria-label="Voice options" className="border-t border-line pt-1">
      {scope !== nextCall && !hasVoiceChoices(preferences) && (
        <p className="pt-1 text-xs text-muted">{nextCall}</p>
      )}
      {fields.map(({ key, field }) => (
        <ToggleRow
          key={key}
          label={labels[key].label}
          detail={labels[key].detail}
          checked={(current.values[key] ?? field.default) === true}
          disabled={status.busy}
          change={(next) => change(key, next)}
        />
      ))}
    </div>
  );
}
