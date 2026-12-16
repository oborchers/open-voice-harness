import { ChevronDown, Check } from 'lucide-react';
import { Popover, RadioGroup } from 'radix-ui';
import type { LivePreferences } from './live-preferences';
import { reasoningSettings } from './reasoning-controls';
import { Button } from './button';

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

function pickerSelection(preferences: LivePreferences) {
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
type Selection = ReturnType<typeof pickerSelection>;

/** Text replies choose independently from call reasoning, even on a shared connection. */
export function TextModelPicker({
  preferences,
  disabled,
  inCall,
}: {
  preferences: LivePreferences;
  disabled: boolean;
  inCall: boolean;
}) {
  const selection = pickerSelection(preferences);
  const { choice, model, selectable, override } = selection;
  if (!model && !choice.loading && !choice.problem) return null;
  const label = `${inCall ? 'Text · ' : ''}${model ?? 'Text model'}`;
  if (!selectable && !override && !choice.loading && !choice.problem)
    return (
      <p className="flex min-h-9 min-w-0 items-center px-2 text-sm text-muted">
        <span className="truncate">{label}</span>
      </p>
    );
  return (
    <div className="min-w-0 pb-1">
      <Popover.Root
        onOpenChange={(open) => {
          if (open) void preferences.loadCatalog();
        }}
      >
        <Popover.Trigger
          type="button"
          disabled={disabled || choice.busy}
          aria-label="Choose text model for this conversation"
          className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full px-2 text-sm font-medium text-muted hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:min-h-11"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <TextModelMenu preferences={preferences} selection={selection} />
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

function TextModelMenu({
  preferences,
  selection,
}: {
  preferences: LivePreferences;
  selection: Selection;
}) {
  return (
    <Popover.Content
      side="top"
      align="start"
      sideOffset={8}
      collisionPadding={16}
      aria-label="Text model for this conversation"
      className="z-[60] w-[min(21rem,calc(100vw-2rem))] space-y-3 rounded-2xl border border-line bg-raise p-4 text-ink shadow-lg max-h-[var(--radix-popover-content-available-height)] overflow-y-auto"
    >
      <p className="text-sm font-medium">Text model for this conversation</p>
      <p className="text-sm text-muted">
        Applies to the next text reply, including attachments. Accepted messages keep their model.
        Calls and agent tasks keep their own models.
      </p>
      <CatalogStatus preferences={preferences} empty={!selection.options.length} />
      <ChoiceStatus choice={selection.choice} />
      <ModelOptions selection={selection} />
      {selection.override && (
        <p className="break-words text-xs text-muted">
          Current conversation choice: {selection.override}
        </p>
      )}
    </Popover.Content>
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
