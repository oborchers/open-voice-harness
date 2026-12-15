import type { ClientAccessSettings, CodingAgentTokenChange } from '@ovh/core/contracts';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, type Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { ClientTokenCommands } from '../client-token-commands';
import { Section } from '../unlock-kit';
import { ClientTokenActions, CreateClientToken, type TokenChange } from './client-access-controls';
import { LoadResult, useLoaded } from './loaded';

const authentication = {
  none: 'Direct connections from this computer can also use the local API and MCP without a token.',
  token: 'The local API and MCP require a bearer token.',
  oidc: 'The browser uses OpenID Connect. The separate local API and MCP require a bearer token.',
};

function Permissions({
  submit,
  transcriptVerify,
}: {
  submit: boolean;
  transcriptVerify?: boolean | undefined;
}) {
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      <div className="flex items-baseline gap-1">
        <dt className="text-muted">Job submission</dt>
        <dd>{submit ? 'Allowed' : 'Off'}</dd>
      </div>
      <div className="flex items-baseline gap-1">
        <dt className="text-muted">Transcript verification</dt>
        <dd>{transcriptVerify ? 'Allowed' : 'Off'}</dd>
      </div>
    </dl>
  );
}

function ClientRow({
  id,
  name,
  type,
  children,
}: {
  id: string;
  name: string;
  type: string;
  children: ReactNode;
}) {
  return (
    <li className="space-y-2 border-t border-line py-3">
      <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
      <p className="text-sm text-muted [overflow-wrap:anywhere]">
        {type} · <code>{id}</code>
      </p>
      {children}
    </li>
  );
}

type TokensProps = {
  settings: ClientAccessSettings;
  busy: boolean;
  change: TokenChange;
};

function LocalTokens({ settings, busy, change }: TokensProps) {
  const { issued, configuredId, editable } = settings;
  if (!issued.length && !configuredId)
    return <p className="py-2 text-sm text-muted">No active bearer tokens.</p>;
  return (
    <ul aria-label="Active bearer tokens">
      {issued.map(({ id, sender, submit, transcriptVerify }) => (
        <ClientRow key={id} id={id} name={sender} type="Locally issued token">
          <Permissions submit={submit} transcriptVerify={transcriptVerify} />
          {editable && (
            <ClientTokenActions
              identity={`${sender} (${id})`}
              issued
              id={id}
              transcriptVerify={Boolean(transcriptVerify)}
              busy={busy}
              change={change}
            />
          )}
        </ClientRow>
      ))}
      {configuredId && (
        <ClientRow id={configuredId} name="Configured token" type="Bearer from server environment">
          <Permissions submit={false} />
          <p className="text-sm text-muted">
            Set or replace this token in the server environment and restart OVH.
          </p>
          {editable && (
            <ClientTokenActions
              identity={`configured token (${configuredId})`}
              issued={false}
              id="configured"
              transcriptVerify={false}
              busy={busy}
              change={change}
            />
          )}
        </ClientRow>
      )}
    </ul>
  );
}

