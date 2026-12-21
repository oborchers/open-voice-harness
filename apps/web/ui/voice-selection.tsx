import { useRef } from 'react';
import type {
  LiveAdapterSettings,
  LiveSettingField,
  LiveSettings,
  LiveVoiceSelection,
} from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { Button } from './button';
import { CustomModel } from './reasoning-controls';
import { SettingSelect } from './setting-select';
import { pathOf } from './settings/pages';
import { useCustomEntry } from './settings-draft';

type Props = {
  settings: LiveSettings;
  current: LiveAdapterSettings;
  changes: LivePreferences;
  navigate: (path: string) => void;
};

const transports = { webrtc: 'WebRTC', websocket: 'WebSocket' };

function description(voice: LiveVoiceSelection, adapter?: LiveAdapterSettings) {
  return [adapter?.descriptor.label ?? voice.adapter, voice.model, transports[voice.transport]]
    .filter(Boolean)
    .join(' · ');
}

function restoreVoice(
  voice: LiveVoiceSelection,
  adapter: LiveAdapterSettings,
  save: Props['changes']['save'],
) {
  const overrides = { ...adapter.overrides };
  for (const [key, value] of Object.entries({ model: voice.model, transport: voice.transport })) {
    if (value === undefined || value === adapter.defaults[key]) delete overrides[key];
    else overrides[key] = value;
  }
  save({
    adapter: voice.adapter,
    adapters: {
      [voice.adapter]: { configVersion: adapter.descriptor.configVersion, values: overrides },
    },
  });
}

function CurrentVoice({ settings, current, changes }: Omit<Props, 'navigate'>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { displayedCall, status, save } = changes;
  const voice = displayedCall?.voice;
  if (!voice) return null;
  const activeAdapter = settings.adapters.find(({ descriptor }) => descriptor.id === voice.adapter);
  const { model, transport } = current.values;
  const pending =
    voice.adapter !== current.descriptor.id ||
    voice.model !== model ||
    voice.transport !== transport;
  const reasoning = settings.callReasoning;
  return (
    <section
      className="space-y-2 border-b border-line pb-4"
      aria-labelledby="current-voice-heading"
    >
      <h4 id="current-voice-heading" ref={heading} tabIndex={-1} className="text-sm font-medium">
        Current call
      </h4>
      <p className="text-sm break-words">
        {description(voice, activeAdapter)}
        {displayedCall.state === 'connecting' && <span className="text-muted"> · Connecting</span>}
      </p>
      {reasoning && !reasoning.usesVoiceModel && displayedCall.state !== 'connecting' && (
        <p className="text-xs break-words text-muted">Call reasoning · {reasoning.model}</p>
      )}
      {pending && activeAdapter?.selectable && (
        <Button
          variant="ghost"
          disabled={status.busy}
          onClick={() => {
            heading.current?.focus();
            restoreVoice(voice, activeAdapter, save);
          }}
        >
          Cancel voice change
        </Button>
      )}
    </section>
  );
}

export function VoiceProvider({ settings, current, changes, navigate }: Props) {
  const apiKeys = pathOf('api-keys');
  return (
    <div className="space-y-4">
      <CurrentVoice {...{ settings, current, changes }} />
      <section className="space-y-2" aria-labelledby="next-voice-heading">
        <h4 id="next-voice-heading" className="text-xs font-medium text-muted">
          Next call
        </h4>
        <SettingSelect
          label="Voice provider"
          value={settings.selected}
          options={settings.adapters.map(({ descriptor, selectable }) => ({
            value: descriptor.id,
            label: selectable ? descriptor.label : `${descriptor.label} (unavailable)`,
            disabled: !selectable,
          }))}
          change={(adapter) => changes.save({ adapter })}
          disabled={changes.status.busy}
        />
        {settings.adapters
          .filter(({ selectable }) => !selectable)
          .map(({ descriptor, issues }) => (
            <p key={descriptor.id} className="text-xs break-words text-muted">
              {descriptor.label}: {issues[0]}
            </p>
          ))}
        <a
          href={apiKeys}
          className="inline-flex min-h-11 items-center text-sm text-accent underline"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigate(apiKeys);
          }}
        >
          Manage voice provider API keys
        </a>
        <div className="space-y-1">
          <Button
            variant="ghost"
            disabled={changes.status.busy || changes.catalog === 'loading'}
            onClick={() => void changes.refreshCatalog()}
          >
            {changes.catalog === 'loading'
              ? 'Checking available models…'
              : 'Refresh available models'}
          </Button>
          {(changes.catalog === 'failed' || changes.catalog === 'partial') && (
            <p role="status" className="text-xs text-muted">
              Some model lists could not be refreshed. Your saved settings still apply. Try again.
            </p>
          )}
        </div>
        {current.catalog === 'ready' &&
          !current.descriptor.settings.find(({ key }) => key === 'model')?.options?.length && (
            <p role="status" className="text-xs text-muted">
              This connection lists no suitable voice models. The configured model is{' '}
              {String(current.values['model'] ?? 'unset')}.
            </p>
          )}
      </section>
    </div>
  );
}

export function VoiceModel({
  field,
  value,
  disabled,
  change,
}: {
  field: LiveSettingField;
  value: string;
  disabled: boolean;
  change: (value: string) => void;
}) {
  const entry = useCustomEntry(value);
  const listed = field.options ?? [];
  const custom = !!value && !listed.some((option) => option.value === value);
  const options = listed.map((option) => ({
    value: `model:${option.value}`,
    label: option.label,
  }));
  return (
    <div className="space-y-2">
      <SettingSelect
        label={field.label}
        value={entry.open ? 'custom' : `model:${value}`}
        options={[...options, { value: 'custom', label: 'Enter a custom model ID…' }]}
        disabled={disabled}
        change={(selection) => {
          entry.show(selection === 'custom');
          if (selection !== 'custom') change(selection.slice('model:'.length));
        }}
      />
      {field.description && <p className="text-xs text-muted">{field.description}</p>}
      {entry.open && (
        <CustomModel
          initial={custom ? value : ''}
          disabled={disabled}
          save={(model) => {
            entry.send(model);
            change(model);
          }}
        />
      )}
    </div>
  );
}
