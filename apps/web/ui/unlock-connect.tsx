import type { CapabilitySettings, CodingAgentToken } from '@ovh/core/contracts';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { field, Section } from './unlock-kit';
import type { Unlock } from './unlock-kit';

function Snippet({ label, text, env }: { label: string; text: string; env: BrowserEnv }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="space-y-1">
      <div className="flex items-end justify-between gap-3">
        <p className="text-sm font-medium">{label}</p>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Copy: ${label}`}
          onClick={() =>
            void env.copy(text).then(
              () => setState('copied'),
              () => setState('failed'),
            )
          }
        >
          {state === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-soft px-3 py-2 text-xs whitespace-pre select-all">
        <code>{text}</code>
      </pre>
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          Copying was blocked. Select the text and copy it yourself.
        </p>
      )}
    </div>
  );
}

function Commands({ token, url, env }: { token: string; url: string; env: BrowserEnv }) {
  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm">
        The token is shown only now. It disappears when you leave this page.
      </p>
      <Snippet label="Token" text={token} env={env} />
      <Snippet
        label="1. In your terminal, run this and paste the token"
        text="read -rs OVH_SENDER_TOKEN && export OVH_SENDER_TOKEN"
        env={env}
      />
      <Snippet
        label="2. Claude Code: connect, then start it"
        text={`claude mcp add --scope local --transport http ovh ${url} \\
  --header 'Authorization: Bearer ${'$'}{OVH_SENDER_TOKEN}'
claude`}
        env={env}
      />
      <Snippet
        label="2. Or Codex: connect, then start it"
        text={`codex mcp add ovh --url ${url} \\
  --bearer-token-env-var OVH_SENDER_TOKEN
codex`}
        env={env}
      />
      <p className="text-sm text-muted">
        The configuration stores the variable name, never the token. Set the variable again in each
        new terminal.
      </p>
    </div>
  );
}

function Tokens({ tokens, unlock }: { tokens: CodingAgentToken[]; unlock: Unlock }) {
  if (!tokens.length) return null;
  return (
    <ul aria-label="Issued tokens" className="mt-4">
      {tokens.map(({ id, sender, submit }) => (
        <li key={id} className="flex flex-wrap items-center gap-x-3 border-t border-line py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{sender}</p>
            <p className="text-sm text-muted">
              {submit ? 'May hand work to OVH' : 'Cannot hand work to OVH'} · {id.slice(-6)}
            </p>
          </div>
          {id !== 'configured' && (
            <Button
              variant="ghost"
              size="sm"
              disabled={unlock.busy}
              aria-label={`Renew token for ${sender}`}
              onClick={() => unlock.token({ action: 'rotate', id })}
            >
              Renew
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={unlock.busy}
            aria-label={`Revoke token for ${sender}`}
            onClick={() => unlock.token({ action: 'revoke', id })}
          >
            Revoke
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function UnlockConnect({
  settings,
  unlock,
  env,
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
  env: BrowserEnv;
}) {
  const [submit, setSubmit] = useState(false);
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sender = (new FormData(event.currentTarget).get('sender') as string).trim();
    unlock.token({ action: 'create', sender, submit });
  };
  return (
    <Section
      title="Connect your coding agent"
      intro="An agent you already use can send you spoken updates and ask you questions. Each connection gets its own token. Creating one lets the voice return your answers."
    >
      <form onSubmit={create}>
        <fieldset disabled={unlock.busy} className="space-y-3">
          <label className="block space-y-1">
            <span className="block text-sm font-medium">Name of the agent</span>
            <input
              name="sender"
              required
              maxLength={64}
              pattern="[A-Za-z0-9][A-Za-z0-9 _.\-]*"
              defaultValue="coding-agent"
              className={field}
            />
          </label>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-accent"
              checked={submit}
              onChange={(event) => setSubmit(event.currentTarget.checked)}
            />
            It may also hand work to OVH’s agents
          </label>
          <Button type="submit" variant="primary" size="sm">
            Create token
          </Button>
        </fieldset>
      </form>
      {unlock.secret && <Commands token={unlock.secret} url={settings.mcpUrl} env={env} />}
      <Tokens tokens={settings.tokens} unlock={unlock} />
    </Section>
  );
}
