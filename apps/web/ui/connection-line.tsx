import { Button } from './button';
import type { Workspace } from './workspace';

const wording = { offline: 'No network connection.', unreachable: 'Can’t reach the server.' };

/** Lies over the top of the conversation, so that nothing moves when it comes and goes. */
export function ConnectionLine({ ws: { connection, state } }: { ws: Workspace }) {
  // The call bar already says "Restoring connection"; one loss is reported once.
  const restoring = state.phase === 'reconnecting' || state.status === 'reconnecting';
  const lost = restoring ? undefined : connection.lost;
  const { retry } = connection;
  return (
    <div className="relative z-20 h-0">
      <div
        className={
          lost
            ? 'absolute inset-x-0 top-0 flex items-center justify-center gap-2 border-b border-line bg-bg px-4 py-1 text-sm text-warn'
            : 'sr-only'
        }
      >
        {/* Always present, so a screen reader hears the change once. */}
        <p role="status">{lost ? wording[lost] : ''}</p>
        {lost && (
          <Button size="sm" variant="ghost" onClick={retry}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}
