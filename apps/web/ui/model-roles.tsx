import { type ReactNode } from 'react';
import type { LiveSettings, ModelRoleOverrides, ModelRoleSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { BackgroundSettings } from './background-settings';
import { Connection } from './model-connection';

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
          config={roles.dispatcher}
          uses={dispatcherUses(roles)}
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
      <BackgroundSettings roles={roles} disabled={disabled} save={save} />
    </section>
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
    roles.callControl.source === 'dispatcher'
      ? 'Also handles tool decisions from the next call. This model setting changes both uses.'
      : 'Call reasoning uses separate settings.',
  ].join(' · ');
}
