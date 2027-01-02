import { useQueries, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { Suspense, type ReactNode } from 'react';
import type { Artifact, Document as Sheet, FileDownloadTicket } from '@ovh/core/contracts';
import { basisAddress } from '../../platform/api-canvas';
import { Button } from '../button';
import { DownloadLink, FileBody, PdfView } from '../file-sheet';
import type { Ports } from '../hooks';
import { HtmlView } from '../html-view';
import { Markdown } from '../markdown';
import { Skeleton } from '../skeleton';
import type { Reference } from './model';
import { Handle, Piece } from './parts';

interface RefProps extends Reference {
  ports: Ports;
  inCall: boolean;
}

/** An HTML page starts at once, and nothing waits for a file to be drawn. */
const nothing = () => {};

export const artifactQuery = ({ api }: Ports, id: string) => ({
  queryKey: ['texts', 'decision-ref', id],
  queryFn: () => api.referencedArtifact(id),
  refetchOnMount: 'always' as const,
  retry: false,
});

export const sheetQuery = ({ api }: Ports, id: string) => ({
  queryKey: ['documents', id],
  queryFn: () => api.document(id),
  refetchOnMount: 'always' as const,
  retry: false,
});

/** A file never changes, and it may arrive just after the question that names it. */
export const fileQuery = ({ api }: Ports, id: string) => ({
  queryKey: ['basis-files', id],
  queryFn: () => api.basisFile(id),
  retry: 2,
});

/** The content that a reference loads. A related question is not one. */
function contentQueries(ports: Ports, refs: Reference[]): UseQueryOptions[] {
  return refs.flatMap(({ id }): UseQueryOptions[] => {
    if (id.startsWith('art_')) return [artifactQuery(ports, id)];
    if (id.startsWith('doc_')) return [sheetQuery(ports, id)];
    return id.startsWith('upl_') ? [fileQuery(ports, id)] : [];
  });
}

/** True once everything that these references load has arrived or failed. */
export function useSettled(ports: Ports, refs: Reference[]): boolean {
  const queries = useQueries({ queries: contentQueries(ports, refs) });
  return queries.every(({ isPending }) => !isPending);
}

/** How much of what these references load could not be loaded. */
export function useUnshown(ports: Ports, refs: Reference[]): number {
  const queries = useQueries({ queries: contentQueries(ports, refs) });
  return queries.filter(({ data, isError }) => isError && !data).length;
}

export function Failed({ retry }: { retry: () => unknown }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
      The content could not be loaded.
      <Button onClick={() => void retry()}>Try again</Button>
    </p>
  );
}

/** One thing to look at, under its name. */
function Part({
  name,
  option,
  action,
  children,
}: {
  name: string;
  option: string | undefined;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={name}
      // Clipped, not scrolled, so that it is never narrower than what it holds.
      className="overflow-clip rounded-2xl border border-line bg-side"
    >
      <Handle className="flex items-center gap-2 border-b border-line px-3 last:border-b-0">
        <h3 className="min-w-0 flex-1 py-2 text-sm font-semibold break-words">
          {option ? `${option}: ${name}` : name}
        </h3>
        {action}
      </Handle>
      {children}
    </section>
  );
}

const tall = 'bench-fill flex h-[60dvh] min-h-64 flex-col overflow-auto';

/** Until its content is there, a part has this name. */
const unnamed = 'Attachment';

/** What an artifact holds: its file, or its text. */
export function ArtifactBody({
  ports: { api, env },
  artifact,
  inCall,
}: {
  ports: Ports;
  artifact: Artifact;
  inCall: boolean;
}) {
  const { file, text } = artifact.data;
  if (!file) {
    const conversation = artifact.sessionId.replace(/^ses_/, 'conv_');
    return <Markdown className="px-3 py-2" text={text} conversation={conversation} />;
  }
  return (
    <div className={tall}>
      <FileBody
        api={api}
        env={env}
        inCall={inCall}
        artifact={artifact}
        held={false}
        start={nothing}
        shown={nothing}
      />
    </div>
  );
}

