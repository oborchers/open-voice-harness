import { useQuery } from '@tanstack/react-query';
import type { FileDownloadTicket } from '@ovh/core/contracts';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { CardLayout } from './card-layout';
import { BasisFile, fileQuery } from './refs';
import { SendKeys } from './send-menu';
import { called, sentLine, type Handing } from './use-handing';

/** A dropped or pasted file as a card: to look at and to send on, with nothing to answer. */
export function FileCard({
  ports,
  id,
  narrow,
  handing,
  back,
}: {
  ports: Ports;
  id: string;
  narrow: boolean;
  handing: Handing;
  /** Returns to what waits. */
  back: () => void;
}) {
  const { data } = useQuery<FileDownloadTicket>(fileQuery(ports, id));
  const thing = handing.thing(id);
  const about = [thing?.number && `No. ${thing.number}`, thing?.topic].filter(Boolean);
  const head = (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted">{about.join(' · ')}</p>
      <h2 tabIndex={0} className="rounded-md text-lg font-semibold break-words md:text-2xl">
        {thing?.title ?? data?.name}
      </h2>
      {thing?.sent && (
        <p role="status" className="text-sm text-muted">
          {sentLine(thing.sent, called(handing.recipients, thing.sent.to))}
        </p>
      )}
    </div>
  );
  const basis = (
    <div className="flex min-w-0 flex-col gap-3">
      <BasisFile ports={ports} id={id} />
    </div>
  );
  const keys = (
    <div className="flex flex-wrap gap-2">
      {thing && <SendKeys thing={thing} handing={handing} />}
      <Button onClick={back}>Back to what waits</Button>
    </div>
  );
  return <CardLayout label="File" {...{ narrow, head, basis, keys }} />;
}
