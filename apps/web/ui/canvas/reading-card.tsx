import type { Artifact } from '@ovh/core/contracts';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Skeleton } from '../skeleton';
import { CardLayout } from './card-layout';
import { stamp } from './model';
import { artifactQuery, ReferencedArtifact } from './refs';

/** A text or file of a conversation as a card: to look at, with nothing to answer. */
export function ReadingCard({
  ports,
  id,
  narrow,
  inCall,
  back,
}: {
  ports: Ports;
  id: string;
  narrow: boolean;
  inCall: boolean;
  /** Returns to what waits. */
  back: () => void;
}) {
  const { data } = useQuery<Artifact>(artifactQuery(ports, id));
  if (!data) return <Skeleton className="m-4 h-12 w-2/3" />;
  const { title, topic, updatedAt } = data.data;
  const head = (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted">{[topic, stamp(updatedAt)].filter(Boolean).join(' · ')}</p>
      <h2 tabIndex={0} className="rounded-md text-lg font-semibold break-words md:text-2xl">
        {title}
      </h2>
    </div>
  );
  const basis = (
    <div className="flex min-w-0 flex-col gap-3">
      <ReferencedArtifact {...{ ports, inCall, id }} />
    </div>
  );
  const keys = <Button onClick={back}>Back to what waits</Button>;
  return <CardLayout label="Text" {...{ narrow, head, basis, keys }} />;
}
