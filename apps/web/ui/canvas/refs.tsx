import { useQueries, useQuery } from '@tanstack/react-query';
import { Button } from '../button';
import { FileBody } from '../file-sheet';
import type { Ports } from '../hooks';
import { Markdown } from '../markdown';
import { Skeleton } from '../skeleton';
import type { Reference } from './model';

interface RefProps extends Reference {
  ports: Ports;
  inCall: boolean;
  /** Called once the content of a file is on screen. */
  drawn: (id: string) => void;
}

/** An HTML page starts at once. */
const nothing = () => {};

const artifactQuery = ({ api }: Ports, id: string) => ({
  queryKey: ['texts', 'decision-ref', id],
  queryFn: () => api.referencedArtifact(id),
  refetchOnMount: 'always' as const,
  retry: false,
});

/** True once every artifact among these references is there to be read, a file also drawn. */
export function useReferencesReady(
  ports: Ports,
  refs: Reference[],
  drawn: ReadonlySet<string>,
): boolean {
  const ids = refs.map(({ id }) => id).filter((id) => id.startsWith('art_'));
  const queries = useQueries({ queries: ids.map((id) => artifactQuery(ports, id)) });
  return queries.every(({ data }) => data && (!data.data.file || drawn.has(data.id)));
}

/** One artifact that the question points to, as it is now. Reading it here changes nothing. */
function ReferencedArtifact({ ports, id, option, inCall, drawn }: RefProps) {
  const { api, env } = ports;
  const { data, isError, refetch } = useQuery(artifactQuery(ports, id));
  if (isError && !data)
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
        The content could not be loaded.
        <Button onClick={() => void refetch()}>Try again</Button>
      </p>
    );
  if (!data) return <Skeleton className="h-24 w-full" />;
  const conversation = data.sessionId.replace(/^ses_/, 'conv_');
  return (
    <section
      aria-label={data.data.title}
      className="overflow-hidden rounded-2xl border border-line bg-side"
    >
      <h3 className="border-b border-line px-3 py-2 text-sm font-semibold break-words">
        {option ? `${option}: ${data.data.title}` : data.data.title}
      </h3>
      {data.data.file ? (
        <div className="flex h-[60dvh] min-h-64 flex-col overflow-auto">
          <FileBody
            api={api}
            env={env}
            inCall={inCall}
            artifact={data}
            held={false}
            start={nothing}
            shown={() => drawn(data.id)}
          />
        </div>
      ) : (
        <Markdown className="px-3 py-2" text={data.data.text} conversation={conversation} />
      )}
    </section>
  );
}

/** What the sender wants the user to look at before answering. */
export function Refs({
  ports,
  refs,
  inCall,
  drawn,
  open,
}: {
  ports: Ports;
  refs: Reference[];
  inCall: boolean;
  drawn: (id: string) => void;
  /** Returns the way to another listed question, if there is one. */
  open: (id: string) => (() => void) | undefined;
}) {
  return refs.map((reference) => {
    const { id } = reference;
    if (id.startsWith('art_'))
      return <ReferencedArtifact key={id} {...{ ports, inCall, drawn }} {...reference} />;
    const show = open(id);
    return show ? (
      <Button key={id} className="self-start" onClick={show}>
        Open related question
      </Button>
    ) : (
      <p key={id} className="text-sm break-all text-muted">
        Not shown here: {id}
      </p>
    );
  });
}
