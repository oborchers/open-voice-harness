import type { LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { reasoningSettings } from './reasoning-controls';
import { CatalogStatus } from './catalog-status';
import { Button } from './button';
import { PanelField } from './panel-field';
import { SettingSelect } from './setting-select';
import { effortLabel } from './effort-label';

const providerDefault = 'provider-default';

function textChoices(preferences: LivePreferences) {
  const { settings } = preferences;
  const connection = settings?.modelRoles?.dispatcher;
  if (connection?.catalog === 'unavailable') return [];
  if (connection)
    return connection.choices
      .filter((choice) => !('available' in choice) || choice.available !== false)
      .map(({ model, label }) => ({ model, label }));
  if (!settings?.typedInput?.selectable) return [];
  return providerChoices(settings) ?? adapterChoices(settings);
}

/** The models the server lists for the voice provider's text connection. */
function providerChoices({ modelRoles, typedInput }: LiveSettings) {
  const listed = modelRoles?.typed.choices;
  // During a call, text can still use the previous provider, whose models these are not.
  if (listed?.some(({ model }) => model === typedInput?.model))
    return listed.map(({ model, label }) => ({ model, label }));
}

/** The models of the adapter setting that the call shares with typed replies. */
function adapterChoices(settings: LiveSettings) {
  const adapter = settings.adapters.find(({ descriptor }) => descriptor.id === settings.selected);
  if (adapter?.catalog === 'unavailable') return [];
  return (reasoningSettings(settings)?.model.options ?? []).map(({ value, label }) => ({
    model: value,
    label,
  }));
}

function connectionChoice(preferences: LivePreferences, model: string | undefined) {
  const roles = preferences.settings?.modelRoles;
  const choices = roles?.dispatcher?.choices ?? roles?.typed.choices;
  return model ? choices?.find((choice) => choice.model === model) : undefined;
}

/** The level a shared call connection uses for a model, known before a conversation exists. */
function sharedDefault(preferences: LivePreferences, model: string | undefined) {
  const shared = reasoningSettings(preferences.settings);
  if (!shared?.sharesTyped || !model) return undefined;
  const set =
    shared.adapter.defaults[shared.effort.key] ?? shared.adapter.values[shared.effort.key];
  if (typeof set === 'string' && set !== 'provider-default') return set;
  const known = shared.effort.optionsBy?.defaults ?? {};
  return Object.hasOwn(known, model) && known[model] !== 'provider-default'
    ? known[model]
    : undefined;
}

/** The efforts a model supports, known before a conversation exists. */
function effortsOf(preferences: LivePreferences, model: string | undefined) {
  const listed = connectionChoice(preferences, model)?.efforts;
  if (listed) return listed;
  const shared = reasoningSettings(preferences.settings);
  const byModel = shared?.sharesTyped ? shared.effort.optionsBy?.options : undefined;
  return model && byModel && Object.hasOwn(byModel, model) ? byModel[model]! : [];
}

/** The level a model uses without a conversation choice, before a conversation exists. */
function homeDefaultEffort(preferences: LivePreferences, model: string | undefined) {
  const connection = preferences.settings?.modelRoles?.dispatcher;
  const configured =
    model === connection?.model
      ? (connection?.reasoningEffort ?? connection?.inheritedEffort)
      : undefined;
  return (
    configured ??
    connectionChoice(preferences, model)?.defaultEffort ??
    sharedDefault(preferences, model)
  );
}

/** The thinking level of the open conversation, or the pending one on the start page. */
function effortState(preferences: LivePreferences, model: string | undefined) {
  const { textChoice: choice } = preferences;
  const current = choice.value;
  return current
    ? {
        efforts: current.efforts ?? [],
        defaultEffort: current.defaultEffort,
        effortOverride: current.reasoningEffort,
      }
    : {
        efforts: effortsOf(preferences, model),
        defaultEffort: homeDefaultEffort(preferences, model),
        effortOverride: choice.pendingEffort ?? undefined,
      };
}

/** The model in effect, its default, and whether the user may pick another. */
function modelState(preferences: LivePreferences, optionCount: number) {
  const { settings, textChoice: choice } = preferences;
  const current = choice.value;
  const profileModel = settings?.typedInput?.model;
  const override = current?.override ?? choice.pending;
  return {
    override,
    model: override ?? current?.model ?? profileModel,
    defaultModel: current?.defaultModel ?? profileModel,
    selectable: current
      ? current.selectable
      : !!settings?.typedInput?.selectable || optionCount > 1,
  };
}

export function pickerSelection(preferences: LivePreferences) {
  const options = textChoices(preferences);
  const state = modelState(preferences, options.length);
  const { efforts, defaultEffort, effortOverride } = effortState(preferences, state.model);
  return {
    choice: preferences.textChoice,
    options,
    ...state,
    efforts,
    defaultEffort,
    effortOverride,
    /** The level in effect, whether chosen or the default. */
    effort: effortOverride ?? defaultEffort ?? preferences.textChoice.value?.effort,
    effortsOf: (next: string) => effortsOf(preferences, next),
  };
}
export type Selection = ReturnType<typeof pickerSelection>;

export function hasTextChoice(selection: Selection) {
  return (
    !!selection.model ||
    selection.choice.loading ||
    !!selection.choice.problem ||
    selection.efforts.length > 0 ||
    !!selection.effortOverride
  );
}

/** A model is always shown by its list label, and by its ID only when the list lacks it. */
export function textLabel(selection: Selection) {
  const { model, options } = selection;
  return model ? (options.find((option) => option.model === model)?.label ?? model) : 'Text model';
}

/** The model and its thinking level, as one line for a collapsed section. */
export function textSummary(selection: Selection) {
  const effort = selection.effort;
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
  const { choice } = selection;
  return (
    <div className="space-y-3" aria-busy={choice.loading || choice.busy || undefined}>
      <CatalogStatus
        loading={preferences.catalog === 'loading'}
        retry={() => void preferences.refreshCatalog()}
        unavailable={textCatalogProblem(preferences)}
        empty={selection.options.length ? undefined : 'No alternative text models are available.'}
      />
      <ChoiceStatus choice={choice} />
      <ModelOptions selection={selection} />
      <EffortOptions selection={selection} />
    </div>
  );
}

/** A failed load keeps its message and retry. Loading and saving only dim the fields. */
function ChoiceStatus({ choice }: { choice: Selection['choice'] }) {
  return (
    <>
      {(choice.loading || choice.busy) && (
        <p role="status" className="sr-only">
          {choice.loading ? 'Loading' : 'Saving'}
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
    </>
  );
}

function modelName(options: Selection['options'], model: string) {
  return options.find((option) => option.model === model)?.label ?? model;
}

function ModelOptions({ selection }: { selection: Selection }) {
  const { choice, model, defaultModel, selectable, options } = selection;
  const shown = selectable ? options : [];
  const choices = [
    ...[model, defaultModel]
      .filter((known, at, all): known is string => !!known && all.indexOf(known) === at)
      .filter((known) => !shown.some((option) => option.model === known))
      .map((known) => ({ model: known, label: modelName(options, known) })),
    ...shown,
  ].map(({ model: value, label }) => ({ value, label }));
  return (
    <PanelField title="Model">
      <SettingSelect
        hideLabel
        label="Text model"
        value={model ?? ''}
        options={choices}
        change={(value) =>
          void choice.choose(value === defaultModel ? null : value, selection.effortsOf(value))
        }
        disabled={!selectable || choice.busy || choice.loading || !!choice.problem}
        pending={choice.loading && !model}
      />
    </PanelField>
  );
}

/** Offered whenever the model supports an effort, on the start page too. */
function EffortOptions({ selection }: { selection: Selection }) {
  const { choice, efforts, effort, defaultEffort } = selection;
  // While the choice loads, the field already holds its place, so the panel does not grow.
  if (!efforts.length && !selection.effortOverride && !choice.loading) return null;
  const value = effort ?? providerDefault;
  const options = [...(effort && !efforts.includes(effort) ? [effort] : []), ...efforts].map(
    (next) => ({ value: next, label: effortLabel(next) }),
  );
  return (
    <PanelField title="Thinking">
      <SettingSelect
        hideLabel
        label="Text thinking"
        value={value}
        options={
          defaultEffort
            ? options
            : [{ value: providerDefault, label: 'Provider default' }, ...options]
        }
        change={(next) =>
          void choice.chooseEffort(next === providerDefault || next === defaultEffort ? null : next)
        }
        disabled={choice.busy || choice.loading || !!choice.problem}
        pending={choice.loading && !effort}
      />
    </PanelField>
  );
}
