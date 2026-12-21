import type { ModelRoleSettings } from '@ovh/core/contracts';
import { Button } from './button';
import { SettingSelect } from './setting-select';
import { type TitleChoice, type SaveRoles, titleNames, modelSource } from './model-role-shared';
import { useDraft } from './settings-draft';

export function TitleSettings({
  roles,
  disabled,
  save,
}: {
  roles: ModelRoleSettings;
  disabled: boolean;
  save: SaveRoles;
}) {
  const { titles, dispatcher, summary } = roles;
  const edited = useDraft({ titles: titles.selected });
  const draft = edited.value.titles;
  const setDraft = (titles: TitleChoice) => edited.change({ titles });
  const options = (['off', 'text', 'summary'] as const).map((value) => {
    if (value === 'off') return { value, label: 'Local title (no model)' };
    const connection = value === 'text' ? dispatcher : summary;
    return {
      value,
      label: connection
        ? `${titleNames[value]} (${connection.model})`
        : `${titleNames[value]} unavailable`,
      disabled: !titles.available.includes(value),
    };
  });
  const unavailable = titles.selected !== 'off' && !titles.available.includes(titles.selected);
  return (
    <section className="space-y-2">
      <SettingSelect
        label="Conversation titles"
        value={draft}
        options={options}
        disabled={disabled}
        change={(value) => setDraft(value as TitleChoice)}
      />
      <p className="text-xs text-muted">
        Local titles use the first message without a model request. Model titles make an additional
        request that may incur costs.
      </p>
      <p className="text-xs text-muted">
        Default: {titleNames[titles.inherited]}. Source: {modelSource(titles.origin)}. Applies the
        next time a conversation qualifies for a title.
      </p>
      {unavailable && (
        <p className="text-xs text-muted">
          Using local titles. Check the selected connection’s API key, token prices and context
          limit.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={
            disabled ||
            draft === titles.selected ||
            (draft !== 'off' && !titles.available.includes(draft))
          }
          onClick={() => save({ titles: draft })}
        >
          Save title setting
        </Button>
        {titles.overridden && (
          <Button variant="ghost" disabled={disabled} onClick={() => save({ titles: null })}>
            Reset title setting
          </Button>
        )}
      </div>
    </section>
  );
}
