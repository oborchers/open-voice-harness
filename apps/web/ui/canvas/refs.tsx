import { useQuery } from '@tanstack/react-query';
import { Button } from '../button';
import { FileBody } from '../file-sheet';
import type { Ports } from '../hooks';
import { Markdown } from '../markdown';
import { Skeleton } from '../skeleton';

interface RefProps {
  ports: Ports;
  id: string;
  inCall: boolean;
}

/** One artifact that the question points to, as it is now. Reading it here changes nothing. */
function ReferencedArtifact({ ports: { api, env }, id, inCall }: RefProps) {
  const { data, isError, refetch } = useQuery({
    queryKey: ['texts', 'decision-ref', id],
    queryFn: () => api.referencedArtifact(id),
    refetchOnMount: 'always',
    retry: false,
  });
  if (isError && !data)
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
        The content could not be loaded.
        <Button size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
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
        {data.data.title}
      </h3>
      {data.data.file ? (
        <div className="flex h-[60dvh] min-h-64 flex-col overflow-auto">
          <FileBody
            api={api}
            env={env}
            inCall={inCall}
            artifact={data}
            held={false}
            start={() => {}}
            shown={() => {}}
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
  open,
}: {
  ports: Ports;
  refs: string[];
  inCall: boolean;
  /** Returns the way to another listed question, if there is one. */
  open: (id: string) => (() => void) | undefined;
}) {
  return refs.map((id) => {
    if (id.startsWith('art_'))
      return <ReferencedArtifact key={id} ports={ports} id={id} inCall={inCall} />;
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
