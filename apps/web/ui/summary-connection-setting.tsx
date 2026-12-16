import { useState } from 'react';
import type {
  ModelConnectionOverride,
  ModelRoleOverrides,
  ModelRoleSettings,
} from '@ovh/core/contracts';
import { Button } from './button';
import { SettingSelect } from './setting-select';

type Control = NonNullable<ModelRoleSettings['summaryEnablement']>;
type Source = NonNullable<Control['credentialSource']>;
type Choice = NonNullable<Control['credentialChoices']>[number];
const names = { summary: 'configured summary', dispatcher: 'text', voice: 'voice' };

function sourceLabel(choice: Choice) {
  if (choice.label) return choice.label;
  const sources = [...new Set([choice.source, ...(choice.sharedWith ?? [])])];
  const uses = sources.filter((source) => source !== 'summary' || sources.length === 1);
  const label = uses.map((source) => names[source]).join(' + ');
  if (uses.length > 1) return `Shared connection (${label})`;
  return uses[0] === 'summary' ? 'Configured summary connection' : `Existing ${label} connection`;
}

export function SummaryConnectionSetting({
  control,
  overrides,
  disabled,
  save,
}: {
  control: Control;
  overrides: ModelConnectionOverride;
  disabled: boolean;
  save: (input: ModelRoleOverrides) => void;
}) {
  const source = control.credentialSource;
  const choices = control.credentialChoices ?? [];
  const revision = JSON.stringify([source, choices, overrides]);
  const [draft, setDraft] = useState<{ value: Source; revision: string }>();
  const selected = draft?.revision === revision ? draft.value : source;
  if (!source || !selected || choices.length === 0) return null;
  if (choices.length === 1)
    return (
      <p className="text-xs text-muted">
        {sourceLabel(choices[0]!)} supplies summaries and summary-model titles. Any charges use this
        connection.
      </p>
    );
  return (
    <div className="space-y-2">
      <SettingSelect
        label="Summary and title connection"
        value={selected}
        options={choices.map((choice) => ({
          value: choice.source,
          label: `${sourceLabel(choice)}${choice.available ? '' : ' (key unavailable)'}`,
          disabled: !choice.available,
        }))}
        disabled={disabled}
        change={(value) => setDraft({ value: value as Source, revision })}
      />
      <p className="text-xs text-muted">
        Summaries and summary-model titles use this existing API key. Any charges use the selected
        connection. Keys and shared uses are listed in API keys. An ongoing call keeps its original
        connection.
      </p>
      <Button
        disabled={disabled || selected === source}
        onClick={() => save({ summary: { ...overrides, credentialSource: selected } })}
      >
        Save background connection
      </Button>
    </div>
  );
}
