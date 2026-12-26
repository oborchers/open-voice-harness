import type { ModelRoleOverrides, ModelRoleSettings } from '@ovh/core/contracts';
import { Button } from './button';
import { ToggleRow } from './toggle-row';

export type SaveRoles = (input: ModelRoleOverrides) => void;

/** Titles and summaries run on the voice provider's own model, so each has one switch. */
export function BackgroundSettings({
  roles,
  disabled,
  save,
}: {
  roles: ModelRoleSettings;
  disabled: boolean;
  save: SaveRoles;
}) {
  const { titles, summaries, summaryEnablement: summary } = roles;
  return (
    <section className="space-y-2 border-t border-line pt-4">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">Titles and summaries</h4>
        <p className="text-xs text-muted">
          Made with your voice provider’s key. Model requests may incur costs.
        </p>
      </div>
      <RoleSwitch
        label="Conversation titles"
        detail="Off keeps the first message as the title."
        model={titles.model ?? 'No title model'}
        state={titles}
        disabled={disabled}
        change={(value) => save({ titles: value })}
      />
      {summary && (
        <RoleSwitch
          label="Conversation summaries"
          detail="Summaries keep context for later calls. A change applies from the next call."
          model={summaries === 'local' ? 'Local summarizer' : (summary.model ?? 'No summary model')}
          state={summary}
          disabled={disabled}
          change={(value) => save({ summaries: value })}
        />
      )}
      {summary?.problem && <p className="text-xs text-muted">{summary.problem}</p>}
    </section>
  );
}

function RoleSwitch({
  label,
  detail,
  model,
  state,
  disabled,
  change,
}: {
  label: string;
  detail: string;
  model: string;
  state: { enabled: boolean; overridden: boolean; available: boolean };
  disabled: boolean;
  change: (value: boolean | null) => void;
}) {
  return (
    <div>
      <ToggleRow
        label={label}
        detail={detail}
        checked={state.enabled}
        // Without a model or key it can still be switched off.
        disabled={disabled || (!state.available && !state.enabled)}
        change={change}
      />
      {/* The height holds the button, so that the next switch keeps its place. */}
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <p className="text-xs break-words text-muted">{model}</p>
        {state.overridden && (
          <Button
            variant="ghost"
            aria-label={`Use the profile setting for ${label.toLowerCase()}`}
            disabled={disabled}
            onClick={() => change(null)}
          >
            Use profile setting
          </Button>
        )}
      </div>
    </div>
  );
}
