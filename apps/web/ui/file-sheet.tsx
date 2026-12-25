import { Download } from 'lucide-react';
import { lazy, Suspense } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import { HtmlView } from './html-view';
import { Skeleton } from './skeleton';

const PdfView = lazy(() => import('./pdf-view'));

/** Where the browser loads the bytes of the file that an artifact shows. */
function fileAddress({ sessionId, data }: Artifact): string {
  const conversation = sessionId.replace(/^ses_/, 'conv_');
  return `/v1/conversations/${conversation}/attachments/${data.file!.id}`;
}

/** A link with the look of the keys beside it. */
export function DownloadButton({ artifact }: { artifact: Artifact }) {
  return (
    <a
      href={fileAddress(artifact)}
      download={artifact.data.file!.name}
      aria-label="Download file"
      title="Download file"
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-soft hover:text-ink"
    >
      <Download className="size-4" aria-hidden="true" />
    </a>
  );
}

/** A PDF is drawn page by page. An HTML file shows its text, and its page on request. */
export function FileBody({
  api,
  artifact,
  page,
  showPage,
  shown,
}: {
  api: Api;
  artifact: Artifact;
  /** The user asked for the page of an HTML file. */
  page: boolean;
  showPage: (page: boolean) => void;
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
  return (
    <HtmlView
      load={() => api.downloadAttachment(conversation, file!.id)}
      name={file!.name}
      page={page}
      showPage={showPage}
      shown={shown}
    />
  );
}
