import { ChevronRight, Download, FileText } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { AttachmentAvailability, TranscriptEntry } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import {
  conversationFiles,
  type ConversationFile,
  type FileOccurrence,
} from '../state/conversation-files';
import type { ThreadItem } from '../state/thread';
import { Button } from './button';
import type { Ports } from './hooks';
import { focusTranscriptItem } from './message';

const statuses: Record<AttachmentAvailability, string> = {
  available: 'Available',
  missing: 'Missing',
  forbidden: 'Access denied',
  unavailable: 'Temporarily unavailable',
};

function downloadFailure(error: unknown): Exclude<AttachmentAvailability, 'available'> {
  if (error instanceof ApiError) {
    if (error.status === 404) return 'missing';
    if (error.status === 401 || error.status === 403) return 'forbidden';
  }
  return 'unavailable';
}

type Check = readonly TranscriptEntry[] | undefined;

function Occurrence({ source, name }: { source: FileOccurrence; name: string }) {
  const visit = (event: MouseEvent<HTMLAnchorElement>) => {
    const link = event.currentTarget;
    const target = link.ownerDocument.getElementById(source.target);
    if (!target) return;
    event.preventDefault();
    const details = link.closest('details');
    if (details) details.open = false;
    focusTranscriptItem(target);
  };
  return (
    <a
      href={`#${source.target}`}
      onClick={visit}
      aria-label={`Go to message ${source.number} for ${name}`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-sm px-1 text-sm text-muted hover:text-ink hover:underline"
    >
      Message {source.number}
      <span aria-hidden="true">·</span>
      <time dateTime={source.time}>
        {new Date(source.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </time>
    </a>
  );
}

function FileRow({
  file,
  checked,
  download,
}: {
  file: ConversationFile;
  checked: Check;
  download: (file: ConversationFile) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{
    checked: Check;
    status: ReturnType<typeof downloadFailure>;
  }>();
  const problem = failure?.checked === checked ? failure?.status : undefined;
  const availability = problem ?? file.availability;
  const status = availability
    ? statuses[availability]
    : file.id
      ? 'Status not checked'
      : 'Reference only';
  const blocked = pending || problem === 'missing' || problem === 'forbidden';
  const start = async () => {
    if (blocked) return;
    setPending(true);
    setFailure(undefined);
    try {
      await download(file);
    } catch (error) {
      setFailure({ checked, status: downloadFailure(error) });
    } finally {
      setPending(false);
    }
  };
  return (
    <li className="flex min-w-0 flex-wrap items-start gap-x-3 border-b border-line py-2 last:border-b-0">
      <FileText aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium wrap-anywhere">{file.name}</p>
        <p role="status" className="text-xs text-muted">
          {pending ? 'Downloading…' : status}
        </p>
        <div className="-ml-1 flex flex-wrap gap-x-2">
          {file.occurrences.map((source) => (
            <Occurrence key={source.target} source={source} name={file.name} />
          ))}
        </div>
      </div>
      {file.availability === 'available' && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Download ${file.name} from message ${file.occurrences[0]!.number}`}
          title="Download file"
          aria-disabled={blocked}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={() => void start()}
        >
          <Download aria-hidden="true" className="size-4" />
        </Button>
      )}
    </li>
  );
}

export function ConversationFiles({
  ports: { api, env },
  conversation,
  items,
  checked,
  stale,
  refresh,
}: {
  ports: Ports;
  conversation: string;
  items: ThreadItem[];
  checked: Check;
  stale: boolean;
  refresh: () => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const files = useMemo(
    () => conversationFiles(conversation, items, checked),
    [conversation, items, checked],
  );
  useEffect(
    () =>
      env.watchPage(() => {
        if (panel.current?.open && env.pageVisible()) refresh();
      }),
    [env, refresh],
  );
  if (!files.length) return null;
  const download = async ({ id, name }: ConversationFile) => {
    if (id) env.download(await api.downloadAttachment(conversation, id), name);
  };
  return (
    <div className="shrink-0 px-4">
      <details
        ref={panel}
        onToggle={(event) => {
          if (event.currentTarget.open) refresh();
        }}
        className="group mx-auto w-full max-w-3xl border-b border-line"
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="size-4 text-muted group-open:rotate-90" />
          Files <span className="text-muted">({files.length})</span>
        </summary>
        <div className="max-h-[35dvh] overflow-y-auto overscroll-contain pr-1">
          <ul aria-label="Conversation files">
            {files.map((file) => (
              <FileRow key={file.reference} file={file} checked={checked} download={download} />
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 border-t border-line">
          {stale && (
            <p role="status" className="text-xs text-muted">
              Could not refresh file status. Showing the last known status.
            </p>
          )}
          <Button className="ml-auto" variant="ghost" onClick={refresh}>
            Refresh file status
          </Button>
        </div>
      </details>
    </div>
  );
}
