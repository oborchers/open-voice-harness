import { type ReactNode } from 'react';
import type { LiveSettings, ModelRoleOverrides } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { BackgroundSettings } from './background-settings';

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
          Answers typed messages outside a call and handles attachments. Model requests may incur
          costs.
        </p>
      </div>
      <RoleNote title="Text model">
        {roles.typed.model
          ? `Uses ${roles.typed.model} from the voice adapter by default.${roles.typed.sharedReasoning ? ' The default model and effort are shared with Call reasoning above.' : ''} You can choose another text model for a conversation without changing the call.`
          : 'This voice adapter offers no text model.'}
      </RoleNote>
      {typedDelivery}
      {changes.displayedCall && settings.typedInput?.direct && (
        <p className="text-xs text-muted">
          Plain messages in this call go directly to the voice model.{' '}
          {settings.typedInput.problem
            ? 'This voice adapter has no text model for attachments.'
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
