import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { McpConnectionInput, McpConnectionChange } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { useDraft } from '../settings-draft';

const field = 'min-h-11 w-full rounded-lg border border-line bg-raise px-3 py-2 text-base text-ink';

export function useConnectionForm() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useEffect(() => {
    if (open || !restore.current) return;
    trigger.current?.focus();
    restore.current = false;
  }, [open]);
  return {
    open,
    trigger,
    show() {
      restore.current = true;
      setOpen(true);
    },
    close: (restoreFocus = true) => {
      if (!restoreFocus) restore.current = false;
      setOpen(false);
    },
  };
}

export function McpConnectionForm({
  api,
  initial,
  close,
  saved,
}: {
  api: Api;
  initial?: McpConnectionInput | undefined;
  close: () => void;
  saved: (result: McpConnectionChange) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => {
      const entry = form.get(name);
      return typeof entry === 'string' ? entry.trim() : '';
    };
    const auth = value('authentication');
    setError('');
    setBusy(true);
    try {
      saved(
        await api.mcpSaveConnection({
          server: value('server'),
          url: value('url'),
          ...(auth === 'oauth' && { oauth: true }),
          ...(auth === 'bearer' && { bearerEnvironment: value('environment') }),
        }),
      );
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.reason
          ? reason.reason
          : 'Could not save this connection. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="w-full space-y-3" onSubmit={(event) => void submit(event)}>
      <h3 className="text-sm font-medium">
        {initial ? 'Edit HTTP connection' : 'Add an HTTP connection'}
      </h3>
      <McpConnectionFields initial={initial} />
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="primary"
          aria-disabled={busy}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
        >
          {busy ? 'Saving…' : 'Save connection'}
        </Button>
        <Button variant="ghost" onClick={close} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function McpConnectionFields({ initial }: { initial: McpConnectionInput | undefined }) {
  const firstField = useRef<HTMLInputElement>(null);
  useEffect(() => firstField.current?.focus(), []);
  const draft = useDraft({
    url: initial?.url ?? '',
    environment: initial?.bearerEnvironment ?? '',
    auth: initial?.oauth ? 'oauth' : initial?.bearerEnvironment ? 'bearer' : 'none',
  });
  const { url, environment, auth } = draft.value;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="min-w-0 space-y-1 text-sm">
        <span>Server name</span>
        <input
          className={field}
          ref={initial ? undefined : firstField}
          name="server"
          defaultValue={initial?.server}
          readOnly={Boolean(initial)}
          required
          pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,62}"
          title="Use letters, numbers, underscores, or hyphens. Start with a letter or number."
        />
      </label>
      <label className="min-w-0 space-y-1 text-sm">
        <span>Server address</span>
        <input
          className={field}
          ref={initial ? firstField : undefined}
          name="url"
          type="url"
          value={url}
          onChange={(event) => draft.change({ url: event.currentTarget.value })}
          placeholder="https://example.com/mcp"
          required
          maxLength={2048}
        />
      </label>
      <label className="min-w-0 space-y-1 text-sm">
        <span>Authentication</span>
        <select
          className={field}
          name="authentication"
          value={auth}
          onChange={(event) => draft.change({ auth: event.currentTarget.value })}
        >
          <option value="none">None</option>
          <option value="oauth">OAuth sign-in</option>
          <option value="bearer">Bearer token from environment</option>
        </select>
      </label>
      {auth === 'bearer' && (
        <label className="min-w-0 space-y-1 text-sm">
          <span>Server environment variable</span>
          <input
            className={field}
            name="environment"
            value={environment}
            onChange={(event) => draft.change({ environment: event.currentTarget.value })}
            required
            pattern="[A-Za-z_][A-Za-z0-9_]*"
            autoComplete="off"
          />
          <span className="block text-xs text-muted">
            Enter the variable name. Set its value in the server environment.
          </span>
        </label>
      )}
    </div>
  );
}
