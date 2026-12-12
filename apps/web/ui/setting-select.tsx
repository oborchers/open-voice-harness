import { Select } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';
import { useId } from 'react';

const labels: Record<string, string> = {
  'gpt-live-1.1': 'GPT Live 1.1',
  nuri: 'Nuri',
  juni: 'Juni',
  flitz: 'Flitz',
  webrtc: 'WebRTC (recommended)',
  websocket: 'WebSocket',
};
export function SettingSelect({
  label,
  value,
  options,
  change,
  disabled = false,
  hideLabel = false,
}: {
  label: string;
  value: string;
  options: { value: string; label?: string }[];
  change: (value: string) => void;
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  const id = useId();
  const selected = options.find((option) => option.value === value);
  return (
    <div className={hideLabel ? 'min-w-0' : 'min-w-0 space-y-2'}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'block text-sm font-medium'}>
        {label}
      </label>
      <Select.Root value={value} onValueChange={change} disabled={disabled}>
        <Select.Trigger
          id={id}
          aria-label={label}
          data-value={value}
          className="flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-line bg-raise px-3 text-left text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset disabled:opacity-50"
        >
          <span className="truncate">
            <Select.Value>
              {selected?.label ?? labels[value] ?? (value || 'Not configured')}
            </Select.Value>
          </span>
          <Select.Icon>
            <ChevronDown className="size-4 shrink-0 text-muted" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            position="popper"
            sideOffset={5}
            className="z-[70] max-h-64 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-line bg-raise shadow-lg"
          >
            <Select.Viewport className="p-1">
              {options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  data-value={option.value}
                  className="relative flex min-h-10 cursor-pointer items-center rounded-lg pr-9 pl-3 text-sm text-ink outline-none data-highlighted:bg-soft"
                >
                  <Select.ItemText>
                    {option.label ?? labels[option.value] ?? option.value}
                  </Select.ItemText>
                  <Select.ItemIndicator className="absolute right-3">
                    <Check className="size-4" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}
