import type { LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import {
  modelLabel,
  ReasoningControls,
  reasoningLabel,
  reasoningSettings,
  ReasoningStatus,
  reasoningTiming,
} from './reasoning-controls';
import type { ReasoningSettings } from './reasoning-controls';
import { CatalogStatus } from './catalog-status';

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

/** The current call model and thinking level, also while the list loads or a change runs. */
export function callSummary(preferences: LivePreferences, inCall: boolean) {
  const reasoning = reasoningSettings(preferences.settings);
  return reasoning ? pickerLabel(reasoning, preferences.settings, inCall) : undefined;
}

/** What a change to the call settings applies to, in one short line. */
export function callScope(settings: LiveSettings | undefined, inCall: boolean) {
  const timing = reasoningTiming(settings);
  return inCall && timing.nextAnswer && !timing.deferred
    ? 'Applies to the next answer'
    : 'Applies to the next call';
}

export function ReasoningPanel({ preferences }: { preferences: LivePreferences }) {
  const { settings, save, status } = preferences;
  const reasoning = reasoningSettings(settings);
  if (!reasoning) return null;
  const unavailable =
    preferences.catalog === 'failed' || reasoning.adapter.catalog === 'unavailable';
  return (
    <div className="space-y-3">
      <ReasoningControls settings={reasoning} save={save} disabled={status.busy} />
      <CatalogStatus
        loading={preferences.catalog === 'loading'}
        retry={() => void preferences.refreshCatalog()}
        unavailable={unavailable}
        empty={
          reasoning.model.options?.length ? undefined : 'This connection lists no suitable models.'
        }
      />
    </div>
  );
}

/** The call list failed to load. */
export function callCatalogProblem(preferences: LivePreferences) {
  const reasoning = reasoningSettings(preferences.settings);
  return (
    !!reasoning &&
    preferences.catalog !== 'loading' &&
    (preferences.catalog === 'failed' || reasoning.adapter.catalog === 'unavailable')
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
