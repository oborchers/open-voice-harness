import { useState } from 'react';
import type { McpConnectionCheck, McpServerStatus } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { McpConnectionForm, useConnectionForm } from './mcp-connection-form';

const checkText = {
  ok: 'Reachable',
  'needs auth': 'Sign-in required',
  error: 'Could not connect. Check the address and whether the server is running.',
};

export function McpServerControls({
  api,
  server,
  busy,
  refresh,
}: {
  api: Api;
  server: McpServerStatus;
  busy: boolean;
  refresh: () => void;
}) {
  const form = useConnectionForm();
  const { name, enabled, restartRequired, savedRevision } = server;
  const { working, message, error, check, setCheck, setMessage, act } = useConnectionActions(
    api,
    server,
    refresh,
  );
  const canCheck = savedRevision && (restartRequired || !enabled || !server.selected);
  const blocked = busy || working;
  const verb = enabled ? 'Disable' : 'Enable';
  const edit = server.editable;
  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          disabled={blocked}
          aria-label={`${verb} ${name}`}
          onClick={() => void act(false)}
        >
          {verb}
        </Button>
        {edit && !form.open && (
          <Button
            ref={form.trigger}
            variant="ghost"
            disabled={blocked}
            aria-label={`Edit ${name}`}
            onClick={() => form.show()}
          >
            Edit
          </Button>
        )}
        {canCheck && (
          <Button
            disabled={blocked}
            aria-label={`Check saved address for ${name}`}
            onClick={() => void act(true)}
          >
            Check saved address
          </Button>
        )}
      </div>
      {working && (
        <p role="status" className="text-sm text-muted">
          Working…
        </p>
      )}
      {form.open && edit && (
        <McpConnectionForm
          api={api}
          initial={edit}
          close={form.close}
          saved={(result) => {
            form.close();
            setCheck(undefined);
            setMessage(
              result.restartRequired ? 'Saved for the next server restart.' : 'Connection saved.',
            );
            refresh();
          }}
        />
      )}
      <ConnectionFeedback message={message} check={check} error={error} />
    </div>
  );
}

function ConnectionFeedback({
  message,
  check,
  error,
}: {
  message: string;
  check: McpConnectionCheck | undefined;
  error: string;
}) {
  return (
    <>
      {message && (
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      )}
      {check && (
        <p
          role={check.status === 'ok' ? 'status' : 'alert'}
          className="break-all text-sm text-muted"
        >
          Saved address <code>{check.target}</code> {' · '}
          {checkText[check.status]}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </>
  );
}

function useConnectionActions(
  api: Api,
  { name, enabled, selected, savedRevision }: McpServerStatus,
  refresh: () => void,
) {
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [check, setCheck] = useState<McpConnectionCheck>();

  async function act(checkSaved: boolean) {
    setWorking(true);
    setMessage('');
    setError('');
    setCheck(undefined);
    try {
      if (checkSaved) {
        if (savedRevision)
          setCheck(await api.mcpCheckSaved({ server: name, revision: savedRevision }));
      } else {
        const result = await api.mcpSetEnabled({ server: name, enabled: !enabled });
        const update = result.tools?.status === 'ready' && result.tools.directUpdate;
        const stale = update === 'next-call' || update === 'sent';
        setMessage(
          enabled
            ? 'Disabled for new tool calls. Calls already sent can finish.' +
                (stale ? ' This call may still show the old tool names.' : '')
            : selected
              ? 'Connection enabled. Reload its tools when discovery is allowed.'
              : 'Connection enabled. Select it for calls to use its tools.',
        );
        refresh();
      }
    } catch (reason) {
      if (checkSaved && reason instanceof ApiError && reason.status === 409) refresh();
      setError(
        reason instanceof ApiError && reason.reason
          ? reason.reason
          : 'Could not complete the action. Try again.',
      );
    } finally {
      setWorking(false);
    }
  }
  return { working, message, error, check, setCheck, setMessage, act };
}
