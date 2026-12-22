import { AudioLines, ChevronRight, SlidersHorizontal, Type } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { LivePreferences } from './live-preferences';
import {
  callCatalogProblem,
  callScope,
  callSummary,
  callTriggerLabel,
  ReasoningPanel,
} from './reasoning-picker';
import { reasoningSettings } from './reasoning-controls';
import { PanelField } from './panel-field';
import { hasVoiceToggles, VoiceToggles } from './voice-toggles';
import { hasVoiceChoices, VoiceChoices } from './voice-choices';
import {
  hasTextChoice,
  pickerSelection,
  TextModelPanel,
  textCatalogProblem,
  textLabel,
  textSummary,
} from './text-model-picker';
import { useMenuLayer } from './layers';

type Scope = 'call' | 'text';

/** A running call whose model cannot change shows it as a fact, not as a control. */
function fixedCall(preferences: LivePreferences, inCall: boolean) {
  const { callReasoning, callReasoningApplies } = preferences.settings ?? {};
  const call = inCall ? callReasoning : undefined;
  const canUpdate = inCall && (callReasoningApplies === 'next-response' || call?.selectable);
  return call && !canUpdate ? call : undefined;
}

type Selection = ReturnType<typeof pickerSelection>;
type Fixed = ReturnType<typeof fixedCall>;

interface MenuView {
  selection: Selection;
  fixed: Fixed;
  hasMessages: boolean;
  hasCalls: boolean;
  callLabel: string | undefined;
  active: Scope;
  /** The section that opens first. */
  first: Scope;
  label: string;
}

/** What the control shows when only a fixed call model exists: plain text, or nothing at all. */
function plainText(
  preferences: LivePreferences,
  direct: boolean,
  view: Pick<MenuView, 'hasMessages' | 'hasCalls'>,
): string | undefined | null {
  const { hasMessages, hasCalls } = view;
  const voice = preferences.displayedCall?.voice?.model;
  if (direct && !hasCalls) return voice ? `Call · ${voice}` : 'Call';
  if (!hasMessages && !hasCalls) return null;
  return undefined;
}

interface NextInput {
  inCall: boolean;
  direct: boolean;
  home: boolean;
  files: boolean;
  text: boolean;
}

/** An attachment, or typed text on the start page, goes to the text model. */
function nextScope(scope: NextInput): Scope {
  if (scope.files) return 'text';
  if (scope.inCall) return scope.direct ? 'call' : 'text';
  return scope.home && !scope.text ? 'call' : 'text';
}

/**
 * The scope that a choice applies to right now: a typed message goes into the call while one
 * runs and carries no attachment, and to the text model otherwise. The start page opens on the
 * call, because its main action is starting one.
 */
function menuView(
  scope: NextInput,
  view: Pick<MenuView, 'selection' | 'hasMessages' | 'hasCalls' | 'callLabel' | 'fixed'>,
): MenuView {
  const { selection, hasMessages, hasCalls, callLabel, fixed } = view;
  // The mark follows what the next input does. The section that opens first can only be one that exists.
  const active = nextScope(scope);
  const first: Scope =
    active === 'call' ? (hasCalls ? 'call' : 'text') : hasMessages ? 'text' : 'call';
  const call = fixed ? fixed.model : callLabel;
  const label =
    first === 'call'
      ? `Call${call ? ` · ${call}` : ''}`
      : `${scope.inCall ? 'Text · ' : ''}${textLabel(selection)}`;
  return { ...view, active, first, label };
}

/**
 * One settings icon for the model and its thinking level, in the same place on every screen. Its
 * panel holds the Call and the Text choice. The one that the next input uses opens first, the
 * other is a single line that opens on a tap.
 */
export function ModelChoice({
  preferences,
  inCall,
  direct,
  home = false,
  files = false,
  text = false,
  disabled,
}: {
  preferences: LivePreferences;
  inCall: boolean;
  /** Typed text goes into the running call instead of to the text model. */
  direct: boolean;
  /** The start page, where no conversation is open yet. */
  home?: boolean;
  /** The draft holds an attachment, or typed text. */
  files?: boolean;
  text?: boolean;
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
    hasCalls:
      callLabel !== undefined || hasVoiceToggles(preferences) || hasVoiceChoices(preferences),
  };
  const plain = plainText(preferences, direct, base);
  if (plain === null) return null;
  if (plain !== undefined) return <FixedChoice plain={plain} disabled={disabled} />;
  return (
    <ModelMenu
      preferences={preferences}
      inCall={inCall}
      disabled={disabled || selection.choice.busy}
      view={menuView({ inCall, direct, home, files, text }, base)}
    />
  );
}

