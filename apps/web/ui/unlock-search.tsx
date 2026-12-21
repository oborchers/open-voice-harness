import type { CapabilityChange, CapabilitySearch, CapabilitySettings } from '@ovh/core/contracts';
import type { FormEvent } from 'react';
import { Button } from './button';
import { useDraft } from './settings-draft';
import { field, Section } from './unlock-kit';
import type { Unlock } from './unlock-kit';

type Mode = 'off' | 'hosted' | 'builtin';

function Option({
  value,
  label,
  detail,
  mode,
  select,
  disabled = false,
}: {
  value: Mode;
  label: string;
  detail: string;
  mode: string;
  select: (value: Mode) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
      <input
        type="radio"
        name="search"
        aria-label={label}
        className="mt-1 size-4 shrink-0 accent-accent"
        checked={mode === value}
        disabled={disabled}
        onChange={() => select(value)}
      />
      <span className={disabled ? 'opacity-60' : undefined}>
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-sm text-muted">{detail}</span>
      </span>
    </label>
  );
}

function Provider({
  search,
  id,
  url,
  pick,
  type,
  openKeys,
}: {
  search: CapabilitySearch;
  id: string;
  url: string;
  pick: (id: string) => void;
  type: (url: string) => void;
  openKeys: () => void;
}) {
  const choice = search.choices.find((item) => item.id === id);
  return (
    <div className="space-y-3 pl-7">
      <label className="block space-y-1">
        <span className="block text-sm font-medium">Search service</span>
        <select
          name="provider"
          className={field}
          value={id}
          onChange={(event) => pick(event.currentTarget.value)}
        >
          {search.choices.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      {choice?.needs === 'url' ? (
        <label className="block space-y-1">
          <span className="block text-sm font-medium">Instance URL</span>
          <input
            name="url"
            type="url"
            required
            className={field}
            placeholder="http://localhost:8888/"
            value={url}
            onChange={(event) => type(event.currentTarget.value)}
          />
        </label>
      ) : (
        <p className="text-sm text-muted">
          {choice?.label} needs an API key. After applying, see the active source or enter a key
          under{' '}
          <a
            href="/settings/api-keys"
            className="text-accent underline"
            onClick={(event) => {
              event.preventDefault();
              openKeys();
            }}
          >
            API keys
          </a>
          .
        </p>
      )}
    </div>
  );
}

type Search = NonNullable<CapabilityChange['search']>;

/** A saved key stays only with the service it belongs to. */
function searchChange(
  search: CapabilitySearch,
  { mode, provider, url }: { mode: string; provider: string; url: FormDataEntryValue | null },
): Search {
  if (mode !== 'builtin') return { mode: mode as 'off' | 'hosted' };
  return {
    mode,
    provider,
    ...(typeof url === 'string' ? { base_url: url } : {}),
    ...(provider === search.provider && search.api_key ? { api_key: search.api_key } : {}),
  };
}

export function UnlockSearch({
  settings,
  unlock,
  openKeys,
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
  openKeys: () => void;
}) {
  const { search } = settings;
  const draft = useDraft({
    mode: search.mode,
    provider: search.provider ?? search.choices[0]!.id,
    url: search.base_url ?? '',
  });
  const { mode, provider, url } = draft.value;
  const setMode = (mode: typeof search.mode) => draft.change({ mode });
  const locked = settings.locked.includes('search');
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget).get('url');
    unlock.change({ search: searchChange(search, { mode, provider, url: typed }) });
  };
  return (
    <Section title="Web search" intro="Let the voice look things up. Queries leave this computer.">
      {search.mode === 'custom' && (
        <p className="mb-2 text-sm">
          Search is supplied by another integration. Check Settings for that integration to see its
          access options.
        </p>
      )}
      {search.mode === 'hosted' && search.provider && (
        <p className="mb-2 text-sm">
          {search.provider} is also configured and stays available next to hosted search.
        </p>
      )}
      <form onSubmit={save}>
        <fieldset disabled={unlock.busy || locked}>
          <legend className="sr-only">Search</legend>
          <Option value="off" label="Off" detail="No web search." mode={mode} select={setMode} />
          <Option
            value="hosted"
            label="Hosted by your voice provider"
            detail={search.hostedUnavailable ?? 'No extra key. Billed by your voice provider.'}
            disabled={search.hostedUnavailable !== undefined}
            mode={mode}
            select={setMode}
          />
          <Option
            value="builtin"
            label="Your own search service"
            detail="Runs through OVH, so your hooks can check each query."
            mode={mode}
            select={setMode}
          />
          {mode === 'builtin' && (
            <Provider
              search={search}
              id={provider}
              url={url}
              pick={(provider) => draft.change({ provider })}
              type={(url) => draft.change({ url })}
              openKeys={openKeys}
            />
          )}
          <Button type="submit" size="sm" className="mt-3">
            Save search
          </Button>
        </fieldset>
      </form>
    </Section>
  );
}
