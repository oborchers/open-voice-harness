import { Button } from './button';
import { Composer } from './composer';
import type { ComposerProps } from './composer';
import { Logo } from './logo';

export function Home({
  folder,
  notice,
  connecting,
  busy,
  start,
  cancel,
  input,
}: {
  folder: string | undefined;
  notice: string | undefined;
  connecting: boolean;
  /** A call already runs, possibly behind this view. */
  busy: boolean;
  start: () => void;
  cancel: () => void;
  input: Pick<ComposerProps, 'draft' | 'asked' | 'touch' | 'muted' | 'toggleMute'>;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4">
      <div className="my-auto flex w-full max-w-2xl flex-col items-center gap-5 py-6 text-center">
        <Logo className="h-14 w-28" />
        <h2 className="text-2xl font-semibold text-balance">What can I do for you?</h2>
        {notice && (
          <p role="alert" className="max-w-md text-sm text-warn">
            {notice}
          </p>
        )}
        <Composer
          {...input}
          bare
          busy={busy}
          state={{ phase: 'idle', status: '' }}
          inCall={false}
          startLabel="Start conversation"
          start={start}
          interrupt={cancel}
          finish={cancel}
        />
        <div className="flex min-h-10 items-start justify-center">
          {connecting ? (
            <span role="status" className="flex items-center gap-2 text-sm text-muted">
              Connecting
              <Button variant="ghost" size="sm" onClick={cancel}>
                Cancel
              </Button>
            </span>
          ) : (
            <p className="text-sm text-muted">A tone tells you when to speak.</p>
          )}
        </div>
      </div>
      {folder && (
        <p title={folder} className="max-w-full truncate pb-4 text-xs text-muted">
          Working in {folder.split('/').filter(Boolean).at(-1)}
        </p>
      )}
    </div>
  );
}
