import type { CapabilitySettings, CodingAgentTokenChange } from '@ovh/core/contracts';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, type Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { ClientTokenCommands } from './client-token-commands';
import { saveSetting, settingsQueries } from './settings-queries';
import { ClientTokenActions } from './settings/client-access-controls';

const done = { create: 'Token created', rotate: 'Token replaced', revoke: 'Token revoked' };

function useSessionToken(api: Api) {
  const client = useQueryClient();
  const [secret, setSecret] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; busy?: boolean; failed?: boolean }>();
  const change = (input: CodingAgentTokenChange) => {
    setNotice({ text: 'Saving…', busy: true });
    let token: string | undefined;
    void saveSetting(client, settingsQueries.capabilities(api), async () => {
      const result = await api.codingAgentToken(input);
      token = result.token;
      return result.settings;
    }).then(
      () => {
        setSecret(token);
        setNotice({ text: done[input.action] });
      },
      (error: unknown) =>
        setNotice({
          text:
            (error instanceof ApiError && error.reason) || 'Could not save the token. Try again.',
          failed: true,
        }),
    );
  };
  return { secret, notice, change, close: () => setSecret(undefined) };
}

/** What a running session needs: its token, and the steps to connect it. */
export function SessionAgent({
  api,
  env,
  settings,
}: {
  api: Api;
  env: BrowserEnv;
  settings: CapabilitySettings;
}) {
  const { secret, notice, change, close } = useSessionToken(api);
  const sender = settings.agents.find(({ name }) => name === 'desk')?.sender ?? 'desk';
  const tokens = settings.tokens.filter((token) => token.sender === sender);
  const busy = notice?.busy === true;
  return (
    <div className="space-y-3">
      <p className="text-sm">
        A session takes tasks after you type{' '}
        <code className="whitespace-nowrap">/ovh-sessions:ovh-take</code> there, and a resting one
        only at its next input.
      </p>
      <p className="text-sm text-muted">
        A session that does not ask for permission, also in auto mode, carries out a task unasked.
      </p>
      {tokens.length === 0 ? (
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => change({ action: 'create', sender, submit: false })}
        >
          Create token
        </Button>
      ) : (
        <>
          <p className="text-sm [overflow-wrap:anywhere]">
            {tokens.length === 1
              ? `The session connects with the token “${sender}”.`
              : `${tokens.length} tokens are named “${sender}”. Revoke all but one.`}
          </p>
          {tokens.map(({ id }) => (
            <ClientTokenActions
              key={id}
              identity={`${sender} (${id})`}
              issued
              id={id}
              busy={busy}
              change={change}
            />
          ))}
        </>
      )}
      <p
        role={notice?.failed ? 'alert' : 'status'}
        className={`text-sm ${notice?.failed ? 'text-bad' : 'text-muted'}`}
      >
        {notice?.text}
      </p>
      {secret && (
        <ClientTokenCommands
          token={secret}
          url={settings.mcpUrl}
          env={env}
          close={close}
          takesTasks
        />
      )}
    </div>
  );
}