function OAuthClients({ clients }: { clients: ClientAccessSettings['oauth'] }) {
  if (!clients) return null;
  return (
    <Section
      title="OAuth clients"
      intro="Connect from the client and approve it after signing in. To revoke access, disconnect through the client if it supports revocation, or use the server’s OAuth revocation endpoint."
    >
      <p className="mb-3 text-sm text-muted">
        After revocation, that grant can no longer retrieve open question answers or job results.
        Job submission is managed in the server configuration.
      </p>
      {clients.length ? (
        <ul aria-label="Authorized OAuth clients">
          {clients.map(({ id, name, submit }) => (
            <ClientRow key={id} id={`oauth:${id}`} name={name ?? 'OAuth client'} type="OAuth">
              <Permissions submit={submit} />
            </ClientRow>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No clients have an active OAuth grant.</p>
      )}
    </Section>
  );
}

function Authentication({ authMode, oauth }: ClientAccessSettings) {
  return (
    <section aria-label="Authentication and standard access" className="space-y-2 text-sm">
      <p>{authentication[authMode]}</p>
      {authMode === 'oidc' && (
        <p>{oauth ? 'Remote clients use OAuth.' : 'Remote client access is off.'}</p>
      )}
      <p className="text-muted">
        Authenticated clients can check voice status, send notices, ask questions and read their own
        answers. They can check and cancel their own jobs. Job submission and transcript
        verification are separate permissions.
      </p>
    </section>
  );
}

function useTokenChanges(api: Api, replace: (settings: ClientAccessSettings) => void) {
  const [secret, setSecret] = useState<{
    token: string;
    url: string;
    trigger: HTMLButtonElement | undefined;
  }>();
  const [notice, setNotice] = useState<{ text: string; state: 'saving' | 'saved' | 'failed' }>();
  const nameRef = useRef<HTMLInputElement>(null);
  const revokedTrigger = useRef<HTMLButtonElement>(undefined);
  useLayoutEffect(() => {
    const trigger = revokedTrigger.current;
    if (notice?.state !== 'saved' || !trigger) return;
    revokedTrigger.current = undefined;
    const { activeElement, body } = trigger.ownerDocument;
    if (activeElement === body || activeElement === trigger) nameRef.current?.focus();
  }, [notice]);
  const change = (
    settings: ClientAccessSettings,
    input: CodingAgentTokenChange,
    trigger?: HTMLButtonElement,
  ) => {
    setNotice({ text: 'Saving…', state: 'saving' });
    void api.codingAgentToken(input).then(
      ({ token, settings: { tokens, mcpUrl } }) => {
        revokedTrigger.current =
          input.action === 'revoke' && trigger?.ownerDocument.activeElement === trigger
            ? trigger
            : undefined;
        const { configuredId, ...other } = settings;
        replace({
          ...other,
          issued: tokens.filter(({ id }) => id !== 'configured'),
          ...(configuredId && tokens.some(({ id }) => id === 'configured') ? { configuredId } : {}),
        });
        if (token) setSecret({ token, url: mcpUrl, trigger });
        if (input.action === 'revoke') setSecret(undefined);
        setNotice({ text: resultFor(input), state: 'saved' });
      },
      (error: unknown) =>
        setNotice({
          text:
            error instanceof ApiError && error.reason
              ? error.reason
              : 'Could not save access settings. Try again.',
          state: 'failed',
        }),
    );
  };
  const closeSecret = () => {
    const trigger = secret?.trigger;
    (trigger?.isConnected ? trigger : nameRef.current)?.focus();
    setSecret(undefined);
  };
  return { busy: notice?.state === 'saving', secret, notice, nameRef, change, closeSecret };
}

export function ClientAccess({ api, env, signIn }: { api: Api; env: BrowserEnv; signIn: string }) {
  const loaded = useLoaded(() => api.clientAccess());
  const { busy, secret, notice, nameRef, change, closeSecret } = useTokenChanges(
    api,
    loaded.replace,
  );
  return (
    <LoadResult state={loaded} signIn={signIn}>
      {(settings) => (
        <div className="space-y-5">
          <Authentication {...settings} />
          <Section
            title="Bearer tokens"
            intro="Use bearer tokens to identify clients on the local interface."
          >
            <LocalTokens
              settings={settings}
              busy={busy}
              change={(input, trigger) => change(settings, input, trigger)}
            />
            {settings.editable ? (
              <CreateClientToken
                busy={busy}
                nameRef={nameRef}
                change={(input) => change(settings, input)}
              />
            ) : (
              <p className="text-sm text-muted [overflow-wrap:anywhere]">
                Manage these tokens on the server with <code>ovh token</code>.
              </p>
            )}
            <p
              role={notice?.state === 'failed' ? 'alert' : 'status'}
              className={`mt-3 text-sm ${notice?.state === 'failed' ? 'text-bad' : 'text-muted'}`}
            >
              {notice?.text}
            </p>
            {secret && (
              <ClientTokenCommands
                token={secret.token}
                url={secret.url}
                env={env}
                close={closeSecret}
              />
            )}
          </Section>
          <OAuthClients clients={settings.oauth} />
        </div>
      )}
    </LoadResult>
  );
}

function resultFor(input: CodingAgentTokenChange) {
  switch (input.action) {
    case 'create':
      return 'Token created';
    case 'rotate':
      return 'Token replaced';
    case 'revoke':
      return 'Token revoked';
    case 'set-transcript-verify':
      return input.transcriptVerify
        ? 'Transcript verification allowed'
        : 'Transcript verification removed';
  }
}
