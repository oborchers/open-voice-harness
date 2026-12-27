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

/** The address the plugins connect to unless told otherwise. */
const defaultUrl = 'http://127.0.0.1:7878/mcp';
const repository = 'oborchers/open-voice-harness';
const keepToken = 'read -rs OVH_SENDER_TOKEN && export OVH_SENDER_TOKEN';

interface StepsProps {
  url: string;
  env: BrowserEnv;
  /** Also install the hooks that let a running session take tasks. */
  takesTasks?: boolean;
}

function ClaudeSteps({ url, env, takesTasks }: StepsProps) {
  const sessions = takesTasks ? 'claude plugin install ovh-sessions@open-voice-harness\n' : '';
  return (
    <section className="space-y-2">
      <h5 className="text-sm font-semibold">Claude Code</h5>
      <Snippet
        label={`1. In your terminal, install the plugin${takesTasks ? 's' : ''}`}
        text={`claude plugin marketplace add ${repository}
claude plugin install ovh@open-voice-harness
${sessions}claude`}
        env={env}
      />
      <Snippet
        label="2. In Claude Code, enter the token"
        text="/plugin configure ovh@open-voice-harness"
        env={env}
      />
      <p className="text-sm text-muted">Then restart Claude Code.</p>
      {takesTasks && (
        <Snippet
          label="3. In the session that should take tasks, type"
          text="/ovh-sessions:ovh-take"
          env={env}
        />
      )}
      {url !== defaultUrl && (
        <p className="text-sm">
          There, also set <b>OVH MCP address</b> to <code className="break-all">{url}</code>.
        </p>
      )}
    </section>
  );
}

function CodexSteps({ url, env, takesTasks }: StepsProps) {
  const sessions = takesTasks ? 'codex plugin add ovh-sessions@open-voice-harness\n' : '';
  const address =
    url === defaultUrl
      ? ''
      : `codex mcp add ovh --url ${url} \\
  --bearer-token-env-var OVH_SENDER_TOKEN
`;
  return (
    <section className="space-y-2">
      <h5 className="text-sm font-semibold">Codex</h5>
      <Snippet
        label="1. In your terminal, run this and paste the token"
        text={keepToken}
        env={env}
      />
      <Snippet
        label={`2. Install the plugin${takesTasks ? 's' : ''} and start Codex`}
        text={`codex plugin marketplace add ${repository}
codex plugin add ovh@open-voice-harness
${sessions}${address}codex`}
        env={env}
      />
      <p className="text-sm text-muted">
        Codex stores the variable name, never the token. Run step 1 again in each new terminal.
      </p>
      {takesTasks && (
        <>
          <p className="text-sm">
            Codex asks at the start to review the hooks. Trust them, or no task arrives.
          </p>
          <Snippet
            label="3. In the session that should take tasks, type"
            text="$ovh-sessions:ovh-take"
            env={env}
          />
        </>
      )}
    </section>
  );
}

function ByHand({ url, env }: StepsProps) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer py-2 font-medium">Connect without the plugin</summary>
      <div className="space-y-4">
        <Snippet label="In your terminal, keep the token" text={keepToken} env={env} />
        <Snippet
          label="Claude Code: connect, then start it"
          text={`claude mcp add --scope local --transport http ovh ${url} \\
  --header 'Authorization: Bearer ${'$'}{OVH_SENDER_TOKEN}'
claude`}
          env={env}
        />
        <Snippet
          label="Codex: connect, then start it"
          text={`codex mcp add ovh --url ${url} \\
  --bearer-token-env-var OVH_SENDER_TOKEN
codex`}
          env={env}
        />
      </div>
    </details>
  );
}

export function ClientTokenCommands({
  token,
  url,
  env,
  close,
  takesTasks = false,
}: {
  token: string;
  url: string;
  env: BrowserEnv;
  close: () => void;
  takesTasks?: boolean;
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
      <ClaudeSteps url={url} env={env} takesTasks={takesTasks} />
      <CodexSteps url={url} env={env} takesTasks={takesTasks} />
      <ByHand url={url} env={env} />
      <Button onClick={close}>Close token details</Button>
    </div>
  );
}
