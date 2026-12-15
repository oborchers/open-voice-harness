import { useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';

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

export function ClientTokenCommands({
  token,
  url,
  env,
  close,
}: {
  token: string;
  url: string;
  env: BrowserEnv;
  close: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), [token]);
  return (
    <div className="mt-4 space-y-4 rounded-lg border border-line bg-raise p-3">
      <h4 ref={title} tabIndex={-1} className="font-semibold">
        New bearer token
      </h4>
      <p className="text-sm">Copy this token before closing these details or leaving the page.</p>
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
      <Button onClick={close}>Close token details</Button>
    </div>
  );
}
