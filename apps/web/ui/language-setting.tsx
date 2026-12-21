import { useState } from 'react';
import { useCustomEntry, useDraft } from './settings-draft';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import { Button } from './button';
import { SettingSelect } from './setting-select';
import { settingSource } from './setting-source';

type Language = NonNullable<LiveSettings['language']>;
type Preferences = NonNullable<Language['preferences']>;
type Scope = keyof Preferences;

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
  inheritedLabel,
}: {
  settings: Language;
  disabled: boolean;
  save: (language: string | null) => void;
  inheritedLabel?: string;
}) {
  const { value, overridden } = settings;
  const custom = useCustomEntry(value);
  const known = value !== undefined && settings.options.includes(value);
  const useCustom = custom.open || (value !== undefined && !known);
  const options = settings.options
    .map((tag) => ({ value: `tag:${tag}`, label: label(tag) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div className="space-y-2">
      <SettingSelect
        label="Language"
        value={useCustom ? 'custom' : known ? `tag:${value}` : 'default'}
        options={[
          {
            value: 'default',
            label:
              inheritedLabel ??
              (settings.default
                ? `Profile default (${label(settings.default)})`
                : 'Provider default'),
          },
          ...options,
          { value: 'custom', label: 'Custom language' },
        ]}
        disabled={disabled}
        change={(choice) => {
          custom.show(choice === 'custom');
          if (choice === 'custom') return;
          const language = choice === 'default' ? null : choice.slice(4);
          if (language === null ? overridden : language !== value)
            save(language === settings.default ? null : language);
        }}
      />
      {useCustom && (
        <CustomLanguage
          value={known ? undefined : value}
          disabled={disabled}
          save={(language) => {
            custom.send(language);
            save(language);
          }}
        />
      )}
    </div>
  );
}

export function ScopedLanguageSetting({
  settings,
  preferences,
  disabled,
  save,
  folder,
}: {
  settings: Language;
  preferences: Preferences;
  disabled: boolean;
  save: (input: LiveSettingsInput) => void;
  folder: string | undefined;
}) {
  const [scope, setScope] = useState<Scope>(() =>
    preferences.project ? 'project' : preferences.folderProfile ? 'folderProfile' : 'global',
  );
  const options = [
    { value: 'global', label: 'All conversations' },
    ...(preferences.project === undefined
      ? []
      : [{ value: 'project', label: 'This trusted folder' }]),
    ...(preferences.folderProfile === undefined
      ? []
      : [{ value: 'folderProfile', label: 'Saved override for this folder' }]),
  ];
  const target = options.some(({ value }) => value === scope) ? scope : 'global';
  const saved = preferences[target];
  return (
    <div className="space-y-3">
      {options.length > 1 ? (
        <SettingSelect
          label="Apply language to"
          value={target}
          options={options}
          disabled={disabled}
          change={(next) => setScope(next as Scope)}
        />
      ) : (
        <p className="text-sm text-muted">Language applies to all conversations.</p>
      )}
      {target === 'project' && folder && (
        <p className="break-words text-sm text-muted" title={folder}>
          Project folder: {folder.split('/').filter(Boolean).at(-1) ?? folder}
        </p>
      )}
      <LanguageSetting
        key={target}
        settings={{
          ...(saved == null ? {} : { value: saved }),
          overridden: saved != null,
          options: settings.options,
        }}
        inheritedLabel="Use inherited language"
        disabled={disabled}
        save={(language) => {
          if (target === 'folderProfile' && language === null) setScope('global');
          save(target === 'folderProfile' ? { language } : { scope: target, language });
        }}
      />
      <p className="text-sm text-muted" role="status">
        {settings.value
          ? `Next call: ${label(settings.value)} (${settingSource(settings.origin ?? 'defaults')})`
          : 'Next call: Provider default'}
      </p>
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
  const draft = useDraft({ tag: value ?? '' });
  const { tag } = draft.value;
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
          onChange={(event) => draft.change({ tag: event.currentTarget.value })}
        />
      </label>
      <Button type="submit" disabled={disabled || tag.trim() === value || !tag.trim()}>
        Save
      </Button>
    </form>
  );
}
