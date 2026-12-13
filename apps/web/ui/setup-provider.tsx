import type { SetupStatus } from '@ovh/core/contracts';
import { ArrowUpRight } from 'lucide-react';
import { Button } from './button';

export type SetupProvider = NonNullable<SetupStatus['providers']>[number];

export function ProviderKeyLink({ provider }: { provider: SetupProvider }) {
  return (
    <a
      href={provider.keyUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Get an API key for ${provider.label} (opens in a new tab)`}
      className="inline-flex min-h-11 w-fit items-center gap-1 text-sm font-medium text-accent underline underline-offset-4"
    >
      Get an API key <ArrowUpRight aria-hidden="true" className="size-3.5" />
    </a>
  );
}

export function SetupProviders({
  providers,
  selected,
  select,
  next,
}: {
  providers: SetupProvider[];
  selected: string;
  select: (id: string) => void;
  next: () => void;
}) {
  return (
    <>
      <p className="mb-5 text-muted">
        Choose the service that will handle your voice conversations.
      </p>
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">Voice provider</legend>
        {providers.map((provider) => (
          <div
            key={provider.id}
            className="flex flex-col rounded-xl border border-line bg-raise px-4 pb-1 has-checked:border-accent has-checked:bg-soft"
          >
            <label className="flex flex-1 cursor-pointer items-start gap-3 pt-4 pb-2">
              <input
                type="radio"
                name="voice-provider"
                value={provider.id}
                checked={selected === provider.id}
                onChange={() => select(provider.id)}
                className="mt-1 size-4 shrink-0 accent-accent"
                aria-describedby={`cost-${provider.id}`}
                aria-label={provider.label}
              />
              <span>
                <span className="block font-semibold">{provider.label}</span>
                <span id={`cost-${provider.id}`} className="mt-1 block text-sm text-muted">
                  {provider.costNote}
                </span>
              </span>
            </label>
            <div className="pl-7">
              <ProviderKeyLink provider={provider} />
            </div>
          </div>
        ))}
      </fieldset>
      <div className="mt-6 flex justify-end">
        <Button variant="primary" onClick={next}>
          Continue
        </Button>
      </div>
    </>
  );
}
