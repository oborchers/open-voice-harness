import { ChevronDown } from 'lucide-react';
import { Popover, Tabs } from 'radix-ui';
import { useId, useState } from 'react';
import type { LivePreferences } from './live-preferences';
import { callTriggerLabel, CallNotices, ReasoningPanel } from './reasoning-picker';
import { reasoningSettings } from './reasoning-controls';
import { hasTextChoice, pickerSelection, TextModelPanel, textLabel } from './text-model-picker';

type Tab = 'messages' | 'calls';

/** A running call whose model cannot change shows it as a fact, not as a control. */
function fixedCall(preferences: LivePreferences, inCall: boolean) {
  const { callReasoning, callReasoningApplies } = preferences.settings ?? {};
  const call = inCall ? callReasoning : undefined;
  const canUpdate = inCall && (callReasoningApplies === 'next-response' || call?.selectable);
  return call && !canUpdate ? call : undefined;
}

const tab =
  'min-h-11 flex-1 rounded-full px-3 text-sm font-medium text-muted outline-none focus-visible:outline-2 focus-visible:outline-accent data-[state=active]:bg-raise data-[state=active]:text-ink data-[state=active]:shadow-sm';

type Selection = ReturnType<typeof pickerSelection>;
type Fixed = ReturnType<typeof fixedCall>;

interface MenuView {
  selection: Selection;
  fixed: Fixed;
  hasMessages: boolean;
  hasCalls: boolean;
  callLabel: string | undefined;
  target: Tab;
  label: string;
}

/** What the button shows when there is nothing to choose: plain text, or nothing at all. */
function plainText(
  preferences: LivePreferences,
  inCall: boolean,
  direct: boolean,
  view: Pick<MenuView, 'selection' | 'hasMessages' | 'hasCalls'>,
): string | undefined | null {
  const { selection, hasMessages, hasCalls } = view;
  const prefix = inCall ? 'Text · ' : '';
  const voice = preferences.displayedCall?.voice?.model;
  if (direct && !hasCalls) return voice ? `Call · ${voice}` : 'Call';
  if (!hasMessages && !hasCalls) return null;
  const { selectable, override, choice } = selection;
  const fixedText = !selectable && !override && !choice.loading && !choice.problem;
  return !hasCalls && fixedText ? prefix + textLabel(selection) : undefined;
}

function menuView(
  inCall: boolean,
  direct: boolean,
  view: Pick<MenuView, 'selection' | 'hasMessages' | 'hasCalls' | 'callLabel' | 'fixed'>,
): MenuView {
  const { selection, hasMessages, hasCalls, callLabel, fixed } = view;
  const target: Tab = (direct && hasCalls) || !hasMessages ? 'calls' : 'messages';
  const label =
    target === 'calls'
      ? `Call · ${fixed ? fixed.model : callLabel}`
      : `${inCall ? 'Text · ' : ''}${textLabel(selection)}`;
  return { ...view, target, label };
}

/**
 * One compact button for the model and its thinking level. Its tabs say what a choice applies to:
 * "Messages" for typed replies, "Calls" for the voice call and its reasoning.
 */
export function ModelChoice({
  preferences,
  inCall,
  direct,
  disabled,
}: {
  preferences: LivePreferences;
  inCall: boolean;
  /** Typed text goes into the running call instead of to the text model. */
  direct: boolean;
  disabled: boolean;
}) {
  const selection = pickerSelection(preferences);
  const fixed = fixedCall(preferences, inCall);
  const callLabel = fixed
    ? `${fixed.usesVoiceModel ? 'Call model' : 'Call reasoning'} · ${fixed.model}`
    : callTriggerLabel(preferences, inCall);
  const base = {
    selection,
    fixed,
    callLabel,
    hasMessages: hasTextChoice(selection),
    hasCalls: callLabel !== undefined,
  };
  const plain = plainText(preferences, inCall, direct, base);
  if (plain === null) return null;
  if (plain !== undefined)
    return (
      <p className="flex min-h-11 min-w-0 items-center px-3 text-sm text-muted">
        <span className="break-all">{plain}</span>
      </p>
    );
  return (
    <>
      <ModelMenu
        preferences={preferences}
        inCall={inCall}
        disabled={disabled || selection.choice.busy}
        view={menuView(inCall, direct, base)}
      />
      <CallNotices preferences={preferences} inCall={inCall} />
    </>
  );
}

function ModelMenu({
  preferences,
  inCall,
  disabled,
  view,
}: {
  preferences: LivePreferences;
  inCall: boolean;
  disabled: boolean;
  view: MenuView;
}) {
  const { selection, fixed, hasMessages, hasCalls, callLabel, target, label } = view;
  const [picked, setPicked] = useState<Tab>(target);
  const targetId = useId();
  const messages = <TextModelPanel preferences={preferences} selection={selection} />;
  const calls = fixed ? (
    <p className="text-sm text-muted">{callLabel}</p>
  ) : (
    reasoningSettings(preferences.settings) && (
      <ReasoningPanel preferences={preferences} inCall={inCall} />
    )
  );
  const shown: Tab = (picked === 'calls' ? hasCalls : hasMessages) ? picked : target;
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) return;
        setPicked(target);
        void preferences.loadCatalog();
      }}
    >
      <Popover.Trigger
        type="button"
        disabled={disabled}
        aria-label="Model and reasoning"
        aria-describedby={targetId}
        className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-left text-sm font-medium text-muted hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
      >
        <span id={targetId} className="break-all">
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
          aria-label="Model and reasoning"
          className="z-[60] max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-2xl border border-line bg-raise p-3 text-ink shadow-lg"
        >
          {hasMessages && hasCalls ? (
            <Tabs.Root value={shown} onValueChange={(value) => setPicked(value as Tab)}>
              <Tabs.List aria-label="Applies to" className="flex gap-1 rounded-full bg-soft p-1">
                <Tabs.Trigger value="messages" className={tab}>
                  Messages
                </Tabs.Trigger>
                <Tabs.Trigger value="calls" className={tab}>
                  Calls
                </Tabs.Trigger>
              </Tabs.List>
              <Tabs.Content value="messages" className="pt-3 outline-none">
                {messages}
              </Tabs.Content>
              <Tabs.Content value="calls" className="pt-3 outline-none">
                {calls}
              </Tabs.Content>
            </Tabs.Root>
          ) : hasMessages ? (
            messages
          ) : (
            calls
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
