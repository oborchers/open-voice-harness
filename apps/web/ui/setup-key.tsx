import type { SetupError, SetupResult } from '@ovh/core/contracts';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, type Api } from '../platform/api';
import { Button } from './button';
import { SetupSignIn } from './setup-frame';
import { ProviderKeyLink, type SetupProvider } from './setup-provider';

const errors: Partial<Record<SetupError['code'], string>> = {
  environment_key_missing:
    'The server no longer has this variable. Paste a key or set the variable and restart the server.',
  invalid_key: 'The provider rejected the key. Check it or create a new key and try again.',
  model_list_forbidden: 'This key cannot list models. Enable model-list access or use another key.',
  live_model_unavailable:
    'This key cannot access the Live model. Enable access in your provider account and try again.',
  provider_unavailable:
    'The provider could not be reached. Check the server’s network connection and try again.',
  invalid_input: 'Check the key for spaces and enter a non-negative cost limit, or leave it blank.',
  body_too_large: 'The key is too long. Copy just the API key from your provider and try again.',
  key_save_failed: 'The key could not be saved. Unlock your system keychain and try again.',
  profile_save_failed:
    'The voice settings could not be saved. Check that the server can write to its home directory, then try again.',
  key_already_saved: 'A key is already stored for this setup. Retry with the same key.',
  key_saved_profile_failed:
    'The key was saved, but the voice settings were not. Check that the server can write to its home directory, then retry with the same key.',
  profile_saved_restart_required:
    'The voice settings were saved. Restart the server, then reload this page to continue.',
  setup_in_progress:
    'Setup is running in another tab. Wait for it to finish, then reload this page.',
  profile_exists:
    'Voice settings already exist. Reload this page or check the key in Settings > API keys.',
  profile_conflict: 'The voice settings changed. Reload this page to check the current setup.',
};

function setupError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Sign in again to continue setup.';
    if (error.status === 403) return 'Open the server’s local address to check and save a key.';
    const message = errors[error.code as SetupError['code']];
    if (message) return message;
  }
  return 'The key check did not finish. Check that the server is running and try again.';
}

const field = 'w-full rounded-lg border border-line bg-bg px-3 py-2 text-base text-ink';

function KeySource({ variable }: { variable: string | undefined }) {
  const [useEnvironment, setEnvironment] = useState(Boolean(variable));
  return (
    <>
      {variable && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-soft px-3 py-2 text-sm">
          <input
            type="checkbox"
            name="useEnvironment"
            className="size-4 shrink-0 accent-accent"
            checked={useEnvironment}
            onChange={(event) => setEnvironment(event.currentTarget.checked)}
          />
          <span>
            Use <code className="break-all">{variable}</code> from the server
          </span>
        </label>
      )}
      {!useEnvironment && (
        <label className="block space-y-1">
          <span className="block text-sm font-medium">API key</span>
          <input
            type="password"
            name="key"
            className={field}
            autoComplete="new-password"
            data-1p-ignore=""
            data-lpignore="true"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={4096}
          />
        </label>
      )}
    </>
  );
}

function CostField() {
  const [badCost, setBadCost] = useState(false);
  return (
    <label className="block space-y-1">
      <span className="block text-sm font-medium">
        Spending limit per server run (USD, optional)
      </span>
      <input
        type="number"
        name="cost"
        className={`${field} max-w-44`}
        min="0"
        step="any"
        inputMode="decimal"
        aria-describedby={badCost ? 'setup-cost-hint setup-cost-error' : 'setup-cost-hint'}
        aria-invalid={badCost || undefined}
        onInput={() => setBadCost(false)}
        onInvalid={(event) => {
          event.preventDefault();
          setBadCost(true);
        }}
      />
      <span id="setup-cost-hint" className="block text-sm text-muted">
        Leave blank for no limit.
      </span>
      {badCost && (
        <span id="setup-cost-error" role="alert" className="block text-sm text-bad">
          Enter a number of 0 or more in USD, or leave this field blank.
        </span>
      )}
    </label>
  );
}

export function SetupKey({
  api,
  provider,
  back,
  next,
}: {
  api: Api;
  provider: SetupProvider;
  back: () => void;
  next: (result?: SetupResult) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; signIn: boolean }>();
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const cost = form.get('cost') as string;
    setError(undefined);
    setPending(true);
    try {
      const result = await api.saveSetup({
        provider: provider.id,
        ...(form.has('useEnvironment')
          ? { useEnvironment: true }
          : { key: (form.get('key') as string).trim() }),
        ...(cost !== '' ? { maxCostUsd: Number(cost) } : {}),
      });
      next(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'profile_saved_restart_required') next();
      setError({
        message: setupError(failure),
        signIn: failure instanceof ApiError && failure.status === 401,
      });
      setPending(false);
    }
  };
  return (
    <form onSubmit={(event) => void save(event)}>
      <p className="text-muted">
        Check that your key can access {provider.label}, then save your voice settings.
      </p>
      <ProviderKeyLink provider={provider} />
      <fieldset disabled={pending} className="mt-3 space-y-5">
        <KeySource variable={provider.environmentVariable} />
        <CostField />
      </fieldset>
      {error && (
        <p role="alert" className="mt-4 text-sm text-bad">
          {error.message}
        </p>
      )}
      {error?.signIn && <SetupSignIn />}
      <div className="mt-6 flex justify-between gap-3">
        <Button variant="ghost" onClick={back} disabled={pending}>
          Back
        </Button>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Checking…' : 'Check and save'}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {pending ? 'Checking the key with the provider.' : ''}
      </p>
    </form>
  );
}
