import { useId } from 'react';
import { Switch } from 'radix-ui';
import type { LivePreferences } from './live-preferences';
import { adapterChange, currentAdapter } from './adapter-change';
import { callScope } from './reasoning-picker';

const nextCall = 'Applies to the next call';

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

function ToggleRow({
  label,
  detail,
  checked,
  disabled,
  change,
}: {
  label: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  change: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <label htmlFor={id} className="min-w-0 cursor-pointer text-sm">
        {label}
      </label>
      <span id={`${id}-detail`} className="sr-only">
        {detail}
      </span>
      <Switch.Root
        id={id}
        aria-describedby={`${id}-detail`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={change}
        className="h-6 w-11 shrink-0 cursor-pointer rounded-full border border-muted bg-bg data-[state=checked]:border-action data-[state=checked]:bg-action disabled:cursor-default disabled:opacity-50"
      >
        <Switch.Thumb className="block size-4 translate-x-[3px] rounded-full bg-muted transition-transform motion-reduce:transition-none data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-on-action" />
      </Switch.Root>
    </div>
  );
}

function voiceFields(preferences: LivePreferences) {
  const { settings } = preferences;
  if (!settings) return { fields: [] };
  const current = currentAdapter(settings);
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
      {scope !== nextCall && <p className="pt-1 text-xs text-muted">{nextCall}</p>}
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
