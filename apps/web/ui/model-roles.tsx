import { type ReactNode } from 'react';
import type { LiveSettings, ModelRoleOverrides, ModelRoleSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { SummarySettings } from './summary-settings';
import { type SaveRoles } from './model-role-shared';
import { Connection } from './model-connection';
import { TitleSettings } from './model-titles';

export function ModelRoles({
  settings,
  changes,
  typedDelivery,
}: {
  settings: LiveSettings;
  changes: LivePreferences;
  typedDelivery: ReactNode;
}) {
  const roles = settings.modelRoles;
  if (!roles) return null;
  const disabled = changes.status.busy;
  const save = (modelRoles: ModelRoleOverrides) => changes.save({ modelRoles });
  return (
    <section className="space-y-5 border-t border-line pt-4" aria-label="Model roles">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">Text replies</h4>
        <p className="text-xs text-muted">
          Answers typed messages outside a call and handles attachments. Depending on your
          connection, model requests may incur costs.
        </p>
      </div>
      {roles.dispatcher ? (
        <Connection
          role="dispatcher"
          config={roles.dispatcher}
          uses={dispatcherUses(roles)}
          titles={roles.titles.selected === 'text' && roles.titles.available.includes('text')}
          disabled={disabled}
          save={save}
        />
      ) : (
        <RoleNote title="Text model">
          {roles.typed.model
            ? `Uses ${roles.typed.model} from the voice adapter by default.${roles.typed.sharedReasoning ? ' The default model and effort are shared with Call reasoning above.' : ''} You can choose another text model for a conversation without changing the call.`
            : 'No separate text model is configured.'}
        </RoleNote>
      )}
      {typedDelivery}
      {changes.displayedCall && settings.typedInput?.direct && (
        <p className="text-xs text-muted">
          Plain messages in this call go directly to the voice model.{' '}
          {settings.typedInput.problem
            ? 'Configure a text model to send attachments.'
            : 'Attached files use the text model.'}
        </p>
      )}
      <BackgroundRoles
        roles={roles}
        currentSummary={settings.callSummaryModel}
        disabled={disabled}
        save={save}
      />
    </section>
  );
}

function BackgroundRoles({
  roles,
  currentSummary,
  disabled,
  save,
}: {
  roles: ModelRoleSettings;
  currentSummary: string | undefined;
  disabled: boolean;
  save: SaveRoles;
}) {
  return (
    <>
      <div className="space-y-1 border-t border-line pt-4">
        <h4 className="text-sm font-medium">Summaries and titles</h4>
        <p className="text-xs text-muted">
          Optional background work. Summaries retain context for later calls. Titles name
          conversations.
        </p>
      </div>
      <SummarySettings
        control={roles.summaryEnablement}
        overrides={roles.summary?.overrides ?? {}}
        disabled={disabled}
        save={save}
      />
      {roles.summary ? (
        <Connection
          role="summary"
          config={roles.summary}
          uses={summaryUses(roles)}
          titles={roles.titles.selected === 'summary' && roles.titles.available.includes('summary')}
          currentSummary={currentSummary}
          disabled={disabled}
          save={save}
        />
      ) : (
        <RoleNote title="Summaries">
          {roles.summaries === 'local'
            ? 'Uses a local summarizer.'
            : 'No summary model is configured.'}
        </RoleNote>
      )}
      <TitleSettings roles={roles} save={save} disabled={disabled} />
    </>
  );
}

function RoleNote({ title, children }: { title: string; children: string }) {
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium">{title}</h4>
      <p className="text-xs break-words text-muted">{children}</p>
    </div>
  );
}

function dispatcherUses(roles: ModelRoleSettings) {
  return [
    'Default for typed replies unless you choose another model in a conversation.',
    ...(roles.callControl.source === 'dispatcher'
      ? ['Also handles tool decisions from the next call. This model setting changes both uses.']
      : ['Call reasoning uses separate settings.']),
    ...(roles.titles.selected === 'text' && roles.titles.available.includes('text')
      ? ['future model titles']
      : []),
  ].join(' · ');
}

function summaryUses(roles: ModelRoleSettings) {
  const titles = roles.titles.selected === 'summary' && roles.titles.available.includes('summary');
  if (roles.summaries === 'model')
    return titles
      ? 'Summaries from the next call · future model titles'
      : 'Summaries from the next call';
  return titles
    ? 'Future model titles. Automatic summaries are off.'
    : 'Automatic summaries are off.';
}
