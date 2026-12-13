import { Phone } from 'lucide-react';
import type { Api } from '../platform/api';
import { Button } from './button';
import { Composer } from './composer';
import type { ComposerProps } from './composer';
import { Logo } from './logo';

export type HomeAuth = Awaited<ReturnType<Api['auth']>> | undefined;

interface HomeProps {
  auth: HomeAuth;
  folder: string | undefined;
  notice: string | undefined;
  connecting: boolean;
  /** A call already runs, possibly behind this view. */
  busy: boolean;
  start: () => void;
  cancel: () => void;
  input: Pick<ComposerProps, 'draft' | 'asked' | 'touch'>;
}

export function Home({ auth, folder, notice, connecting, busy, start, cancel, input }: HomeProps) {
  const status = connecting ? 'Connecting' : busy ? 'Conversation in progress' : 'Ready to start';
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5">
      <div className="my-auto flex w-full max-w-xl flex-col items-center py-8 text-center sm:py-12">
        <Logo className="mb-4 h-10 w-20" />
        <h1 className="text-2xl font-semibold tracking-tight text-balance">
          What can I do for you?
        </h1>
        <p className="mt-2 text-sm text-muted">A tone tells you when to speak.</p>
        {notice && (
          <p role="alert" className="mt-3 max-w-md text-sm text-warn">
            {notice}
          </p>
        )}
        <div className="mt-6 flex flex-col items-center">
          {connecting ? (
            <Button onClick={cancel}>Cancel</Button>
          ) : (
            <Button variant="primary" onClick={start} disabled={busy}>
              <Phone className="size-4" aria-hidden="true" /> Start conversation
            </Button>
          )}
          {(!notice || connecting || busy) && (
            <p role="status" className="mt-2 inline-flex items-center gap-2 text-sm text-muted">
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${connecting ? 'bg-muted motion-safe:animate-pulse' : 'bg-accent'}`}
              />
              {status}
            </p>
          )}
        </div>
        <div className="mt-6 w-full">
          <Composer
            {...input}
            bare
            busy={busy || connecting}
            state={{ phase: 'idle', status: '' }}
            inCall={false}
          />
        </div>
        {auth === 'signed-in' && <p className="mt-4 text-xs text-muted">Signed in</p>}
        {auth === 'signed-out' && (
          <a
            href="/auth/login"
            className="mt-2 inline-flex min-h-11 items-center text-sm text-muted underline underline-offset-4"
          >
            Sign in
          </a>
        )}
      </div>
      {folder && (
        <p title={folder} className="max-w-full truncate pb-4 text-xs text-muted">
          Working in {folder.split('/').filter(Boolean).at(-1)}
        </p>
      )}
    </div>
  );
}
