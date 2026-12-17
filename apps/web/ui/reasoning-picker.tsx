import type { LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import {
  modelLabel,
  ReasoningControls,
  reasoningLabel,
  reasoningSettings,
  ReasoningStatus,
  ReasoningTiming,
  reasoningTiming,
} from './reasoning-controls';
import type { ReasoningSettings } from './reasoning-controls';
import { Button } from './button';

function pickerLabel(
  reasoning: ReasoningSettings,
  settings: LiveSettings | undefined,
  live: boolean,
) {
  if (!live) return reasoningLabel(reasoning);
  const model = settings?.callReasoning?.model;
  if (!model) return 'Unconfirmed';
  const label = modelLabel(reasoning, model);
  const result = settings?.call;
  if (result?.status !== 'applied' || result.model !== model) return label;
  const effort = reasoning.effort.options?.find(({ value }) => value === result.reasoningEffort);
  return effort ? `${label} · ${effort.label}` : label;
}

/** The trigger text for the call model and its thinking level. */
export function callTriggerLabel(preferences: LivePreferences, inCall: boolean) {
  const reasoning = reasoningSettings(preferences.settings);
  if (!reasoning) return undefined;
  const switching =
    preferences.status.busy || (inCall && preferences.settings?.call?.status === 'pending');
  if (preferences.catalog === 'loading') return 'Loading models…';
  return switching ? 'Switching…' : pickerLabel(reasoning, preferences.settings, inCall);
}

export function ReasoningPanel({
  preferences,
  inCall,
}: {
  preferences: LivePreferences;
  inCall: boolean;
}) {
  const { settings, save, status } = preferences;
  const reasoning = reasoningSettings(settings);
  if (!reasoning) return null;
  const result = inCall ? settings?.call : undefined;
  const timing = reasoningTiming(settings);
  return (
    <div className="space-y-3">
      <ReasoningControls settings={reasoning} save={save} disabled={status.busy} />
      <CatalogNotice preferences={preferences} empty={!reasoning.model.options?.length} />
      <ReasoningTiming
        nextAnswer={inCall && timing.nextAnswer}
        deferred={inCall && timing.deferred}
      />
      {status.failed && (
        <p role="alert" className="text-xs text-bad">
          {status.notice}
        </p>
      )}
      <ReasoningStatus result={result} settings={reasoning} />
    </div>
  );
}

function CatalogNotice({ preferences, empty }: { preferences: LivePreferences; empty: boolean }) {
  return (
    <>
      {empty && preferences.catalog !== 'loading' && (
        <p role="status" className="text-xs text-muted">
          This connection lists no suitable reasoning models.
        </p>
      )}
      {preferences.catalog === 'failed' && (
        <div className="space-y-2">
          <p role="status" className="text-xs text-muted">
            The model list is unavailable.
          </p>
          <Button variant="ghost" onClick={() => void preferences.refreshCatalog()}>
            Retry model list
          </Button>
        </div>
      )}
    </>
  );
}
