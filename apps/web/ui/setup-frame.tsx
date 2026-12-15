import { Check, Moon, Sun } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Tooltip } from 'radix-ui';
import { signInPath } from '../platform/network';
import { IconButton } from './button';
import { cn } from './cn';
import type { useTheme } from './hooks';
import { Brand } from './logo';

const steps = ['Provider', 'API key', 'Microphone', 'First call'];

export function SetupSignIn({ path }: { path?: string }) {
  return (
    <a
      href={signInPath(path)}
      className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline"
    >
      Sign in
    </a>
  );
}

export function SetupFrame({
  theme,
  step,
  title,
  children,
}: {
  theme: ReturnType<typeof useTheme>;
  step?: number;
  title: string;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [title]);
  return (
    <Tooltip.Provider delayDuration={300}>
      <div className="min-h-dvh bg-bg text-ink [&_button:focus-visible]:outline-accent">
        <header className="mx-auto grid max-w-2xl grid-cols-[1fr_auto_1fr] items-center px-5 py-3 sm:px-8">
          <Brand className="col-start-2" />
          <IconButton
            className="justify-self-end"
            label={theme.dark ? 'Use light theme' : 'Use dark theme'}
            onClick={theme.toggle}
          >
            {theme.dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </IconButton>
        </header>
        <main className="mx-auto max-w-2xl px-5 pt-6 pb-10 sm:px-8 sm:pt-14">
          {step !== undefined && (
            <ol aria-label="Setup progress" className="mb-8 grid grid-cols-4 gap-2 sm:gap-4">
              {steps.map((label, index) => (
                <li
                  key={label}
                  aria-current={index === step ? 'step' : undefined}
                  className={cn(
                    'flex flex-wrap items-center gap-x-1 border-t-2 pt-2 text-xs sm:text-sm',
                    index <= step ? 'border-accent' : 'border-line',
                    index === step ? 'font-semibold text-ink' : 'text-muted',
                  )}
                >
                  {index < step && <Check aria-hidden="true" className="size-3 text-accent" />}
                  <span>
                    {label}
                    {index < step && <span className="sr-only"> (done)</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {step !== undefined && (
            <p className="sr-only" id="setup-step">
              Step {step + 1} of {steps.length}
            </p>
          )}
          <h1
            ref={heading}
            tabIndex={-1}
            aria-describedby={step === undefined ? undefined : 'setup-step'}
            className="mb-3 text-2xl font-semibold outline-none"
          >
            {title}
          </h1>
          {children}
        </main>
      </div>
    </Tooltip.Provider>
  );
}
