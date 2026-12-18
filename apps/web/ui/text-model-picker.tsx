import { Check } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import type { LivePreferences } from './live-preferences';
import { reasoningSettings } from './reasoning-controls';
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

export function textLabel(selection: Selection) {
  return selection.model ?? 'Text model';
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
      <p className="text-sm text-muted">
        Applies to the next text reply, including attachments. Accepted messages keep their model.
        Calls and agent tasks keep their own models.
      </p>
      <CatalogStatus preferences={preferences} empty={!selection.options.length} />
      <ChoiceStatus choice={selection.choice} />
      <ModelOptions selection={selection} />
      <EffortOptions selection={selection} />
      {selection.override && (
        <p className="break-words text-xs text-muted">
          Current conversation choice: {selection.override}
        </p>
      )}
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
function EffortOptions({ selection }: { selection: Selection }) {
  const { choice } = selection;
  const value = choice.value;
  if (!value?.efforts?.length && !value?.reasoningEffort) return null;
  return (
    <div className="space-y-1">
      <p id="text-effort-label" className="text-sm font-medium">
        Reasoning effort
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

function CatalogStatus({ preferences, empty }: { preferences: LivePreferences; empty: boolean }) {
  const role = preferences.settings?.modelRoles?.dispatcher;
  const adapter = preferences.settings?.adapters.find(
    ({ descriptor }) => descriptor.id === preferences.settings?.selected,
  );
  const unavailable = (role?.catalog ?? adapter?.catalog) === 'unavailable';
  if (preferences.catalog === 'loading')
    return (
      <p role="status" className="text-sm text-muted">
        Loading available models… Your current choice stays in effect.
      </p>
    );
  if (preferences.catalog === 'failed' || unavailable)
    return (
      <div className="space-y-2">
        <p role="status" className="text-sm text-muted">
          Model list unavailable. Your current choice stays in effect.
        </p>
        <Button onClick={() => void preferences.refreshCatalog()}>Try again</Button>
      </div>
    );
  if (empty)
    return (
      <p role="status" className="text-sm text-muted">
        No alternative text models are available on this connection.
      </p>
    );
  return null;
}
