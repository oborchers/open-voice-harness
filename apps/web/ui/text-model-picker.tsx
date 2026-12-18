import { Check } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import type { LivePreferences } from './live-preferences';
import { reasoningSettings } from './reasoning-controls';
import { CatalogStatus } from './catalog-status';
import { Button } from './button';
import { effortLabel } from './effort-label';

const inherited = 'conversation-default';

function textChoices(preferences: LivePreferences) {
  const { settings } = preferences;
  const connection = settings?.modelRoles?.dispatcher;
  if (connection?.catalog === 'unavailable') return [];
  if (connection)
    return connection.choices
      .filter((choice) => !('available' in choice) || choice.available !== false)
      .map(({ model, label }) => ({ model, label }));
  if (!settings?.typedInput?.selectable) return [];
  const adapter = settings.adapters.find(({ descriptor }) => descriptor.id === settings.selected);
  if (adapter?.catalog === 'unavailable') return [];
  return (reasoningSettings(settings)?.model.options ?? []).map(({ value, label }) => ({
    model: value,
    label,
  }));
}

export function pickerSelection(preferences: LivePreferences) {
  const { settings, textChoice: choice } = preferences;
  const options = textChoices(preferences);
  const current = choice.value;
  const override = current?.override ?? choice.pending;
  const profileModel = settings?.typedInput?.model;
  return {
    choice,
    options,
    override,
    model: override ?? current?.model ?? profileModel,
    defaultModel: current?.defaultModel ?? profileModel,
    selectable: current
      ? current.selectable
      : !!settings?.typedInput?.selectable || options.length > 1,
  };
}
export type Selection = ReturnType<typeof pickerSelection>;

export function hasTextChoice(selection: Selection) {
  return (
    !!selection.model ||
    selection.choice.loading ||
    !!selection.choice.problem ||
    !!selection.choice.value?.reasoningEffort
  );
}

/** A model is always shown by its list label, and by its ID only when the list lacks it. */
export function textLabel(selection: Selection) {
  const { model, options } = selection;
  return model ? (options.find((option) => option.model === model)?.label ?? model) : 'Text model';
}

/** The model and its thinking level, as one line for a collapsed section. */
export function textSummary(selection: Selection) {
  const value = selection.choice.value;
  const effort = value?.reasoningEffort ?? value?.defaultEffort;
  return effort ? `${textLabel(selection)} · ${effortLabel(effort)}` : textLabel(selection);
}

/** The text list failed to load. */
export function textCatalogProblem(preferences: LivePreferences) {
  const role = preferences.settings?.modelRoles?.dispatcher;
  const adapter = preferences.settings?.adapters.find(
    ({ descriptor }) => descriptor.id === preferences.settings?.selected,
  );
  return (
    preferences.catalog !== 'loading' &&
    (preferences.catalog === 'failed' || (role?.catalog ?? adapter?.catalog) === 'unavailable')
  );
}

/** Text replies choose independently from call reasoning, even on a shared connection. */
export function TextModelPanel({
  preferences,
  selection,
}: {
  preferences: LivePreferences;
  selection: Selection;
}) {
  return (
    <div className="space-y-3">
      <CatalogStatus
        preferences={preferences}
        unavailable={textCatalogProblem(preferences)}
        empty={selection.options.length ? undefined : 'No alternative text models are available.'}
      />
      <ChoiceStatus choice={selection.choice} />
      <ModelOptions selection={selection} />
      <EffortOptions selection={selection} listFailed={textCatalogProblem(preferences)} />
    </div>
  );
}

function ChoiceStatus({ choice }: { choice: Selection['choice'] }) {
  return (
    <>
      {choice.loading && (
        <p role="status" className="text-sm text-muted">
          Loading conversation choice…
        </p>
      )}
      {choice.problem && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-bad">
            {choice.problem}
          </p>
          <Button onClick={choice.reload}>Try again</Button>
        </div>
      )}
      {choice.value?.problem && (
        <p role="status" className="text-sm text-muted">
          {choice.value.problem}
        </p>
      )}
      {choice.busy && (
        <p role="status" className="text-sm text-muted">
          Saving text choice…
        </p>
      )}
    </>
  );
}

function ModelOptions({ selection }: { selection: Selection }) {
  const { choice, override, defaultModel, selectable, options } = selection;
  return (
    <RadioGroup.Root
      aria-label="Conversation text model"
      value={override ?? inherited}
      onValueChange={(value) => void choice.choose(value === inherited ? null : value)}
      disabled={choice.busy || choice.loading || !!choice.problem}
      className="space-y-1"
    >
      {(defaultModel || override) && (
        <ModelOption
          value={inherited}
          label={`Use default${defaultModel ? ` · ${defaultModel}` : ''}`}
        />
      )}
      {selectable &&
        options.map(({ model, label }) => <ModelOption key={model} value={model} label={label} />)}
    </RadioGroup.Root>
  );
}

function effortDefaultLabel(defaultEffort: string | undefined) {
  return `Use default · ${defaultEffort ? effortLabel(defaultEffort) : 'Provider default'}`;
}

/** Offered only when the chosen model supports an effort on this connection. */
function EffortOptions({
  selection,
  listFailed,
}: {
  selection: Selection;
  /** The model list failed, so the level in effect stays visible without its alternatives. */
  listFailed: boolean;
}) {
  const { choice } = selection;
  const value = choice.value;
  if (!value?.efforts?.length && !value?.reasoningEffort) {
    return listFailed && value?.defaultEffort ? (
      <p className="text-sm text-muted">Thinking · {effortLabel(value.defaultEffort)}</p>
    ) : null;
  }
  return (
    <div className="space-y-1">
      <p id="text-effort-label" className="text-sm font-medium">
        Thinking
      </p>
      <RadioGroup.Root
        aria-labelledby="text-effort-label"
        value={value.reasoningEffort ?? inherited}
        onValueChange={(next) => void choice.chooseEffort(next === inherited ? null : next)}
        disabled={choice.busy || choice.loading || !!choice.problem}
        className="space-y-1"
      >
        <ModelOption value={inherited} label={effortDefaultLabel(value.defaultEffort)} />
        {(value.efforts ?? []).map((effort) => (
          <ModelOption key={effort} value={effort} label={effortLabel(effort)} />
        ))}
      </RadioGroup.Root>
    </div>
  );
}

function ModelOption({ value, label }: { value: string; label: string }) {
  return (
    <RadioGroup.Item
      value={value}
      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-soft focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
    >
      <span className="min-w-0 break-words">{label}</span>
      <RadioGroup.Indicator>
        <Check className="size-4 shrink-0" aria-hidden="true" />
      </RadioGroup.Indicator>
    </RadioGroup.Item>
  );
}

