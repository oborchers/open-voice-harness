/** What a window of the workbench shows of a thing that lies there by itself. */
import type { Artifact, Document as Sheet, FileDownloadTicket } from '@ovh/core/contracts';
import { useQuery } from '@tanstack/react-query';
import { basisAddress } from '../../platform/api-canvas';
import { DownloadLink } from '../file-sheet';
import type { Ports } from '../hooks';
import { Markdown } from '../markdown';
import { Skeleton } from '../skeleton';
import { ArtifactBody, artifactQuery, BasisBody, Failed, fileQuery, sheetQuery } from './refs';

interface ContentProps {
  ports: Ports;
  id: string;
  inCall: boolean;
}

function ArtifactContent({ ports, id, inCall }: ContentProps) {
  const { data, isError, refetch } = useQuery<Artifact>(artifactQuery(ports, id));
  if (isError && !data) return <Failed retry={refetch} />;
  if (!data) return <Skeleton className="m-4 h-24" />;
  return <ArtifactBody ports={ports} artifact={data} inCall={inCall} />;
}

function FileContent({ ports, id }: Omit<ContentProps, 'inCall'>) {
  const { data, isError, refetch } = useQuery<FileDownloadTicket>(fileQuery(ports, id));
  if (isError && !data) return <Failed retry={refetch} />;
  if (!data) return <Skeleton className="m-4 h-24" />;
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3 py-1 text-sm text-muted">
        <span className="min-w-0 truncate">{data.name}</span>
        <DownloadLink href={basisAddress(id)} name={data.name} />
      </div>
      <BasisBody ports={ports} file={data} />
    </>
  );
}

function SheetContent({ ports, id }: Omit<ContentProps, 'inCall'>) {
  const { data, isError, refetch } = useQuery<Sheet>(sheetQuery(ports, id));
  if (isError && !data) return <Failed retry={refetch} />;
  if (!data) return <Skeleton className="m-4 h-24" />;
  return (
    <>
      <Markdown className="px-3 py-2" text={data.text} />
      {data.refs
        .filter((ref) => ref.startsWith('upl_'))
        .map((ref) => (
          <FileContent key={ref} ports={ports} id={ref} />
        ))}
    </>
  );
}

/** A text or file of a conversation, a sheet or a file of the working folder. */
export function BenchContent(props: ContentProps) {
  const { id } = props;
  if (id.startsWith('art_')) return <ArtifactContent {...props} />;
  if (id.startsWith('doc_')) return <SheetContent {...props} />;
  return id.startsWith('upl_') ? <FileContent {...props} /> : null;
}
