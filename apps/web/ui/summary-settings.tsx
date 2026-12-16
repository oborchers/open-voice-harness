import { useState } from 'react';
import type {
  ModelConnectionOverride,
  ModelRoleOverrides,
  ModelRoleSettings,
} from '@ovh/core/contracts';
import { Button } from './button';
import { SettingSelect } from './setting-select';
import { SummaryConnectionSetting } from './summary-connection-setting';

type Control = NonNullable<ModelRoleSettings['summaryEnablement']>;

export function SummarySettings({
  control,
  overrides,
  disabled,
  save,
}: {
  control: Control | undefined;
  overrides: ModelConnectionOverride;
  disabled: boolean;
  save: (input: ModelRoleOverrides) => void;
}) {
  const [draft, setDraft] = useState<{ value: boolean; revision: string }>();
  if (!control) return null;
  const revision = JSON.stringify(control);
  const enabled = draft?.revision === revision ? draft.value : control.enabled;
  return (
    <section className="space-y-2">
      <SettingSelect
        label="Conversation summaries"
        value={enabled ? 'on' : 'off'}
        options={[
          { value: 'off', label: 'Off (no summary requests)' },
          { value: 'on', label: 'On (use the summary model)', disabled: !control.available },
        ]}
        disabled={disabled}
        change={(value) => setDraft({ value: value === 'on', revision })}
      />
      <p className="text-xs text-muted">
        From the next call, transcript updates can trigger model requests that may incur costs.
        Turning summaries off keeps model titles available.
      </p>
      <SummaryConnectionSetting
        control={control}
        overrides={overrides}
        disabled={disabled}
        save={save}
      />
      {control.problem && <p className="text-xs text-muted">{control.problem}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={disabled || enabled === control.enabled || (enabled && !control.available)}
          onClick={() => save({ summaries: enabled })}
        >
          Save summary setting
        </Button>
        {control.overridden && (
          <Button variant="ghost" disabled={disabled} onClick={() => save({ summaries: null })}>
            Reset summary setting
          </Button>
        )}
      </div>
      <p className="text-xs text-muted">
        Profile default: {control.inherited ? 'on' : 'off'}. An ongoing call keeps its current
        summary setting.
      </p>
    </section>
  );
}
