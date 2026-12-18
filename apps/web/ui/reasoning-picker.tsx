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
  const timing = reasoningTiming(settings);
  return (
    <div className="space-y-3">
      <ReasoningControls settings={reasoning} save={save} disabled={status.busy} />
      <CatalogNotice preferences={preferences} reasoning={reasoning} />
      <ReasoningTiming
        nextAnswer={inCall && timing.nextAnswer}
        deferred={inCall && timing.deferred}
      />
    </div>
  );
}

/** Results of a change stay visible beside the button after the menu closes. */
export function CallNotices({
  preferences,
  inCall,
}: {
  preferences: LivePreferences;
  inCall: boolean;
}) {
  const { settings, status } = preferences;
  const reasoning = reasoningSettings(settings);
  if (!reasoning) return null;
  return (
    <div className="basis-full space-y-1 px-3 empty:hidden">
      {status.failed && (
        <p role="alert" className="text-xs text-bad">
          {status.notice}
        </p>
      )}
      <ReasoningStatus result={inCall ? settings?.call : undefined} settings={reasoning} />
    </div>
  );
}

function CatalogNotice({
  preferences,
  reasoning,
}: {
  preferences: LivePreferences;
  reasoning: ReasoningSettings;
}) {
  const { catalog } = preferences;
  const unavailable = catalog === 'failed' || reasoning.adapter.catalog === 'unavailable';
  return (
    <>
      {catalog === 'loading' && (
        <p role="status" className="text-xs text-muted">
          Loading available models…
        </p>
      )}
      {!reasoning.model.options?.length && catalog !== 'loading' && !unavailable && (
        <p role="status" className="text-xs text-muted">
          This connection lists no suitable reasoning models.
        </p>
      )}
      {catalog !== 'loading' && unavailable && (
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
