import { Download } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { playableMedia, type Artifact } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { HtmlView } from './html-view';
import { MediaView } from './media-view';
import { Skeleton } from './skeleton';

export const PdfView = lazy(() => import('./pdf-view'));

/** Where the browser loads the bytes of the file that an artifact shows. */
function fileAddress({ sessionId, data }: Artifact): string {
  const conversation = sessionId.replace(/^ses_/, 'conv_');
  return `/v1/conversations/${conversation}/attachments/${data.file!.id}`;
}

/** A link with the look of the keys beside it. */
export function DownloadLink({ href, name }: { href: string; name: string }) {
  return (
    <a
      href={href}
      download={name}
      aria-label="Download file"
      title="Download file"
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-soft hover:text-ink"
    >
      <Download className="size-4" aria-hidden="true" />
    </a>
  );
}

export function DownloadButton({ artifact }: { artifact: Artifact }) {
  return <DownloadLink href={fileAddress(artifact)} name={artifact.data.file!.name} />;
}

/** A PDF is drawn page by page, an HTML file shows its page and audio or video has a player. */
export function FileBody({
  api,
  env,
  inCall,
  artifact,
  held,
  start,
  shown,
}: {
  api: Api;
  env: BrowserEnv;
  /** A call runs in this browser, so nothing is played. */
  inCall: boolean;
  artifact: Artifact;
  /** The page of an HTML file waits for a tap. */
  held: boolean;
  start: () => void;
  /** The content of the file is on screen. */
  shown: () => void;
}) {
  const { file } = artifact.data;
  const conversation = artifact.sessionId.replace(/^ses_/, 'conv_');
  if (file!.mediaType === 'application/pdf')
    return (
      <Suspense fallback={<Skeleton className="m-4 w-40" />}>
        <PdfView
          load={() => api.downloadAttachment(conversation, file!.id)}
          name={file!.name}
          shown={shown}
        />
      </Suspense>
    );
  if (playableMedia(file!.mediaType))
    return (
      <MediaView
        env={env}
        load={() => api.downloadAttachment(conversation, file!.id)}
        name={file!.name}
        mediaType={file!.mediaType}
        address={fileAddress(artifact)}
        inCall={inCall}
        shown={shown}
      />
    );
  return (
    <HtmlView
      load={() => api.downloadAttachment(conversation, file!.id)}
      name={file!.name}
      held={held}
      start={start}
      shown={shown}
    />
  );
}