/** One artifact that the question points to, as it is now. Reading it here changes nothing. */
export function ReferencedArtifact({ ports, id, option, inCall }: RefProps) {
  const { data, isError, refetch } = useQuery<Artifact>(artifactQuery(ports, id));
  const content = () => {
    if (isError && !data) return <Failed retry={refetch} />;
    if (!data) return <Skeleton className="h-24 w-full" />;
    return (
      <Part name={data.data.title} option={option}>
        <ArtifactBody ports={ports} artifact={data} inCall={inCall} />
      </Part>
    );
  };
  return (
    <Piece id={id} name={data?.data.title ?? unnamed} headed={!!data}>
      {content()}
    </Piece>
  );
}

/** What of a file is drawn: a picture, a PDF or a page. Any other file has its name alone. */
export function BasisBody({ ports: { api }, file }: { ports: Ports; file: FileDownloadTicket }) {
  const { file_id: id, name, media_type: type } = file;
  const load = () => api.basisBytes(id);
  if (type.startsWith('image/'))
    return (
      <img
        src={basisAddress(id)}
        alt={name}
        className="bench-picture mx-auto max-h-[70dvh] max-w-full"
      />
    );
  if (type === 'application/pdf')
    return (
      <div className={tall}>
        <Suspense fallback={<Skeleton className="m-4 w-40" />}>
          <PdfView load={load} name={name} shown={nothing} />
        </Suspense>
      </div>
    );
  if (type !== 'text/html') return null;
  return (
    <div className={tall}>
      <HtmlView load={load} name={name} held={false} start={nothing} shown={nothing} />
    </div>
  );
}

/** A file of the working folder that a question or sheet points to, or that has its own card. */
export function BasisFile({ ports, id, option }: Reference & { ports: Ports }) {
  const { data, isError, refetch } = useQuery<FileDownloadTicket>(fileQuery(ports, id));
  const content = () => {
    if (isError && !data) return <Failed retry={refetch} />;
    if (!data) return <Skeleton className="h-24 w-full" />;
    return (
      <Part
        name={data.name}
        option={option}
        action={<DownloadLink href={basisAddress(id)} name={data.name} />}
      >
        <BasisBody ports={ports} file={data} />
      </Part>
    );
  };
  return (
    <Piece id={id} name={data?.name ?? unnamed} headed={!!data}>
      {content()}
    </Piece>
  );
}

/** The files that a sheet shows under its text. */
export function Files({ ports, ids }: { ports: Ports; ids: string[] }) {
  return ids
    .filter((id) => id.startsWith('upl_'))
    .map((id) => <BasisFile key={id} ports={ports} id={id} />);
}

/** A sheet that the question points to or that was laid beside it, with its files. */
function ReferencedSheet({ ports, id, option }: Reference & { ports: Ports }) {
  const { data, isError, refetch } = useQuery<Sheet>(sheetQuery(ports, id));
  const content = () => {
    if (isError && !data) return <Failed retry={refetch} />;
    if (!data) return <Skeleton className="h-24 w-full" />;
    return (
      <Part name={data.title} option={option}>
        <Markdown className="px-3 py-2" text={data.text} />
      </Part>
    );
  };
  return (
    <>
      <Piece id={id} name={data?.title ?? unnamed} headed={!!data}>
        {content()}
      </Piece>
      {data && <Files ports={ports} ids={data.refs} />}
    </>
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
  refs: Reference[];
  inCall: boolean;
  /** Returns the way to another listed question, if there is one. */
  open: (id: string) => (() => void) | undefined;
}) {
  return refs.map((reference) => {
    const { id } = reference;
    if (id.startsWith('art_'))
      return <ReferencedArtifact key={id} {...{ ports, inCall }} {...reference} />;
    if (id.startsWith('doc_')) return <ReferencedSheet key={id} ports={ports} {...reference} />;
    if (id.startsWith('upl_')) return <BasisFile key={id} ports={ports} {...reference} />;
    const show = open(id);
    return (
      <Piece key={id} id={id} name="Related question">
        {show ? (
          <Button className="self-start" onClick={show}>
            Open related question
          </Button>
        ) : (
          <p className="text-sm break-all text-muted">Not shown here: {id}</p>
        )}
      </Piece>
    );
  });
}
