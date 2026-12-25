import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { Tooltip } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { lastInputWasTouch } from './input-modality';

const button = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium transition-colors disabled:cursor-default disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-action text-on-action hover:bg-action-hover',
        outline: 'border border-line bg-raise text-ink hover:bg-soft',
        ghost: 'text-muted hover:bg-soft hover:text-ink',
        danger: 'bg-danger text-on-danger hover:opacity-90',
      },
      size: {
        sm: 'h-9 px-3 text-sm',
        md: 'h-11 px-4 text-sm',
        lg: 'h-14 px-8 text-lg',
        icon: 'size-11',
        round: 'size-14',
      },
    },
    defaultVariants: { variant: 'outline', size: 'md' },
  },
);
type ButtonProps = ComponentProps<'button'> & VariantProps<typeof button>;

export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cn(button({ variant, size }), className)} {...props} />;
}

/** An icon-only control. Its name is both the accessible label and the tooltip. */
export function IconButton({
  label,
  children,
  size = 'icon',
  variant = 'ghost',
  ...props
}: ButtonProps & { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      {/* After a touch no tooltip opens, neither from focus nor from the pointer move that
          WebKit reports when the icon under the finger changes: nothing would close it again. */}
      <Tooltip.Trigger
        asChild
        onFocus={(event) => {
          if (lastInputWasTouch()) event.preventDefault();
        }}
        onPointerMove={(event) => {
          if (lastInputWasTouch()) event.preventDefault();
        }}
      >
        <Button aria-label={label} size={size} variant={variant} {...props}>
          {children}
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={6}
          className="z-50 rounded-lg bg-ink px-2 py-1 text-xs text-bg"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
