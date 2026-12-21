import { useId } from 'react';
import { Switch } from 'radix-ui';

/** One labelled switch of the model panel. The detail is read aloud only. */
export function ToggleRow({
  label,
  detail,
  checked,
  disabled,
  change,
}: {
  label: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  change: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <label htmlFor={id} className="min-w-0 cursor-pointer text-sm">
        {label}
      </label>
      <span id={`${id}-detail`} className="sr-only">
        {detail}
      </span>
      <Switch.Root
        id={id}
        aria-describedby={`${id}-detail`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={change}
        className="h-6 w-11 shrink-0 cursor-pointer rounded-full border border-muted bg-bg data-[state=checked]:border-action data-[state=checked]:bg-action disabled:cursor-default disabled:opacity-50"
      >
        <Switch.Thumb className="block size-4 translate-x-[3px] rounded-full bg-muted transition-transform motion-reduce:transition-none data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-on-action" />
      </Switch.Root>
    </div>
  );
}
