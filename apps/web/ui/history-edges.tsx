import { Button } from './button';
import { olderButton } from './older-messages';
import type { Workspace } from './workspace';

type Edges = Workspace['edges'];

function Retry({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-1 self-center">
      <p role="status" className="text-sm text-muted">
        {message}
      </p>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

/**
 * The first thing in the transcript while older entries exist. One button serves every state, so
 * it keeps its place and its focus.
 */
export function EarlierMessages({ edges, load }: { edges: Edges; load: () => void }) {
  if (!edges.older) return null;
  const failed = edges.failed === 'older';
  const loading = edges.loading === 'older';
  let label = 'Earlier messages';
  if (loading) label = 'Loading earlier messages…';
  else if (failed) label = 'Try again';
  return (
    <div className="flex flex-col items-center gap-1 self-center">
      {failed && (
        <p role="status" className="text-sm text-muted">
          Couldn’t load earlier messages.
        </p>
      )}
      <Button
        {...(failed ? {} : { variant: 'ghost' as const })}
        aria-disabled={loading}
        onClick={() => !loading && load()}
        {...{ [olderButton]: true }}
      >
        {label}
      </Button>
    </div>
  );
}

/** After a search result or a link the newest entries can lie beyond the window. */
export function NewerMessages({ edges }: { edges: Edges }) {
  if (!edges.newer) return null;
  if (edges.failed === 'newer')
    return <Retry message="Couldn’t load newer messages." retry={edges.loadNewer} />;
  const loading = edges.loading === 'newer';
  return (
    <div className="flex flex-wrap justify-center gap-2">
      <Button variant="ghost" aria-disabled={loading} onClick={() => !loading && edges.loadNewer()}>
        {loading ? 'Loading newer messages…' : 'Newer messages'}
      </Button>
      <Button variant="ghost" onClick={edges.latest}>
        Latest messages
      </Button>
    </div>
  );
}
