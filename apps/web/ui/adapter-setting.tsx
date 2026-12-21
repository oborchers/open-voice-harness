import { useId } from 'react';
import type { AdapterSettingValue, LiveAdapterDescriptor } from '@ovh/core/contracts';
import { SettingSelect } from './setting-select';
import { useDraft } from './settings-draft';
import { orderedVoices, voiceLabel } from './voice-options';

type Field = LiveAdapterDescriptor['settings'][number];
type Props = {
  field: Field;
  value: AdapterSettingValue | undefined;
  change: (value: AdapterSettingValue | undefined) => void;
  disabled: boolean;
  /** The call language, which puts the voices of that language first in a voice list. */
  callLanguage?: string | undefined;
};

export function AdapterSetting({ field, value, change, disabled, callLanguage }: Props) {
  const hint = useId();
  if (field.customChoice)
    return (
      <>
        <SettingInput
          {...{ field, value, change, disabled }}
          hint={hint}
          list={`${hint}-options`}
        />
        <datalist id={`${hint}-options`}>
          {listedOptions(field, callLanguage).map(({ value, label }) => (
            <option key={value} value={value} label={label} />
          ))}
        </datalist>
      </>
    );
  if (field.kind === 'choice') {
    const current = typeof value === 'string' ? value : '';
    const listed = field.options ?? [];
    const options =
      current && !listed.some((option) => option.value === current)
        ? [{ value: current, label: current }, ...listed]
        : listed;
    if (options.length === 1)
      return (
        <div className="space-y-1">
          <div className="text-sm font-medium">{field.label}</div>
          <div className="text-sm">{options[0]!.label}</div>
          <p className="text-xs text-muted">Only option for this provider</p>
        </div>
      );
    return (
      <div className="space-y-2">
        <SettingSelect
          label={field.label}
          value={current}
          options={options}
          disabled={disabled || options.length === 0}
          change={change}
        />
        {field.description && <p className="text-xs text-muted">{field.description}</p>}
      </div>
    );
  }
  if (field.kind === 'boolean')
    return (
      <label className="flex items-start gap-3 text-sm font-medium">
        <input
          type="checkbox"
          className="mt-1 accent-accent"
          checked={value === true}
          disabled={disabled}
          onChange={(event) => change(event.currentTarget.checked)}
        />
        <span>
          {field.label}
          {field.description && (
            <span className="mt-1 block text-xs font-normal text-muted">{field.description}</span>
          )}
        </span>
      </label>
    );
  return <SettingInput {...{ field, value, change, disabled }} hint={hint} />;
}

/** A voice list keeps the call language first and shows the accent, like the call panel. */
function listedOptions(field: Field, callLanguage: string | undefined) {
  const options = field.options ?? [];
  if (field.key !== 'voice') return options;
  return orderedVoices(options, callLanguage).map((voice) => ({
    value: voice.value,
    label: voiceLabel(voice),
  }));
}

function SettingInput({
  field,
  value,
  change,
  disabled,
  hint,
  list,
}: Props & { hint: string; list?: string }) {
  const numeric = field.kind === 'integer' || field.kind === 'number';
  const emptyValue = field.unlimitedAtZero ? 0 : field.default;
  const scale = field.displayScale ?? 1;
  const initial = initialValue(field, value, scale);
  const draft = useDraft({ text: initial });
  const save = (input: HTMLInputElement) => {
    if (!input.validity.valid) {
      input.reportValidity();
      return;
    }
    if (input.value.trim() === initial.trim()) return draft.reset();
    const next = numeric
      ? internalValue(input, field, scale, emptyValue)
      : input.value.trim() || undefined;
    // The field shows what will be saved, so the saved answer ends the draft.
    if (next === undefined) draft.reset();
    else draft.change({ text: initialValue(field, next, scale) });
    if (next !== value && (!numeric || next !== undefined)) change(next);
  };
  return (
    <label className="block min-w-0 space-y-2 text-sm font-medium">
      <span>
        {field.label}
        {field.unit ? ` (${field.unit})` : ''}
      </span>
      <input
        type={numeric ? 'number' : 'text'}
        list={list}
        value={draft.value.text}
        onChange={(event) => draft.change({ text: event.currentTarget.value })}
        disabled={disabled}
        min={field.minimum === undefined ? undefined : field.minimum / scale}
        max={field.maximum === undefined ? undefined : field.maximum / scale}
        step={field.step ?? (field.kind === 'number' || scale !== 1 ? 'any' : 1)}
        placeholder={field.unlimitedAtZero ? 'Unlimited' : undefined}
        aria-describedby={field.description ? hint : undefined}
        onBlur={(event) => save(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="h-11 w-full rounded-xl border border-line bg-raise px-3 text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
      />
      {field.description && (
        <span id={hint} className="block text-xs font-normal text-muted">
          {field.description}
        </span>
      )}
    </label>
  );
}

function initialValue(field: Field, value: AdapterSettingValue | undefined, scale: number) {
  if (field.unlimitedAtZero && value === 0) return '';
  return String(typeof value === 'number' ? value / scale : (value ?? ''));
}

function internalValue(
  input: HTMLInputElement,
  field: Field,
  scale: number,
  emptyValue: AdapterSettingValue | undefined,
): AdapterSettingValue | undefined {
  if (input.value === '') return emptyValue;
  const value = input.valueAsNumber * scale;
  return field.kind === 'integer' ? Math.round(value) : value;
}
