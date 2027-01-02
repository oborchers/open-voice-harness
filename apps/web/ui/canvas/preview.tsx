import type { Artifact, Document as Sheet, FileDownloadTicket } from '@ovh/core/contracts';
import { useQuery } from '@tanstack/react-query';
import { FileText, Music, Play } from 'lucide-react';
import { basisAddress } from '../../platform/api-canvas';
import type { Ports } from '../hooks';
import { frameDocument } from '../html-document';
import { Markdown } from '../markdown';
import { openPdf } from '../pdf-document';
import { pdfPicture } from './pdf-picture';
import { artifactQuery, fileQuery, sheetQuery } from './refs';

/** A file that a window shows, wherever it is stored. */
interface Shown {
  id: string;
  name: string;
  type: string;
  load: () => Promise<Blob>;
  address: string;
}

const Named = ({ name, type }: Pick<Shown, 'name' | 'type'>) => {
  const Icon = type.startsWith('audio/') ? Music : FileText;
  return (
    <p className="win-named">
      <Icon className="size-6" aria-hidden="true" />
      <span>{name}</span>
    </p>
  );
};

/** The first page of a PDF as a picture, drawn once. */
function PdfStill({ id, name, load }: Shown) {
  const { data, isError } = useQuery({
    queryKey: ['preview', id],
    queryFn: () => pdfPicture(load, openPdf),
    retry: false,
  });
  if (isError) return <Named name={name} type="application/pdf" />;
  return data ? <img className="win-page" src={data} alt="" /> : null;
}

/** A page as it looks before anything in it runs: one frame that does nothing. */
function PageStill({ id, name, load }: Shown) {
  const { data, isError } = useQuery({
    queryKey: ['preview', id],
    queryFn: async () => frameDocument(await (await load()).text()),
    retry: false,
  });
  if (isError) return <Named name={name} type="text/html" />;
  return data ? (
    <div className="win-frame">
      <iframe title={`Preview of ${name}`} sandbox="" srcDoc={data} tabIndex={-1} />
    </div>
  ) : null;
}

function FileStill(file: Shown) {
  const { name, type, address } = file;
  if (type.startsWith('image/')) return <img className="win-picture" src={address} alt="" />;
  if (type === 'application/pdf') return <PdfStill {...file} />;
  if (type === 'text/html') return <PageStill {...file} />;
  if (!type.startsWith('video/')) return <Named name={name} type={type} />;
  return (
    <div className="win-video">
      <video src={address} preload="metadata" muted playsInline tabIndex={-1} />
      <Play className="size-8" aria-hidden="true" />
    </div>
  );
}

/** The beginning of a text. What does not fit fades out. */
export const TextStill = ({ text, conversation }: { text: string; conversation?: string }) => (
  <div className="win-text">
    <Markdown text={text} {...(conversation && { conversation })} />
  </div>
);

/** A text or a file of a conversation. */
function ArtifactStill({ ports, id }: { ports: Ports; id: string }) {
  const { data } = useQuery<Artifact>(artifactQuery(ports, id));
  if (!data) return null;
  const conversation = data.sessionId.replace(/^ses_/, 'conv_');
  const { file, text } = data.data;
  if (!file) return <TextStill text={text} conversation={conversation} />;
  return (
    <FileStill
      id={file.id}
      name={file.name}
      type={file.mediaType}
      load={() => ports.api.downloadAttachment(conversation, file.id)}
      address={`/v1/conversations/${conversation}/attachments/${file.id}`}
    />
  );
}

/** A file of the working folder. */
function BasisStill({ ports, id }: { ports: Ports; id: string }) {
  const { data } = useQuery<FileDownloadTicket>(fileQuery(ports, id));
  if (!data) return null;
  return (
    <FileStill
      id={id}
      name={data.name}
      type={data.media_type}
      load={() => ports.api.basisBytes(id)}
      address={basisAddress(id)}
    />
  );
}

function SheetStill({ ports, id }: { ports: Ports; id: string }) {
  const { data } = useQuery<Sheet>(sheetQuery(ports, id));
  return data ? <TextStill text={data.text} /> : null;
}

/** What a reference names, as far as it can be seen from afar. It runs and plays nothing. */
export function Still({ ports, id }: { ports: Ports; id: string }) {
  if (id.startsWith('art_')) return <ArtifactStill ports={ports} id={id} />;
  if (id.startsWith('upl_')) return <BasisStill ports={ports} id={id} />;
  return <SheetStill ports={ports} id={id} />;
}
