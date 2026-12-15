import { useState } from 'react';
import type { McpConnectionCheck, McpServerStatus } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { McpConnectionForm } from './mcp-connection-form';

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
  const [editing, setEditing] = useState(false);
  const { name, enabled, restartRequired, savedTarget, transport } = server;
  const { working, message, error, check, setCheck, setMessage, act } = useConnectionActions(
    api,
    server,
    refresh,
  );
  const canCheck =
    transport === 'http' && savedTarget && (restartRequired || !enabled || !server.selected);
  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          disabled={busy || working}
          aria-label={`${enabled ? 'Disable' : 'Enable'} ${name}`}
          onClick={() => void act(false)}
        >
          {enabled ? 'Disable' : 'Enable'}
        </Button>
        {server.editable && !editing && (
          <Button
            variant="ghost"
            disabled={busy || working}
            aria-label={`Edit ${name}`}
            onClick={() => setEditing(true)}
          >
            Edit
          </Button>
        )}
        {(restartRequired || !enabled || !server.selected) &&
          transport === 'http' &&
          savedTarget && (
            <Button
              disabled={busy || working}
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
      {editing && server.editable && (
        <McpConnectionForm
          api={api}
          initial={server.editable}
          close={() => setEditing(false)}
          saved={(result) => {
            setEditing(false);
            setCheck(undefined);
            setMessage(
              result.restartRequired ? 'Saved for the next server restart.' : 'Connection saved.',
            );
            refresh();
          }}
        />
      )}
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
          <code>{check.target}</code> {' · '}
          {checkText[check.status]}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

function useConnectionActions(api: Api, { name, enabled }: McpServerStatus, refresh: () => void) {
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
      if (checkSaved) setCheck(await api.mcpCheckSaved(name));
      else {
        const result = await api.mcpSetEnabled({ server: name, enabled: !enabled });
        const update = result.tools?.status === 'ready' && result.tools.directUpdate;
        const stale = update === 'next-call' || update === 'sent';
        setMessage(
          enabled
            ? 'Disabled for new tool calls. Calls already sent can finish.' +
                (stale ? ' This call may still show the old tool names.' : '')
            : 'Enabled. Reload tools to check the connection and load its catalog.',
        );
        refresh();
      }
    } catch (reason) {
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
