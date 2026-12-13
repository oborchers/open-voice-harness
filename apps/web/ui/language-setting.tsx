import { useState } from 'react';
import type { LiveSettings } from '@ovh/core/contracts';
import { Button } from './button';
import { SettingSelect } from './setting-select';

const names = new Intl.DisplayNames(['en'], { type: 'language' });
const label = (tag: string) => {
  try {
    return names.of(tag) ?? tag;
  } catch {
    return tag;
  }
};

export function LanguageSetting({
  settings,
  disabled,
  save,
}: {
  settings: NonNullable<LiveSettings['language']>;
  disabled: boolean;
  save: (language: string | null) => void;
}) {
  const { value, overridden } = settings;
  const [custom, setCustom] = useState(false);
  const known = value !== undefined && settings.options.includes(value);
  const useCustom = custom || (value !== undefined && !known);
  const options = settings.options
    .map((tag) => ({ value: `tag:${tag}`, label: label(tag) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div className="space-y-2">
      <SettingSelect
        label="Language"
        value={useCustom ? 'custom' : known ? `tag:${value}` : 'default'}
        options={[
          ...(!settings.default
            ? [{ value: 'default', label: 'Provider default' }]
            : [{ value: 'default', label: `Profile default (${label(settings.default)})` }]),
          ...options,
          { value: 'custom', label: 'Custom language' },
        ]}
        disabled={disabled}
        change={(choice) => {
          setCustom(choice === 'custom');
          if (choice === 'custom') return;
          const language = choice === 'default' ? null : choice.slice(4);
          if (language === null ? overridden : language !== value)
            save(language === settings.default ? null : language);
        }}
      />
      {useCustom && (
        <CustomLanguage
          key={value}
          value={known ? undefined : value}
          disabled={disabled}
          save={save}
        />
      )}
    </div>
  );
}

function CustomLanguage({
  value,
  disabled,
  save,
}: {
  value: string | undefined;
  disabled: boolean;
  save: (language: string) => void;
}) {
  const [tag, setTag] = useState(value ?? '');
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save(tag.trim());
      }}
    >
      <label className="block min-w-0 flex-1 space-y-2 text-sm font-medium">
        <span>Language tag</span>
        <input
          className="h-11 w-full rounded-xl border border-line bg-raise px-3 text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
          value={tag}
          placeholder="de-DE"
          pattern="[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*"
          maxLength={255}
          required
          disabled={disabled}
          onChange={(event) => setTag(event.currentTarget.value)}
        />
      </label>
      <Button type="submit" disabled={disabled || tag.trim() === value || !tag.trim()}>
        Save
      </Button>
    </form>
  );
}
