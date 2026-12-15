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
} from './reasoning-controls';
import type { ReasoningSettings } from './reasoning-controls';

function pickerLabel(
  reasoning: ReasoningSettings,
  settings: LiveSettings | undefined,
  live: boolean,
) {
  const change = live ? settings?.call : undefined;
  if (change?.status === 'rejected' && !change.previousModel) return 'Unconfirmed';
  const current = change?.status === 'applied' ? change.model : change?.previousModel;
  const model = current ?? (live ? settings?.callReasoning?.model : undefined);
  return model && model !== reasoning.adapter.values[reasoning.model.key]
    ? modelLabel(reasoning, model)
    : reasoningLabel(reasoning);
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
  const switching = status.busy || result?.status === 'pending';
  const label = switching ? 'Switching…' : pickerLabel(reasoning, settings, live);
  return (
    <div className="min-w-0 space-y-1 pb-1">
      <Popover.Root>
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
            <ReasoningTiming nextAnswer={inCall || textOnly} />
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

function ReasoningTiming({ nextAnswer }: { nextAnswer: boolean }) {
  return (
    <div className="space-y-1 border-t border-line pt-3 text-xs text-muted">
      <p>{nextAnswer ? 'Applies from the next answer' : 'Applies to the next call'}</p>
      {nextAnswer && <p>A running answer may finish with the previous model.</p>}
    </div>
  );
}
