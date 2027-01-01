import { Phone } from 'lucide-react';
import type { Api } from '../platform/api';
import { Button } from './button';
import { Composer } from './composer';
import type { ComposerProps } from './composer';
import { Logo } from './logo';

export type HomeAuth = Awaited<ReturnType<Api['auth']>> | undefined;

interface HomeProps {
  auth: HomeAuth;
  notice: string | undefined;
  connecting: boolean;
  /** A call already runs, possibly behind this view. */
  busy: boolean;
  start: () => void;
  /** The canvas lies over the page and holds the one input row. */
  covered: boolean;
  input: Pick<
    ComposerProps,
    'draft' | 'sendGuard' | 'asked' | 'touch' | 'later' | 'livePreferences' | 'actions'
  >;
}

export function Home({ auth, notice, connecting, busy, start, input, covered }: HomeProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto overscroll-contain px-5">
      <div className="my-auto flex w-full max-w-xl flex-col items-center py-8 text-center sm:py-12">
        <div className="home-hero flex flex-col items-center">
          <Logo className="mb-4 h-10 w-20" />
          <h1 className="text-2xl font-semibold tracking-tight text-balance">
            What can I do for you?
          </h1>
          <p className="mt-2 text-sm text-muted">A tone tells you when to speak.</p>
        </div>
        {notice && (
          <p role="alert" className="mt-3 max-w-md text-sm text-warn">
            {notice}
          </p>
        )}
        <div className="home-hero mt-6 flex flex-col items-center">
          {connecting ? null : (
            <Button variant="primary" onClick={start} disabled={busy}>
              <Phone className="size-4" aria-hidden="true" /> Start conversation
            </Button>
          )}
        </div>
        {!covered && (
          <div className="sticky bottom-0 z-10 mt-6 w-full bg-bg">
            <Composer {...input} bare start={start} busy={busy || connecting} inCall={false} />
          </div>
        )}
        {auth === 'signed-out' && (
          <a
            href="/auth/login"
            className="mt-2 inline-flex min-h-11 items-center text-sm text-muted underline underline-offset-4"
          >
            Sign in
          </a>
        )}
      </div>
    </div>
  );
}
