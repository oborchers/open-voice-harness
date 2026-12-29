import type { LivePreferences } from './live-preferences';
import { adapterChange, findAdapter } from './adapter-change';
import { callScope } from './reasoning-picker';
import { hasVoiceChoices } from './voice-choices';
import { ToggleRow } from './toggle-row';

const nextCall = 'Applies to the next call';

const keys = ['betweenCallMessagesSpoken', 'taskUpdatesSpoken'] as const;
const labels: Record<(typeof keys)[number], { label: string; detail: string }> = {
  betweenCallMessagesSpoken: {
    label: 'Read missed notices',
    detail: 'Read notices and questions from since the last call when it starts.',
  },
  taskUpdatesSpoken: {
    label: 'Task updates',
    detail: 'Say in one sentence what a running agent has found.',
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

/** Saved as the sound setting itself, so it applies at once. */
function WorkingSoundToggle({ preferences }: { preferences: LivePreferences }) {
  const { workingSound } = preferences;
  if (!workingSound) return null;
  return (
    <>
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
    </>
  );
}

/**
 * The switches beside the call model. The working sound comes first, so that no note about
 * the next call stands above it. The others are saved like every adapter setting.
 */
export function VoiceToggles({
  preferences,
  inCall,
}: {
  preferences: LivePreferences;
  inCall: boolean;
}) {
  if (!preferences.workingSound && !hasVoiceToggles(preferences)) return null;
  return (
    <div role="group" aria-label="Voice options" className="border-t border-line pt-1">
      <WorkingSoundToggle preferences={preferences} />
      <AdapterToggles preferences={preferences} inCall={inCall} />
    </div>
  );
}

function AdapterToggles({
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
    <>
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
    </>
  );
}
