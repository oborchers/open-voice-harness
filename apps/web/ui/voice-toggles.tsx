import type { LivePreferences } from './live-preferences';
import { adapterChange, currentAdapter } from './adapter-change';
import { SwitchRow } from './unlock-kit';

const keys = ['betweenCallMessagesSpoken', 'typedResponseSpoken'] as const;
const labels: Record<(typeof keys)[number], { label: string; detail: string }> = {
  betweenCallMessagesSpoken: {
    label: 'Read missed notices',
    detail: 'Read notices and questions from since the last call when it starts.',
  },
  typedResponseSpoken: {
    label: 'Speak typed replies',
    detail: 'Read text-model answers aloud during a call.',
  },
};

/** The two voice switches that belong beside the model choice, saved like every adapter setting. */
export function VoiceToggles({ preferences }: { preferences: LivePreferences }) {
  const { settings, save, status } = preferences;
  if (!settings) return null;
  const current = currentAdapter(settings);
  const { change } = adapterChange(settings, current, save);
  const fields = keys.flatMap((key) => {
    const field = current.descriptor.settings.find((entry) => entry.key === key);
    return field ? [{ key, field }] : [];
  });
  if (fields.length === 0) return null;
  return (
    <div
      className="divide-y divide-line border-t border-line"
      role="group"
      aria-label="Voice options"
    >
      {fields.map(({ key, field }) => (
        <SwitchRow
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
