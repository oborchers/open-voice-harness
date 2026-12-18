import { ChevronDown } from 'lucide-react';
import { Popover } from 'radix-ui';
import type { LivePreferences } from './live-preferences';
import { reasoningSettings } from './reasoning-controls';
import { callTriggerLabel, ReasoningPanel } from './reasoning-picker';

/**
 * Next to a start button: the model and thinking level the next call will use. It reuses the
 * panel of the "Calls" tab, so a change here is the same saved voice setting as there.
 */
export function NextCallChoice({
  preferences,
  disabled = false,
}: {
  preferences: LivePreferences;
  disabled?: boolean;
}) {
  const label = reasoningSettings(preferences.settings) && callTriggerLabel(preferences, false);
  if (!label) return null;
  return (
    <Popover.Root
      onOpenChange={(open) => {
        // A catalog read that starts during a save could answer after it with the old values.
        if (open && !preferences.status.busy) void preferences.loadCatalog();
      }}
    >
      <Popover.Trigger
        type="button"
        disabled={disabled}
        className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium text-muted hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">Next call · {label}</span>
        <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="center"
          sideOffset={4}
          collisionPadding={16}
          aria-label="Next call model and reasoning"
          className="z-[60] max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-2xl border border-line bg-raise p-3 text-left text-ink shadow-lg"
        >
          <ReasoningPanel preferences={preferences} inCall={false} />
          <p className="text-xs text-muted">
            Saved for the voice connection. It applies to every new call until you change it.
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
