import { ChevronDown } from 'lucide-react';
import { Popover } from 'radix-ui';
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

export function ReasoningPicker({
  preferences,
  inCall,
  disabled,
  textOnly,
}: {
  preferences: LivePreferences;
  inCall: boolean;
  disabled: boolean;
  textOnly: boolean;
}) {
  const { settings, save, status } = preferences;
  const reasoning = reasoningSettings(settings);
  if (!reasoning) return null;
  const live = inCall && !textOnly;
  const result = live ? settings?.call : undefined;
  const timing = reasoningTiming(settings);
  const switching = status.busy || result?.status === 'pending';
  const label =
    preferences.catalog === 'loading'
      ? 'Loading models…'
      : switching
        ? 'Switching…'
        : pickerLabel(reasoning, settings, live);
  return (
    <div className="min-w-0 space-y-1 pb-1">
      <Popover.Root
        onOpenChange={(open) => {
          if (open) void preferences.loadCatalog();
        }}
      >
        <Popover.Trigger
          type="button"
          disabled={disabled}
          aria-label="Choose reasoning model and effort"
          className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full px-2 text-sm font-medium text-muted hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 pointer-coarse:min-h-11"
        >
          <span className="truncate">
            {live ? 'Call reasoning · ' : ''}
            {label}
          </span>
          <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={16}
            aria-label="Reasoning model"
            className="z-[60] w-[min(21rem,calc(100vw-2rem))] space-y-3 rounded-2xl border border-line bg-raise p-4 text-ink shadow-lg"
          >
            <ReasoningControls settings={reasoning} save={save} disabled={status.busy} />
            <CatalogNotice preferences={preferences} empty={!reasoning.model.options?.length} />
            <ReasoningTiming
              nextAnswer={textOnly || (live && timing.nextAnswer)}
              deferred={live && timing.deferred}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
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