/** A connection with nothing to choose still shows the same icon. Its panel names the fixed model. */
function FixedChoice({ plain, disabled }: { plain: string; disabled: boolean }) {
  const menu = useMenuLayer();
  return (
    <Popover.Root {...menu}>
      <ModelTrigger
        disabled={disabled}
        active={plain.startsWith('Call') ? 'call' : 'text'}
        failed={false}
        label={plain}
      />
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          aria-label="Model and reasoning"
          className="z-[60] w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-line bg-raise p-3 text-sm text-ink shadow-lg"
        >
          <PanelField title="Call model">
            <p className="flex min-h-11 items-center rounded-xl border border-line px-3 text-sm text-muted">
              {plain.replace(/^Call · /, '')}
            </p>
          </PanelField>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Section({
  title,
  summary,
  scope,
  expanded,
  collapsible,
  open,
  children,
}: {
  title: string;
  summary: string;
  scope: string;
  expanded: boolean;
  collapsible: boolean;
  open: () => void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    // The row that was tapped is replaced by the section, so focus moves to its heading.
    if (expanded && opened.current) heading.current?.focus();
    opened.current = false;
  }, [expanded]);
  if (!expanded)
    return (
      <button
        type="button"
        aria-expanded="false"
        aria-label={`Show ${title.toLowerCase()} settings`}
        onClick={() => {
          opened.current = true;
          open();
        }}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-1 text-left text-sm text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span>{title}</span>
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate text-ink">{summary}</span>
          <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        </span>
      </button>
    );
  return (
    <section aria-label={title} className="space-y-3" data-collapsible={collapsible || undefined}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-medium outline-none">
          {title}
        </h3>
        <p className="text-xs text-muted">{scope}</p>
      </div>
      {children}
    </section>
  );
}

/** The settings icon, marked with what the next input uses, and a dot when the list failed. */
function ModelTrigger({
  disabled,
  active,
  failed,
  label,
}: {
  disabled: boolean;
  active: Scope;
  failed: boolean;
  label: string;
}) {
  const describedBy = useId();
  return (
    <Popover.Trigger
      type="button"
      disabled={disabled}
      aria-label="Model and reasoning"
      aria-describedby={describedBy}
      className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 data-[state=open]:bg-soft data-[state=open]:text-ink"
    >
      <SlidersHorizontal className="size-5" aria-hidden="true" />
      <span
        aria-hidden="true"
        className="absolute right-1 bottom-1 grid size-4 place-items-center rounded-full border border-line bg-raise text-accent"
      >
        {active === 'call' ? <AudioLines className="size-2.5" /> : <Type className="size-2.5" />}
      </span>
      {failed && (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 size-2 rounded-full bg-warn"
        />
      )}
      <span id={describedBy} className="sr-only">
        {label}
      </span>
    </Popover.Trigger>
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
  const { selection, fixed, hasMessages, hasCalls, callLabel, active, first, label } = view;
  const [picked, setPicked] = useState<Scope>(first);
  const both = hasMessages && hasCalls;
  const shown = (scope: Scope) =>
    !both ||
    picked === scope ||
    (scope === 'call' ? callCatalogProblem(preferences) : textCatalogProblem(preferences));
  const calls = fixed ? (
    <p className="text-sm text-muted">{callLabel}</p>
  ) : (
    reasoningSettings(preferences.settings) && <ReasoningPanel preferences={preferences} />
  );
  const menu = useMenuLayer();
  return (
    <Popover.Root
      open={menu.open}
      onOpenChange={(open) => {
        menu.onOpenChange(open);
        if (!open) return;
        setPicked(first);
        if (!preferences.status.busy) void preferences.loadCatalog();
      }}
    >
      <ModelTrigger
        disabled={disabled}
        active={active}
        failed={preferences.catalog === 'failed'}
        label={label}
      />
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          aria-label="Model and reasoning"
          className="z-[60] max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-2xl border border-line bg-raise p-3 text-ink shadow-lg"
        >
          {hasCalls && (
            <Section
              title="Call"
              summary={fixed ? (callLabel ?? '') : (callSummary(preferences, inCall) ?? '')}
              scope={callScope(preferences.settings, inCall)}
              expanded={shown('call')}
              collapsible={both}
              open={() => setPicked('call')}
            >
              {calls}
              <VoiceChoices preferences={preferences} inCall={inCall} />
              <VoiceToggles preferences={preferences} inCall={inCall} />
            </Section>
          )}
          {hasMessages && (
            <Section
              title="Text"
              summary={textSummary(selection)}
              scope="Applies to the next message"
              expanded={shown('text')}
              collapsible={both}
              open={() => setPicked('text')}
            >
              <TextModelPanel preferences={preferences} selection={selection} />
            </Section>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
