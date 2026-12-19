import { Select } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Skeleton } from './skeleton';

/**
 * A busy field stays focusable and keeps focus, but cannot open or change. A field
 * without choices stays natively disabled.
 */
function useBusyGuard(disabled: boolean | undefined, choices: number) {
  const [open, setOpen] = useState(false);
  const unavailable = disabled === true && choices === 0;
  const busy = disabled === true && !unavailable;
  const blocked = disabled === true;
  useEffect(() => {
    if (blocked) setOpen(false);
  }, [blocked]);
  const guard = (event: { preventDefault: () => void }) => {
    if (busy) event.preventDefault();
  };
  return {
    unavailable,
    busy,
    root: {
      open: open && !blocked,
      onOpenChange: (next: boolean) => setOpen(next && !blocked),
      disabled: unavailable,
    },
    trigger: {
      'aria-disabled': busy || undefined,
      onKeyDown: (event: { key: string; preventDefault: () => void }) => {
        if (event.key !== 'Tab') guard(event);
      },
      onPointerDown: guard,
      onClick: guard,
    },
  };
}

const fieldMin =
  'min-w-[min(var(--radix-select-trigger-width),var(--radix-select-content-available-width))]';
const wideMin = 'min-w-[min(16rem,var(--radix-select-content-available-width))]';

type Option = { value: string; label: string; disabled?: boolean; group?: string };

/** Runs of options that share a group. Options without a group stay one run without a heading. */
function segments(options: Option[]) {
  const runs: { group: string | undefined; options: Option[] }[] = [];
  for (const option of options) {
    const last = runs[runs.length - 1];
    if (last && last.group === option.group) last.options.push(option);
    else runs.push({ group: option.group, options: [option] });
  }
  return runs;
}

function SelectItems({ options }: { options: Option[] }) {
  return (
    <>
      {segments(options).map((segment) => (
        <Select.Group key={segment.group ?? ''}>
          {segment.group !== undefined && (
            <Select.Label className="px-3 pt-2 pb-1 text-xs font-medium text-muted">
              {segment.group}
            </Select.Label>
          )}
          {segment.options.map((option) => (
            <Select.Item
              key={option.value}
              value={option.value}
              disabled={option.disabled}
              data-value={option.value}
              className="relative flex min-h-10 cursor-pointer items-center rounded-lg py-2 pr-9 pl-3 text-sm text-ink outline-none data-highlighted:bg-soft data-disabled:opacity-50"
            >
              <Select.ItemText className="min-w-0 wrap-anywhere">{option.label}</Select.ItemText>
              <Select.ItemIndicator className="absolute right-3">
                <Check className="size-4" />
              </Select.ItemIndicator>
            </Select.Item>
          ))}
        </Select.Group>
      ))}
    </>
  );
}

export function SettingSelect({
  label,
  value,
  options,
  change,
  disabled,
  hideLabel = false,
  valueLabel,
  pending = false,
  wideList = false,
}: {
  label: string;
  value: string;
  options: Option[];
  change: (value: string) => void;
  disabled?: boolean;
  hideLabel?: boolean;
  valueLabel?: string;
  /** The value is still loading: a placeholder takes its place, and the field cannot open. */
  pending?: boolean;
  /** The open list may be wider than its field, so long names stay readable. */
  wideList?: boolean;
}) {
  const id = useId();
  const { busy, root, trigger } = useBusyGuard(disabled || pending, options.length);
  const label2 = options.find((option) => option.value === value)?.label;
  const shownValue =
    valueLabel ?? label2 ?? (value ? value.replace(/^model:/, '') : 'Not configured');
  return (
    <div className={hideLabel ? 'min-w-0' : 'min-w-0 space-y-2'}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'block text-sm font-medium'}>
        {label}
      </label>
      <Select.Root
        value={value}
        onValueChange={(next) => {
          if (!busy) change(next);
        }}
        {...root}
      >
        <Select.Trigger
          id={id}
          aria-label={label}
          data-value={value}
          {...trigger}
          className="flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-line bg-raise px-3 text-left text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset disabled:opacity-50 aria-disabled:opacity-50"
        >
          <span className="truncate">
            <Select.Value>{pending ? <Skeleton /> : shownValue}</Select.Value>
          </span>
          <Select.Icon>
            <ChevronDown className="size-4 shrink-0 text-muted" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            position="popper"
            sideOffset={5}
            className={`z-[70] max-h-64 max-w-[var(--radix-select-content-available-width)] ${wideList ? wideMin : fieldMin} overflow-hidden rounded-xl border border-line bg-raise shadow-lg`}
          >
            <Select.Viewport className="p-1">
              <SelectItems options={options} />
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}
