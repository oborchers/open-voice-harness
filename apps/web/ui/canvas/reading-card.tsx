import type { Artifact } from '@ovh/core/contracts';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Skeleton } from '../skeleton';
import { CardLayout } from './card-layout';
import { stamp } from './model';
import { artifactQuery, ReferencedArtifact } from './refs';
import { called, sentLine, type Handing } from './use-handing';

/** A text or file of a conversation as a card: to look at, with nothing to answer. */
export function ReadingCard({
  ports,
  id,
  narrow,
  inCall,
  handing,
  back,
}: {
  ports: Ports;
  id: string;
  narrow: boolean;
  inCall: boolean;
  handing: Handing;
  /** Returns to what waits. */
  back: () => void;
}) {
  const { data, isError, refetch } = useQuery<Artifact>(artifactQuery(ports, id));
  const keys = <Button onClick={back}>Back to what waits</Button>;
  if (!data)
    return (
      <div className="flex flex-col items-start gap-3 p-4">
        {isError ? (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm">
            Couldn’t load the text.
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <Skeleton className="h-12 w-2/3" />
        )}
        {keys}
      </div>
    );
  const { title, topic, updatedAt } = data.data;
  const sent = handing.thing(id)?.sent;
  const head = (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted">{[topic, stamp(updatedAt)].filter(Boolean).join(' · ')}</p>
      <h2 tabIndex={0} className="rounded-md text-lg font-semibold break-words md:text-2xl">
        {title}
      </h2>
      {sent && (
        <p role="status" className="text-sm text-muted">
          {sentLine(sent, called(handing.recipients, sent.to))}
        </p>
      )}
    </div>
  );
  const basis = (
    <div className="flex min-w-0 flex-col gap-3">
      <ReferencedArtifact {...{ ports, inCall, id }} />
    </div>
  );
  return <CardLayout label="Text" {...{ narrow, head, basis, keys }} />;
}
